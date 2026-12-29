import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  ORDER_STATUSES, SUPPORTED_LOCALES, type CreateOrderInput, type DietaryTag, type OrderStatus, type QrSession, type Recommendation,
} from '@restro/shared';
import { sha256, signOrderToken, signQrToken, verifyOrderTrackingToken, verifyQrToken } from '../../core/auth.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, parseId } from '../../core/http.js';
import { idempotent } from '../../core/idempotency.js';
import { notify } from '../../core/notifications.js';
import { createOrder, getOrderView } from '../../core/orders.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';
import { assertQrSession, verifyGuestLocation, type VerifiedQrContext } from '../geo/routes.js';

export const customerRouter = Router();

/* --------------------------------- helpers --------------------------------- */
const jsonArray = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

function extractQrToken(req: Request): string {
  const token = req.get('x-qr-token') || (req.query.qrToken as string | undefined) || (req.body?.qrToken as string | undefined) || '';
  if (!token) throw errors.unauthorized('QR session required. Scan the table QR code again.');
  return token;
}

async function resolveQr(req: Request): Promise<{ qr: QrSession & { token: string }; session: VerifiedQrContext }> {
  const token = extractQrToken(req);
  const qr = verifyQrToken(token);
  const session = await assertQrSession(qr);
  return { qr, session };
}

/** Public middleware: verifies the QR session and exposes tenant context for idempotency. */
customerRouter.use((req, _res, next) => {
  if (req.ctx) return next();
  req.ctx = {
    roles: [], branchIds: [], isPlatform: false, ip: req.ip, userAgent: req.get('user-agent') ?? undefined,
  };
  next();
});

async function requireQr(req: Request) {
  const resolved = await resolveQr(req);
  req.ctx.qr = resolved.qr;
  req.ctx.restaurantId = resolved.qr.restaurantId;
  req.ctx.activeBranchId = resolved.qr.branchId;
  req.ctx.branchIds = [resolved.qr.branchId];
  return resolved;
}

function applyLocale(item: Record<string, unknown>, locale: string) {
  const translations = (item.translations ?? {}) as Record<string, { name?: string; description?: string }>;
  const translated = locale !== 'en' ? translations[locale] : undefined;
  return {
    name: translated?.name || String(item.name),
    description: translated?.description ?? (item.description ? String(item.description) : null),
  };
}

interface MenuItemRow extends Record<string, unknown> {
  id: string; category_id: string; base_price: number;
}

async function buildMenu(restaurantId: string, branchId: string, locale: string, dietary?: string) {
  const db = getDb();
  const [categories, items] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT id, name, description, image_url, sort_order, parent_id FROM categories
        WHERE restaurant_id = $1 AND branch_id = $2 AND active = true ORDER BY sort_order, name`,
      [restaurantId, branchId],
    ),
    db.query<MenuItemRow>(
      `SELECT id, category_id, name, description, image_url, base_price, sku, available, dietary, allergens,
              spiciness, prep_minutes, badges, translations, is_combo, sort_order, station_id
         FROM menu_items WHERE restaurant_id = $1 AND branch_id = $2 ORDER BY sort_order, name`,
      [restaurantId, branchId],
    ),
  ]);
  const ids = items.rows.map((i) => i.id);
  const [variants, groups, choices] = await Promise.all([
    ids.length
      ? db.query<Record<string, unknown>>(
          `SELECT id, menu_item_id, name, price_delta, available FROM menu_variants WHERE menu_item_id = ANY($1::uuid[]) ORDER BY sort_order`, [ids])
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    ids.length
      ? db.query<Record<string, unknown>>(
          `SELECT id, menu_item_id, name, required, min_selections, max_selections, selection_type, sort_order
             FROM option_groups WHERE menu_item_id = ANY($1::uuid[]) ORDER BY sort_order`, [ids])
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    ids.length
      ? db.query<Record<string, unknown>>(
          `SELECT oc.id, oc.option_group_id, oc.name, oc.price_delta, oc.available, oc.dietary, oc.sort_order
             FROM option_choices oc JOIN option_groups og ON og.id = oc.option_group_id
            WHERE og.menu_item_id = ANY($1::uuid[]) ORDER BY oc.sort_order`, [ids])
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
  ]);
  const choicesByGroup = new Map<string, Record<string, unknown>[]>();
  for (const c of choices.rows) {
    const key = String(c.option_group_id);
    choicesByGroup.set(key, [...(choicesByGroup.get(key) ?? []), c]);
  }
  const groupsByItem = new Map<string, Record<string, unknown>[]>();
  for (const g of groups.rows) {
    const key = String(g.menu_item_id);
    groupsByItem.set(key, [...(groupsByItem.get(key) ?? []), g]);
  }
  const variantsByItem = new Map<string, Record<string, unknown>[]>();
  for (const v of variants.rows) {
    const key = String(v.menu_item_id);
    variantsByItem.set(key, [...(variantsByItem.get(key) ?? []), v]);
  }
  const filterDietary = dietary?.trim().toLowerCase();
  const filtered = items.rows.filter((item) => {
    if (!filterDietary) return true;
    const tags = jsonArray(item.dietary);
    if (filterDietary === 'veg') return tags.includes('veg') || tags.includes('vegan');
    if (filterDietary === 'nonveg') return tags.includes('nonveg');
    return tags.includes(filterDietary);
  });
  return {
    categories: categories.rows.map((c) => ({
      id: c.id, name: c.name, description: c.description, imageUrl: c.image_url, parentId: c.parent_id, sortOrder: c.sort_order,
    })),
    items: filtered.map((item) => {
      const localized = applyLocale(item, locale);
      const tags = jsonArray(item.dietary) as DietaryTag[];
      return {
        id: item.id,
        categoryId: item.category_id,
        name: localized.name,
        description: localized.description,
        imageUrl: item.image_url,
        price: Number(item.base_price),
        basePrice: Number(item.base_price),
        sku: item.sku,
        available: Boolean(item.available),
        dietary: tags,
        allergens: jsonArray(item.allergens),
        spiciness: Number(item.spiciness ?? 0),
        prepMinutes: Number(item.prep_minutes ?? 10),
        badges: jsonArray(item.badges),
        translations: item.translations ?? {},
        isCombo: Boolean(item.is_combo),
        sortOrder: Number(item.sort_order ?? 0),
        variants: (variantsByItem.get(String(item.id)) ?? []).map((v) => ({
          id: v.id, name: v.name, priceDelta: Number(v.price_delta), available: Boolean(v.available),
        })),
        optionGroups: (groupsByItem.get(String(item.id)) ?? []).map((g) => ({
          id: g.id, name: g.name, required: Boolean(g.required), min: Number(g.min_selections), max: Number(g.max_selections),
          type: g.selection_type,
          choices: (choicesByGroup.get(String(g.id)) ?? []).map((c) => ({
            id: c.id, name: c.name, priceDelta: Number(c.price_delta), available: Boolean(c.available), dietary: jsonArray(c.dietary),
          })),
        })),
      };
    }),
  };
}

/* ----------------------------- short table links --------------------------- */
/**
 * Resolve a friendly /t/:tableCode link into a fresh QR session token.
 * Table codes are only unique per branch, so when the same code exists at more than one
 * active outlet the guest is asked to scan the QR code on the table instead.
 */
customerRouter.get('/table/:code', asyncHandler(async (req, res) => {
  const code = String(req.params.code ?? '').trim().toUpperCase();
  const branchCode = typeof req.query.branch === 'string' ? req.query.branch.trim().toUpperCase() : '';
  if (!code) throw errors.badRequest('Table code is required');
  const db = getDb();
  const rows = await db.query<{ id: string; branch_id: string; code: string; restaurant_id: string; branch_name: string; restaurant_name: string }>(
    `SELECT t.id, t.branch_id, t.code, t.restaurant_id, b.name AS branch_name, r.name AS restaurant_name
       FROM tables t JOIN branches b ON b.id = t.branch_id JOIN restaurants r ON r.id = t.restaurant_id
      WHERE upper(t.code) = $1 AND t.is_active = true AND b.is_active = true AND r.status = 'approved'
        AND ($2 = '' OR upper(b.code) = $2)
      ORDER BY b.name`,
    [code, branchCode],
  );
  if (!rows.rows.length) throw errors.notFound('We could not find this table. Please scan the QR code on your table.');
  if (rows.rows.length > 1) {
    throw errors.conflict('This table code exists at more than one outlet. Please scan the QR code on your table or ask our staff for help.');
  }
  const table = rows.rows[0]!;
  const guestId = `guest-${randomUUID()}`;
  const sessionId = randomUUID();
  const token = signQrToken({ restaurantId: table.restaurant_id, branchId: table.branch_id, tableId: table.id, tableCode: table.code, sessionId, guestId });
  await db.query(
    `INSERT INTO qr_sessions (id, restaurant_id, branch_id, table_id, guest_id, token_hash, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + interval '12 hours')`,
    [sessionId, table.restaurant_id, table.branch_id, table.id, guestId, sha256(token)],
  );
  ok(res, { token, tableId: table.id, tableCode: table.code, branchId: table.branch_id, restaurantName: table.restaurant_name, branchName: table.branch_name });
}));

/* ---------------------------------- session -------------------------------- */
customerRouter.get('/session', asyncHandler(async (req, res) => {
  const { qr, session } = await requireQr(req);
  const db = getDb();
  const [restaurant, branch, table, geo] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT id, name, slug, logo_url, currency, locale, phone, email, address FROM restaurants WHERE id = $1`, [qr.restaurantId]),
    db.query<Record<string, unknown>>(
      `SELECT id, code, name, address, phone, timezone FROM branches WHERE id = $1`, [qr.branchId]),
    db.query<Record<string, unknown>>(
      `SELECT id, code, label, seats, section FROM tables WHERE id = $1`, [qr.tableId]),
    db.query<{ enabled: boolean; require_for_qr: boolean; radius_meters: number; grace_meters: number }>(
      `SELECT enabled, require_for_qr, radius_meters, grace_meters FROM geofence_configs WHERE restaurant_id = $1 AND branch_id = $2`,
      [qr.restaurantId, qr.branchId]),
  ]);
  const r = restaurant.rows[0] ?? {};
  const b = branch.rows[0] ?? {};
  const t = table.rows[0] ?? {};
  const geoRow = geo.rows[0];
  ok(res, {
    restaurant: {
      id: r.id, name: r.name, slug: r.slug, logoUrl: r.logo_url, currency: r.currency, locale: r.locale,
      phone: r.phone, email: r.email, address: r.address ?? {},
    },
    branch: { id: b.id, code: b.code, name: b.name, address: b.address ?? {}, phone: b.phone, timezone: b.timezone },
    table: { id: t.id, code: t.code, label: t.label, seats: t.seats, section: t.section },
    session: { id: session.sessionId, guestId: session.guestId },
    geo: {
      enabled: Boolean(geoRow?.enabled),
      required: Boolean(geoRow?.enabled && geoRow?.require_for_qr),
      // Exact geofence coordinates are intentionally never sent to the guest device.
      radiusMeters: geoRow?.radius_meters ?? null,
      graceMeters: geoRow?.grace_meters ?? null,
    },
    locales: SUPPORTED_LOCALES,
  });
}));

/* ----------------------------------- menu ---------------------------------- */
customerRouter.get('/menu', asyncHandler(async (req, res) => {
  const { qr, session } = await requireQr(req);
  const locale = typeof req.query.locale === 'string' && (SUPPORTED_LOCALES as readonly string[]).includes(req.query.locale)
    ? req.query.locale : 'en';
  const dietary = typeof req.query.dietary === 'string' ? req.query.dietary : undefined;
  const db = getDb();
  const [menu, restaurant, table, combos] = await Promise.all([
    buildMenu(qr.restaurantId, qr.branchId, locale, dietary),
    db.query<Record<string, unknown>>(`SELECT id, name, logo_url, currency, locale, phone FROM restaurants WHERE id = $1`, [qr.restaurantId]),
    db.query<Record<string, unknown>>(`SELECT id, code, label FROM tables WHERE id = $1`, [qr.tableId]),
    db.query<Record<string, unknown>>(
      `SELECT id, name, description, items, combo_price FROM combos
        WHERE restaurant_id = $1 AND branch_id = $2 AND active = true
          AND (valid_from IS NULL OR valid_from <= now()) AND (valid_to IS NULL OR valid_to > now())`,
      [qr.restaurantId, qr.branchId]),
  ]);
  const r = restaurant.rows[0] ?? {};
  ok(res, {
    restaurant: { id: r.id, name: r.name, logoUrl: r.logo_url, currency: r.currency, locale: r.locale, phone: r.phone },
    branchId: qr.branchId,
    table: table.rows[0] ?? { id: qr.tableId, code: qr.tableCode, label: null },
    sessionId: session.sessionId,
    guestId: qr.guestId,
    locale,
    categories: menu.categories,
    items: menu.items,
    combos: combos.rows.map((c) => ({
      id: c.id, name: c.name, description: c.description, items: Array.isArray(c.items) ? c.items : [], comboPrice: Number(c.combo_price),
    })),
    menu: menu.categories.map((category) => ({
      ...category,
      items: menu.items.filter((item) => item.categoryId === category.id),
    })),
  });
}));

/* ------------------------------ recommendations ---------------------------- */
customerRouter.get('/recommendations', asyncHandler(async (req, res) => {
  const { qr } = await requireQr(req);
  const db = getDb();
  const limit = Math.min(8, Math.max(1, Number(req.query.limit ?? 4) || 4));
  const sourceIds = typeof req.query.itemIds === 'string'
    ? req.query.itemIds.split(',').map((s) => s.trim()).filter((s) => /^[0-9a-f-]{36}$/i.test(s))
    : [];

  const items = await db.query<{ id: string; name: string; base_price: number; image_url: string | null; available: boolean; category_id: string; is_combo: boolean }>(
    `SELECT id, name, base_price, image_url, available, category_id, is_combo FROM menu_items
      WHERE restaurant_id = $1 AND branch_id = $2`,
    [qr.restaurantId, qr.branchId],
  );
  const itemMap = new Map(items.rows.map((i) => [i.id, i]));
  const out: Recommendation[] = [];
  const pushRec = (rec: Recommendation) => { if (out.length < limit && !out.some((r) => r.title === rec.title)) out.push(rec); };

  // 1. Curated pairings for the items currently in the cart.
  if (sourceIds.length) {
    const recs = await db.query<{ source_name: string; rec_id: string; score: string; kind: string }>(
      `SELECT src.name AS source_name, r.recommended_item_id AS rec_id, r.score, r.kind
         FROM recommendations r
         JOIN menu_items src ON src.id = r.source_item_id
         JOIN menu_items rec ON rec.id = r.recommended_item_id AND rec.available = true
        WHERE r.restaurant_id = $1 AND r.branch_id = $2 AND r.active = true
          AND r.source_item_id = ANY($3::uuid[]) AND NOT (r.recommended_item_id = ANY($3::uuid[]))
        ORDER BY r.score DESC LIMIT 10`,
      [qr.restaurantId, qr.branchId, sourceIds],
    );
    for (const row of recs.rows) {
      const item = itemMap.get(row.rec_id);
      if (!item || !item.available) continue;
      if (out.some((r) => r.items.some((i) => i.menuItemId === item.id))) continue;
      pushRec({
        type: row.kind === 'combo' ? 'combo' : 'complementary',
        title: `Add ${item.name}?`,
        reason: `Pairs well with ${row.source_name}`,
        items: [{ menuItemId: item.id, name: item.name, price: Number(item.base_price), imageUrl: item.image_url }],
        confidence: Math.min(0.95, Math.max(0.5, Number(row.score) / 100)),
      });
    }
  }

  // 2. Active combos with savings.
  const combos = await db.query<{ id: string; name: string; description: string | null; items: unknown; combo_price: number }>(
    `SELECT id, name, description, items, combo_price FROM combos
      WHERE restaurant_id = $1 AND branch_id = $2 AND active = true
        AND (valid_from IS NULL OR valid_from <= now()) AND (valid_to IS NULL OR valid_to > now())`,
    [qr.restaurantId, qr.branchId],
  );
  for (const combo of combos.rows) {
    const comboItems = (Array.isArray(combo.items) ? combo.items : []) as { menuItemId: string; quantity?: number }[];
    const resolved = comboItems.map((ci) => ({ ci, item: itemMap.get(ci.menuItemId) })).filter((x) => x.item?.available);
    if (!resolved.length || resolved.length !== comboItems.length) continue;
    const regular = resolved.reduce((sum, x) => sum + Number(x.item!.base_price) * Number(x.ci.quantity ?? 1), 0);
    const savings = Math.max(0, regular - Number(combo.combo_price));
    pushRec({
      type: 'combo',
      title: combo.name,
      reason: combo.description || `Save ${Math.round(savings / 100)} on the combo`,
      items: resolved.map((x) => ({
        menuItemId: x.item!.id, name: x.item!.name, price: Number(x.item!.base_price), imageUrl: x.item!.image_url,
      })),
      comboPrice: Number(combo.combo_price),
      savings,
      confidence: 0.8,
    });
  }

  // 3. Popular items at this branch (last 30 days, fallback to all time).
  const popular = await db.query<{ menu_item_id: string; qty: string }>(
    `SELECT oi.menu_item_id, SUM(oi.quantity)::text AS qty
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.status <> 'cancelled'
        AND o.created_at >= now() - interval '30 days'
        AND NOT (oi.menu_item_id = ANY($3::uuid[]))
      GROUP BY oi.menu_item_id ORDER BY SUM(oi.quantity) DESC LIMIT 3`,
    [qr.restaurantId, qr.branchId, sourceIds],
  );
  for (const row of popular.rows) {
    const item = itemMap.get(row.menu_item_id);
    if (!item?.available || item.is_combo) continue;
    if (out.some((r) => r.items.some((i) => i.menuItemId === item.id))) continue;
    pushRec({
      type: 'popular',
      title: `Try ${item.name}`,
      reason: `Ordered ${row.qty} times at this outlet in the last 30 days`,
      items: [{ menuItemId: item.id, name: item.name, price: Number(item.base_price), imageUrl: item.image_url }],
      confidence: 0.72,
    });
  }

  // 4. Personalized based on what this guest ordered earlier in this session.
  const previous = await db.query<{ menu_item_id: string; category_id: string }>(
    `SELECT DISTINCT oi.menu_item_id, mi.category_id
       FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN menu_items mi ON mi.id = oi.menu_item_id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.guest_id = $3 AND o.status <> 'cancelled'
      ORDER BY oi.menu_item_id LIMIT 20`,
    [qr.restaurantId, qr.branchId, qr.guestId],
  );
  if (previous.rows.length) {
    const tried = new Set(previous.rows.map((p) => p.menu_item_id));
    const candidate = items.rows.find((i) => i.available && !i.is_combo && !tried.has(i.id) && !sourceIds.includes(i.id));
    if (candidate && !out.some((r) => r.items.some((i) => i.menuItemId === candidate.id))) {
      pushRec({
        type: 'personalized',
        title: `Something new: ${candidate.name}`,
        reason: `Based on your earlier orders at Table ${qr.tableCode}`,
        items: [{ menuItemId: candidate.id, name: candidate.name, price: Number(candidate.base_price), imageUrl: candidate.image_url }],
        confidence: 0.62,
      });
    }
  }

  ok(res, out.slice(0, limit));
}));

customerRouter.post('/recommendations/event', asyncHandler(async (req, res) => {
  const { qr, session } = await requireQr(req);
  const body = z.object({
    eventType: z.enum(['displayed', 'accepted', 'dismissed', 'combo_accepted']),
    items: z.array(z.union([
      z.string().uuid(),
      z.object({ menuItemId: z.string().uuid(), quantity: z.number().int().min(1).max(50).optional(), price: z.number().int().min(0).optional() }),
    ])).max(50).default([]),
    comboPrice: z.number().int().min(0).nullable().optional(),
    sourceItemId: z.string().uuid().nullable().optional(),
    orderId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const db = getDb();
  const normalized = body.items.map((entry) => (typeof entry === 'string' ? { menuItemId: entry, quantity: 1 } : entry));
  const itemIds = normalized.map((i) => i.menuItemId);
  let additionalRevenue = 0;
  if (body.eventType === 'accepted' || body.eventType === 'combo_accepted') {
    const rows = itemIds.length
      ? await db.query<{ id: string; base_price: number }>(
          `SELECT id, base_price FROM menu_items WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`, [qr.restaurantId, itemIds])
      : { rows: [] as { id: string; base_price: number }[] };
    const priceMap = new Map(rows.rows.map((r) => [r.id, Number(r.base_price)]));
    const regular = normalized.reduce((sum, i) => sum + (priceMap.get(i.menuItemId) ?? Number(i.price ?? 0)) * (i.quantity ?? 1), 0);
    additionalRevenue = Math.max(0, regular - Number(body.comboPrice ?? 0));
  }
  if (body.orderId) {
    const order = await db.query('SELECT id FROM orders WHERE id = $1 AND restaurant_id = $2', [body.orderId, qr.restaurantId]);
    if (!order.rows.length) throw errors.badRequest('Order not found for this restaurant');
  }
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO recommendation_events
      (restaurant_id, branch_id, order_id, session_id, source_item_id, event_type, items, combo_price, additional_revenue)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [qr.restaurantId, qr.branchId, body.orderId ?? null, session.sessionId, body.sourceItemId ?? null, body.eventType,
      JSON.stringify(normalized), body.comboPrice ?? null, additionalRevenue],
  );
  if (body.eventType === 'combo_accepted') {
    realtime.publish([`tenant:${qr.restaurantId}`, `branch:${qr.branchId}`], 'ai.recommendation', {
      eventType: body.eventType, additionalRevenue, sessionId: session.sessionId,
    });
  }
  ok(res, { id: inserted.rows[0]!.id, eventType: body.eventType, additionalRevenue }, 201);
}));

/* ---------------------------------- orders --------------------------------- */
const customerLineSchema = z.object({
  menuItemId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  quantity: z.number().int().min(1).max(50),
  optionChoiceIds: z.array(z.string().uuid()).max(30).optional(),
  instructions: z.string().trim().max(500).nullable().optional(),
});

const customerOrderSchema = z.object({
  serviceType: z.enum(['dine_in', 'takeaway', 'delivery']).optional(),
  lines: z.array(customerLineSchema).min(1).max(60),
  couponCode: z.string().trim().max(60).nullable().optional(),
  customerPhone: z.string().trim().max(20).nullable().optional(),
  customerName: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  payNow: z.boolean().optional(),
  paymentMethod: z.enum(['upi', 'card', 'online', 'cash', 'other']).optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  location: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).nullable().optional(),
});

const prepareCustomerOrder = (req: Request, _res: import('express').Response, next: import('express').NextFunction): void => {
  requireQr(req).then(() => {
    const rawInput = customerOrderSchema.parse(req.body);
    const points = rawInput.location
      ? { latitude: rawInput.location.latitude, longitude: rawInput.location.longitude }
      : { latitude: rawInput.latitude ?? null, longitude: rawInput.longitude ?? null };
    (req as Request & { customerOrder?: z.infer<typeof customerOrderSchema> }).customerOrder = rawInput;
    (req as Request & { customerGeoPoints?: typeof points }).customerGeoPoints = points;
    next();
  }).catch(next);
};

customerRouter.post('/orders', prepareCustomerOrder, idempotent('customer.order', async (innerReq) => {
  const qr = (innerReq.ctx.qr ?? null) as (QrSession & { token: string }) | null;
  if (!qr) throw errors.unauthorized('QR session required');
  const input = (innerReq as Request & { customerOrder?: z.infer<typeof customerOrderSchema> }).customerOrder
    ?? customerOrderSchema.parse(innerReq.body);
  const points = (innerReq as Request & { customerGeoPoints?: { latitude: number | null; longitude: number | null } }).customerGeoPoints
    ?? { latitude: input.latitude ?? input.location?.latitude ?? null, longitude: input.longitude ?? input.location?.longitude ?? null };

  // Geofence / anti-fake shield: enforced only when configured and enabled for QR.
  const geo = await getDb().query<{ enabled: boolean; require_for_qr: boolean }>(
    `SELECT enabled, require_for_qr FROM geofence_configs WHERE restaurant_id = $1 AND branch_id = $2`,
    [qr.restaurantId, qr.branchId],
  );
  const geoCfg = geo.rows[0];
  if (geoCfg?.enabled && geoCfg.require_for_qr) {
    if (points.latitude == null || points.longitude == null) {
      return {
        status: 403,
        body: {
          success: false,
          error: {
            code: 'LOCATION_REQUIRED',
            message: 'Please share your location to place this order. You must be at the restaurant.',
            details: { requiresLocation: true },
          },
        },
      };
    }
    const result = await verifyGuestLocation({ qr, latitude: points.latitude, longitude: points.longitude, req: innerReq });
    if (!result.verified) {
      return {
        status: 403,
        body: {
          success: false,
          error: {
            code: 'GEOFENCE_BLOCKED',
            message: result.message || 'We could not verify that you are at the restaurant.',
            details: {
              requiresFallback: result.requiresFallback, requiresLocation: true, reason: result.reason,
              riskScore: result.riskScore, verificationId: result.verificationId,
            },
          },
        },
      };
    }
  }

  const serviceType = input.serviceType ?? 'dine_in';
  const createInput: CreateOrderInput = {
    serviceType,
    tableId: serviceType === 'dine_in' ? qr.tableId : null,
    lines: input.lines.map((line) => ({ ...line, variantId: line.variantId ?? null, optionChoiceIds: line.optionChoiceIds ?? [], instructions: line.instructions ?? null })),
    couponCode: input.couponCode ?? null,
    customerPhone: input.customerPhone ?? null,
    customerName: input.customerName ?? null,
    paymentMethod: input.payNow ? (input.paymentMethod ?? 'upi') : undefined,
    payAtCounter: !input.payNow,
    notes: input.notes ?? null,
    idempotencyKey: innerReq.get('idempotency-key') ?? String(innerReq.body?.idempotencyKey ?? ''),
  };
  const order = await createOrder({
    restaurantId: qr.restaurantId,
    branchId: qr.branchId,
    tableId: createInput.tableId,
    customerPhone: createInput.customerPhone,
    customerName: createInput.customerName,
    guestId: qr.guestId,
    source: 'qr',
    serviceType: createInput.serviceType,
    lines: createInput.lines,
    couponCode: createInput.couponCode,
    paymentMethod: createInput.paymentMethod,
    payAtCounter: createInput.payAtCounter,
    notes: createInput.notes,
    idempotencyKey: createInput.idempotencyKey,
  });
  if (qr.guestId) realtime.publish(`qr:${qr.guestId}`, 'order.created', { orderId: order.id, orderNo: order.orderNo, status: order.status });
  const trackingToken = signOrderToken(order.id);
  return {
    status: 201,
    body: {
      success: true,
      data: {
        ...order,
        trackingToken,
        trackingUrl: `/o/${order.publicId}`,
      },
    },
  };
}));

/* --------------------------------- tracking -------------------------------- */
async function resolveTrackingOrder(req: Request) {
  const db = getDb();
  const token = String(req.params.publicId ?? '');
  let orderRow: { id: string; public_id: string; restaurant_id: string; branch_id: string } | undefined;

  const headerToken = req.get('x-order-token') || '';
  // 1. Try signed order tracking token (header or path).
  for (const candidate of [headerToken, token]) {
    if (!candidate || candidate.split('.').length !== 3) continue;
    try {
      const orderId = verifyOrderTrackingToken(candidate);
      const rows = await db.query<{ id: string; public_id: string; restaurant_id: string; branch_id: string }>(
        'SELECT id, public_id, restaurant_id, branch_id FROM orders WHERE id = $1', [orderId]);
      if (rows.rows[0]) { orderRow = rows.rows[0]; break; }
    } catch { /* not an order token */ }
  }
  // 2. Try public id (path or token).
  if (!orderRow) {
    const candidates = [token, headerToken].filter((c) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c));
    for (const candidate of candidates) {
      const rows = await db.query<{ id: string; public_id: string; restaurant_id: string; branch_id: string }>(
        'SELECT id, public_id, restaurant_id, branch_id FROM orders WHERE public_id = $1 OR id = $1 LIMIT 1', [candidate]);
      if (rows.rows[0]) { orderRow = rows.rows[0]; break; }
    }
  }
  if (!orderRow) throw errors.notFound('Order not found');

  // 3. If a QR token is supplied, make sure the session belongs to the same branch/tenant.
  const qrCandidate = req.get('x-qr-token') || (req.body?.qrToken as string | undefined) || '';
  if (qrCandidate) {
    try {
      const qr = verifyQrToken(qrCandidate);
      if (qr.restaurantId !== orderRow.restaurant_id || qr.branchId !== orderRow.branch_id) throw errors.forbidden('Order is not available in this session');
    } catch (error) {
      if (error instanceof Error && error.name === 'AppError' && (error as { code?: string }).code === 'FORBIDDEN') throw error;
      // ignore non-QR tokens (tracking links send the order token in x-qr-token)
    }
  }
  return orderRow;
}

customerRouter.get('/orders/:publicId/tracking', asyncHandler(async (req, res) => {
  const orderRow = await resolveTrackingOrder(req);
  const view = await getOrderView(orderRow.id);
  if (!view) throw errors.notFound('Order not found');
  const db = getDb();
  const [history, etaRows] = await Promise.all([
    db.query<{ to_status: string; created_at: Date | string; note: string | null }>(
      `SELECT to_status, created_at, note FROM order_status_history WHERE order_id = $1 ORDER BY created_at, id`, [orderRow.id]),
    db.query<{ note: string }>(
      `SELECT note FROM order_status_history WHERE order_id = $1 AND note LIKE 'eta:%' ORDER BY created_at DESC, id DESC LIMIT 1`,
      [orderRow.id]),
  ]);
  const etaFromNote = etaRows.rows[0]?.note ? Number(etaRows.rows[0].note.replace(/^eta:/, '').split('|')[0]?.trim()) : null;
  const estimateMinutes = Number.isFinite(etaFromNote) && etaFromNote ? etaFromNote : view.estimateMinutes;
  const historyByStatus = new Map<string, string>();
  for (const row of history.rows) {
    if (row.note?.startsWith('eta:') || row.note?.startsWith('priority:')) continue;
    if (!historyByStatus.has(row.to_status)) historyByStatus.set(row.to_status, new Date(row.created_at).toISOString());
  }
  const sequence: OrderStatus[] = ORDER_STATUSES.filter((s) => s !== 'cancelled');
  const currentIndex = sequence.indexOf(view.status === 'cancelled' ? 'new' : view.status);
  const timeline = sequence.map((status, index) => ({
    status,
    at: historyByStatus.get(status) ?? null,
    done: index <= currentIndex,
  }));
  if (view.status === 'cancelled') timeline.push({ status: 'cancelled', at: historyByStatus.get('cancelled') ?? null, done: true });
  ok(res, {
    id: view.id,
    publicId: view.publicId,
    orderNo: view.orderNo,
    status: view.status,
    paymentStatus: view.paymentStatus,
    estimateMinutes,
    eta: new Date(Date.now() + estimateMinutes * 60_000).toISOString(),
    timeline,
    lines: view.lines,
    totals: view.totals,
    tableCode: view.tableCode,
    createdAt: view.createdAt,
    acceptedAt: view.acceptedAt,
    readyAt: view.readyAt,
    completedAt: view.completedAt,
    source: view.source,
  });
}));

/* --------------------------------- requests -------------------------------- */
const requestTypes = ['water', 'cutlery', 'tissues', 'assistance', 'bill', 'general'] as const;

async function createServiceRequest(qr: QrSession, requestType: (typeof requestTypes)[number], note: string | null) {
  const db = getDb();
  const table = await db.query<{ code: string }>('SELECT code FROM tables WHERE id = $1', [qr.tableId]);
  const activeOrder = await db.query<{ id: string }>(
    `SELECT id FROM orders WHERE restaurant_id = $1 AND branch_id = $2 AND table_id = $3 AND guest_id = $4
       AND status NOT IN ('completed', 'cancelled') ORDER BY created_at DESC LIMIT 1`,
    [qr.restaurantId, qr.branchId, qr.tableId, qr.guestId],
  );
  const inserted = await db.query<Record<string, unknown>>(
    `INSERT INTO service_requests (restaurant_id, branch_id, table_id, order_id, request_type, note, guest_id, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *`,
    [qr.restaurantId, qr.branchId, qr.tableId, activeOrder.rows[0]?.id ?? null, requestType, note, qr.guestId],
  );
  const request = inserted.rows[0]!;
  const tableCode = table.rows[0]?.code ?? qr.tableCode;
  await notify({
    restaurantId: qr.restaurantId, branchId: qr.branchId, template: 'waiter.request',
    title: requestType === 'bill' ? `Bill requested — Table ${tableCode}` : `Table ${tableCode} needs ${requestType}`,
    body: note ? `Table ${tableCode}: ${note}` : `Guest at Table ${tableCode} requested ${requestType}.`,
    data: { requestId: request.id, requestType, tableId: qr.tableId, tableCode, orderId: activeOrder.rows[0]?.id ?? null },
    channels: ['in_app', 'browser'],
  });
  realtime.publish([`branch:${qr.branchId}`, `tenant:${qr.restaurantId}`, `table:${qr.tableId}`], 'waiter.request', {
    requestId: request.id, requestType, tableId: qr.tableId, tableCode, status: 'pending', note,
  });
  return request;
}

customerRouter.post('/requests', asyncHandler(async (req, res) => {
  const { qr } = await requireQr(req);
  const body = z.object({
    requestType: z.enum(requestTypes),
    note: z.string().trim().max(500).nullable().optional(),
    guestId: z.string().max(120).nullable().optional(),
  }).parse(req.body);
  const request = await createServiceRequest(qr, body.requestType, body.note ?? null);
  ok(res, {
    id: request.id, requestType: request.request_type, status: request.status, tableId: request.table_id, note: request.note, createdAt: request.created_at,
  }, 201);
}));

customerRouter.get('/requests/mine', asyncHandler(async (req, res) => {
  const { qr } = await requireQr(req);
  const rows = await getDb().query(
    `SELECT id, request_type, note, status, table_id, order_id, assigned_to, created_at, accepted_at, resolved_at
       FROM service_requests
      WHERE restaurant_id = $1 AND branch_id = $2 AND guest_id = $3
      ORDER BY created_at DESC LIMIT 50`,
    [qr.restaurantId, qr.branchId, qr.guestId],
  );
  ok(res, rows.rows);
}));

customerRouter.post('/bill/request', asyncHandler(async (req, res) => {
  const { qr } = await requireQr(req);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : null;
  const request = await createServiceRequest(qr, 'bill', note || 'Guest requested the bill');
  ok(res, { id: request.id, requestType: 'bill', status: request.status, tableId: request.table_id, createdAt: request.created_at }, 201);
}));

/* --------------------------------- location -------------------------------- */
customerRouter.post('/location/verify', asyncHandler(async (req, res) => {
  const token = extractQrToken(req);
  const qr = verifyQrToken(token);
  await assertQrSession(qr);
  const body = z.object({
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
  }).parse(req.body ?? {});
  const result = await verifyGuestLocation({ qr, latitude: body.latitude ?? null, longitude: body.longitude ?? null, req });
  // Privacy-safe response: no raw geofence coordinates or other guest data.
  ok(res, {
    verified: result.verified,
    withinRadius: result.withinRadius,
    requiresFallback: result.requiresFallback,
    reason: result.reason,
    message: result.message,
    distanceMeters: result.distanceMeters,
    radiusMeters: result.radiusMeters,
    verificationId: result.verificationId,
  });
}));

/* ---------------------------------- offers --------------------------------- */
customerRouter.get('/offers', asyncHandler(async (req, res) => {
  const { qr } = await requireQr(req);
  const db = getDb();
  const [coupons, combos, pastOrders] = await Promise.all([
    db.query<Record<string, unknown>>(
      `SELECT id, code, type, value, min_order, max_discount, valid_to, used_count, usage_limit
         FROM coupons WHERE restaurant_id = $1 AND (branch_id IS NULL OR branch_id = $2)
          AND active = true AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())
          AND (usage_limit IS NULL OR used_count < usage_limit) ORDER BY valid_to NULLS LAST`,
      [qr.restaurantId, qr.branchId]),
    db.query<Record<string, unknown>>(
      `SELECT id, name, description, items, combo_price FROM combos
        WHERE restaurant_id = $1 AND branch_id = $2 AND active = true
          AND (valid_from IS NULL OR valid_from <= now()) AND (valid_to IS NULL OR valid_to > now())`,
      [qr.restaurantId, qr.branchId]),
    db.query<{ count: string; total: string }>(
      `SELECT COUNT(*)::text AS count, COALESCE(SUM(total), 0)::text AS total FROM orders
        WHERE restaurant_id = $1 AND branch_id = $2 AND guest_id = $3 AND status <> 'cancelled'`,
      [qr.restaurantId, qr.branchId, qr.guestId]),
  ]);
  const orderCount = Number(pastOrders.rows[0]?.count ?? 0);
  ok(res, {
    coupons: coupons.rows.map((c) => ({
      id: c.id, code: c.code, title: c.type === 'percent' ? `${c.value}% off` : `Flat ${Math.round(Number(c.value) / 100)} off`,
      type: c.type, value: Number(c.value), minOrder: Number(c.min_order), maxDiscount: c.max_discount == null ? null : Number(c.max_discount),
      validTo: c.valid_to,
    })),
    combos: combos.rows.map((c) => ({
      id: c.id, name: c.name, description: c.description, items: Array.isArray(c.items) ? c.items : [], comboPrice: Number(c.combo_price),
    })),
    loyalty: {
      guestOrders: orderCount, guestSpend: Number(pastOrders.rows[0]?.total ?? 0),
      pointsEarned: Math.floor(Number(pastOrders.rows[0]?.total ?? 0) / 10000),
      note: 'Link your phone number at checkout to earn and redeem loyalty points.',
    },
  });
}));

/* ---------------------------------- reorder -------------------------------- */
customerRouter.post('/reorder', asyncHandler(async (req, res) => {
  const { qr } = await requireQr(req);
  const body = z.object({ orderId: z.string().uuid() }).parse(req.body ?? {});
  const db = getDb();
  const order = await db.query<{ id: string }>(
    `SELECT id FROM orders WHERE (id = $1 OR public_id = $1) AND restaurant_id = $2 AND branch_id = $3`,
    [body.orderId, qr.restaurantId, qr.branchId],
  );
  if (!order.rows[0]) throw errors.notFound('Order not found');
  const rows = await db.query<{
    order_item_id: string;
    menu_item_id: string; variant_id: string | null; quantity: number; instructions: string | null;
    name: string; base_price: number; variant_delta: number | null; variant_name: string | null;
    category_id: string; available: boolean; dietary: unknown;
  }>(
    `SELECT oi.id AS order_item_id, oi.menu_item_id, oi.variant_id, oi.quantity, oi.instructions, mi.name, mi.base_price, mi.category_id,
            mi.available, mi.dietary, mv.price_delta AS variant_delta, mv.name AS variant_name
       FROM order_items oi
       JOIN menu_items mi ON mi.id = oi.menu_item_id AND mi.branch_id = $2
       LEFT JOIN menu_variants mv ON mv.id = oi.variant_id
      WHERE oi.order_id = $1 AND oi.status <> 'cancelled'`,
    [order.rows[0].id, qr.branchId],
  );
  const options = await db.query<{ order_item_id: string; choice_id: string | null }>(
    `SELECT oio.order_item_id, oio.choice_id FROM order_item_options oio
       JOIN order_items oi ON oi.id = oio.order_item_id WHERE oi.order_id = $1`,
    [order.rows[0].id],
  );
  const lines = rows.rows.map((row) => {
    const unitPrice = Number(row.base_price) + Number(row.variant_delta ?? 0);
    return {
      menuItemId: row.menu_item_id,
      name: row.name,
      categoryId: row.category_id,
      variantId: row.variant_id,
      variantName: row.variant_name,
      quantity: Number(row.quantity),
      instructions: row.instructions,
      unitPrice,
      lineTotal: unitPrice * Number(row.quantity),
      available: Boolean(row.available),
      optionChoiceIds: options.rows.filter((o) => o.order_item_id === row.order_item_id && o.choice_id).map((o) => String(o.choice_id)),
      dietary: jsonArray(row.dietary),
    };
  });
  ok(res, { orderId: order.rows[0].id, lines, unavailable: lines.filter((l) => !l.available).map((l) => l.name) });
}));

void parseId;
