import type { Recommendation } from '@restro/shared';
import { getDb } from '../../db/index.js';

/** AI/owner configuration is stored with the restaurant's integration settings. */
export const AI_CONFIG_PROVIDER = 'ai';
export const DEFAULT_AI_CONFIG = {
  assistantEnabled: true,
  recommendationsEnabled: true,
  salesForecastEnabled: true,
  demandForecastEnabled: true,
  menuIntelligenceEnabled: true,
  salesForecastDays: 14,
  demandForecastDays: 14,
  confidenceThreshold: 0.5,
  maxInsights: 10,
} as const;

export async function loadAiConfig(restaurantId: string): Promise<Record<string, unknown>> {
  const rows = await getDb().query<{ config: Record<string, unknown>; enabled: boolean }>(
    'SELECT config, enabled FROM integration_configs WHERE restaurant_id = $1 AND provider = $2',
    [restaurantId, AI_CONFIG_PROVIDER],
  );
  const row = rows.rows[0];
  return { ...DEFAULT_AI_CONFIG, ...(row?.config ?? {}), enabled: row?.enabled ?? true };
}

export async function recommendationsEnabled(restaurantId: string): Promise<boolean> {
  const config = await loadAiConfig(restaurantId);
  return config.recommendationsEnabled !== false && config.recommendations_enabled !== false;
}

interface Candidate {
  menuItemId: string;
  type: Recommendation['type'];
  title: string;
  reason: string;
  confidence: number;
  comboPrice?: number;
  savings?: number;
}

export interface RecommendationInput {
  restaurantId: string;
  branchId: string;
  itemIds: string[];
  customerId?: string | null;
  limit?: number;
  now?: Date;
}

export interface RecommendationEventInput {
  restaurantId: string;
  branchId: string;
  sessionId?: string | null;
  orderId?: string | null;
  sourceItemId?: string | null;
  eventType: 'displayed' | 'accepted' | 'dismissed' | 'combo_accepted';
  items: string[];
  comboPrice?: number | null;
  additionalRevenue?: number;
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asStringArray = (value: unknown): string[] => asArray(value).map((v) => String(v)).filter(Boolean);
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

function localHour(now: Date, timeZone: string | null): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: timeZone ?? undefined }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? String(now.getHours()));
    return Number.isFinite(hour) ? hour : now.getHours();
  } catch {
    return now.getHours();
  }
}

function timeWindow(hour: number): { label: string; categories: string[] } {
  if (hour >= 5 && hour < 12) return { label: 'morning', categories: ['Beverages', 'Breads & Rice'] };
  if (hour >= 12 && hour < 17) return { label: 'lunch', categories: ['Mains', 'Breads & Rice'] };
  if (hour >= 17 && hour < 22) return { label: 'dinner', categories: ['Starters', 'Mains'] };
  return { label: 'late night', categories: ['Desserts', 'Beverages'] };
}

/**
 * Explainable recommendation engine. Every candidate is derived from database
 * relationships, order history, saved preferences or an explicit time rule.
 * It never changes a cart or creates an order by itself.
 */
export async function getRecommendations(input: RecommendationInput): Promise<Recommendation[]> {
  const db = getDb();
  const limit = clamp(Math.round(input.limit ?? 4), 1, 12);
  const excluded = new Set(input.itemIds);
  if (!(await recommendationsEnabled(input.restaurantId))) return [];

  const candidates = new Map<string, Candidate>();
  const add = (candidate: Candidate): void => {
    if (excluded.has(candidate.menuItemId)) return;
    const existing = candidates.get(candidate.menuItemId);
    if (!existing || candidate.confidence > existing.confidence) candidates.set(candidate.menuItemId, candidate);
  };

  const itemIds = [...excluded];
  if (!itemIds.length) return [];

  // 1. Curated relationships maintained by the restaurant (recommendations table).
  const manual = await db.query<{
    recommended_item_id: string; kind: string; score: string | number; item_name: string;
  }>(
    `SELECT r.recommended_item_id, r.kind, r.score::text AS score, mi.name AS item_name
       FROM recommendations r
       JOIN menu_items mi ON mi.id = r.recommended_item_id AND mi.branch_id = r.branch_id
      WHERE r.restaurant_id = $1 AND r.branch_id = $2 AND r.active = true
        AND mi.available = true AND r.source_item_id = ANY($3::uuid[])
      ORDER BY r.score DESC`,
    [input.restaurantId, input.branchId, itemIds],
  );
  for (const row of manual.rows) {
    add({
      menuItemId: row.recommended_item_id,
      type: row.kind === 'combo' ? 'combo' : 'complementary',
      title: `Goes well with ${row.item_name}`,
      reason: row.kind === 'manual' ? 'Recommended by this restaurant' : 'A pairing curated for this menu',
      confidence: clamp(Number(row.score) / 100, 0.1, 0.95),
    });
  }

  // 2. Combos: only when every constituent item is available.
  const combos = await db.query<{
    id: string; name: string; items: unknown; combo_price: number; description: string | null;
  }>(
    `SELECT id, name, items, combo_price, description FROM combos
      WHERE restaurant_id = $1 AND branch_id = $2 AND active = true
        AND (valid_from IS NULL OR valid_from <= now())
        AND (valid_to IS NULL OR valid_to > now())`,
    [input.restaurantId, input.branchId],
  );
  for (const combo of combos.rows) {
    const lines = asArray(combo.items).map((entry) => {
      const value = entry as Record<string, unknown>;
      return {
        menuItemId: String(value.menuItemId ?? value.itemId ?? ''),
        quantity: Math.max(1, Number(value.quantity ?? 1)),
      };
    }).filter((line) => line.menuItemId);
    if (!lines.some((line) => excluded.has(line.menuItemId))) continue;
    const ids = lines.map((line) => line.menuItemId);
    const priced = await db.query<{ id: string; name: string; base_price: number; available: boolean; image_url: string | null }>(
      `SELECT id, name, base_price, available, image_url FROM menu_items
        WHERE restaurant_id = $1 AND branch_id = $2 AND id = ANY($3::uuid[])`,
      [input.restaurantId, input.branchId, ids],
    );
    const byId = new Map(priced.rows.map((r) => [r.id, r]));
    if (ids.some((id) => !byId.get(id)?.available)) continue;
    const summary = lines.map((line) => `${line.quantity > 1 ? `${line.quantity}x ` : ''}${byId.get(line.menuItemId)?.name ?? 'item'}`).join(' + ');
    const listPrice = lines.reduce((sum, line) => sum + (byId.get(line.menuItemId)?.base_price ?? 0) * line.quantity, 0);
    const savings = Math.max(0, listPrice - Number(combo.combo_price));
    add({
      menuItemId: ids.find((id) => !excluded.has(id)) ?? ids[0]!,
      type: 'combo',
      title: `${combo.name} combo`,
      reason: `Bundle ${summary}${savings > 0 ? ` and save ${savings} minor units` : ''} — ${combo.description ?? 'limited offer'}`,
      confidence: 0.78,
      comboPrice: Number(combo.combo_price),
      savings,
    });
  }

  // 3. Frequently bought together from completed order history.
  const fbt = await db.query<{ source_id: string; target_id: string; times: number }>(
    `SELECT oi1.menu_item_id AS source_id, oi2.menu_item_id AS target_id, COUNT(*)::int AS times
       FROM order_items oi1
       JOIN order_items oi2 ON oi2.order_id = oi1.order_id AND oi2.menu_item_id <> oi1.menu_item_id
       JOIN orders o ON o.id = oi1.order_id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.status <> 'cancelled'
        AND o.created_at > now() - interval '90 days'
        AND (oi1.menu_item_id = ANY($3::uuid[]) OR oi2.menu_item_id = ANY($3::uuid[]))
      GROUP BY oi1.menu_item_id, oi2.menu_item_id
      ORDER BY times DESC, oi2.menu_item_id
      LIMIT 40`,
    [input.restaurantId, input.branchId, itemIds],
  );
  const maxTimes = Math.max(1, ...fbt.rows.map((r) => r.times));
  for (const row of fbt.rows) {
    const targetId = excluded.has(row.source_id) ? row.target_id : row.source_id;
    if (!targetId || excluded.has(targetId)) continue;
    add({
      menuItemId: targetId,
      type: 'popular',
      title: 'Frequently ordered together',
      reason: `Ordered together ${row.times} time${row.times === 1 ? '' : 's'} in the last 90 days`,
      confidence: clamp(0.45 + (row.times / maxTimes) * 0.4, 0.45, 0.9),
    });
  }

  // 4. Saved customer preferences (dietary tags and favourites), when identified.
  if (input.customerId) {
    const customer = await db.query<{ preferences: Record<string, unknown> }>(
      'SELECT preferences FROM customers WHERE id = $1 AND restaurant_id = $2',
      [input.customerId, input.restaurantId],
    );
    const prefs = customer.rows[0]?.preferences ?? {};
    const favourites = asStringArray(prefs.favoriteItemIds ?? prefs.favouriteItemIds ?? prefs.favorite_items);
    const preferredCategories = asStringArray(prefs.preferredCategories ?? prefs.favoriteCategories ?? prefs.preferred_categories);
    const dietary = asStringArray(prefs.dietary ?? prefs.dietaryTags ?? prefs.dietary_tags);
    if (favourites.length) {
      const favouriteRows = await db.query<{ id: string; name: string }>(
        `SELECT id, name FROM menu_items
          WHERE restaurant_id = $1 AND branch_id = $2 AND available = true AND id = ANY($3::uuid[])`,
        [input.restaurantId, input.branchId, favourites],
      );
      for (const row of favouriteRows.rows) {
        add({
          menuItemId: row.id,
          type: 'personalized',
          title: `Your favourite: ${row.name}`,
          reason: 'Based on preferences saved to your customer profile',
          confidence: 0.85,
        });
      }
    }
    if (dietary.length || preferredCategories.length) {
      const matches = await db.query<{ id: string; name: string; dietary: unknown }>(
        `SELECT mi.id, mi.name, mi.dietary FROM menu_items mi
          JOIN categories c ON c.id = mi.category_id
          WHERE mi.restaurant_id = $1 AND mi.branch_id = $2 AND mi.available = true
            AND ($3::text[] = '{}'::text[] OR mi.dietary ?| $3::text[])
            AND ($4::text[] = '{}'::text[] OR lower(c.name) = ANY($4::text[]))`,
        [input.restaurantId, input.branchId, dietary, preferredCategories.map((c) => c.toLowerCase())],
      );
      for (const row of matches.rows) {
        add({
          menuItemId: row.id,
          type: 'personalized',
          title: `Suggested for you: ${row.name}`,
          reason: dietary.length ? `Matches your saved ${dietary.join(', ')} preference` : 'Matches a category you prefer',
          confidence: 0.7,
        });
      }
    }
  }

  // 5. Time-of-day rules, backed by real catalogue categories.
  const branch = await db.query<{ timezone: string | null }>(
    'SELECT timezone FROM branches WHERE id = $1 AND restaurant_id = $2',
    [input.branchId, input.restaurantId],
  );
  const window = timeWindow(localHour(input.now ?? new Date(), branch.rows[0]?.timezone ?? null));
  const timed = await db.query<{ id: string; name: string; category: string; orders: number }>(
    `SELECT mi.id, mi.name, c.name AS category,
            (SELECT COUNT(*)::int FROM order_items oi JOIN orders o ON o.id = oi.order_id
              WHERE oi.menu_item_id = mi.id AND o.restaurant_id = mi.restaurant_id AND o.status <> 'cancelled') AS orders
       FROM menu_items mi JOIN categories c ON c.id = mi.category_id
      WHERE mi.restaurant_id = $1 AND mi.branch_id = $2 AND mi.available = true
        AND lower(c.name) = ANY($3::text[])
      ORDER BY orders DESC, mi.sort_order
      LIMIT 5`,
    [input.restaurantId, input.branchId, window.categories.map((c) => c.toLowerCase())],
  );
  for (const row of timed.rows) {
    add({
      menuItemId: row.id,
      type: 'time_based',
      title: `Popular this ${window.label}: ${row.name}`,
      reason: `${row.category} is a popular choice at this time of day${row.orders ? ` (${row.orders} past orders)` : ''}`,
      confidence: clamp(0.5 + Math.min(0.2, row.orders / 100), 0.5, 0.7),
    });
  }

  const ordered = [...candidates.values()].sort((a, b) => b.confidence - a.confidence).slice(0, limit);
  if (!ordered.length) return [];
  const ids = [...new Set(ordered.map((c) => c.menuItemId))];
  const items = await db.query<{ id: string; name: string; base_price: number; image_url: string | null; available: boolean }>(
    `SELECT id, name, base_price, image_url, available FROM menu_items
      WHERE restaurant_id = $1 AND branch_id = $2 AND id = ANY($3::uuid[])`,
    [input.restaurantId, input.branchId, ids],
  );
  const itemMap = new Map(items.rows.filter((r) => r.available).map((r) => [r.id, r]));
  const config = await loadAiConfig(input.restaurantId);
  const threshold = Number(config.confidenceThreshold ?? 0.5);

  return ordered.flatMap((candidate) => {
    const item = itemMap.get(candidate.menuItemId);
    if (!item) return [];
    if (candidate.confidence < threshold) return [];
    return [{
      type: candidate.type,
      title: candidate.title,
      reason: candidate.reason,
      items: [{
        menuItemId: item.id,
        name: item.name,
        price: Number(item.base_price),
        imageUrl: item.image_url ?? null,
      }],
      ...(candidate.comboPrice != null ? { comboPrice: candidate.comboPrice } : {}),
      ...(candidate.savings != null ? { savings: candidate.savings } : {}),
      confidence: Number(candidate.confidence.toFixed(2)),
    } satisfies Recommendation];
  });
}

export async function recordRecommendationEvent(input: RecommendationEventInput): Promise<string> {
  const db = getDb();
  let additionalRevenue = Math.max(0, Math.round(input.additionalRevenue ?? 0));
  if (!additionalRevenue && input.comboPrice != null && input.items.length) {
    const priced = await db.query<{ sum: string | null }>(
      'SELECT SUM(base_price)::text AS sum FROM menu_items WHERE id = ANY($1::uuid[]) AND restaurant_id = $2',
      [input.items, input.restaurantId],
    );
    additionalRevenue = Math.max(0, Number(priced.rows[0]?.sum ?? 0) - Number(input.comboPrice));
  }
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO recommendation_events
      (restaurant_id, branch_id, order_id, session_id, source_item_id, event_type, items, combo_price, additional_revenue)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [
      input.restaurantId, input.branchId, input.orderId ?? null, input.sessionId ?? null,
      input.sourceItemId ?? null, input.eventType, JSON.stringify(input.items),
      input.comboPrice ?? null, additionalRevenue,
    ],
  );
  return inserted.rows[0]!.id;
}
