import { Router } from 'express';
import { z } from 'zod';
import type { DietaryTag, DishStatus, OrderStatus } from '@restro/shared';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireBranch, requireRestaurant } from '../../core/context.js';
import { getDb } from '../../db/index.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, parseId } from '../../core/http.js';
import { getOrderView, updateItemStatus, updateOrderStatus } from '../../core/orders.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';
import { PERMISSIONS } from '@restro/shared';

export const kitchenRouter = Router();

// ETA is persisted as a JSON marker in order_status_history.note. No migration changes are
// needed: the note keeps both the latest estimate and the full history of ETA revisions.
const ETA_NOTE_PREFIX = 'eta:';
const etaNote = (minutes: number, note: string | null | undefined): string =>
  `${ETA_NOTE_PREFIX}${minutes}${note ? ` | ${note}` : ''}`;

const STATUS_VALUES = ['new', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'] as const;
const ITEM_STATUS_VALUES = ['new', 'preparing', 'ready', 'served', 'cancelled'] as const;

const statusSchema = z.enum(STATUS_VALUES);
const itemStatusSchema = z.enum(ITEM_STATUS_VALUES);
const prioritySchema = z.enum(['normal', 'high', 'urgent']);
const etaSchema = z.object({
  minutes: z.number().int().min(1).max(240),
  note: z.string().trim().max(500).optional().nullable(),
});

const jsonArray = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];
const dietaryFlags = (dietary: string[]): Record<string, boolean> => ({
  jain: dietary.includes('jain'),
  noOnion: dietary.includes('no_onion'),
  noGarlic: dietary.includes('no_garlic'),
  allergy: dietary.includes('no_dairy') || dietary.includes('gluten_free') || dietary.includes('peanut') || dietary.includes('allergy'),
  vegan: dietary.includes('vegan'),
  veg: dietary.includes('veg'),
  nonveg: dietary.includes('nonveg'),
});

interface KitchenQueryRow extends Record<string, unknown> {
  id: string;
  order_no: string;
  restaurant_id: string;
  branch_id: string;
  status: OrderStatus;
  notes: string | null;
  priority: string | null;
  accepted_at: Date | string | null;
  created_at: Date | string;
  ready_at: Date | string | null;
  served_at: Date | string | null;
  completed_at: Date | string | null;
  estimate_seconds: string | number | null;
  item_id: string | null;
  item_name: string | null;
  variant_name: string | null;
  quantity: string | number | null;
  instructions: string | null;
  item_dietary: unknown;
  allergens: unknown;
  item_status: DishStatus | null;
  station_id: string | null;
  station_name: string | null;
  station_code: string | null;
  prep_seconds: string | number | null;
  started_at: Date | string | null;
  item_ready_at: Date | string | null;
  options: unknown;
}

function elapsedMinutes(row: KitchenQueryRow, now: Date): number | null {
  let start = row.started_at ?? row.accepted_at ?? null;
  let end: Date | string | null = row.item_ready_at ?? null;
  if (end && start) {
    const delta = new Date(end).getTime() - new Date(start).getTime();
    return Math.max(0, Math.round(delta / 60_000));
  }
  if (row.item_status === 'ready' || row.item_status === 'served') {
    end = row.item_ready_at ?? row.ready_at ?? now;
  }
  if (start && end) return Math.max(0, Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000));
  if (!start && row.item_status === 'preparing') return 0;
  return null;
}

function buildKitchenCard(row: KitchenQueryRow, now = new Date()) {
  const dietary = jsonArray(row.item_dietary) as DietaryTag[];
  return {
    id: String(row.id),
    orderNo: String(row.order_no),
    restaurantId: String(row.restaurant_id),
    branchId: String(row.branch_id),
    status: row.status,
    priority: row.priority ?? 'normal',
    note: row.notes ?? null,
    acceptedAt: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    elapsedMinutes: elapsedMinutes(row, now),
    station: row.station_id ? {
      id: String(row.station_id),
      name: row.station_name ? String(row.station_name) : null,
      code: row.station_code ? String(row.station_code) : null,
    } : null,
    items: row.item_id ? [{
      id: String(row.item_id),
      name: String(row.item_name),
      variantName: row.variant_name ? String(row.variant_name) : null,
      quantity: Number(row.quantity ?? 0),
      instructions: row.instructions ?? null,
      dietary,
      dietaryHighlights: dietaryFlags(dietary),
      allergens: jsonArray(row.allergens),
      status: row.item_status,
      stationId: row.station_id ? String(row.station_id) : null,
      prepMinutes: Math.max(1, Math.round(Number(row.prep_seconds ?? 600) / 60)),
      options: Array.isArray(row.options) ? row.options : [],
    }] : [],
  };
}

async function kitchenCards(restaurantId: string, branchId: string, stationId?: string, status?: OrderStatus) {
  const db = getDb();
  const result = await db.query<KitchenQueryRow>(
    `SELECT o.id, o.order_no, o.restaurant_id, o.branch_id, o.status, o.notes, o.accepted_at, o.created_at,
            o.ready_at, o.served_at, o.completed_at,
            COALESCE(MAX(CASE WHEN osh.note LIKE 'priority:%' THEN split_part(osh.note, ':', 2) END), 'normal') AS priority,
            COALESCE(MAX(oi.prep_seconds), 0)::text AS estimate_seconds,
            oi.id AS item_id, oi.name_snapshot AS item_name, oi.variant_name, oi.quantity, oi.instructions,
            oi.dietary AS item_dietary, oi.allergens, oi.status AS item_status, oi.station_id, oi.prep_seconds,
            oi.started_at, oi.ready_at AS item_ready_at, ks.name AS station_name, ks.code AS station_code,
            COALESCE(jo.options, '[]'::jsonb) AS options
       FROM orders o
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN kitchen_stations ks ON ks.id = oi.station_id
       LEFT JOIN order_status_history osh ON osh.order_id = o.id
       LEFT JOIN (
         SELECT order_item_id, jsonb_agg(jsonb_build_object('name', name_snapshot, 'priceDelta', price_delta)) AS options
           FROM order_item_options GROUP BY order_item_id
       ) jo ON jo.order_item_id = oi.id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2
        AND ($3::uuid IS NULL OR oi.station_id = $3)
        AND ($4::text IS NULL OR o.status = $4)
      GROUP BY o.id, oi.id, ks.id, ks.name, ks.code, jo.options
      ORDER BY
        CASE o.status WHEN 'new' THEN 0 WHEN 'accepted' THEN 1 WHEN 'preparing' THEN 2 WHEN 'ready' THEN 3 ELSE 4 END,
        o.created_at, o.id, oi.created_at, oi.id`,
    [restaurantId, branchId, stationId ?? null, status ?? null],
  );
  const cards = new Map<string, ReturnType<typeof buildKitchenCard>>();
  for (const row of result.rows) {
    const existing = cards.get(String(row.id));
    if (!existing) {
      cards.set(String(row.id), buildKitchenCard(row));
      continue;
    }
    if (row.item_id) existing.items.push(buildKitchenCard(row).items[0]);
  }
  const now = new Date();
  return [...cards.values()].map((card) => ({
    ...card,
    elapsedMinutes: card.acceptedAt
      ? Math.max(0, Math.round((now.getTime() - new Date(card.acceptedAt).getTime()) / 60_000))
      : null,
  }));
}

async function notifyKitchen(restaurantId: string, branchId: string, notification: {
  template: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  userId?: string | null;
}) {
  const ids = await notify({
    restaurantId,
    branchId,
    userId: notification.userId ?? null,
    template: notification.template,
    title: notification.title,
    body: notification.body,
    data: notification.data,
    channels: ['in_app', 'browser'],
  });
  realtime.publish(
    [`kitchen:${branchId}`, `tenant:${restaurantId}`, `user:${notification.userId ?? ''}`],
    'notification.new',
    { ids, title: notification.title, body: notification.body, data: notification.data ?? {} },
  );
}

async function findManager(restaurantId: string, branchId: string): Promise<string | null> {
  const db = getDb();
  const managers = await db.query<{ id: string }>(
    `SELECT DISTINCT u.id
       FROM user_roles ur
       JOIN users u ON u.id = ur.user_id AND u.status = 'active'
       JOIN roles r ON r.id = ur.role_id
      WHERE ur.restaurant_id = $1 AND r.code IN ('manager', 'owner')
        AND (ur.branch_id IS NULL OR ur.branch_id = $2)
      LIMIT 1`,
    [restaurantId, branchId],
  );
  return managers.rows[0]?.id ?? null;
}

kitchenRouter.use(authenticate, requirePerm(PERMISSIONS.KDS_ACCESS, PERMISSIONS.KDS_MODIFY));

kitchenRouter.get('/orders', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const stationId = req.query.stationId ? parseId(String(req.query.stationId), 'stationId') : undefined;
  const status = req.query.status ? statusSchema.parse(String(req.query.status)) : undefined;
  ok(res, await kitchenCards(restaurantId, branchId, stationId, status));
}));

kitchenRouter.post('/orders/:id/accept', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'orderId');
  const db = getDb();
  const current = await db.query<{ status: string; order_no: string; table_code: string | null; customer_id: string | null; guest_id: string | null; customer_phone: string | null }>(
    `SELECT o.status, o.order_no, o.customer_id, o.guest_id, o.customer_phone, t.code AS table_code
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id WHERE o.id = $1 AND o.restaurant_id = $2`,
    [orderId, restaurantId],
  );
  const row = current.rows[0];
  if (!row) throw errors.notFound('Order not found');
  if (row.status !== 'new') throw errors.unprocessable(`Only new orders can be accepted (current: ${row.status})`);
  await db.query(
    `UPDATE orders SET status = 'accepted', accepted_at = COALESCE(accepted_at, now()), updated_at = now() WHERE id = $1`,
    [orderId],
  );
  await db.query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, actor_type, note)
     VALUES ($1,$2,'accepted',$3,'staff','Kitchen accepted order')`,
    [orderId, row.status, req.ctx.user?.id ?? null],
  );
  await db.query('UPDATE order_items SET started_at = COALESCE(started_at, now()) WHERE order_id = $1 AND status = $2', [orderId, 'new']);
  const view = await getOrderView(orderId);
  await notify({
    restaurantId,
    branchId,
    customerId: row.customer_id,
    guestId: row.guest_id,
    phone: row.customer_phone,
    template: 'order_accepted',
    title: `Order ${row.order_no} accepted`,
    body: 'The kitchen has accepted your order and started preparation.',
    data: { orderId, status: 'accepted' },
    channels: ['in_app', ...(row.customer_phone ? (['whatsapp'] as const) : [])],
  });
  realtime.publish(
    [`kitchen:${branchId}`, `order:${orderId}`, `tenant:${restaurantId}`],
    'order.status',
    { orderId, status: 'accepted', from: row.status, acceptedAt: view?.acceptedAt ?? new Date().toISOString() },
  );
  ok(res, view);
}));

kitchenRouter.patch('/orders/:id/status', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'orderId');
  const to = statusSchema.parse(req.body?.status);
  const view = await updateOrderStatus({
    orderId,
    restaurantId,
    branchId,
    to,
    actorId: req.ctx.user?.id ?? null,
    actorType: 'kitchen',
    note: typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : null,
  });
  ok(res, view);
}));

kitchenRouter.patch('/items/:id/status', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const itemId = parseId(req.params.id, 'itemId');
  const to = itemStatusSchema.parse(req.body?.status);
  await updateItemStatus({ itemId, restaurantId, branchId, to, actorId: req.ctx.user?.id ?? null });
  ok(res, { itemId, status: to });
}));

kitchenRouter.patch('/items/:id/unavailable', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const itemId = parseId(req.params.id, 'itemId');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : 'Item unavailable in kitchen';
  await updateItemStatus({ itemId, restaurantId, branchId, to: 'cancelled', actorId: req.ctx.user?.id ?? null, unavailable: true });
  const db = getDb();
  const item = await db.query<{ order_id: string; order_no: string; name_snapshot: string }>(
    `SELECT oi.order_id, o.order_no, oi.name_snapshot FROM order_items oi
       JOIN orders o ON o.id = oi.order_id WHERE oi.id = $1 AND o.restaurant_id = $2`,
    [itemId, restaurantId],
  );
  const row = item.rows[0];
  if (row) {
    await db.query(
      `UPDATE suspicious_activities SET details = details || $1::jsonb
        WHERE restaurant_id = $2 AND branch_id = $3 AND kind = 'item_unavailable'
          AND details->>'itemId' = $4 AND resolved = false`,
      [JSON.stringify({ reason }), restaurantId, branchId, itemId],
    );
    const managerId = await findManager(restaurantId, branchId);
    await notify({
      restaurantId,
      branchId,
      userId: managerId,
      template: 'kitchen.item_unavailable',
      title: 'Kitchen item unavailable',
      body: `${row.name_snapshot} was marked unavailable for order ${row.order_no}. ${reason}`,
      data: { orderId: row.order_id, itemId, reason },
      channels: ['in_app', 'browser'],
    });
    realtime.publish(
      [`kitchen:${branchId}`, `order:${row.order_id}`, `tenant:${restaurantId}`],
      'item.status',
      { itemId, orderId: row.order_id, status: 'cancelled', unavailable: true, reason },
    );
  }
  ok(res, { itemId, status: 'cancelled', reported: Boolean(row) });
}));

// Priority is stored in the same immutable status-history stream as ETA so that no schema
// migration is required; the latest marker wins when rendering kitchen cards.
kitchenRouter.post('/orders/:id/priority', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'orderId');
  const priority = prioritySchema.parse(req.body?.priority);
  await getDb().query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, actor_type, note)
     SELECT id, status, status, $2, 'kitchen', $3 FROM orders WHERE id = $1 AND restaurant_id = $4`,
    [orderId, req.ctx.user?.id ?? null, `priority:${priority}`, restaurantId],
  );
  realtime.publish(
    [`kitchen:${branchId}`, `order:${orderId}`, `tenant:${restaurantId}`],
    'order.status',
    { orderId, priority, event: 'priority.changed' },
  );
  ok(res, { orderId, priority });
}));

kitchenRouter.patch('/orders/:id/eta', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'orderId');
  const { minutes, note } = etaSchema.parse(req.body);
  await getDb().query(
    `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, actor_type, note)
     SELECT id, status, status, $2, 'kitchen', $3 FROM orders WHERE id = $1 AND restaurant_id = $4`,
    [orderId, req.ctx.user?.id ?? null, etaNote(minutes, note), restaurantId],
  );
  const view = await getOrderView(orderId);
  if (!view) throw errors.notFound('Order not found');
  realtime.publish(
    [`kitchen:${branchId}`, `order:${orderId}`, `tenant:${restaurantId}`],
    'order.status',
    { orderId, event: 'eta.changed', estimatedMinutes: minutes },
  );
  ok(res, { orderId, estimatedMinutes: minutes, note: note ?? null });
}));

kitchenRouter.get('/stations', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const stations = await getDb().query(
    `SELECT id, name, code, active, sort_order, sound_enabled FROM kitchen_stations
      WHERE restaurant_id = $1 AND branch_id = $2 ORDER BY sort_order, name`,
    [restaurantId, branchId],
  );
  ok(res, stations.rows);
}));

kitchenRouter.post('/stations', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const body = z.object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().min(1).max(40),
    sortOrder: z.number().int().min(0).optional(),
    soundEnabled: z.boolean().optional(),
  }).parse(req.body);
  const inserted = await getDb().query(
    `INSERT INTO kitchen_stations (restaurant_id, branch_id, name, code, sort_order, sound_enabled)
     VALUES ($1,$2,$3,upper($4),$5,$6)
     ON CONFLICT (branch_id, code) DO UPDATE SET name = EXCLUDED.name, active = true,
       sort_order = EXCLUDED.sort_order, sound_enabled = EXCLUDED.sound_enabled
     RETURNING id, name, code, active, sort_order, sound_enabled`,
    [restaurantId, branchId, body.name, body.code, body.sortOrder ?? 0, body.soundEnabled ?? true],
  );
  ok(res, inserted.rows[0], 201);
}));

kitchenRouter.get('/analytics', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const db = getDb();
  const summary = await db.query<Record<string, unknown>>(
    `SELECT
       COUNT(*) FILTER (WHERE status NOT IN ('new','cancelled'))::int AS accepted_orders,
       COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
       COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
       COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(ready_at, completed_at, served_at) - accepted_at))/60)
         FILTER (WHERE accepted_at IS NOT NULL AND (ready_at IS NOT NULL OR completed_at IS NOT NULL OR served_at IS NOT NULL)), 0)::numeric AS avg_prep_minutes,
       COUNT(*) FILTER (WHERE accepted_at IS NOT NULL AND ready_at IS NOT NULL
         AND EXTRACT(EPOCH FROM (ready_at - accepted_at)) > COALESCE(oi_max.prep_seconds, 600))::int AS delayed_orders
       FROM orders o
       LEFT JOIN (
         SELECT order_id, MAX(prep_seconds) AS prep_seconds FROM order_items GROUP BY order_id
       ) oi_max ON oi_max.order_id = o.id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.created_at >= now() - interval '30 days'`,
    [restaurantId, branchId],
  );
  const stations = await db.query(
    `SELECT ks.id, ks.name, ks.code,
       COUNT(DISTINCT o.id)::int AS orders,
       COUNT(oi.id) FILTER (WHERE oi.status = 'served')::int AS items_served,
       COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(oi.ready_at, o.ready_at) - oi.started_at))/60)
         FILTER (WHERE oi.started_at IS NOT NULL), 0)::numeric AS avg_prep_minutes
       FROM kitchen_stations ks
       LEFT JOIN order_items oi ON oi.station_id = ks.id
       LEFT JOIN orders o ON o.id = oi.order_id AND o.restaurant_id = $1 AND o.branch_id = $2
      WHERE ks.restaurant_id = $1 AND ks.branch_id = $2
      GROUP BY ks.id, ks.name, ks.code ORDER BY ks.sort_order, ks.name`,
    [restaurantId, branchId],
  );
  const dishes = await db.query(
    `SELECT oi.name_snapshot AS name, COUNT(*)::int AS quantity,
       COALESCE(AVG(EXTRACT(EPOCH FROM (COALESCE(oi.ready_at, o.ready_at) - oi.started_at))/60)
         FILTER (WHERE oi.started_at IS NOT NULL), 0)::numeric AS avg_prep_minutes
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.created_at >= now() - interval '30 days'
      GROUP BY oi.name_snapshot ORDER BY quantity DESC LIMIT 20`,
    [restaurantId, branchId],
  );
  const peakHours = await db.query(
    `SELECT EXTRACT(HOUR FROM o.created_at AT TIME ZONE COALESCE(b.timezone, 'Asia/Kolkata'))::int AS hour,
       COUNT(*)::int AS orders
       FROM orders o JOIN branches b ON b.id = o.branch_id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.created_at >= now() - interval '30 days'
      GROUP BY hour ORDER BY hour`,
    [restaurantId, branchId],
  );
  const row = summary.rows[0] ?? {};
  ok(res, {
    windowDays: 30,
    avgPrepMinutes: Math.round(Number(row.avg_prep_minutes ?? 0) * 10) / 10,
    delayedOrders: Number(row.delayed_orders ?? 0),
    completed: Number(row.completed ?? 0),
    cancelled: Number(row.cancelled ?? 0),
    stationPerformance: stations.rows,
    dishPerformance: dishes.rows,
    peakHours: peakHours.rows,
  });
}));
