import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireBranch, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { idempotent } from '../../core/idempotency.js';
import { calcTotals } from '../../core/money.js';
import { notify } from '../../core/notifications.js';
import { createOrder, getOrderView, updateOrderStatus } from '../../core/orders.js';
import { config } from '../../config.js';
import {
  createRazorpayOrder, fetchRazorpayPayment, processPayment, razorpayConfigured, refundPayment, verifyRazorpaySignature,
} from '../../core/payments.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';

export const posRouter = Router();
posRouter.use(authenticate);

const moneyInt = z.number().int();
const lineSchema = z.object({
  menuItemId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  quantity: z.number().int().min(1).max(50),
  optionChoiceIds: z.array(z.string().uuid()).optional(),
  instructions: z.string().max(500).nullable().optional(),
  guestId: z.string().max(120).nullable().optional(),
  unitPriceOverride: moneyInt.min(0).optional(),
});

const createPosOrderSchema = z.object({
  serviceType: z.enum(['dine_in', 'takeaway', 'delivery']),
  tableId: z.string().uuid().nullable().optional(),
  lines: z.array(lineSchema).min(1).max(100),
  couponCode: z.string().max(60).nullable().optional(),
  discountAmount: moneyInt.min(0).optional(),
  customerId: z.string().uuid().nullable().optional(),
  customerPhone: z.string().max(20).nullable().optional(),
  customerName: z.string().max(120).nullable().optional(),
  paymentMethod: z.enum(['cash', 'upi', 'card', 'online', 'store_credit', 'other']).optional(),
  payAtCounter: z.boolean().optional(),
  notes: z.string().max(1000).nullable().optional(),
  idempotencyKey: z.string().min(8).max(200),
});

function parseDateRange(from?: string, to?: string) {
  const out: { from?: string; to?: string } = {};
  if (from) {
    const d = new Date(from);
    if (Number.isNaN(d.getTime())) throw errors.badRequest('Invalid from date');
    out.from = d.toISOString();
  }
  if (to) {
    const d = new Date(to);
    if (Number.isNaN(d.getTime())) throw errors.badRequest('Invalid to date');
    out.to = d.toISOString();
  }
  return out;
}

async function loadOrderOrThrow(orderId: string, restaurantId: string) {
  const db = getDb();
  const row = await db.query<Record<string, unknown>>(
    `SELECT o.*, t.code AS table_code, b.code AS branch_code, b.tax_configuration
       FROM orders o
       LEFT JOIN tables t ON t.id = o.table_id
       JOIN branches b ON b.id = o.branch_id
      WHERE o.id = $1 AND o.restaurant_id = $2`,
    [orderId, restaurantId],
  );
  const order = row.rows[0];
  if (!order) throw errors.notFound('Order not found');
  return order;
}

async function recalcOrderTotals(orderId: string, branchTaxConfig: Record<string, unknown> | null | undefined, actorId?: string | null) {
  const db = getDb();
  const lines = await db.query<{ line_total: number }>('SELECT line_total FROM order_items WHERE order_id = $1', [orderId]);
  const subtotal = lines.rows.reduce((sum, l) => sum + Number(l.line_total ?? 0), 0);
  if (subtotal < 0) throw errors.unprocessable('Order subtotal cannot be negative');
  const orderRow = await db.query<{ discount: number; status: string; restaurant_id: string; branch_id: string }>(
    'SELECT discount, status, restaurant_id, branch_id FROM orders WHERE id = $1',
    [orderId],
  );
  const order = orderRow.rows[0];
  if (!order) throw errors.notFound('Order not found');
  if (['completed', 'cancelled'].includes(String(order.status))) throw errors.unprocessable(`Cannot modify a ${order.status} order`);
  const discount = Math.min(subtotal, Math.max(0, Number(order.discount ?? 0)));
  const taxBps = Number((branchTaxConfig as any)?.taxBps ?? 500);
  const serviceChargeBps = Number((branchTaxConfig as any)?.serviceChargeBps ?? 0);
  const roundOff = (branchTaxConfig as any)?.roundOff !== false;
  const totals = calcTotals({ subtotal, discount, taxBps, serviceChargeBps, roundOff });
  if (totals.total < 0 || totals.tax < 0 || totals.taxable < 0) throw errors.unprocessable('Calculated totals are invalid');
  await db.query(
    `UPDATE orders SET subtotal=$1, discount=$2, taxable=$3, tax=$4, service_charge=$5, rounding=$6, total=$7, updated_at=now() WHERE id=$8`,
    [totals.subtotal, totals.discount, totals.taxable, totals.tax, totals.serviceCharge, totals.rounding, totals.total, orderId],
  );
  return totals;
}

async function flagSuspicious(input: { restaurantId: string; branchId?: string | null; kind: string; subject: string; details: unknown; severity?: number; actorId?: string | null; req?: any }) {
  const db = getDb();
  await db.query(
    `INSERT INTO suspicious_activities (restaurant_id, branch_id, kind, subject, details, severity)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [input.restaurantId, input.branchId ?? null, input.kind, input.subject, JSON.stringify(input.details ?? {}), input.severity ?? 60],
  );
  await audit({
    restaurantId: input.restaurantId,
    branchId: input.branchId ?? null,
    actorId: input.actorId ?? null,
    action: 'security.flagged',
    entity: 'suspicious_activity',
    after: { kind: input.kind, subject: input.subject, details: input.details },
    req: input.req,
  });
}

async function assertOrderMutable(orderId: string, restaurantId: string) {
  const db = getDb();
  const row = await db.query<{ status: string; payment_status: string; branch_id: string }>(
    'SELECT status, payment_status, branch_id FROM orders WHERE id = $1 AND restaurant_id = $2',
    [orderId, restaurantId],
  );
  const order = row.rows[0];
  if (!order) throw errors.notFound('Order not found');
  if (['completed', 'cancelled'].includes(order.status)) throw errors.unprocessable(`Cannot modify a ${order.status} order`);
  return order;
}
posRouter.post('/orders', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_CREATE), (req, res, next) =>
  idempotent('pos.create_order', async (innerReq) => {
    const input = createPosOrderSchema.parse(innerReq.body);
    const restaurantId = requireRestaurant(innerReq);
    const branchId = requireBranch(innerReq);
    const db = getDb();

    // Smart billing: detect duplicate submission (same table, same total-ish lines/amount) within 60s
    if (input.tableId) {
      const lineSig = [...input.lines]
        .map((l) => `${l.menuItemId}:${l.variantId ?? ''}:${l.quantity}:${(l.optionChoiceIds ?? []).slice().sort().join(',')}`)
        .sort()
        .join('|');
      const dup = await db.query<{ id: string; order_no: string; created_at: string }>(
        `SELECT id, order_no, created_at FROM orders
          WHERE restaurant_id = $1 AND branch_id = $2 AND table_id = $3
            AND source = 'pos' AND status NOT IN ('cancelled')
            AND created_at > now() - interval '60 seconds'
          ORDER BY created_at DESC LIMIT 5`,
        [restaurantId, branchId, input.tableId],
      );
      for (const row of dup.rows) {
        const existingLines = await db.query<{ sig: string }>(
          `SELECT string_agg(concat(menu_item_id::text, ':', coalesce(variant_id::text,''), ':', quantity::text, ':', coalesce((
              SELECT string_agg(choice_id::text, ',' ORDER BY choice_id::text) FROM order_item_options oio WHERE oio.order_item_id = oi.id
            ),'')), '|' ORDER BY menu_item_id::text, coalesce(variant_id::text,''), quantity::text) AS sig
             FROM order_items oi WHERE order_id = $1`,
          [row.id],
        );
        if ((existingLines.rows[0]?.sig ?? '') === lineSig) {
          await flagSuspicious({
            restaurantId, branchId, actorId: innerReq.ctx.user?.id,
            kind: 'duplicate_order_submission', subject: row.order_no,
            details: { tableId: input.tableId, existingOrderId: row.id, attemptedWithinSeconds: 60 },
            severity: 70, req: innerReq,
          });
          throw errors.conflict('Duplicate order submission detected for the same table/items within 60 seconds');
        }
      }
    }

    const canOverridePrice = innerReq.ctx.user?.permissions.includes(PERMISSIONS.PRICE_OVERRIDE) || innerReq.ctx.user?.permissions.includes(PERMISSIONS.PLATFORM_ADMIN);
    const canDiscount = innerReq.ctx.user?.permissions.includes(PERMISSIONS.DISCOUNT_APPLY) || innerReq.ctx.user?.permissions.includes(PERMISSIONS.PLATFORM_ADMIN);
    if ((input.discountAmount ?? 0) > 0 && !canDiscount) throw errors.forbidden('Permission denied for discount');
    if (input.lines.some((l) => l.unitPriceOverride !== undefined) && !canOverridePrice) {
      await flagSuspicious({
        restaurantId, branchId, actorId: innerReq.ctx.user?.id,
        kind: 'unauthorized_price_override', subject: 'pos.order.create',
        details: { lines: input.lines.filter((l) => l.unitPriceOverride !== undefined).map((l) => l.menuItemId) },
        severity: 85, req: innerReq,
      });
      throw errors.forbidden('Price override permission required');
    }

    // For price overrides we create order using core then adjust line/totals atomically in our own tx.
    const baseLines = input.lines.map(({ unitPriceOverride: _ignore, ...rest }) => rest);
    const order = await createOrder({
      restaurantId,
      branchId,
      tableId: input.tableId ?? null,
      customerId: input.customerId ?? null,
      customerPhone: input.customerPhone ?? null,
      customerName: input.customerName ?? null,
      source: 'pos',
      serviceType: input.serviceType,
      lines: baseLines,
      couponCode: input.couponCode ?? null,
      discountAmount: input.discountAmount ?? 0,
      paymentMethod: input.paymentMethod,
      payAtCounter: input.payAtCounter,
      notes: input.notes ?? null,
      createdBy: innerReq.ctx.user?.id ?? null,
      idempotencyKey: input.idempotencyKey,
    });

    const overrides = input.lines
      .map((l, idx) => ({ idx, unitPriceOverride: l.unitPriceOverride }))
      .filter((o) => o.unitPriceOverride !== undefined);
    if (overrides.length) {
      const branchRow = await db.query<{ tax_configuration: Record<string, unknown> }>('SELECT tax_configuration FROM branches WHERE id = $1', [branchId]);
      const taxConfig = branchRow.rows[0]?.tax_configuration ?? {};
      await db.transaction(async (tx) => {
        const items = await tx.query<{ id: string; quantity: number; option_price: number; menu_item_id: string }>(
          'SELECT id, quantity, option_price, menu_item_id FROM order_items WHERE order_id = $1 ORDER BY created_at, id',
          [order.id],
        );
        for (const ov of overrides) {
          const item = items.rows[ov.idx];
          const requested = input.lines[ov.idx];
          if (!item || item.menu_item_id !== requested.menuItemId) throw errors.unprocessable('Price override could not be matched to order item');
          const newUnit = Math.round(ov.unitPriceOverride!);
          if (newUnit < 0) throw errors.badRequest('Price override cannot be negative');
          const newLineTotal = (newUnit + Number(item.option_price ?? 0)) * Number(item.quantity);
          await tx.query('UPDATE order_items SET unit_price = $1, line_total = $2 WHERE id = $3', [newUnit, newLineTotal, item.id]);
          await tx.query(
            `INSERT INTO audit_logs (restaurant_id, branch_id, actor_id, actor_type, action, entity, entity_id, before, after, ip, user_agent)
             VALUES ($1,$2,$3,'user','order.price_override','order_item',$4,$5,$6,$7,$8)`,
            [restaurantId, branchId, innerReq.ctx.user?.id ?? null, item.id,
              JSON.stringify({}), JSON.stringify({ menuItemId: requested.menuItemId, unitPrice: newUnit, lineTotal: newLineTotal }),
              innerReq.ip ?? null, innerReq.get('user-agent') ?? null],
          );
        }
        const lines = await tx.query<{ line_total: number }>('SELECT line_total FROM order_items WHERE order_id = $1', [order.id]);
        const subtotal = lines.rows.reduce((s, l) => s + Number(l.line_total ?? 0), 0);
        const discount = Math.min(subtotal, Math.max(0, Math.round(input.discountAmount ?? 0)));
        const totals = calcTotals({
          subtotal, discount,
          taxBps: Number((taxConfig as any)?.taxBps ?? 500),
          serviceChargeBps: Number((taxConfig as any)?.serviceChargeBps ?? 0),
          roundOff: (taxConfig as any)?.roundOff !== false,
        });
        if (totals.total < 0) throw errors.unprocessable('Order total cannot be negative');
        await tx.query(
          `UPDATE orders SET subtotal=$1, discount=$2, taxable=$3, tax=$4, service_charge=$5, rounding=$6, total=$7, updated_at=now() WHERE id=$8`,
          [totals.subtotal, totals.discount, totals.taxable, totals.tax, totals.serviceCharge, totals.rounding, totals.total, order.id],
        );
      });
    }

    const final = await getOrderView(order.id);
    if (!final) throw errors.internal('Order created but could not be loaded');
    if (final.totals.total < 0) {
      await flagSuspicious({ restaurantId, branchId, actorId: innerReq.ctx.user?.id, kind: 'negative_total', subject: final.orderNo, details: { total: final.totals.total }, severity: 90, req: innerReq });
      throw errors.unprocessable('Order total cannot be negative');
    }
    realtime.publish([`branch:${branchId}`, `tenant:${restaurantId}`], 'order.updated', { orderId: final.id, orderNo: final.orderNo, status: final.status, total: final.totals.total });
    return { status: 201, body: { success: true, data: final } };
  })(req, res, next),
);
posRouter.get('/orders', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const status = req.query.status ? String(req.query.status) : undefined;
  const serviceType = req.query.serviceType ? String(req.query.serviceType) : undefined;
  const tableId = req.query.tableId ? String(req.query.tableId) : undefined;
  const customerId = req.query.customerId ? String(req.query.customerId) : undefined;
  const q = req.query.q ? String(req.query.q).trim() : undefined;
  const { from, to } = parseDateRange(req.query.from as string | undefined, req.query.to as string | undefined);
  if (status && !['new','accepted','preparing','ready','served','completed','cancelled'].includes(status)) throw errors.badRequest('Invalid status');
  if (serviceType && !['dine_in','takeaway','delivery'].includes(serviceType)) throw errors.badRequest('Invalid serviceType');

  const where: string[] = ['o.restaurant_id = $1', 'o.branch_id = $2'];
  const params: unknown[] = [restaurantId, branchId];
  const push = (v: unknown) => { params.push(v); return `$${params.length}`; };
  if (status) where.push(`o.status = ${push(status)}`);
  if (serviceType) where.push(`o.service_type = ${push(serviceType)}`);
  if (tableId) where.push(`o.table_id = ${push(parseId(tableId, 'tableId'))}`);
  if (customerId) where.push(`o.customer_id = ${push(parseId(customerId, 'customerId'))}`);
  if (from) where.push(`o.created_at >= ${push(from)}`);
  if (to) where.push(`o.created_at <= ${push(to)}`);
  if (q) {
    const p = push(`%${q}%`);
    where.push(`(o.order_no ILIKE ${p} OR o.customer_name ILIKE ${p} OR o.customer_phone ILIKE ${p} OR coalesce(t.code,'') ILIKE ${p})`);
  }

  const count = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM orders o LEFT JOIN tables t ON t.id = o.table_id WHERE ${where.join(' AND ')}`,
    params,
  );
  const rows = await db.query<Record<string, unknown>>(
    `SELECT o.id, o.order_no, o.public_id, o.service_type, o.source, o.status, o.payment_status,
            o.customer_id, o.customer_name, o.customer_phone, o.total, o.subtotal, o.discount, o.tax, o.service_charge, o.rounding,
            o.created_at, o.updated_at, o.table_id, t.code AS table_code,
            (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.created_at DESC
      LIMIT ${push(limit)} OFFSET ${push(offset)}`,
    params,
  );
  ok(res, {
    items: rows.rows.map((r) => ({
      id: r.id,
      orderNo: r.order_no,
      publicId: r.public_id,
      serviceType: r.service_type,
      source: r.source,
      status: r.status,
      paymentStatus: r.payment_status,
      tableId: r.table_id,
      tableCode: r.table_code,
      customerId: r.customer_id,
      customerName: r.customer_name,
      customerPhone: r.customer_phone,
      itemCount: Number(r.item_count ?? 0),
      totals: { subtotal: Number(r.subtotal), discount: Number(r.discount), tax: Number(r.tax), serviceCharge: Number(r.service_charge), rounding: Number(r.rounding), total: Number(r.total) },
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
    page,
    limit,
    total: Number(count.rows[0]?.count ?? 0),
  });
}));

posRouter.get('/orders/:id', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'order id');
  const order = await getOrderView(id);
  if (!order || order.restaurantId !== restaurantId) throw errors.notFound('Order not found');
  ok(res, order);
}));

posRouter.patch('/orders/:id', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_MODIFY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const id = parseId(req.params.id, 'order id');
  const input = z.object({
    notes: z.string().max(1000).nullable().optional(),
    customerName: z.string().max(120).nullable().optional(),
    customerPhone: z.string().max(20).nullable().optional(),
    customerId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const before = await loadOrderOrThrow(id, restaurantId);
  if (String(before.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  const db = getDb();
  await db.query(
    `UPDATE orders SET
      notes = COALESCE($1, notes),
      customer_name = COALESCE($2, customer_name),
      customer_phone = COALESCE($3, customer_phone),
      customer_id = CASE WHEN $4::boolean THEN $5::uuid ELSE customer_id END,
      updated_at = now()
     WHERE id = $6`,
    [input.notes ?? null, input.customerName ?? null, input.customerPhone ?? null, input.customerId !== undefined, input.customerId ?? null, id],
  );
  const after = await getOrderView(id);
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'order.updated', entity: 'order', entityId: id, before: { notes: before.notes, customerName: before.customer_name, customerPhone: before.customer_phone }, after: input, req });
  realtime.publish([`order:${id}`, `branch:${branchId}`, `tenant:${restaurantId}`], 'order.updated', { orderId: id, changes: input });
  ok(res, after);
}));
async function resolveMenuItemForOrder(order: any, menuItemId: string, variantId?: string | null, optionChoiceIds?: string[]) {
  const db = getDb();
  const itemRows = await db.query<{
    id: string; name: string; base_price: number; available: boolean; dietary: unknown; allergens: unknown; station_id: string | null; prep_minutes: number;
  }>('SELECT id, name, base_price, available, dietary, allergens, station_id, prep_minutes FROM menu_items WHERE id = $1 AND branch_id = $2', [menuItemId, order.branch_id]);
  const item = itemRows.rows[0];
  if (!item) throw errors.badRequest('Menu item not found for this branch');
  if (!item.available) throw errors.unprocessable(`${item.name} is currently unavailable`);
  let variantName: string | null = null;
  let variantDelta = 0;
  if (variantId) {
    const v = await db.query<{ id: string; name: string; price_delta: number; available: boolean; menu_item_id: string }>(
      'SELECT id, name, price_delta, available, menu_item_id FROM menu_variants WHERE id = $1', [variantId],
    );
    const variant = v.rows[0];
    if (!variant || variant.menu_item_id !== item.id || !variant.available) throw errors.badRequest('Invalid variant');
    variantName = variant.name;
    variantDelta = Number(variant.price_delta ?? 0);
  }
  const choiceIds = [...new Set(optionChoiceIds ?? [])];
  const options: { choiceId: string; name: string; priceDelta: number }[] = [];
  if (choiceIds.length) {
    const rows = await db.query<{ id: string; name: string; price_delta: number; available: boolean; option_group_id: string }>(
      'SELECT id, name, price_delta, available, option_group_id FROM option_choices WHERE id = ANY($1::uuid[])', [choiceIds],
    );
    if (rows.rows.length !== choiceIds.length) throw errors.badRequest('Invalid option selection');
    for (const c of rows.rows) {
      if (!c.available) throw errors.badRequest(`Option ${c.name} is unavailable`);
      const g = await db.query<{ menu_item_id: string }>('SELECT menu_item_id FROM option_groups WHERE id = $1', [c.option_group_id]);
      if (g.rows[0]?.menu_item_id !== item.id) throw errors.badRequest('Option does not belong to item');
      options.push({ choiceId: c.id, name: c.name, priceDelta: Number(c.price_delta ?? 0) });
    }
  }
  const optionPrice = options.reduce((s, o) => s + o.priceDelta, 0);
  const unitPrice = Number(item.base_price) + variantDelta + optionPrice;
  return { item, variantName, variantId: variantId ?? null, options, optionPrice, unitPrice, prepSeconds: Number(item.prep_minutes ?? 10) * 60 };
}

posRouter.post('/orders/:id/items', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_MODIFY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const input = z.object({
    menuItemId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    quantity: z.number().int().min(1).max(50),
    optionChoiceIds: z.array(z.string().uuid()).optional(),
    instructions: z.string().max(500).nullable().optional(),
  }).parse(req.body);
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  await assertOrderMutable(orderId, restaurantId);
  const resolved = await resolveMenuItemForOrder(order, input.menuItemId, input.variantId ?? null, input.optionChoiceIds);
  const db = getDb();
  const lineTotal = resolved.unitPrice * input.quantity;
  const inserted = await db.transaction(async (tx) => {
    const row = await tx.query<{ id: string }>(
      `INSERT INTO order_items (order_id, menu_item_id, variant_id, name_snapshot, variant_name, quantity, unit_price, option_price, line_total, instructions, dietary, allergens, status, station_id, prep_seconds, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'new',$13,$14,now()) RETURNING id`,
      [orderId, resolved.item.id, resolved.variantId, resolved.item.name, resolved.variantName, input.quantity, resolved.unitPrice, resolved.optionPrice, lineTotal, input.instructions ?? null,
        JSON.stringify(Array.isArray(resolved.item.dietary) ? resolved.item.dietary : []), JSON.stringify(Array.isArray(resolved.item.allergens) ? resolved.item.allergens : []),
        resolved.item.station_id, resolved.prepSeconds],
    );
    for (const opt of resolved.options) {
      await tx.query('INSERT INTO order_item_options (order_item_id, choice_id, name_snapshot, price_delta) VALUES ($1,$2,$3,$4)', [row.rows[0]!.id, opt.choiceId, opt.name, opt.priceDelta]);
    }
    return row.rows[0]!.id;
  });
  const totals = await recalcOrderTotals(orderId, order.tax_configuration as any, req.ctx.user?.id);
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'order.item_added', entity: 'order_item', entityId: inserted, after: { orderId, menuItemId: input.menuItemId, quantity: input.quantity, lineTotal }, req });
  const view = await getOrderView(orderId);
  realtime.publish([`order:${orderId}`, `branch:${branchId}`, `tenant:${restaurantId}`, `kitchen:${branchId}`], 'order.updated', { orderId, action: 'item_added', itemId: inserted, totals });
  ok(res, view, 201);
}));

posRouter.patch('/orders/:id/items/:itemId', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_MODIFY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const itemId = parseId(req.params.itemId, 'item id');
  const input = z.object({ quantity: z.number().int().min(1).max(50).optional(), instructions: z.string().max(500).nullable().optional() }).parse(req.body);
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  await assertOrderMutable(orderId, restaurantId);
  const db = getDb();
  const itemRow = await db.query<{ id: string; quantity: number; unit_price: number; option_price: number; status: string }>(
    'SELECT id, quantity, unit_price, option_price, status FROM order_items WHERE id = $1 AND order_id = $2', [itemId, orderId],
  );
  const item = itemRow.rows[0];
  if (!item) throw errors.notFound('Order item not found');
  if (item.status === 'served') throw errors.unprocessable('Served item cannot be modified');
  const quantity = input.quantity ?? Number(item.quantity);
  const lineTotal = (Number(item.unit_price) + Number(item.option_price ?? 0)) * quantity;
  await db.query('UPDATE order_items SET quantity=$1, line_total=$2, instructions=COALESCE($3,instructions) WHERE id=$4', [quantity, lineTotal, input.instructions ?? null, itemId]);
  const totals = await recalcOrderTotals(orderId, order.tax_configuration as any, req.ctx.user?.id);
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'order.item_updated', entity: 'order_item', entityId: itemId, before: { quantity: item.quantity }, after: { quantity, instructions: input.instructions ?? undefined }, req });
  const view = await getOrderView(orderId);
  realtime.publish([`order:${orderId}`, `branch:${branchId}`, `tenant:${restaurantId}`], 'order.updated', { orderId, action: 'item_updated', itemId, totals });
  ok(res, view);
}));

posRouter.delete('/orders/:id/items/:itemId', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_MODIFY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const itemId = parseId(req.params.itemId, 'item id');
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  await assertOrderMutable(orderId, restaurantId);
  const db = getDb();
  const itemRow = await db.query<{ id: string; status: string; name_snapshot: string }>('SELECT id, status, name_snapshot FROM order_items WHERE id = $1 AND order_id = $2', [itemId, orderId]);
  const item = itemRow.rows[0];
  if (!item) throw errors.notFound('Order item not found');
  if (item.status === 'served') throw errors.unprocessable('Served item cannot be removed');
  await db.query('DELETE FROM order_item_options WHERE order_item_id = $1', [itemId]);
  await db.query('DELETE FROM order_items WHERE id = $1', [itemId]);
  const remaining = await db.query<{ count: string }>('SELECT count(*)::text AS count FROM order_items WHERE order_id = $1', [orderId]);
  if (Number(remaining.rows[0]?.count ?? 0) === 0) throw errors.unprocessable('Order must have at least one item; cancel the order instead');
  const totals = await recalcOrderTotals(orderId, order.tax_configuration as any, req.ctx.user?.id);
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'order.item_removed', entity: 'order_item', entityId: itemId, before: { name: item.name_snapshot }, req });
  const view = await getOrderView(orderId);
  realtime.publish([`order:${orderId}`, `branch:${branchId}`, `tenant:${restaurantId}`, `kitchen:${branchId}`], 'order.updated', { orderId, action: 'item_removed', itemId, totals });
  ok(res, view);
}));
posRouter.post('/orders/:id/discount', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.DISCOUNT_APPLY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const input = z.object({
    discountAmount: z.number().int().min(0).optional(),
    amount: z.number().int().min(0).optional(),
    couponCode: z.string().trim().max(60).nullable().optional(),
    reason: z.string().max(300).optional(),
  }).parse(req.body);
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  await assertOrderMutable(orderId, restaurantId);
  const db = getDb();
  const subtotal = Number(order.subtotal ?? 0);
  let discountAmount = input.discountAmount ?? input.amount ?? 0;
  if (input.couponCode) {
    const coupon = await db.query<{ type: string; value: number; min_order: number; max_discount: number | null }>(
      `SELECT type, value, min_order, max_discount FROM coupons
        WHERE restaurant_id = $1 AND upper(code) = upper($2) AND active = true
          AND (branch_id IS NULL OR branch_id = $3)
          AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())
          AND min_order <= $4
          AND (usage_limit IS NULL OR used_count < usage_limit)`,
      [restaurantId, input.couponCode, branchId, subtotal],
    );
    const couponRow = coupon.rows[0];
    if (!couponRow) throw errors.unprocessable('Coupon is invalid, expired or not applicable');
    let couponDiscount = couponRow.type === 'percent' ? Math.round((subtotal * Number(couponRow.value)) / 100) : Number(couponRow.value);
    if (couponRow.max_discount != null) couponDiscount = Math.min(couponDiscount, Number(couponRow.max_discount));
    if (discountAmount <= 0) discountAmount = couponDiscount;
    await db.query(`UPDATE coupons SET used_count = used_count + 1 WHERE restaurant_id = $1 AND upper(code) = upper($2) AND (branch_id IS NULL OR branch_id = $3)`, [restaurantId, input.couponCode, branchId]);
    await db.query('UPDATE orders SET coupon_code = $1 WHERE id = $2', [input.couponCode.toUpperCase(), orderId]);
  }
  if (discountAmount > subtotal) {
    await flagSuspicious({ restaurantId, branchId, actorId: req.ctx.user?.id, kind: 'invalid_discount', subject: String(order.order_no), details: { discount: discountAmount, subtotal }, severity: 75, req });
    throw errors.badRequest('Discount cannot exceed subtotal');
  }
  const totals = calcTotals({
    subtotal,
    discount: discountAmount,
    taxBps: Number((order.tax_configuration as any)?.taxBps ?? 500),
    serviceChargeBps: Number((order.tax_configuration as any)?.serviceChargeBps ?? 0),
    roundOff: (order.tax_configuration as any)?.roundOff !== false,
  });
  await db.query(
    `UPDATE orders SET discount=$1, taxable=$2, tax=$3, service_charge=$4, rounding=$5, total=$6, updated_at=now() WHERE id=$7`,
    [totals.discount, totals.taxable, totals.tax, totals.serviceCharge, totals.rounding, totals.total, orderId],
  );
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'order.discount_applied', entity: 'order', entityId: orderId, before: { discount: order.discount }, after: { discount: totals.discount, reason: input.reason ?? null, totals }, req });
  const view = await getOrderView(orderId);
  realtime.publish([`order:${orderId}`, `branch:${branchId}`], 'order.updated', { orderId, action: 'discount_applied', totals });
  ok(res, view);
}));

posRouter.post('/orders/:id/payments', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.PAYMENT_PROCESS), (req, res, next) =>
  idempotent('pos.payment', async (innerReq) => {
    const restaurantId = requireRestaurant(innerReq);
    const branchId = requireBranch(innerReq);
    const orderId = parseId(innerReq.params.id, 'order id');
    const input = z.object({
      amount: z.number().int().positive(),
      method: z.enum(['cash', 'upi', 'card', 'online', 'store_credit', 'other']),
      gatewayRef: z.string().max(200).nullable().optional(),
      reference: z.string().max(200).nullable().optional(),
      metadata: z.record(z.unknown()).optional(),
      idempotencyKey: z.string().min(8).max(200),
    }).parse(innerReq.body);
    const gatewayReference = input.gatewayRef ?? input.reference ?? null;
    const db = getDb();
    const order = await loadOrderOrThrow(orderId, restaurantId);
    if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
    if (String(order.status) === 'cancelled') throw errors.unprocessable('Cannot take payment for a cancelled order');
    if (String(order.payment_status) === 'refunded') throw errors.unprocessable('Order is refunded');
    const paid = await db.query<{ sum: string | null }>(
      `SELECT SUM(amount)::text AS sum FROM payments WHERE order_id = $1 AND status IN ('paid','authorized')`,
      [orderId],
    );
    const paidAmount = Number(paid.rows[0]?.sum ?? 0);
    const balance = Math.max(0, Number(order.total) - paidAmount);
    if (input.amount > balance) {
      await flagSuspicious({
        restaurantId, branchId, actorId: innerReq.ctx.user?.id,
        kind: 'payment_exceeds_balance', subject: String(order.order_no),
        details: { attempted: input.amount, balance, total: order.total, paidAmount },
        severity: 90, req: innerReq,
      });
      throw errors.badRequest(`Payment amount exceeds balance. Balance due: ${balance}`);
    }
    if (input.method === 'store_credit') {
      const customerId = order.customer_id ? String(order.customer_id) : null;
      if (!customerId) throw errors.badRequest('Store credit requires a customer on the order');
      const cust = await db.query<{ store_credit: number }>('SELECT store_credit FROM customers WHERE id = $1 AND restaurant_id = $2', [customerId, restaurantId]);
      const available = Number(cust.rows[0]?.store_credit ?? 0);
      if (available < input.amount) throw errors.unprocessable('Insufficient store credit');
      await db.query('UPDATE customers SET store_credit = store_credit - $1, updated_at = now() WHERE id = $2', [input.amount, customerId]);
      await db.query(
        `INSERT INTO store_credits (restaurant_id, customer_id, amount, reason, reference_type, reference_id) VALUES ($1,$2,$3,$4,'order',$5)`,
        [restaurantId, customerId, -input.amount, `Applied to order ${order.order_no}`, orderId],
      );
    }

    const result = await processPayment({
      restaurantId, branchId, orderId, amount: input.amount, method: input.method,
      gatewayRef: gatewayReference, metadata: { ...(input.metadata ?? {}), idempotencyKey: input.idempotencyKey },
      createdBy: innerReq.ctx.user?.id ?? null, customerId: order.customer_id ? String(order.customer_id) : null,
      customerPhone: order.customer_phone ? String(order.customer_phone) : null, guestId: order.guest_id ? String(order.guest_id) : null,
    });

    if (result.status === 'failed') {
      await flagSuspicious({ restaurantId, branchId, actorId: innerReq.ctx.user?.id, kind: 'payment_failed', subject: String(order.order_no), details: { amount: input.amount, method: input.method }, severity: 40, req: innerReq });
      return { status: 402, body: { success: false, error: { code: 'PAYMENT_FAILED', message: 'Payment could not be completed' }, data: result } };
    }
    const view = await getOrderView(orderId);
    realtime.publish([`order:${orderId}`, `branch:${branchId}`, `tenant:${restaurantId}`], 'payment.updated', { orderId, payment: result, paymentStatus: view?.paymentStatus });
    return { status: 201, body: { success: true, data: { payment: result, order: view } } };
  })(req, res, next),
);

posRouter.get('/orders/:id/payment-gateway', requirePerm(PERMISSIONS.POS_ACCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const orderId = parseId(req.params.id, 'order id');
  await loadOrderOrThrow(orderId, restaurantId);
  const provider = config.integrations.paymentProvider;
  if (provider === 'razorpay' && razorpayConfigured()) {
    return ok(res, { provider: 'razorpay', keyId: config.integrations.razorpayKeyId });
  }
  return ok(res, { provider, configured: false });
}));

posRouter.post('/orders/:id/payments/razorpay/create-order', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.PAYMENT_PROCESS), asyncHandler(async (req, res) => {
  if (config.integrations.paymentProvider !== 'razorpay' || !razorpayConfigured()) {
    throw errors.badRequest('Razorpay is not configured on this server');
  }
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const input = z.object({ amount: z.number().int().positive() }).parse(req.body);
  const db = getDb();
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  if (String(order.status) === 'cancelled') throw errors.unprocessable('Cannot take payment for a cancelled order');
  const paid = await db.query<{ sum: string | null }>(
    `SELECT SUM(amount)::text AS sum FROM payments WHERE order_id = $1 AND status IN ('paid','authorized')`,
    [orderId],
  );
  const balance = Math.max(0, Number(order.total) - Number(paid.rows[0]?.sum ?? 0));
  if (input.amount > balance) {
    throw errors.badRequest(`Payment amount exceeds balance. Balance due: ${balance}`);
  }
  let razorpayOrder;
  try {
    razorpayOrder = await createRazorpayOrder({ amount: input.amount, orderId, restaurantId, branchId });
  } catch (error) {
    throw errors.badRequest(error instanceof Error ? error.message : 'Razorpay order creation failed');
  }
  return ok(res, { razorpayOrderId: razorpayOrder.id, keyId: config.integrations.razorpayKeyId, amount: razorpayOrder.amount, currency: razorpayOrder.currency });
}));

posRouter.post('/orders/:id/payments/razorpay/verify', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.PAYMENT_PROCESS), (req, res, next) =>
  idempotent('pos.payment', async (innerReq) => {
    if (config.integrations.paymentProvider !== 'razorpay' || !razorpayConfigured()) {
      return { status: 400, body: { success: false, error: { code: 'PAYMENT_NOT_CONFIGURED', message: 'Razorpay is not configured on this server' } } };
    }
    const restaurantId = requireRestaurant(innerReq);
    const branchId = requireBranch(innerReq);
    const orderId = parseId(innerReq.params.id, 'order id');
    const input = z.object({
      razorpayOrderId: z.string().min(1).max(200),
      razorpayPaymentId: z.string().min(1).max(200),
      razorpaySignature: z.string().min(1).max(200),
      idempotencyKey: z.string().min(8).max(200),
    }).parse(innerReq.body);
    const verified = verifyRazorpaySignature({
      orderId: input.razorpayOrderId,
      paymentId: input.razorpayPaymentId,
      signature: input.razorpaySignature,
    });
    if (!verified) {
      return { status: 401, body: { success: false, error: { code: 'PAYMENT_VERIFICATION_FAILED', message: 'Razorpay signature verification failed' } } };
    }
    const db = getDb();
    const order = await loadOrderOrThrow(orderId, restaurantId);
    if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
    if (String(order.status) === 'cancelled') throw errors.unprocessable('Cannot take payment for a cancelled order');

    const existing = await db.query<{ id: string; status: string; amount: number; method: string }>(
      `SELECT id, status, amount, method FROM payments WHERE gateway = 'razorpay' AND gateway_ref = $1 AND order_id = $2 AND status IN ('paid','authorized') LIMIT 1`,
      [input.razorpayPaymentId, orderId],
    );
    if (existing.rows[0]) {
      const view = await getOrderView(orderId);
      const row = existing.rows[0];
      return {
        status: 200,
        body: {
          success: true,
          data: {
            payment: { id: row.id, status: row.status, amount: Number(row.amount), method: row.method, gatewayRef: input.razorpayPaymentId },
            order: view,
            duplicate: true,
          },
        },
      };
    }

    let gatewayPayment;
    try {
      gatewayPayment = await fetchRazorpayPayment(input.razorpayPaymentId);
    } catch (error) {
      return {
        status: 502,
        body: { success: false, error: { code: 'PAYMENT_GATEWAY_ERROR', message: error instanceof Error ? error.message : 'Razorpay payment lookup failed' } },
      };
    }
    if (gatewayPayment.orderId !== input.razorpayOrderId) {
      return { status: 400, body: { success: false, error: { code: 'PAYMENT_ORDER_MISMATCH', message: 'Razorpay payment does not belong to this checkout order' } } };
    }
    if (!['captured', 'authorized'].includes(gatewayPayment.status)) {
      return { status: 402, body: { success: false, error: { code: 'PAYMENT_NOT_CAPTURED', message: `Razorpay payment is ${gatewayPayment.status || 'not captured yet'}` } } };
    }
    const paid = await db.query<{ sum: string | null }>(
      `SELECT SUM(amount)::text AS sum FROM payments WHERE order_id = $1 AND status IN ('paid','authorized')`,
      [orderId],
    );
    const balance = Math.max(0, Number(order.total) - Number(paid.rows[0]?.sum ?? 0));
    if (gatewayPayment.amount <= 0 || gatewayPayment.amount > balance) {
      return { status: 400, body: { success: false, error: { code: 'PAYMENT_AMOUNT_INVALID', message: 'Razorpay payment amount does not match the balance due' } } };
    }

    const method = gatewayPayment.method === 'upi' ? 'upi' : gatewayPayment.method === 'card' ? 'card' : 'online';
    const result = await processPayment({
      restaurantId, branchId, orderId, amount: gatewayPayment.amount, method,
      gatewayRef: gatewayPayment.id,
      metadata: {
        idempotencyKey: input.idempotencyKey,
        razorpayOrderId: input.razorpayOrderId,
        ...(gatewayPayment.status === 'authorized' ? { razorpayStatus: 'authorized' } : {}),
      },
      createdBy: innerReq.ctx.user?.id ?? null,
      customerId: order.customer_id ? String(order.customer_id) : null,
      customerPhone: order.customer_phone ? String(order.customer_phone) : null,
      guestId: order.guest_id ? String(order.guest_id) : null,
    });
    if (result.status === 'failed') {
      return { status: 402, body: { success: false, error: { code: 'PAYMENT_FAILED', message: 'Payment could not be recorded' }, data: result } };
    }
    const view = await getOrderView(orderId);
    realtime.publish([`order:${orderId}`, `branch:${branchId}`, `tenant:${restaurantId}`], 'payment.updated', { orderId, payment: result, paymentStatus: view?.paymentStatus });
    return { status: 201, body: { success: true, data: { payment: result, order: view } } };
  })(req, res, next),
);

posRouter.get('/orders/:id/payments', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const orderId = parseId(req.params.id, 'order id');
  const db = getDb();
  const order = await db.query('SELECT id FROM orders WHERE id = $1 AND restaurant_id = $2', [orderId, restaurantId]);
  if (!order.rows[0]) throw errors.notFound('Order not found');
  const rows = await db.query(
    `SELECT p.*, r.id AS refund_id, r.amount AS refund_amount, r.status AS refund_status, r.reason AS refund_reason
       FROM payments p LEFT JOIN refunds r ON r.payment_id = p.id
      WHERE p.order_id = $1 ORDER BY p.created_at DESC`,
    [orderId],
  );
  ok(res, rows.rows);
}));

/* ---------------------------------- refunds --------------------------------- */
posRouter.post('/orders/:id/refunds', requirePerm(PERMISSIONS.REFUND_APPROVE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const input = z.object({
    amount: z.number().int().positive(),
    reason: z.string().trim().max(500).optional(),
    paymentId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const db = getDb();
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  const payments = await db.query<{ id: string; amount: number; status: string; refunded: string | null }>(
    `SELECT p.id, p.amount, p.status,
            (SELECT COALESCE(SUM(r.amount), 0)::text FROM refunds r WHERE r.payment_id = p.id AND r.status = 'processed') AS refunded
       FROM payments p
      WHERE p.order_id = $1 AND p.restaurant_id = $2 AND p.status = 'paid'
      ORDER BY p.created_at DESC`,
    [orderId, restaurantId],
  );
  const candidates = input.paymentId ? payments.rows.filter((p) => p.id === input.paymentId) : payments.rows;
  const payment = candidates.find((p) => Number(p.amount) - Number(p.refunded ?? 0) >= input.amount);
  if (!payment) throw errors.unprocessable('No refundable payment with sufficient balance was found for this order');
  const refundId = await refundPayment({
    paymentId: payment.id, orderId, restaurantId, branchId, amount: input.amount,
    reason: input.reason, requestedBy: req.ctx.user?.id ?? null, approvedBy: req.ctx.user?.id ?? null,
  });
  realtime.publish([`order:${orderId}`, `branch:${branchId}`, `tenant:${restaurantId}`], 'payment.updated', {
    orderId, paymentStatus: 'refunded', refundId, amount: input.amount,
  });
  ok(res, { id: refundId, orderId, paymentId: payment.id, amount: input.amount, status: 'processed', reason: input.reason ?? null }, 201);
}));

/* ------------------------------- bill splitting ----------------------------- */
posRouter.post('/orders/:id/split', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const orderId = parseId(req.params.id, 'order id');
  const input = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('equal'), parts: z.number().int().min(2).max(20) }),
    z.object({ mode: z.literal('custom'), amounts: z.array(z.number().int().positive()).min(2).max(20) }),
  ]).parse(req.body);
  const db = getDb();
  const order = await loadOrderOrThrow(orderId, restaurantId);
  if (String(order.branch_id) !== branchId) throw errors.forbidden('Order belongs to a different branch');
  if (String(order.status) === 'cancelled') throw errors.unprocessable('Cannot split a cancelled order');
  const total = Number(order.total ?? 0);
  let amounts: number[];
  if (input.mode === 'equal') {
    const base = Math.floor(total / input.parts);
    const remainder = total - base * input.parts;
    amounts = Array.from({ length: input.parts }, (_, i) => base + (i < remainder ? 1 : 0));
  } else {
    const sum = input.amounts.reduce((a, b) => a + b, 0);
    if (sum !== total) throw errors.badRequest(`Custom split amounts must add up to the order total (${total})`);
    amounts = input.amounts;
  }
  const splitIds = await db.transaction(async (tx) => {
    const existing = await tx.query<{ id: string }>(`SELECT id FROM bill_splits WHERE order_id = $1 AND status = 'paid'`, [orderId]);
    if (existing.rows.length) throw errors.conflict('This bill has already been settled');
    await tx.query(`DELETE FROM bill_splits WHERE order_id = $1 AND status = 'pending'`, [orderId]);
    const ids: string[] = [];
    for (let i = 0; i < amounts.length; i++) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO bill_splits (restaurant_id, order_id, split_no, amount, status) VALUES ($1,$2,$3,$4,'pending') RETURNING id`,
        [restaurantId, orderId, i + 1, amounts[i]],
      );
      ids.push(inserted.rows[0]!.id);
    }
    return ids;
  });
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'order.split', entity: 'order', entityId: orderId, after: { mode: input.mode, amounts }, req });
  ok(res, {
    orderId, total, mode: input.mode,
    splits: splitIds.map((id, i) => ({ id, splitNo: i + 1, amount: amounts[i], status: 'pending' })),
  }, 201);
}));

/* ------------------------------ customer lookup ----------------------------- */
posRouter.get('/customers/search', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW, PERMISSIONS.CRM_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const term = phone || q;
  if (!term) return ok(res, { customers: [] });
  const rows = await getDb().query(
    `SELECT id, phone, name, email, loyalty_points, store_credit, segment, status
       FROM customers
      WHERE restaurant_id = $1 AND (phone ILIKE $2 OR name ILIKE $2 OR email ILIKE $2)
      ORDER BY updated_at DESC LIMIT 20`,
    [restaurantId, `%${term}%`],
  );
  ok(res, {
    customers: rows.rows.map((c: any) => ({
      id: c.id, phone: c.phone, name: c.name, email: c.email, loyaltyPoints: c.loyalty_points,
      storeCredit: c.store_credit, segment: c.segment, status: c.status,
    })),
  });
}));

/* --------------------------- cash drawer and shifts ------------------------- */
async function currentDrawerState(restaurantId: string, branchId: string, userId?: string) {
  const db = getDb();
  const drawer = await db.query<{ id: string; opened_at: Date; opening_amount: number; opened_by: string }>(
    `SELECT id, opened_at, opening_amount, opened_by FROM cash_drawers
      WHERE restaurant_id = $1 AND branch_id = $2 AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1`,
    [restaurantId, branchId],
  );
  const shift = await db.query<{ id: string; started_at: Date; employee_id: string | null }>(
    `SELECT id, started_at, employee_id FROM shifts
      WHERE restaurant_id = $1 AND branch_id = $2 AND ended_at IS NULL
        AND ($3::uuid IS NULL OR employee_id IN (SELECT id FROM employees WHERE user_id = $3))
      ORDER BY started_at DESC LIMIT 1`,
    [restaurantId, branchId, userId ?? null],
  );
  const since = drawer.rows[0]?.opened_at ?? shift.rows[0]?.started_at ?? null;
  let cashSales = 0;
  let totalSales = 0;
  let orderCount = 0;
  if (since) {
    const totals = await db.query<{ cash: string; total: string; orders: string }>(
      `SELECT COALESCE(SUM(CASE WHEN p.method = 'cash' THEN p.amount ELSE 0 END), 0)::text AS cash,
              COALESCE(SUM(p.amount), 0)::text AS total,
              COALESCE(SUM(CASE WHEN p.method = 'cash' THEN 1 ELSE 0 END), 0)::text AS orders
         FROM payments p
        WHERE p.restaurant_id = $1 AND p.branch_id = $2 AND p.status = 'paid' AND p.paid_at >= $3`,
      [restaurantId, branchId, since],
    );
    cashSales = Number(totals.rows[0]?.cash ?? 0);
    totalSales = Number(totals.rows[0]?.total ?? 0);
    orderCount = Number(totals.rows[0]?.orders ?? 0);
  }
  const d = drawer.rows[0];
  const s = shift.rows[0];
  const openingAmount = Number(d?.opening_amount ?? 0);
  return {
    open: Boolean(d),
    drawerId: d?.id ?? null,
    startedAt: d?.opened_at ?? null,
    openingAmount,
    expectedCash: openingAmount + cashSales,
    balance: openingAmount + cashSales,
    cashSales,
    totalSales,
    orderCount,
    active: Boolean(s),
    shiftId: s?.id ?? null,
    shiftStartedAt: s?.started_at ?? null,
  };
}

posRouter.get('/drawer/current', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  ok(res, await currentDrawerState(restaurantId, branchId, req.ctx.user?.id));
}));

posRouter.post('/drawer/open', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.PAYMENT_PROCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const input = z.object({ openingAmount: z.number().int().min(0).max(100_000_000).default(0), note: z.string().max(300).optional() }).parse(req.body ?? {});
  const db = getDb();
  const existing = await db.query('SELECT id FROM cash_drawers WHERE restaurant_id = $1 AND branch_id = $2 AND closed_at IS NULL', [restaurantId, branchId]);
  if (existing.rows.length) throw errors.conflict('A cash drawer is already open for this branch');
  const inserted = await db.query(
    `INSERT INTO cash_drawers (restaurant_id, branch_id, opened_by, opening_amount, note) VALUES ($1,$2,$3,$4,$5)
     RETURNING id, opened_at, opening_amount, note`,
    [restaurantId, branchId, req.ctx.user!.id, input.openingAmount, input.note ?? null],
  );
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'drawer.opened', entity: 'cash_drawer', entityId: String((inserted.rows[0] as any).id), after: { openingAmount: input.openingAmount }, req });
  ok(res, { ...(await currentDrawerState(restaurantId, branchId, req.ctx.user?.id)), drawer: inserted.rows[0] }, 201);
}));

posRouter.post('/drawer/close', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.PAYMENT_PROCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const input = z.object({ closingAmount: z.number().int().min(0).max(100_000_000).optional(), note: z.string().max(300).optional() }).parse(req.body ?? {});
  const db = getDb();
  const drawer = await db.query<{ id: string }>(
    `SELECT id FROM cash_drawers WHERE restaurant_id = $1 AND branch_id = $2 AND closed_at IS NULL ORDER BY opened_at DESC LIMIT 1`,
    [restaurantId, branchId],
  );
  if (!drawer.rows[0]) throw errors.conflict('No open cash drawer for this branch');
  const before = await currentDrawerState(restaurantId, branchId, req.ctx.user?.id);
  const closingAmount = input.closingAmount ?? before.expectedCash;
  await db.query(
    `UPDATE cash_drawers SET closing_amount = $1, closed_by = $2, closed_at = now(), note = COALESCE($3, note) WHERE id = $4`,
    [closingAmount, req.ctx.user!.id, input.note ?? null, drawer.rows[0].id],
  );
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id, action: 'drawer.closed', entity: 'cash_drawer', entityId: drawer.rows[0].id,
    after: { closingAmount, expectedCash: before.expectedCash, variance: closingAmount - before.expectedCash }, req,
  });
  ok(res, {
    ...(await currentDrawerState(restaurantId, branchId, req.ctx.user?.id)),
    closed: true, drawerId: drawer.rows[0].id, closingAmount, expectedCash: before.expectedCash,
    variance: closingAmount - before.expectedCash,
  });
}));

async function employeeIdForUser(restaurantId: string, userId: string): Promise<string | null> {
  const rows = await getDb().query<{ id: string }>(
    `SELECT id FROM employees WHERE restaurant_id = $1 AND user_id = $2 AND status = 'active' ORDER BY joined_at LIMIT 1`,
    [restaurantId, userId],
  );
  return rows.rows[0]?.id ?? null;
}

posRouter.post('/shifts/start', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_CREATE, PERMISSIONS.WAITER_ACCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const db = getDb();
  const employeeId = await employeeIdForUser(restaurantId, req.ctx.user!.id);
  const open = await db.query<{ id: string }>(
    `SELECT id FROM shifts WHERE restaurant_id = $1 AND branch_id = $2 AND ended_at IS NULL
        AND ((employee_id = $3) OR ($3::uuid IS NULL AND started_at > now() - interval '16 hours'))
      LIMIT 1`,
    [restaurantId, branchId, employeeId],
  );
  if (open.rows.length) throw errors.conflict('A shift is already active');
  const inserted = await db.query(
    `INSERT INTO shifts (restaurant_id, branch_id, employee_id) VALUES ($1,$2,$3)
     RETURNING id, employee_id, started_at, ended_at, sales_total, order_count`,
    [restaurantId, branchId, employeeId],
  );
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'shift.started', entity: 'shift', entityId: String((inserted.rows[0] as any).id), req });
  ok(res, { shift: inserted.rows[0], ...(await currentDrawerState(restaurantId, branchId, req.ctx.user?.id)) }, 201);
}));

posRouter.post('/shifts/end', requirePerm(PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_CREATE, PERMISSIONS.WAITER_ACCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const db = getDb();
  const employeeId = await employeeIdForUser(restaurantId, req.ctx.user!.id);
  const open = await db.query<{ id: string; started_at: Date }>(
    `SELECT id, started_at FROM shifts WHERE restaurant_id = $1 AND branch_id = $2 AND ended_at IS NULL
        AND ((employee_id = $3) OR ($3::uuid IS NULL AND started_at > now() - interval '16 hours'))
      ORDER BY started_at DESC LIMIT 1`,
    [restaurantId, branchId, employeeId],
  );
  if (!open.rows[0]) throw errors.conflict('No active shift to end');
  const stats = await db.query<{ total: number; count: number }>(
    `SELECT COALESCE(SUM(total), 0)::int AS total, COUNT(*)::int AS count FROM orders
      WHERE restaurant_id = $1 AND branch_id = $2 AND created_by = $3 AND status <> 'cancelled' AND created_at >= $4`,
    [restaurantId, branchId, req.ctx.user!.id, open.rows[0].started_at],
  );
  const updated = await db.query(
    `UPDATE shifts SET ended_at = now(), sales_total = $2, order_count = $3 WHERE id = $1
     RETURNING id, employee_id, started_at, ended_at, sales_total, order_count`,
    [open.rows[0].id, Number(stats.rows[0]?.total ?? 0), Number(stats.rows[0]?.count ?? 0)],
  );
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'shift.ended', entity: 'shift', entityId: open.rows[0].id, req });
  ok(res, { shift: updated.rows[0], ...(await currentDrawerState(restaurantId, branchId, req.ctx.user?.id)) });
}));
