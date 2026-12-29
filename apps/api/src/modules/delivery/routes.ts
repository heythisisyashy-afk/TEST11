import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { assertBranchAllowed, requireBranch, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { createOrder, getOrderView, updateOrderStatus } from '../../core/orders.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';

export const deliveryRouter = Router();

const DELIVERY_STATUSES = ['pending', 'assigned', 'picked_up', 'on_the_way', 'delivered', 'cancelled'] as const;
type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

const TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  pending: ['assigned', 'picked_up', 'cancelled'],
  assigned: ['picked_up', 'on_the_way', 'cancelled'],
  picked_up: ['on_the_way', 'delivered', 'cancelled'],
  on_the_way: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

const STATUS_LABELS: Record<DeliveryStatus, string> = {
  pending: 'Order placed',
  assigned: 'Rider assigned',
  picked_up: 'Picked up from kitchen',
  on_the_way: 'On the way',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

interface DeliveryRow {
  id: string; restaurant_id: string; branch_id: string; order_id: string; customer_name: string | null; phone: string;
  address: Record<string, unknown>; landmark: string | null; delivery_charge: number; status: DeliveryStatus;
  partner_id: string | null; tracking_token: string; assigned_at: Date | string | null; picked_at: Date | string | null;
  delivered_at: Date | string | null; created_at: Date | string | null;
  order_no: string; order_status: string; payment_status: string; order_total: number; order_created_at: Date | string;
  partner_name?: string | null; partner_phone?: string | null; branch_code?: string; branch_name?: string;
  restaurant_name?: string; restaurant_phone?: string | null; item_count?: number;
}

const DELIVERY_SELECT = `
  SELECT d.*, o.order_no, o.status AS order_status, o.payment_status, o.total AS order_total, o.created_at AS order_created_at,
         p.name AS partner_name, p.phone AS partner_phone, b.code AS branch_code, b.name AS branch_name,
         r.name AS restaurant_name, r.phone AS restaurant_phone,
         (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
    FROM deliveries d
    JOIN orders o ON o.id = d.order_id
    JOIN branches b ON b.id = d.branch_id
    JOIN restaurants r ON r.id = d.restaurant_id
    LEFT JOIN delivery_partners p ON p.id = d.partner_id`;

function mapDelivery(d: DeliveryRow) {
  const address = d.address ?? {};
  return {
    id: d.id,
    orderId: d.order_id,
    orderNo: d.order_no,
    branchId: d.branch_id,
    branchCode: d.branch_code ?? null,
    branchName: d.branch_name ?? null,
    customerName: d.customer_name ?? (address.name as string | undefined) ?? null,
    phone: d.phone,
    address,
    addressText: [address.line1, address.line2, address.landmark ?? d.landmark, address.city, address.pincode].filter(Boolean).join(', '),
    landmark: d.landmark,
    deliveryCharge: Number(d.delivery_charge ?? 0),
    status: d.status,
    statusLabel: STATUS_LABELS[d.status] ?? d.status,
    partnerId: d.partner_id,
    partnerName: d.partner_name ?? null,
    partnerPhone: d.partner_phone ?? null,
    trackingToken: d.tracking_token,
    assignedAt: d.assigned_at,
    pickedAt: d.picked_at,
    deliveredAt: d.delivered_at,
    createdAt: d.created_at,
    orderStatus: d.order_status,
    paymentStatus: d.payment_status,
    orderTotal: Number(d.order_total ?? 0),
    itemCount: Number(d.item_count ?? 0),
  };
}

async function loadDeliveryRow(restaurantId: string, id: string): Promise<DeliveryRow> {
  const rows = await getDb().query<DeliveryRow>(`${DELIVERY_SELECT} WHERE d.id = $1 AND d.restaurant_id = $2`, [id, restaurantId]);
  if (!rows.rows[0]) throw errors.notFound('Delivery not found');
  return rows.rows[0];
}

function deliveryTimeline(d: DeliveryRow) {
  const order: DeliveryStatus[] = ['pending', 'assigned', 'picked_up', 'on_the_way', 'delivered'];
  const currentIndex = d.status === 'cancelled' ? -1 : order.indexOf(d.status);
  const timeline = order.map((status, index) => {
    const at = status === 'pending' ? d.created_at
      : status === 'assigned' ? (d.assigned_at ?? (['assigned', 'picked_up', 'on_the_way', 'delivered'].includes(d.status) ? d.created_at : null))
      : status === 'picked_up' ? d.picked_at
      : status === 'on_the_way' ? (d.status === 'delivered' ? d.delivered_at : null)
      : d.delivered_at;
    return { status, label: STATUS_LABELS[status], at, done: currentIndex >= index };
  });
  if (d.status === 'cancelled') timeline.push({ status: 'cancelled' as DeliveryStatus, label: STATUS_LABELS.cancelled, at: null, done: true });
  return timeline;
}

/* ------------------------------- public tracking --------------------------- */
deliveryRouter.get('/track/:token', asyncHandler(async (req, res) => {
  const token = String(req.params.token);
  if (!/^[0-9a-f-]{36}$/i.test(token)) throw errors.notFound('Delivery not found');
  const rows = await getDb().query<DeliveryRow>(`${DELIVERY_SELECT} WHERE d.tracking_token = $1`, [token]);
  const row = rows.rows[0];
  if (!row) throw errors.notFound('Delivery not found');
  const view = await getOrderView(row.order_id);
  ok(res, {
    delivery: mapDelivery(row),
    status: row.status,
    statusLabel: STATUS_LABELS[row.status],
    timeline: deliveryTimeline(row),
    etaMinutes: row.status === 'on_the_way' ? 15 : row.status === 'picked_up' ? 25 : row.status === 'assigned' ? 35 : null,
    order: view ? {
      id: view.id, orderNo: view.orderNo, status: view.status, paymentStatus: view.paymentStatus,
      totals: view.totals, lines: view.lines.map((l) => ({ name: l.name, variantName: l.variantName, quantity: l.quantity, lineTotal: l.lineTotal })),
    } : null,
    restaurant: { name: row.restaurant_name, phone: row.restaurant_phone },
    branch: { name: row.branch_name, code: row.branch_code },
  });
}));

/* ------------------------------ authenticated flow ------------------------- */
deliveryRouter.use(authenticate);

const canRead = requirePerm(PERMISSIONS.WAITER_ACCESS, PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW, PERMISSIONS.RESTAURANT_MANAGE);
const canManage = requirePerm(PERMISSIONS.WAITER_ACCESS, PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_CREATE, PERMISSIONS.RESTAURANT_MANAGE);

function resolveBranchScope(req: Request, bodyBranchId?: string | null): string {
  const raw = bodyBranchId ?? (typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : null);
  if (raw) {
    const id = parseId(raw, 'branchId');
    assertBranchAllowed(req, id);
    return id;
  }
  return requireBranch(req);
}

const addressSchema = z.union([
  z.string().trim().min(3).max(500).transform((line1) => ({ line1 })),
  z.object({
    line1: z.string().trim().min(1).max(300),
    line2: z.string().trim().max(300).optional(),
    landmark: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    state: z.string().trim().max(100).optional(),
    pincode: z.string().trim().max(12).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
  }),
]);

const lineSchema = z.object({
  menuItemId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  quantity: z.number().int().min(1).max(50),
  optionChoiceIds: z.array(z.string().uuid()).max(30).optional(),
  instructions: z.string().trim().max(500).nullable().optional(),
});

const createDeliverySchema = z.object({
  orderId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  customerName: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().min(8).max(20),
  address: addressSchema,
  landmark: z.string().trim().max(200).nullable().optional(),
  deliveryCharge: z.number().int().min(0).max(100_000).optional(),
  partnerId: z.string().uuid().nullable().optional(),
  lines: z.array(lineSchema).max(60).optional(),
  paymentMethod: z.enum(['cash', 'upi', 'card', 'online', 'other']).optional(),
  payNow: z.boolean().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

async function assertPartner(restaurantId: string, partnerId: string | null | undefined): Promise<void> {
  if (!partnerId) return;
  const rows = await getDb().query(`SELECT id FROM delivery_partners WHERE id = $1 AND restaurant_id = $2 AND active = true`, [partnerId, restaurantId]);
  if (!rows.rows.length) throw errors.badRequest('Delivery partner not found');
}

deliveryRouter.get('/deliveries', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranchScope(req);
  const status = typeof req.query.status === 'string' && (DELIVERY_STATUSES as readonly string[]).includes(req.query.status) ? req.query.status : null;
  const activeOnly = req.query.active === 'true';
  const rows = await getDb().query<DeliveryRow>(
    `${DELIVERY_SELECT}
      WHERE d.restaurant_id = $1 AND d.branch_id = $2 AND ($3::text IS NULL OR d.status = $3)
        AND ($4::boolean = false OR d.status NOT IN ('delivered', 'cancelled'))
      ORDER BY d.created_at DESC LIMIT 300`,
    [restaurantId, branchId, status, activeOnly],
  );
  const counts = await getDb().query<{ status: DeliveryStatus; count: number }>(
    `SELECT status, COUNT(*)::int AS count FROM deliveries WHERE restaurant_id = $1 AND branch_id = $2 GROUP BY status`, [restaurantId, branchId]);
  const countMap: Record<string, number> = {};
  for (const row of counts.rows) countMap[row.status] = Number(row.count);
  ok(res, {
    branchId,
    counts: countMap,
    activeCount: (countMap.pending ?? 0) + (countMap.assigned ?? 0) + (countMap.picked_up ?? 0) + (countMap.on_the_way ?? 0),
    deliveries: rows.rows.map(mapDelivery),
  });
}));

deliveryRouter.post('/deliveries', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = createDeliverySchema.parse(req.body);
  const branchId = resolveBranchScope(req, input.branchId ?? null);
  const db = getDb();
  let orderId = input.orderId ?? null;
  await assertPartner(restaurantId, input.partnerId);
  if (orderId) {
    const order = await db.query<{ id: string; branch_id: string; service_type: string; order_no: string }>(
      `SELECT id, branch_id, service_type, order_no FROM orders WHERE id = $1 AND restaurant_id = $2`, [orderId, restaurantId]);
    if (!order.rows[0]) throw errors.notFound('Order not found');
    if (order.rows[0].branch_id !== branchId) throw errors.badRequest('Order belongs to a different branch');
    const existing = await db.query(`SELECT id FROM deliveries WHERE order_id = $1 AND status <> 'cancelled'`, [orderId]);
    if (existing.rows.length) throw errors.conflict('An active delivery already exists for this order');
  } else {
    if (!input.lines?.length) throw errors.badRequest('Provide an existing orderId or order lines to create a delivery');
    const order = await createOrder({
      restaurantId, branchId, tableId: null,
      customerName: input.customerName ?? null, customerPhone: input.phone,
      source: 'online', serviceType: 'delivery',
      lines: input.lines.map((line) => ({ ...line, variantId: line.variantId ?? null, optionChoiceIds: line.optionChoiceIds ?? [], instructions: line.instructions ?? null })),
      paymentMethod: input.payNow ? (input.paymentMethod ?? 'online') : undefined,
      payAtCounter: !input.payNow,
      notes: input.notes ?? null,
      createdBy: req.ctx.user?.id ?? null,
      idempotencyKey: req.get('idempotency-key') ?? `delivery-${randomUUID()}`,
    });
    orderId = order.id;
  }
  const address = input.address as Record<string, unknown>;
  const partnerId = input.partnerId ?? null;
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO deliveries (restaurant_id, branch_id, order_id, customer_name, phone, address, landmark, delivery_charge, status, partner_id, assigned_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [restaurantId, branchId, orderId, input.customerName ?? null, input.phone, JSON.stringify(address), input.landmark ?? (address.landmark as string | undefined) ?? null,
      input.deliveryCharge ?? 0, partnerId ? 'assigned' : 'pending', partnerId, partnerId ? new Date().toISOString() : null],
  );
  const row = await loadDeliveryRow(restaurantId, inserted.rows[0]!.id);
  await notify({
    restaurantId, branchId, phone: input.phone,
    template: 'delivery.created', title: `Delivery order ${row.order_no}`,
    body: `Your delivery order ${row.order_no} has been placed and will be delivered to ${mapDelivery(row).addressText}.`,
    data: { deliveryId: row.id, orderId: row.order_id, trackingToken: row.tracking_token }, channels: ['in_app'],
  });
  realtime.publish([`branch:${branchId}`, `tenant:${restaurantId}`, `delivery:${row.tracking_token}`, 'public'], 'delivery.created', {
    deliveryId: row.id, orderId: row.order_id, status: row.status,
  });
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'delivery.created', entity: 'delivery', entityId: row.id, after: { orderId: row.order_id, phone: input.phone, status: row.status }, req });
  ok(res, { ...mapDelivery(row), trackUrl: `/track/${row.tracking_token}` }, 201);
}));

deliveryRouter.get('/deliveries/:id', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'delivery id');
  const row = await loadDeliveryRow(restaurantId, id);
  const view = await getOrderView(row.order_id);
  ok(res, {
    ...mapDelivery(row),
    timeline: deliveryTimeline(row),
    trackUrl: `/track/${row.tracking_token}`,
    order: view ? { id: view.id, orderNo: view.orderNo, status: view.status, paymentStatus: view.paymentStatus, totals: view.totals, lines: view.lines } : null,
  });
}));

deliveryRouter.post('/deliveries/:id/assign', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'delivery id');
  const input = z.object({ partnerId: z.string().uuid() }).parse(req.body);
  await assertPartner(restaurantId, input.partnerId);
  const before = await loadDeliveryRow(restaurantId, id);
  if (['delivered', 'cancelled'].includes(before.status)) throw errors.unprocessable(`Cannot assign a ${before.status} delivery`);
  await getDb().query(
    `UPDATE deliveries SET partner_id = $1, status = CASE WHEN status = 'pending' THEN 'assigned' ELSE status END,
            assigned_at = COALESCE(assigned_at, now()) WHERE id = $2 AND restaurant_id = $3`,
    [input.partnerId, id, restaurantId]);
  const row = await loadDeliveryRow(restaurantId, id);
  realtime.publish([`branch:${row.branch_id}`, `tenant:${restaurantId}`, `delivery:${row.tracking_token}`, 'public'], 'delivery.updated', {
    deliveryId: id, status: row.status, partnerId: row.partner_id, partnerName: row.partner_name,
  });
  await audit({ restaurantId, branchId: row.branch_id, actorId: req.ctx.user?.id, action: 'delivery.assigned', entity: 'delivery', entityId: id, before: { partnerId: before.partner_id }, after: { partnerId: input.partnerId }, req });
  ok(res, mapDelivery(row));
}));

deliveryRouter.patch('/deliveries/:id/status', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'delivery id');
  const input = z.object({
    status: z.enum(DELIVERY_STATUSES),
    note: z.string().trim().max(300).optional(),
  }).parse(req.body);
  const before = await loadDeliveryRow(restaurantId, id);
  if (before.status === input.status) return ok(res, mapDelivery(before));
  if (!TRANSITIONS[before.status].includes(input.status)) {
    throw errors.unprocessable(`Cannot move a delivery from ${before.status} to ${input.status}`);
  }
  const db = getDb();
  const sets: string[] = ['status = $1'];
  const params: unknown[] = [input.status];
  if (input.status === 'picked_up') sets.push('picked_at = COALESCE(picked_at, now())');
  if (input.status === 'delivered') sets.push('delivered_at = COALESCE(delivered_at, now())');
  if (input.status === 'assigned') sets.push('assigned_at = COALESCE(assigned_at, now())');
  await db.query(`UPDATE deliveries SET ${sets.join(', ')} WHERE id = $2 AND restaurant_id = $3`, [...params, id, restaurantId]);

  // Keep the underlying order in sync.
  if (input.status === 'delivered') {
    const order = await db.query<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [before.order_id]);
    const current = order.rows[0]?.status;
    if (current && !['completed', 'cancelled'].includes(current)) {
      await updateOrderStatus({
        orderId: before.order_id, restaurantId, branchId: before.branch_id, to: 'completed',
        actorId: req.ctx.user?.id ?? null, actorType: 'staff', note: 'Delivered to customer',
      });
    }
  } else if (input.status === 'cancelled') {
    const order = await db.query<{ status: string }>(`SELECT status FROM orders WHERE id = $1`, [before.order_id]);
    const current = order.rows[0]?.status;
    if (current && !['completed', 'cancelled'].includes(current)) {
      await updateOrderStatus({
        orderId: before.order_id, restaurantId, branchId: before.branch_id, to: 'cancelled',
        actorId: req.ctx.user?.id ?? null, actorType: 'staff', note: `Delivery cancelled${input.note ? `: ${input.note}` : ''}`,
      });
    }
  }
  const row = await loadDeliveryRow(restaurantId, id);
  const notifyChannels: ('in_app' | 'whatsapp')[] = input.status === 'on_the_way' || input.status === 'delivered'
    ? ['in_app', 'whatsapp'] : ['in_app'];
  const extra = input.status === 'delivered' ? ' Enjoy your meal!' : input.status === 'cancelled' ? ' We are sorry for the inconvenience.' : '.';
  await notify({
    restaurantId, branchId: row.branch_id, phone: row.phone, template: `delivery.${input.status}`,
    title: `Delivery ${row.order_no}: ${STATUS_LABELS[input.status]}`,
    body: `Your order ${row.order_no} is now "${STATUS_LABELS[input.status]}"${extra}`,
    data: { deliveryId: id, orderId: row.order_id, status: input.status, trackingToken: row.tracking_token }, channels: notifyChannels,
  });
  realtime.publish([`branch:${row.branch_id}`, `tenant:${restaurantId}`, `delivery:${row.tracking_token}`, 'public'], 'delivery.updated', {
    deliveryId: id, orderId: row.order_id, status: row.status, statusLabel: STATUS_LABELS[row.status],
  });
  await audit({ restaurantId, branchId: row.branch_id, actorId: req.ctx.user?.id, action: 'delivery.status', entity: 'delivery', entityId: id, before: { status: before.status }, after: { status: input.status, note: input.note ?? null }, req });
  ok(res, { ...mapDelivery(row), timeline: deliveryTimeline(row) });
}));

/* ---------------------------------- partners ------------------------------- */
deliveryRouter.get('/partners', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query(
    `SELECT p.*, (SELECT COUNT(*)::int FROM deliveries d WHERE d.partner_id = p.id AND d.status IN ('assigned','picked_up','on_the_way')) AS active_deliveries,
            (SELECT COUNT(*)::int FROM deliveries d WHERE d.partner_id = p.id AND d.status = 'delivered') AS completed_deliveries
       FROM delivery_partners p WHERE p.restaurant_id = $1 ORDER BY p.active DESC, p.name`, [restaurantId]);
  ok(res, rows.rows.map((p: any) => ({
    id: p.id, name: p.name, phone: p.phone, partnerType: p.partner_type, externalRef: p.external_ref, active: Boolean(p.active),
    activeDeliveries: Number(p.active_deliveries ?? 0), completedDeliveries: Number(p.completed_deliveries ?? 0), createdAt: p.created_at,
  })));
}));

deliveryRouter.post('/partners', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().max(20).nullable().optional(),
    partnerType: z.enum(['in_house', 'external']).default('in_house'),
    externalRef: z.string().trim().max(80).nullable().optional(),
    active: z.boolean().optional(),
  }).parse(req.body);
  const inserted = await getDb().query(
    `INSERT INTO delivery_partners (restaurant_id, name, phone, partner_type, external_ref, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [restaurantId, input.name, input.phone ?? null, input.partnerType, input.externalRef ?? null, input.active ?? true]);
  const row = inserted.rows[0] as any;
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'delivery_partner.created', entity: 'delivery_partner', entityId: row.id, after: { name: input.name }, req });
  ok(res, { id: row.id, name: row.name, phone: row.phone, partnerType: row.partner_type, externalRef: row.external_ref, active: Boolean(row.active), createdAt: row.created_at }, 201);
}));
