import { Router, type Request } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { assertBranchAllowed, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, parseId } from '../../core/http.js';
import { getDb } from '../../db/index.js';

export const aiRouter = Router();
aiRouter.use(authenticate);

const canUse = requirePerm(PERMISSIONS.AI_CONFIGURE, PERMISSIONS.REPORT_VIEW, PERMISSIONS.ORDER_VIEW, PERMISSIONS.RESTAURANT_MANAGE);

interface AiConfig {
  enabled: boolean;
  provider: string;
  model: string | null;
  apiUrl: string | null;
  apiKey?: string;
  features: { assistant: boolean; forecasting: boolean; menuIntelligence: boolean; upselling: boolean };
}
const AI_DEFAULTS: AiConfig = {
  enabled: true, provider: 'builtin', model: null, apiUrl: null,
  features: { assistant: true, forecasting: true, menuIntelligence: true, upselling: true },
};

function resolveBranch(req: Request): string | null {
  const bodyBranch = typeof (req.body as { branchId?: unknown } | undefined)?.branchId === 'string' ? String((req.body as { branchId: string }).branchId) : '';
  const queryBranch = typeof req.query.branchId === 'string' ? req.query.branchId : '';
  const raw = bodyBranch || queryBranch;
  if (raw === 'all') return null;
  if (raw) {
    const id = parseId(raw, 'branchId');
    assertBranchAllowed(req, id);
    return id;
  }
  return req.ctx.activeBranchId ?? null;
}

const inr = (minor: number) => `₹${Math.round(Number(minor ?? 0) / 100).toLocaleString('en-IN')}`;
const pct = (value: number) => `${Math.round(value * 10) / 10}%`;
const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

/* -------------------------------- AI config -------------------------------- */
function maskConfig(config: Partial<AiConfig> | null | undefined) {
  const merged: AiConfig = { ...AI_DEFAULTS, ...(config ?? {}), features: { ...AI_DEFAULTS.features, ...(config?.features ?? {}) } };
  const { apiKey, ...rest } = merged;
  return { ...rest, hasApiKey: Boolean(apiKey) };
}

aiRouter.get('/config', canUse, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query<{ config: Partial<AiConfig>; enabled: boolean }>(
    `SELECT config, enabled FROM integration_configs WHERE restaurant_id = $1 AND provider = 'ai'`, [restaurantId]);
  const row = rows.rows[0];
  const config = maskConfig(row ? { ...row.config, enabled: row.enabled } : null);
  ok(res, {
    ...config,
    availableCapabilities: ['assistant', 'sales_forecast', 'demand_forecast', 'menu_intelligence', 'insights', 'upsell_analytics'],
    note: 'RestroOS uses a built-in analytics engine grounded in your restaurant data. External LLM providers are optional.',
  });
}));

aiRouter.put('/config', requirePerm(PERMISSIONS.AI_CONFIGURE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    enabled: z.boolean().optional(),
    provider: z.enum(['builtin', 'openai', 'anthropic', 'custom']).optional(),
    model: z.string().trim().max(120).nullable().optional(),
    apiUrl: z.string().url().max(300).nullable().optional().or(z.literal('').transform(() => null)),
    apiKey: z.string().trim().max(300).nullable().optional(),
    features: z.object({
      assistant: z.boolean().optional(), forecasting: z.boolean().optional(),
      menuIntelligence: z.boolean().optional(), upselling: z.boolean().optional(),
    }).optional(),
  }).parse(req.body ?? {});
  const db = getDb();
  const existing = await db.query<{ config: Partial<AiConfig>; enabled: boolean }>(
    `SELECT config, enabled FROM integration_configs WHERE restaurant_id = $1 AND provider = 'ai'`, [restaurantId]);
  const current: AiConfig = { ...AI_DEFAULTS, ...(existing.rows[0]?.config ?? {}), enabled: existing.rows[0]?.enabled ?? AI_DEFAULTS.enabled };
  const next: AiConfig = {
    enabled: input.enabled ?? current.enabled,
    provider: input.provider ?? current.provider,
    model: input.model === undefined ? current.model : input.model,
    apiUrl: input.apiUrl === undefined ? current.apiUrl : input.apiUrl,
    apiKey: input.apiKey ? input.apiKey : current.apiKey,
    features: { ...current.features, ...(input.features ?? {}) },
  };
  await db.query(
    `INSERT INTO integration_configs (restaurant_id, provider, config, enabled, updated_at)
     VALUES ($1, 'ai', $2, $3, now())
     ON CONFLICT (restaurant_id, provider) DO UPDATE SET config = $2, enabled = $3, updated_at = now()`,
    [restaurantId, JSON.stringify(next), next.enabled]);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'ai.config.updated', entity: 'integration_config', entityId: 'ai', after: { enabled: next.enabled, provider: next.provider, features: next.features }, req });
  ok(res, maskConfig(next));
}));

/* --------------------------------- snapshot -------------------------------- */
interface Snapshot {
  branchId: string | null;
  branchName: string;
  restaurantName: string;
  todaySales: number; todayOrders: number; todayAov: number;
  yesterdaySales: number; yesterdayOrders: number;
  weekSales: number; weekOrders: number; prevWeekSales: number;
  monthSales: number; monthOrders: number; monthTax: number; monthDiscount: number; monthSubtotal: number;
  activeOrders: number; preparingOrders: number; readyOrders: number;
  lowStock: { name: string; quantity: number; minQuantity: number; unit: string }[];
  topItems: { name: string; quantity: number; revenue: number }[];
  customers: { total: number; repeat: number; new30: number; vip: number };
  pendingRequests: number;
  avgRating: number; ratingCount: number;
  peakHour: { hour: number; orders: number } | null;
  paymentMix: { method: string; amount: number; count: number }[];
  reservationsToday: number;
  upsell: { displayed: number; accepted: number; revenue: number };
}

async function gatherSnapshot(restaurantId: string, branchId: string | null): Promise<Snapshot> {
  const db = getDb();
  const B = `o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2)`;
  const params = [restaurantId, branchId];
  const [
    today, yesterday, week, prevWeek, month, active, lowStock, topItems, customers, repeatCustomers, newCustomers,
    requests, rating, peak, payments, reservations, upsell, names,
  ] = await Promise.all([
    db.query(`SELECT COALESCE(SUM(o.total), 0)::int AS sales, COUNT(*)::int AS orders FROM orders o
               WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= date_trunc('day', now())`, params),
    db.query(`SELECT COALESCE(SUM(o.total), 0)::int AS sales, COUNT(*)::int AS orders FROM orders o
               WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= date_trunc('day', now()) - interval '1 day'
                 AND o.created_at < date_trunc('day', now())`, params),
    db.query(`SELECT COALESCE(SUM(o.total), 0)::int AS sales, COUNT(*)::int AS orders FROM orders o
               WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= now() - interval '7 days'`, params),
    db.query(`SELECT COALESCE(SUM(o.total), 0)::int AS sales FROM orders o
               WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= now() - interval '14 days' AND o.created_at < now() - interval '7 days'`, params),
    db.query(`SELECT COALESCE(SUM(o.total), 0)::int AS sales, COUNT(*)::int AS orders, COALESCE(SUM(o.tax), 0)::int AS tax,
                     COALESCE(SUM(o.discount), 0)::int AS discount, COALESCE(SUM(o.subtotal), 0)::int AS subtotal
                FROM orders o WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= now() - interval '30 days'`, params),
    db.query(`SELECT COUNT(*) FILTER (WHERE o.status IN ('new','accepted','preparing'))::int AS preparing,
                     COUNT(*) FILTER (WHERE o.status = 'ready')::int AS ready,
                     COUNT(*)::int AS active_orders
                FROM orders o WHERE ${B} AND o.status NOT IN ('completed','cancelled')`, params),
    db.query(`SELECT i.name, COALESCE(s.quantity, 0)::text AS quantity, COALESCE(s.min_quantity, 0)::text AS min_quantity, i.unit
                FROM ingredients i LEFT JOIN inventory s ON s.ingredient_id = i.id AND s.branch_id = $2
               WHERE i.restaurant_id = $1 AND i.active = true AND COALESCE(s.quantity, 0) <= COALESCE(s.min_quantity, 0)
               ORDER BY (COALESCE(s.quantity, 0) - COALESCE(s.min_quantity, 0)) ASC LIMIT 10`, params),
    db.query(`SELECT oi.name_snapshot AS name, SUM(oi.quantity)::int AS quantity, COALESCE(SUM(oi.line_total), 0)::int AS revenue
                FROM order_items oi JOIN orders o ON o.id = oi.order_id
               WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= now() - interval '30 days'
               GROUP BY oi.name_snapshot ORDER BY quantity DESC LIMIT 8`, params),
    db.query(`SELECT COUNT(*)::int AS total FROM customers WHERE restaurant_id = $1`, [restaurantId]),
    db.query(`SELECT COUNT(*)::int AS repeat FROM (SELECT customer_id FROM orders WHERE restaurant_id = $1 AND customer_id IS NOT NULL AND status <> 'cancelled'
               GROUP BY customer_id HAVING COUNT(*) >= 2) x`, [restaurantId]),
    db.query(`SELECT COUNT(*)::int AS total FROM customers WHERE restaurant_id = $1 AND created_at >= now() - interval '30 days'`, [restaurantId]),
    db.query(`SELECT COUNT(*)::int AS pending FROM service_requests WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND status = 'pending'`, params),
    db.query(`SELECT COALESCE(AVG(rating), 0)::numeric::float8 AS avg, COUNT(*)::int AS count FROM feedback
               WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND created_at >= now() - interval '30 days'`, params),
    db.query(`SELECT EXTRACT(HOUR FROM o.created_at)::int AS hour, COUNT(*)::int AS orders FROM orders o
               WHERE ${B} AND o.status <> 'cancelled' AND o.created_at >= now() - interval '30 days'
               GROUP BY hour ORDER BY orders DESC LIMIT 1`, params),
    db.query(`SELECT p.method, COALESCE(SUM(p.amount), 0)::int AS amount, COUNT(*)::int AS count FROM payments p
               WHERE p.restaurant_id = $1 AND ($2::uuid IS NULL OR p.branch_id = $2) AND p.status IN ('paid','authorized')
                 AND p.created_at >= now() - interval '30 days' GROUP BY p.method ORDER BY amount DESC`, params),
    db.query(`SELECT COUNT(*)::int AS count FROM reservations WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2)
               AND status IN ('confirmed','seated') AND reserved_at >= date_trunc('day', now()) AND reserved_at < date_trunc('day', now()) + interval '1 day'`, params),
    db.query(`SELECT COUNT(*) FILTER (WHERE event_type = 'displayed')::int AS displayed,
                     COUNT(*) FILTER (WHERE event_type IN ('accepted','combo_accepted'))::int AS accepted,
                     COALESCE(SUM(additional_revenue), 0)::int AS revenue
                FROM recommendation_events WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2)
                 AND created_at >= now() - interval '30 days'`, params),
    db.query<{ restaurant_name: string; branch_name: string | null }>(
      `SELECT r.name AS restaurant_name, b.name AS branch_name FROM restaurants r
         LEFT JOIN branches b ON b.id = $2 WHERE r.id = $1`, [restaurantId, branchId]),
  ]);
  const t = today.rows[0] as any;
  const y = yesterday.rows[0] as any;
  const w = week.rows[0] as any;
  const m = month.rows[0] as any;
  const a = active.rows[0] as any;
  const c = customers.rows[0] as any;
  const rt = rating.rows[0] as any;
  const pk = peak.rows[0] as any;
  const up = upsell.rows[0] as any;
  const todayOrders = Number(t?.orders ?? 0);
  return {
    branchId,
    branchName: names.rows[0]?.branch_name ? String(names.rows[0].branch_name) : 'All branches',
    restaurantName: String(names.rows[0]?.restaurant_name ?? 'your restaurant'),
    todaySales: Number(t?.sales ?? 0), todayOrders, todayAov: todayOrders ? Math.round(Number(t?.sales ?? 0) / todayOrders) : 0,
    yesterdaySales: Number(y?.sales ?? 0), yesterdayOrders: Number(y?.orders ?? 0),
    weekSales: Number(w?.sales ?? 0), weekOrders: Number(w?.orders ?? 0), prevWeekSales: Number(prevWeek.rows[0]?.sales ?? 0),
    monthSales: Number(m?.sales ?? 0), monthOrders: Number(m?.orders ?? 0), monthTax: Number(m?.tax ?? 0),
    monthDiscount: Number(m?.discount ?? 0), monthSubtotal: Number(m?.subtotal ?? 0),
    activeOrders: Number(a?.active_orders ?? 0), preparingOrders: Number(a?.preparing ?? 0), readyOrders: Number(a?.ready ?? 0),
    lowStock: lowStock.rows.map((r: any) => ({ name: r.name, quantity: Number(r.quantity), minQuantity: Number(r.min_quantity), unit: r.unit })),
    topItems: topItems.rows.map((r: any) => ({ name: r.name, quantity: Number(r.quantity), revenue: Number(r.revenue) })),
    customers: {
      total: Number(c?.total ?? 0),
      repeat: Number(repeatCustomers.rows[0]?.repeat ?? 0),
      new30: Number(newCustomers.rows[0]?.total ?? 0),
      vip: Number(customers.rows[0]?.vip ?? 0),
    },
    pendingRequests: Number(requests.rows[0]?.pending ?? 0),
    avgRating: Math.round(Number(rt?.avg ?? 0) * 10) / 10, ratingCount: Number(rt?.count ?? 0),
    peakHour: pk ? { hour: Number(pk.hour), orders: Number(pk.orders) } : null,
    paymentMix: payments.rows.map((r: any) => ({ method: r.method, amount: Number(r.amount), count: Number(r.count) })),
    reservationsToday: Number(reservations.rows[0]?.count ?? 0),
    upsell: { displayed: Number(up?.displayed ?? 0), accepted: Number(up?.accepted ?? 0), revenue: Number(up?.revenue ?? 0) },
  };
}

function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const display = h % 12 === 0 ? 12 : h % 12;
  return `${display} ${suffix}`;
}

/* --------------------------------- assistant ------------------------------- */
aiRouter.post('/assistant', canUse, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    question: z.string().trim().min(2).max(600),
    branchId: z.string().uuid().nullable().optional(),
  }).parse(req.body ?? {});
  const branchId = resolveBranch(req);
  const snap = await gatherSnapshot(restaurantId, branchId);
  const q = input.question.toLowerCase();
  const has = (...terms: string[]) => terms.some((term) => q.includes(term));
  const scope = `${snap.restaurantName} · ${snap.branchName}`;
  const baseCaveats = [
    `Scope: ${scope}. Figures are computed live from your orders, inventory and CRM data.`,
    'Money figures are in Indian Rupees (INR). Forecasts are statistical estimates, not guarantees.',
  ];
  let intent = 'overview';
  let answer = '';
  const sources: string[] = ['orders', 'restaurants', 'branches'];
  const suggestedActions: string[] = [];

  if (has('sales', 'revenue', 'earn', 'profit', 'today', 'yesterday', 'week', 'month', 'business')) {
    intent = 'sales';
    const wow = snap.prevWeekSales > 0 ? ((snap.weekSales - snap.prevWeekSales) / snap.prevWeekSales) * 100 : null;
    const dod = snap.yesterdaySales > 0 ? ((snap.todaySales - snap.yesterdaySales) / snap.yesterdaySales) * 100 : null;
    answer = [
      `Here is the sales picture for ${snap.branchName}:`,
      `• Today: ${inr(snap.todaySales)} from ${snap.todayOrders} orders (average bill ${inr(snap.todayAov)}).`,
      `• Yesterday: ${inr(snap.yesterdaySales)} from ${snap.yesterdayOrders} orders${dod === null ? '' : ` — today is ${dod >= 0 ? 'up' : 'down'} ${pct(Math.abs(dod))}`}.`,
      `• Last 7 days: ${inr(snap.weekSales)} from ${snap.weekOrders} orders${wow === null ? '' : ` (${wow >= 0 ? '+' : ''}${pct(wow)} vs the previous week)`}.`,
      `• Last 30 days: ${inr(snap.monthSales)} from ${snap.monthOrders} orders, including ${inr(snap.monthTax)} tax and ${inr(snap.monthDiscount)} discounts (${snap.monthSubtotal ? pct((snap.monthDiscount / snap.monthSubtotal) * 100) : '0%'} of gross sales).`,
    ].join('\n');
    sources.push('order_items', 'payments');
    suggestedActions.push('Open Reports → Sales to see the daily trend and export it.');
    if (snap.monthSubtotal > 0 && snap.monthDiscount / snap.monthSubtotal > 0.15) {
      suggestedActions.push('Discounts exceed 15% of gross sales — review active coupons and manual discounts.');
    }
  } else if (has('top', 'best', 'popular', 'selling', 'bestseller', 'menu')) {
    intent = 'top_items';
    answer = snap.topItems.length
      ? `Your best-selling items in ${snap.branchName} over the last 30 days:\n${snap.topItems.slice(0, 5).map((item, i) => `${i + 1}. ${item.name} — ${item.quantity} sold (${inr(item.revenue)})`).join('\n')}`
      : 'No items have been sold in the last 30 days yet, so there is no bestseller list to show.';
    sources.push('order_items', 'menu_items');
    suggestedActions.push('Check Admin → Menu Intelligence for margin vs popularity classifications.');
  } else if (has('stock', 'inventory', 'low', 'ingredient', 'reorder', 'shortage')) {
    intent = 'inventory';
    if (snap.lowStock.length) {
      answer = `${snap.lowStock.length} ingredients are at or below their minimum stock level in ${snap.branchName}:\n${snap.lowStock.map((i) => `• ${i.name}: ${i.quantity} ${i.unit} left (minimum ${i.minQuantity} ${i.unit})`).join('\n')}\nOpen Inventory → Forecast for suggested reorder quantities.`;
      suggestedActions.push('Open Inventory → Forecast and raise a purchase order for critical items.');
    } else {
      answer = `Good news — no ingredients are at or below their minimum stock level in ${snap.branchName} right now.`;
    }
    sources.push('ingredients', 'inventory', 'recipes', 'stock_movements');
  } else if (has('forecast', 'predict', 'expect', 'tomorrow', 'next week', 'demand')) {
    intent = 'forecast';
    const dailyRows = await getDb().query<{ day: string; sales: number }>(
      `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COALESCE(SUM(total), 0)::int AS sales
         FROM orders WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND status <> 'cancelled'
          AND created_at >= now() - interval '28 days' GROUP BY day`, [restaurantId, branchId]);
    const salesByDay = new Map(dailyRows.rows.map((r: any) => [r.day, Number(r.sales)]));
    const last7 = [...Array(7)].map((_, i) => {
      const d = new Date(); d.setDate(d.getDate() - i);
      return salesByDay.get(dateKey(d)) ?? 0;
    });
    const predicted = Math.round(last7.reduce((a, b) => a + b, 0) / 7);
    answer = `Based on your last 7 days (average ${inr(predicted)} per day), the simple baseline forecast for tomorrow in ${snap.branchName} is about ${inr(predicted)} in sales. Open AI → Forecasts for a seasonality-adjusted 7-day forecast with confidence ranges.`;
    sources.push('orders (28-day history)');
    suggestedActions.push('Open AI → Forecasts for the 7-day sales and demand forecast.');
  } else if (has('customer', 'loyal', 'vip', 'retention', 'repeat')) {
    intent = 'customers';
    const repeatRate = snap.customers.total ? (snap.customers.repeat / snap.customers.total) * 100 : 0;
    answer = `CRM snapshot for ${snap.restaurantName}:\n• ${snap.customers.total} customers on record; ${snap.customers.repeat} have ordered 2+ times (${pct(repeatRate)} repeat rate).\n• ${snap.customers.new30} new customers joined in the last 30 days.\n• ${snap.reservationsToday} reservations are expected today.`;
    sources.push('customers', 'orders', 'reservations');
    suggestedActions.push('Open CRM → Segments to target "At risk / inactive" guests with a campaign.');
  } else if (has('pending', 'active order', 'kitchen', 'table', 'service', 'request')) {
    intent = 'operations';
    answer = `Live operations in ${snap.branchName}: ${snap.activeOrders} active orders (${snap.preparingOrders} new/preparing, ${snap.readyOrders} ready to serve), ${snap.pendingRequests} pending guest service requests, and ${snap.reservationsToday} reservations expected today.`;
    sources.push('orders', 'service_requests', 'reservations', 'tables');
    suggestedActions.push('Open the Kitchen Display to review orders in progress.');
  } else if (has('payment', 'upi', 'cash', 'card', 'collection')) {
    intent = 'payments';
    answer = snap.paymentMix.length
      ? `Payment mix over the last 30 days in ${snap.branchName}:\n${snap.paymentMix.map((p) => `• ${p.method.toUpperCase()}: ${inr(p.amount)} across ${p.count} payments`).join('\n')}`
      : 'No payments were collected in the last 30 days.';
    sources.push('payments');
  } else if (has('waste', 'wastage', 'spoilage')) {
    intent = 'wastage';
    const rows = await getDb().query<{ total: string; count: number }>(
      `SELECT COALESCE(SUM(w.quantity * i.cost_per_unit), 0)::text AS total, COUNT(*)::int AS count
         FROM wastage w JOIN ingredients i ON i.id = w.ingredient_id
        WHERE w.restaurant_id = $1 AND ($2::uuid IS NULL OR w.branch_id = $2) AND w.created_at >= now() - interval '30 days'`, [restaurantId, branchId]);
    answer = `Wastage in ${snap.branchName} over the last 30 days: ${rows.rows[0]?.count ?? 0} entries totalling about ${inr(Number(rows.rows[0]?.total ?? 0))} at ingredient cost.`;
    sources.push('wastage', 'ingredients');
    suggestedActions.push('Review Inventory → Wastage entries and add wastage reasons to spot patterns.');
  } else if (has('rating', 'feedback', 'review', 'satisfaction')) {
    intent = 'feedback';
    answer = snap.ratingCount
      ? `Guest feedback in ${snap.branchName} (last 30 days): average rating ${snap.avgRating}/5 from ${snap.ratingCount} responses. Low ratings (1–3★) trigger an immediate alert to staff.`
      : 'No guest feedback has been recorded in the last 30 days.';
    sources.push('feedback');
  } else {
    intent = 'overview';
    const wow = snap.prevWeekSales > 0 ? ((snap.weekSales - snap.prevWeekSales) / snap.prevWeekSales) * 100 : null;
    answer = [
      `Here is today's snapshot for ${snap.restaurantName} (${snap.branchName}):`,
      `• Sales today: ${inr(snap.todaySales)} from ${snap.todayOrders} orders.`,
      `• Last 7 days: ${inr(snap.weekSales)}${wow === null ? '' : ` (${wow >= 0 ? '+' : ''}${pct(wow)} week over week)`}.`,
      `• Active orders: ${snap.activeOrders}; pending service requests: ${snap.pendingRequests}.`,
      `• Low-stock ingredients: ${snap.lowStock.length}.`,
      snap.peakHour ? `• Busiest hour (30 days): ${hourLabel(snap.peakHour.hour)} with ${snap.peakHour.orders} orders.` : '',
      `You can ask me about sales, top items, low stock, forecasts, customers, payments, wastage, ratings or operations.`,
    ].filter(Boolean).join('\n');
    suggestedActions.push('Try asking: "How were sales this week?", "What is low in stock?", or "Forecast tomorrow\'s sales".');
  }

  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'ai.assistant.query', entity: 'ai', after: { intent, questionLength: input.question.length }, req });
  ok(res, {
    answer, intent, sources: [...new Set(sources)], caveats: baseCaveats, suggestedActions,
    generatedAt: new Date().toISOString(), handledBy: 'restroos-rules-engine',
  });
}));

/* ----------------------------- sales forecasting --------------------------- */
aiRouter.get('/forecast/sales', canUse, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const days = Math.min(30, Math.max(1, Number(req.query.days ?? 7) || 7));
  const historyDays = Math.min(90, Math.max(14, Number(req.query.historyDays ?? 28) || 28));
  const rows = await getDb().query<{ day: string; sales: number; orders: number }>(
    `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
            COALESCE(SUM(total), 0)::int AS sales, COUNT(*)::int AS orders
       FROM orders WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND status <> 'cancelled'
        AND created_at >= date_trunc('day', now()) - ($3::int || ' days')::interval
      GROUP BY day ORDER BY day`, [restaurantId, branchId, historyDays - 1]);
  const byDay = new Map(rows.rows.map((r: any) => [String(r.day), { sales: Number(r.sales), orders: Number(r.orders) }]));
  const history: { date: string; weekday: number; sales: number; orders: number }[] = [];
  const today = new Date();
  for (let i = historyDays - 1; i >= 0; i -= 1) {
    const d = new Date(today); d.setDate(today.getDate() - i);
    const key = dateKey(d);
    const entry = byDay.get(key) ?? { sales: 0, orders: 0 };
    history.push({ date: key, weekday: d.getDay(), sales: entry.sales, orders: entry.orders });
  }
  // Linear trend over the history window (least squares on sales).
  const n = history.length;
  const meanX = (n - 1) / 2;
  const meanY = history.reduce((sum, h) => sum + h.sales, 0) / n;
  let num = 0;
  let den = 0;
  history.forEach((h, i) => { num += (i - meanX) * (h.sales - meanY); den += (i - meanX) ** 2; });
  const slope = den ? num / den : 0;
  const residuals = history.map((h, i) => h.sales - (meanY + slope * (i - meanX)));
  const stdDev = Math.sqrt(residuals.reduce((sum, r) => sum + r * r, 0) / n);
  const weekdayValues = (weekday: number) => history.filter((h) => h.weekday === weekday).map((h) => h.sales);
  const recent = history.slice(-7);
  const totalSales = history.reduce((sum, h) => sum + h.sales, 0);
  const totalOrders = history.reduce((sum, h) => sum + h.orders, 0);
  const avgOrderValue = totalOrders > 0 ? totalSales / totalOrders : 0;
  const forecast: { date: string; weekday: string; predictedSales: number; predictedOrders: number; lower: number; upper: number; confidence: number }[] = [];
  const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (let i = 1; i <= days; i += 1) {
    const d = new Date(today); d.setDate(today.getDate() + i);
    const sameWeekday = weekdayValues(d.getDay());
    const weekdayAvg = sameWeekday.length ? sameWeekday.reduce((a, b) => a + b, 0) / sameWeekday.length : meanY;
    const recentAvg = recent.reduce((sum, h) => sum + h.sales, 0) / Math.max(1, recent.length);
    const trendValue = meanY + slope * (n - 1 + i - meanX);
    const predictedSales = Math.max(0, Math.round(0.45 * weekdayAvg + 0.35 * recentAvg + 0.2 * trendValue));
    const predictedOrders = avgOrderValue > 0 ? Math.max(0, Math.round(predictedSales / avgOrderValue)) : 0;
    const spread = Math.round(1.28 * stdDev);
    const dataPoints = sameWeekday.length + recent.length;
    forecast.push({
      date: dateKey(d), weekday: weekdayNames[d.getDay()]!,
      predictedSales, predictedOrders,
      lower: Math.max(0, predictedSales - spread), upper: predictedSales + spread,
      confidence: Math.min(0.9, Math.max(0.35, Math.round((0.45 + Math.min(0.35, dataPoints * 0.03)) * 100) / 100)),
    });
  }
  ok(res, {
    generatedAt: new Date().toISOString(), method: 'weekday-seasonal blend with linear trend', currency: 'INR',
    days, historyDays, branchId,
    history, forecast,
    summary: {
      totalPredictedSales: forecast.reduce((sum, f) => sum + f.predictedSales, 0),
      avgDailyPredictedSales: forecast.length ? Math.round(forecast.reduce((sum, f) => sum + f.predictedSales, 0) / forecast.length) : 0,
      trendPerDay: Math.round(slope),
      trendDirection: slope > 0.02 * Math.max(1, meanY) ? 'up' : slope < -0.02 * Math.max(1, meanY) ? 'down' : 'flat',
      historyAvgDailySales: Math.round(meanY),
      variabilityStdDev: Math.round(stdDev),
    },
    caveats: ['Forecasts use your last 28 days of sales. Promotions, holidays and weather are not modelled.'],
  });
}));

/* ---------------------------- demand forecasting --------------------------- */
aiRouter.get('/forecast/demand', canUse, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const days = Math.min(14, Math.max(1, Number(req.query.days ?? 1) || 1));
  const db = getDb();
  const targetDates: { date: string; weekday: number }[] = [];
  for (let i = 1; i <= days; i += 1) {
    const d = new Date(); d.setDate(d.getDate() + i);
    targetDates.push({ date: dateKey(d), weekday: d.getDay() });
  }
  const [salesRows, itemsRows, recipesRows, stockRows] = await Promise.all([
    db.query<{ menu_item_id: string; day: string; weekday: number; qty: number }>(
      `SELECT oi.menu_item_id, to_char(date_trunc('day', o.created_at), 'YYYY-MM-DD') AS day,
              EXTRACT(DOW FROM o.created_at)::int AS weekday, SUM(oi.quantity)::int AS qty
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2) AND o.status <> 'cancelled'
          AND o.created_at >= now() - interval '28 days'
        GROUP BY oi.menu_item_id, day, weekday`, [restaurantId, branchId]),
    db.query<{ id: string; name: string; base_price: number; category_name: string }>(
      `SELECT mi.id, mi.name, mi.base_price, c.name AS category_name FROM menu_items mi JOIN categories c ON c.id = mi.category_id
        WHERE mi.restaurant_id = $1 AND ($2::uuid IS NULL OR mi.branch_id = $2) AND mi.available = true ORDER BY mi.name`, [restaurantId, branchId]),
    db.query<{ menu_item_id: string; ingredient_id: string; quantity: string; waste_percent: string }>(
      `SELECT menu_item_id, ingredient_id, quantity::text, waste_percent::text FROM recipes WHERE restaurant_id = $1`, [restaurantId]),
    db.query<{ ingredient_id: string; name: string; unit: string; quantity: string; min_quantity: string; cost_per_unit: number }>(
      `SELECT i.id AS ingredient_id, i.name, i.unit, COALESCE(s.quantity, 0)::text AS quantity,
              COALESCE(s.min_quantity, 0)::text AS min_quantity, i.cost_per_unit
         FROM ingredients i LEFT JOIN inventory s ON s.ingredient_id = i.id AND s.branch_id = $2
        WHERE i.restaurant_id = $1 AND i.active = true`, [restaurantId, branchId]),
  ]);
  const qtyByItem = new Map<string, { total: number; byWeekday: Map<number, number>; byWeekdayDays: Map<number, Set<string>> }>();
  for (const row of salesRows.rows) {
    const entry = qtyByItem.get(row.menu_item_id) ?? { total: 0, byWeekday: new Map(), byWeekdayDays: new Map() };
    entry.total += Number(row.qty);
    entry.byWeekday.set(Number(row.weekday), (entry.byWeekday.get(Number(row.weekday)) ?? 0) + Number(row.qty));
    const days5 = entry.byWeekdayDays.get(Number(row.weekday)) ?? new Set<string>();
    days5.add(String(row.day));
    entry.byWeekdayDays.set(Number(row.weekday), days5);
    qtyByItem.set(row.menu_item_id, entry);
  }
  interface DemandItem { menuItemId: string; name: string; category: string; date: string; predictedQty: number; avgDailyQty: number; totalLast28: number; trend: 'up' | 'down' | 'flat' }
  const demands: DemandItem[] = [];
  for (const item of itemsRows.rows) {
    const entry = qtyByItem.get(item.id);
    const avgDailyQty = (entry?.total ?? 0) / 28;
    for (const target of targetDates) {
      const weekdaySum = entry?.byWeekday.get(target.weekday) ?? 0;
      const weekdayDays = entry?.byWeekdayDays.get(target.weekday)?.size ?? 0;
      const weekdayAvg = weekdayDays ? weekdaySum / weekdayDays : avgDailyQty;
      const predictedQty = Math.max(0, Math.round(0.6 * weekdayAvg + 0.4 * avgDailyQty));
      const firstHalf = 0; // trend computed below from 14-day split
      void firstHalf;
      demands.push({
        menuItemId: item.id, name: item.name, category: item.category_name, date: target.date,
        predictedQty, avgDailyQty: round2(avgDailyQty), totalLast28: entry?.total ?? 0, trend: 'flat',
      });
    }
  }
  // Compute item-level trend from the first vs second half of the 28-day window.
  const halfCutoff = new Date(); halfCutoff.setDate(halfCutoff.getDate() - 14);
  const [recentRows, earlierRows] = await Promise.all([
    db.query<{ menu_item_id: string; qty: number }>(
      `SELECT oi.menu_item_id, SUM(oi.quantity)::int AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2) AND o.status <> 'cancelled'
          AND o.created_at >= $3 GROUP BY oi.menu_item_id`, [restaurantId, branchId, halfCutoff.toISOString()]),
    db.query<{ menu_item_id: string; qty: number }>(
      `SELECT oi.menu_item_id, SUM(oi.quantity)::int AS qty FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2) AND o.status <> 'cancelled'
          AND o.created_at >= now() - interval '28 days' AND o.created_at < $3 GROUP BY oi.menu_item_id`, [restaurantId, branchId, halfCutoff.toISOString()]),
  ]);
  const recentMap = new Map(recentRows.rows.map((r: any) => [r.menu_item_id, Number(r.qty)]));
  const earlierMap = new Map(earlierRows.rows.map((r: any) => [r.menu_item_id, Number(r.qty)]));
  for (const d of demands) {
    const recentQty = recentMap.get(d.menuItemId) ?? 0;
    const earlierQty = earlierMap.get(d.menuItemId) ?? 0;
    d.trend = earlierQty === 0 ? (recentQty > 0 ? 'up' : 'flat') : recentQty / earlierQty > 1.15 ? 'up' : recentQty / earlierQty < 0.85 ? 'down' : 'flat';
  }
  // Ingredient requirements derived from recipes × predicted item demand (averaged over target days).
  const avgPredictedByItem = new Map<string, number>();
  for (const d of demands) avgPredictedByItem.set(d.menuItemId, (avgPredictedByItem.get(d.menuItemId) ?? 0) + d.predictedQty / targetDates.length);
  const requiredByIngredient = new Map<string, number>();
  for (const r of recipesRows.rows) {
    const predicted = avgPredictedByItem.get(r.menu_item_id) ?? 0;
    if (!predicted) continue;
    const perDay = Number(r.quantity) * (1 + Number(r.waste_percent) / 100) * predicted;
    requiredByIngredient.set(r.ingredient_id, (requiredByIngredient.get(r.ingredient_id) ?? 0) + perDay);
  }
  const ingredients = stockRows.rows.map((s: any) => {
    const requiredPerDay = round2(requiredByIngredient.get(s.ingredient_id) ?? 0);
    const requiredTotal = round2(requiredPerDay * targetDates.length);
    const currentStock = Number(s.quantity ?? 0);
    return {
      ingredientId: s.ingredient_id, name: s.name, unit: s.unit, currentStock, minQuantity: Number(s.min_quantity ?? 0),
      requiredPerDay, requiredTotal, shortfall: round2(Math.max(0, requiredTotal - currentStock)),
      estimatedCost: Math.round(Math.max(0, requiredTotal - currentStock) * Number(s.cost_per_unit ?? 0)),
    };
  }).filter((i) => i.requiredPerDay > 0).sort((a, b) => b.shortfall - a.shortfall).slice(0, 25);
  demands.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.predictedQty - a.predictedQty));
  ok(res, {
    generatedAt: new Date().toISOString(), branchId, days, targetDates: targetDates.map((t) => t.date), basisDays: 28,
    items: demands.slice(0, 50),
    ingredients,
    summary: { totalPredictedItems: demands.reduce((sum, d) => sum + d.predictedQty, 0), ingredientsShort: ingredients.filter((i) => i.shortfall > 0).length },
    note: 'Ingredient demand only includes ingredients linked to menu items through recipes.',
  });
}));

/* ----------------------------- menu intelligence --------------------------- */
const CLASS_META: Record<string, { label: string; advice: string }> = {
  star: { label: 'Star', advice: 'High popularity and high margin — protect it, keep it prominent and ensure it never goes out of stock.' },
  plowhorse: { label: 'Plowhorse', advice: 'Popular but low margin — try a small price increase, reduce portion cost or bundle it with high-margin items.' },
  puzzle: { label: 'Puzzle', advice: 'High margin but low popularity — promote it, improve placement on the menu and train staff to recommend it.' },
  dog: { label: 'Dog', advice: 'Low popularity and low margin — consider removing it or re-engineering the recipe and price.' },
};

aiRouter.get('/menu-intelligence', canUse, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const days = Math.min(180, Math.max(7, Number(req.query.days ?? 30) || 30));
  const rows = await getDb().query(
    `SELECT mi.id, mi.name, mi.base_price, c.name AS category_name,
            COALESCE(s.qty, 0)::int AS qty, COALESCE(s.revenue, 0)::int AS revenue,
            COALESCE(rc.cost, 0)::float8 AS recipe_cost, COALESCE(rc.ingredients, 0)::int AS recipe_ingredients
       FROM menu_items mi JOIN categories c ON c.id = mi.category_id
       LEFT JOIN (
         SELECT oi.menu_item_id, SUM(oi.quantity)::int AS qty, COALESCE(SUM(oi.line_total), 0)::int AS revenue
           FROM order_items oi JOIN orders o ON o.id = oi.order_id
          WHERE o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2) AND o.status <> 'cancelled'
            AND o.created_at >= now() - ($3::int || ' days')::interval
          GROUP BY oi.menu_item_id
       ) s ON s.menu_item_id = mi.id
       LEFT JOIN (
         SELECT r.menu_item_id, SUM(r.quantity * (1 + r.waste_percent / 100) * i.cost_per_unit) AS cost, COUNT(*)::int AS ingredients
           FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id WHERE r.restaurant_id = $1 GROUP BY r.menu_item_id
       ) rc ON rc.menu_item_id = mi.id
      WHERE mi.restaurant_id = $1 AND ($2::uuid IS NULL OR mi.branch_id = $2) AND mi.available = true
      ORDER BY qty DESC`,
    [restaurantId, branchId, days],
  );
  const ESTIMATED_COST_RATIO = 0.30;
  const items = rows.rows.map((r: any) => {
    const price = Number(r.base_price);
    const hasRecipe = Number(r.recipe_ingredients ?? 0) > 0;
    const cost = hasRecipe ? Math.round(Number(r.recipe_cost)) : Math.round(price * ESTIMATED_COST_RATIO);
    const margin = price - cost;
    return {
      id: r.id, name: r.name, category: r.category_name, basePrice: price, qty: Number(r.qty), revenue: Number(r.revenue),
      cost, costSource: hasRecipe ? 'recipe' : 'estimated', margin, marginPercent: price > 0 ? Math.round((margin / price) * 1000) / 10 : 0,
    };
  });
  const sold = items.filter((i) => i.qty > 0);
  const avgQty = sold.length ? sold.reduce((sum, i) => sum + i.qty, 0) / sold.length : 0;
  const avgMargin = items.length ? items.reduce((sum, i) => sum + i.margin, 0) / items.length : 0;
  const classified = items.map((item) => {
    const highPopularity = item.qty >= avgQty && item.qty > 0;
    const highMargin = item.margin >= avgMargin;
    const classification = highPopularity
      ? (highMargin ? 'star' : 'plowhorse')
      : (highMargin ? 'puzzle' : 'dog');
    return {
      ...item,
      classification, classificationLabel: CLASS_META[classification]!.label, advice: CLASS_META[classification]!.advice,
      popularityIndex: avgQty > 0 ? Math.round((item.qty / avgQty) * 100) / 100 : 0,
      profitabilityIndex: avgMargin > 0 ? Math.round((item.margin / avgMargin) * 100) / 100 : 0,
    };
  }).sort((a, b) => b.revenue - a.revenue);
  const summary: Record<string, { count: number; revenue: number; advice: string; label: string }> = {};
  for (const key of Object.keys(CLASS_META)) {
    const group = classified.filter((i) => i.classification === key);
    summary[key] = { count: group.length, revenue: group.reduce((sum, i) => sum + i.revenue, 0), advice: CLASS_META[key]!.advice, label: CLASS_META[key]!.label };
  }
  const totalRevenue = classified.reduce((sum, i) => sum + i.revenue, 0);
  const estProfit = classified.reduce((sum, i) => sum + (i.margin * i.qty), 0);
  ok(res, {
    generatedAt: new Date().toISOString(), days, branchId,
    thresholds: { avgQtySold: round2(avgQty), avgMarginPerItem: Math.round(avgMargin), estimatedCostRatio: ESTIMATED_COST_RATIO },
    totals: { items: classified.length, revenue: totalRevenue, estimatedGrossProfit: estProfit, estimatedMarginPercent: totalRevenue ? Math.round((estProfit / totalRevenue) * 1000) / 10 : 0 },
    summary, items: classified,
    caveats: ['Items without a saved recipe use an estimated 30% food cost. Add recipes in Inventory for precise margins.'],
  });
}));

/* ---------------------------------- insights ------------------------------- */
aiRouter.get('/insights', canUse, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const days = Math.min(180, Math.max(7, Number(req.query.days ?? 30) || 30));
  const db = getDb();
  const snap = await gatherSnapshot(restaurantId, branchId);
  const insights: { id: string; category: string; severity: 'positive' | 'info' | 'warning' | 'critical'; title: string; description: string; action: string; value?: string }[] = [];

  // 1. Week-over-week sales momentum.
  if (snap.prevWeekSales > 0) {
    const growth = ((snap.weekSales - snap.prevWeekSales) / snap.prevWeekSales) * 100;
    insights.push({
      id: 'sales_momentum', category: 'sales',
      severity: growth >= 5 ? 'positive' : growth <= -10 ? 'warning' : 'info',
      title: growth >= 0 ? `Sales are up ${pct(Math.abs(growth))} week over week` : `Sales are down ${pct(Math.abs(growth))} week over week`,
      description: `Last 7 days: ${inr(snap.weekSales)} vs ${inr(snap.prevWeekSales)} the week before.`,
      action: growth < 0 ? 'Check discount depth, item availability and staff rota for slow days.' : 'Keep momentum with a weekday offer or loyalty push.',
      value: `${growth >= 0 ? '+' : ''}${pct(growth)}`,
    });
  }

  // 2. Discount leakage.
  if (snap.monthSubtotal > 0) {
    const leakage = (snap.monthDiscount / snap.monthSubtotal) * 100;
    if (leakage > 8) {
      insights.push({
        id: 'discount_leakage', category: 'profit',
        severity: leakage > 15 ? 'warning' : 'info',
        title: `Discounts absorbed ${pct(leakage)} of gross sales`,
        description: `${inr(snap.monthDiscount)} of discounts were given on ${inr(snap.monthSubtotal)} of gross sales in the last 30 days.`,
        action: 'Review coupons and manual discounts in Reports → Sales to protect margins.',
        value: inr(snap.monthDiscount),
      });
    }
  }

  // 3. Low stock and stockout risk.
  if (snap.lowStock.length) {
    insights.push({
      id: 'low_stock', category: 'inventory',
      severity: snap.lowStock.some((i) => i.quantity <= 0) ? 'critical' : 'warning',
      title: `${snap.lowStock.length} ingredient${snap.lowStock.length > 1 ? 's' : ''} at or below minimum stock`,
      description: snap.lowStock.slice(0, 4).map((i) => `${i.name} (${i.quantity} ${i.unit})`).join(', ') + (snap.lowStock.length > 4 ? ' and more' : ''),
      action: 'Open Inventory → Forecast to see reorder quantities and raise a purchase order.',
    });
  }
  const risk = await db.query<{ name: string; days: string }>(
    `SELECT i.name, (COALESCE(s.quantity, 0) / NULLIF(COALESCE(c.consumed, 0) / 30.0, 0))::text AS days
       FROM ingredients i
       LEFT JOIN inventory s ON s.ingredient_id = i.id AND s.branch_id = $2
       LEFT JOIN (SELECT ingredient_id, SUM(ABS(quantity)) AS consumed FROM stock_movements
                   WHERE restaurant_id = $1 AND branch_id = $2 AND movement_type IN ('consumption','wastage')
                     AND created_at >= now() - interval '30 days' GROUP BY ingredient_id) c ON c.ingredient_id = i.id
      WHERE i.restaurant_id = $1 AND i.active = true AND COALESCE(c.consumed, 0) > 0
        AND (COALESCE(s.quantity, 0) / (c.consumed / 30.0)) <= 5
      ORDER BY days ASC LIMIT 5`, [restaurantId, branchId]);
  if (risk.rows.length) {
    insights.push({
      id: 'stockout_risk', category: 'inventory', severity: Number(risk.rows[0]!.days) <= 2 ? 'critical' : 'warning',
      title: 'Stockout risk in the next 5 days',
      description: risk.rows.map((r: any) => `${r.name} (~${Math.max(0, Math.round(Number(r.days) * 10) / 10)} days left)`).join(', '),
      action: 'Reorder these ingredients before the weekend rush.',
    });
  }

  // 4. Peak hour staffing.
  if (snap.peakHour) {
    insights.push({
      id: 'peak_hour', category: 'operations', severity: 'info',
      title: `Peak hour is ${hourLabel(snap.peakHour.hour)}`,
      description: `${snap.peakHour.orders} orders were placed in the ${hourLabel(snap.peakHour.hour)} hour over the last 30 days — your busiest service window.`,
      action: 'Make sure your strongest kitchen and service staff are rostered for this hour.',
      value: hourLabel(snap.peakHour.hour),
    });
  }

  // 5. Slow-moving menu items.
  const [slowRows, menuCount] = await Promise.all([
    db.query<{ name: string }>(
      `SELECT mi.name FROM menu_items mi
        WHERE mi.restaurant_id = $1 AND ($2::uuid IS NULL OR mi.branch_id = $2) AND mi.available = true
          AND NOT EXISTS (SELECT 1 FROM order_items oi JOIN orders o ON o.id = oi.order_id
                           WHERE oi.menu_item_id = mi.id AND o.status <> 'cancelled' AND o.created_at >= now() - ($3::int || ' days')::interval)
        LIMIT 6`, [restaurantId, branchId, days]),
    db.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM menu_items WHERE restaurant_id = $1 AND available = true AND ($2::uuid IS NULL OR branch_id = $2)`, [restaurantId, branchId]),
  ]);
  if (slowRows.rows.length) {
    insights.push({
      id: 'slow_movers', category: 'menu', severity: 'info',
      title: `${slowRows.rows.length === 1 ? '1 menu item had' : `${slowRows.rows.length}+ menu items had`} no sales in ${days} days`,
      description: slowRows.rows.map((r: any) => r.name).join(', ') + (Number(menuCount.rows[0]?.count ?? 0) ? ` out of ${menuCount.rows[0]!.count} available items.` : '.'),
      action: 'Run Menu Intelligence to see whether they are Puzzles (promote) or Dogs (remove).',
    });
  }

  // 6. Repeat customers.
  if (snap.customers.total > 0) {
    const repeatRate = (snap.customers.repeat / snap.customers.total) * 100;
    insights.push({
      id: 'repeat_customers', category: 'crm', severity: repeatRate >= 30 ? 'positive' : 'info',
      title: `${pct(repeatRate)} of customers have ordered more than once`,
      description: `${snap.customers.repeat} repeat customers out of ${snap.customers.total}; ${snap.customers.new30} joined in the last 30 days.`,
      action: repeatRate < 30 ? 'Launch a win-back campaign for guests with no order in 60 days.' : 'Reward regulars with a loyalty bonus this month.',
    });
  }

  // 7. Upsell performance.
  if (snap.upsell.displayed > 0) {
    const conversion = (snap.upsell.accepted / snap.upsell.displayed) * 100;
    insights.push({
      id: 'upsell_conversion', category: 'revenue', severity: conversion >= 15 ? 'positive' : 'info',
      title: `AI recommendations converted at ${pct(conversion)}`,
      description: `${snap.upsell.accepted} of ${snap.upsell.displayed} shown recommendations were accepted, adding ${inr(snap.upsell.revenue)} in revenue in the last 30 days.`,
      action: conversion < 10 ? 'Add more curated pairings and combos in the menu so guests see relevant add-ons.' : 'Keep pairings fresh and highlight limited-time combos.',
    });
  }

  // 8. Guest satisfaction.
  if (snap.ratingCount > 0) {
    insights.push({
      id: 'guest_rating', category: 'guest', severity: snap.avgRating >= 4.2 ? 'positive' : snap.avgRating >= 3.5 ? 'info' : 'warning',
      title: `Guest rating is ${snap.avgRating}/5 from ${snap.ratingCount} responses`,
      description: 'Based on feedback submitted in the last 30 days. Ratings of 3 or lower alert the team immediately.',
      action: snap.avgRating < 4 ? 'Read recent low-rating comments in CRM → Feedback and follow up with guests.' : 'Share positive feedback with the team.',
    });
  }

  // 9. Live operations backlog.
  if (snap.pendingRequests > 0 || snap.activeOrders > 0) {
    insights.push({
      id: 'live_ops', category: 'operations', severity: snap.pendingRequests > 3 ? 'warning' : 'info',
      title: `${snap.activeOrders} active order${snap.activeOrders === 1 ? '' : 's'}, ${snap.pendingRequests} pending request${snap.pendingRequests === 1 ? '' : 's'}`,
      description: snap.readyOrders ? `${snap.readyOrders} order${snap.readyOrders === 1 ? ' is' : 's are'} ready to be served right now.` : 'Kitchen and floor teams are currently on top of incoming orders.',
      action: snap.pendingRequests > 0 ? 'Open Waiter → Requests to clear pending guest requests.' : 'Monitor the Kitchen Display during peak service.',
    });
  }

  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'ai.insights.viewed', entity: 'ai', after: { days, count: insights.length }, req });
  ok(res, {
    generatedAt: new Date().toISOString(), branchId, days,
    summary: {
      total: insights.length,
      critical: insights.filter((i) => i.severity === 'critical').length,
      warnings: insights.filter((i) => i.severity === 'warning').length,
      positives: insights.filter((i) => i.severity === 'positive').length,
    },
    insights,
  });
}));
