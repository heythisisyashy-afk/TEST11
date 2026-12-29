import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { authenticate, requirePerm } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { requireBranch, requireRestaurant } from '../../core/context.js';
import { getDb } from '../../db/index.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, parseId } from '../../core/http.js';
import { getOrderView } from '../../core/orders.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';

export const waiterRouter = Router();

const tableStatusSchema = z.enum(['available', 'occupied', 'reserved', 'cleaning', 'disabled']);
const requestStatusSchema = z.enum(['pending', 'accepted', 'resolved', 'cancelled']);

/**
 * Split payload is intentionally tolerant: bill split rows (created by POS) take priority when
 * present; otherwise an equal split is derived from the live order lines.
 */
const splitSchema = z.object({
  mode: z.enum(['equal', 'item', 'custom']).default('equal'),
  parts: z.number().int().min(2).max(20).optional(),
  amounts: z.array(z.number().int().nonnegative()).min(2).max(20).optional(),
  lineIds: z.array(z.string().uuid()).min(1).optional(),
});

async function managerId(restaurantId: string, branchId: string): Promise<string | null> {
  const result = await getDb().query<{ id: string }>(
    `SELECT DISTINCT u.id FROM user_roles ur
       JOIN users u ON u.id = ur.user_id AND u.status = 'active'
       JOIN roles r ON r.id = ur.role_id
      WHERE ur.restaurant_id = $1 AND r.code IN ('manager', 'owner')
        AND (ur.branch_id IS NULL OR ur.branch_id = $2) LIMIT 1`,
    [restaurantId, branchId],
  );
  return result.rows[0]?.id ?? null;
}

async function publishRequest(restaurantId: string, branchId: string, event: string, payload: Record<string, unknown>) {
  realtime.publish(
    [`branch:${branchId}`, `tenant:${restaurantId}`, `user:${payload.assignedTo ?? ''}`],
    'waiter.request',
    { ...payload, event },
  );
}

waiterRouter.use(authenticate, requirePerm(PERMISSIONS.WAITER_ACCESS, PERMISSIONS.TABLE_MANAGE));

waiterRouter.get('/tables', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const db = getDb();
  const tables = await db.query(
    `SELECT t.id, t.code, t.label, t.seats, t.section, t.status,
       COUNT(DISTINCT o.id) FILTER (WHERE o.status NOT IN ('completed','cancelled'))::int AS active_orders,
       COALESCE(SUM(o.total) FILTER (WHERE o.status NOT IN ('cancelled')), 0)::int AS order_total,
       COALESCE(jsonb_agg(jsonb_build_object('id', o.id, 'orderNo', o.order_no, 'status', o.status, 'total', o.total))
         FILTER (WHERE o.id IS NOT NULL), '[]'::jsonb) AS orders
       FROM tables t
       LEFT JOIN orders o ON o.table_id = t.id AND o.restaurant_id = $1 AND o.branch_id = $2
      WHERE t.restaurant_id = $1 AND t.branch_id = $2 AND t.is_active = true
      GROUP BY t.id ORDER BY t.code`,
    [restaurantId, branchId],
  );
  const tableIds = tables.rows.map((t) => String(t.id));
  const guests = tableIds.length
    ? await db.query<Record<string, unknown>>(
        `SELECT DISTINCT ON (table_id, guest_id) table_id, guest_id, created_at
           FROM qr_sessions WHERE table_id = ANY($1::uuid[]) AND restaurant_id = $2
          ORDER BY table_id, guest_id, created_at DESC`,
        [tableIds, restaurantId],
      )
    : { rows: [] as Record<string, unknown>[] };
  const guestsByTable = new Map<string, string[]>();
  for (const guest of guests.rows) {
    const key = String(guest.table_id);
    const list = guestsByTable.get(key) ?? [];
    list.push(String(guest.guest_id));
    guestsByTable.set(key, list);
  }
  ok(res, tables.rows.map((table) => ({
    ...table,
    guests: guestsByTable.get(String(table.id)) ?? [],
  })));
}));

waiterRouter.patch('/tables/:id/status', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const tableId = parseId(req.params.id, 'tableId');
  const status = tableStatusSchema.parse(req.body?.status);
  const db = getDb();
  const before = await db.query(
    'SELECT status FROM tables WHERE id = $1 AND restaurant_id = $2 AND branch_id = $3',
    [tableId, restaurantId, branchId],
  );
  if (!before.rows.length) throw errors.notFound('Table not found');
  await db.query('UPDATE tables SET status = $1 WHERE id = $2', [status, tableId]);
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.table.status', entity: 'table', entityId: tableId,
    before: { status: before.rows[0].status }, after: { status },
  });
  realtime.publish([`branch:${branchId}`, `table:${tableId}`, `tenant:${restaurantId}`], 'table.status', { tableId, status });
  ok(res, { tableId, status });
}));

waiterRouter.post('/tables/:id/transfer', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const sourceTableId = parseId(req.params.id, 'tableId');
  const body = z.object({
    targetTableId: z.string().uuid(),
    orderId: z.string().uuid().optional(),
  }).parse(req.body);
  const db = getDb();
  const source = await db.query<{ id: string; code: string; status: string }>(
    'SELECT id, code, status FROM tables WHERE id = $1 AND restaurant_id = $2 AND branch_id = $3',
    [sourceTableId, restaurantId, branchId],
  );
  const target = await db.query<{ id: string; code: string; status: string }>(
    'SELECT id, code, status FROM tables WHERE id = $1 AND restaurant_id = $2 AND branch_id = $3 AND is_active = true',
    [body.targetTableId, restaurantId, branchId],
  );
  if (!source.rows.length || !target.rows.length) throw errors.notFound('Table not found');
  const sourceRow = source.rows[0]!;
  const targetRow = target.rows[0]!;
  const orders = await db.query<{ id: string; order_no: string; status: string }>(
    `SELECT id, order_no, status FROM orders
      WHERE restaurant_id = $1 AND branch_id = $2 AND table_id = $3
        AND status NOT IN ('completed','cancelled') ${body.orderId ? 'AND id = $4' : ''}
      ORDER BY created_at`,
    body.orderId ? [restaurantId, branchId, sourceTableId, body.orderId] : [restaurantId, branchId, sourceTableId],
  );
  if (body.orderId && !orders.rows.length) throw errors.notFound('Active order not found on source table');
  await db.transaction(async (tx) => {
    for (const order of orders.rows) {
      await tx.query('UPDATE orders SET table_id = $1, updated_at = now() WHERE id = $2', [targetRow.id, order.id]);
      await tx.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, actor_type, note)
         VALUES ($1, $2, $2, $3, 'waiter', $4)`,
        [order.id, order.status, req.ctx.user?.id ?? null, `Table transfer ${sourceRow.code} -> ${targetRow.code}`],
      );
    }
    if (orders.rows.length) await tx.query(`UPDATE tables SET status = 'occupied' WHERE id = $1`, [targetRow.id]);
    await tx.query(`UPDATE tables SET status = 'available' WHERE id = $1`, [sourceTableId]);
  });
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.table.transfer', entity: 'table', entityId: sourceTableId,
    before: { tableId: sourceTableId, status: sourceRow.status },
    after: { tableId: targetRow.id, orderIds: orders.rows.map((o) => o.id) },
  });
  const payload = { sourceTableId, targetTableId: targetRow.id, orderIds: orders.rows.map((o) => o.id) };
  realtime.publish([`branch:${branchId}`, `table:${sourceTableId}`, `table:${targetRow.id}`, `tenant:${restaurantId}`], 'table.transfer', payload);
  for (const order of orders.rows) realtime.publish(`order:${order.id}`, 'order.status', { orderId: order.id, tableId: targetRow.id });
  ok(res, payload);
}));

waiterRouter.post('/tables/merge', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const body = z.object({
    tableIds: z.array(z.string().uuid()).min(2).max(10),
    primaryTableId: z.string().uuid(),
  }).parse(req.body);
  if (!body.tableIds.includes(body.primaryTableId)) throw errors.badRequest('primaryTableId must be one of tableIds');
  const db = getDb();
  const tables = await db.query<{ id: string; code: string }>(
    `SELECT id, code FROM tables WHERE id = ANY($1::uuid[]) AND restaurant_id = $2 AND branch_id = $3 AND is_active = true`,
    [body.tableIds, restaurantId, branchId],
  );
  if (tables.rows.length !== new Set(body.tableIds).size) throw errors.notFound('One or more tables are invalid');
  const orders = await db.query<{
    id: string; order_no: string; table_id: string; status: string; subtotal: number; discount: number; taxable: number;
    tax: number; service_charge: number; rounding: number; total: number;
  }>(
    `SELECT id, order_no, table_id, status, subtotal, discount, taxable, tax, service_charge, rounding, total
       FROM orders WHERE restaurant_id = $1 AND branch_id = $2 AND table_id = ANY($3::uuid[])
         AND status NOT IN ('completed','cancelled') ORDER BY created_at, id`,
    [restaurantId, branchId, body.tableIds],
  );
  if (!orders.rows.length) throw errors.notFound('No active orders to merge');
  const primary = orders.rows.find((o) => o.table_id === body.primaryTableId) ?? null;
  if (!primary) throw errors.notFound('No active order on the primary table');
  const secondary = orders.rows.filter((o) => o.id !== primary.id);
  const sum = (key: 'subtotal' | 'discount' | 'taxable' | 'tax' | 'service_charge' | 'rounding' | 'total') =>
    orders.rows.reduce((total, order) => total + Number(order[key] ?? 0), 0);
  const totals = {
    subtotal: sum('subtotal'), discount: sum('discount'), taxable: sum('taxable'),
    tax: sum('tax'), serviceCharge: sum('service_charge'), rounding: sum('rounding'), total: sum('total'),
  };
  await db.transaction(async (tx) => {
    for (const order of secondary) {
      await tx.query(`UPDATE order_items SET order_id = $1 WHERE order_id = $2`, [primary.id, order.id]);
      await tx.query(
        `UPDATE orders SET status = 'cancelled', cancelled_at = now(), updated_at = now(),
           notes = COALESCE(notes, '') || $2 WHERE id = $1`,
        [order.id, ` | Merged into ${primary.order_no}`],
      );
      await tx.query(
        `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, actor_type, note)
         VALUES ($1, $2, 'cancelled', $3, 'waiter', $4)`,
        [order.id, order.status, req.ctx.user?.id ?? null, `Merged into ${primary.order_no}`],
      );
    }
    await tx.query(
      `UPDATE orders SET subtotal = $2, discount = $3, taxable = $4, tax = $5, service_charge = $6,
         rounding = $7, total = $8, updated_at = now(),
         notes = COALESCE(notes, '') || $9 WHERE id = $1`,
      [primary.id, totals.subtotal, totals.discount, totals.taxable, totals.tax, totals.serviceCharge,
        totals.rounding, totals.total, ` | Merged tables: ${tables.rows.map((t) => t.code).join(', ')}`],
    );
    for (const tableId of body.tableIds) {
      if (tableId === body.primaryTableId) continue;
      await tx.query(
        `UPDATE tables SET status = 'available' WHERE id = $1 AND NOT EXISTS (
           SELECT 1 FROM orders WHERE table_id = $1 AND status NOT IN ('completed','cancelled'))`,
        [tableId],
      );
    }
    await tx.query(`UPDATE tables SET status = 'occupied' WHERE id = $1`, [body.primaryTableId]);
  });
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.table.merge', entity: 'order', entityId: primary.id,
    before: { tableIds: body.tableIds, orderIds: orders.rows.map((o) => o.id) },
    after: { primaryOrderId: primary.id, totals },
  });
  const payload = { primaryOrderId: primary.id, mergedOrderIds: secondary.map((o) => o.id), totals };
  realtime.publish([`branch:${branchId}`, `tenant:${restaurantId}`], 'table.merge', payload);
  realtime.publish(`order:${primary.id}`, 'order.status', { orderId: primary.id, merged: true });
  ok(res, payload);
}));

waiterRouter.post('/tables/:id/split', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const tableId = parseId(req.params.id, 'tableId');
  const body = splitSchema.parse(req.body ?? {});
  const db = getDb();
  const order = await db.query<{ id: string; order_no: string; total: number }>(
    `SELECT id, order_no, total FROM orders WHERE restaurant_id = $1 AND branch_id = $2 AND table_id = $3
      AND status NOT IN ('completed','cancelled') ORDER BY created_at DESC LIMIT 1`,
    [restaurantId, branchId, tableId],
  );
  if (!order.rows.length) throw errors.notFound('No active order on this table');
  const active = order.rows[0];
  const existing = await db.query<{ id: string; split_no: number; amount: number; status: string }>(
    `SELECT id, split_no, amount, status FROM bill_splits WHERE restaurant_id = $1 AND order_id = $2 ORDER BY split_no`,
    [restaurantId, active.id],
  );
  if (existing.rows.length) {
    await audit({
      restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
      action: 'waiter.table.split', entity: 'order', entityId: active.id,
      after: { source: 'bill_splits', splits: existing.rows },
    });
    ok(res, { orderId: active.id, source: 'bill_splits', splits: existing.rows });
    return;
  }
  const parts = body.parts ?? body.amounts?.length ?? 2;
  const amounts = body.amounts ?? Array.from({ length: parts }, () => Math.floor(active.total / parts))
    .map((amount, index) => index === parts - 1 ? amount + (active.total - Math.floor(active.total / parts) * parts) : amount);
  if (amounts.reduce((sum, amount) => sum + amount, 0) !== active.total) {
    throw errors.badRequest('Split amounts must add up to the order total');
  }
  const created = await db.transaction(async (tx) => {
    const inserts: { id: string; split_no: number; amount: number }[] = [];
    for (let index = 0; index < amounts.length; index += 1) {
      const result = await tx.query<{ id: string }>(
        `INSERT INTO bill_splits (restaurant_id, order_id, split_no, amount, status) VALUES ($1,$2,$3,$4,'pending') RETURNING id`,
        [restaurantId, active.id, index + 1, amounts[index]],
      );
      inserts.push({ id: result.rows[0].id, split_no: index + 1, amount: amounts[index] });
    }
    if (body.lineIds?.length) {
      const lines = await tx.query<{ id: string }>(
        `SELECT id FROM order_items WHERE order_id = $1 AND id = ANY($2::uuid[])`, [active.id, body.lineIds],
      );
      for (const split of inserts) {
        for (const line of lines.rows) {
          await tx.query(`INSERT INTO bill_split_items (split_id, order_item_id, quantity) VALUES ($1,$2,1)`, [split.id, line.id]);
        }
      }
    }
    return inserts;
  });
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.table.split', entity: 'order', entityId: active.id,
    after: { source: 'computed', mode: body.mode, splits: created },
  });
  ok(res, { orderId: active.id, source: 'computed', splits: created });
}));

async function ordersForWaiter(restaurantId: string, branchId: string, status?: string, tableId?: string) {
  const db = getDb();
  const result = await db.query<{ id: string }>(
    `SELECT o.id FROM orders o
      WHERE o.restaurant_id = $1 AND o.branch_id = $2
        AND ($3::text IS NULL OR o.status = $3) AND ($4::uuid IS NULL OR o.table_id = $4)
      ORDER BY o.created_at DESC LIMIT 200`,
    [restaurantId, branchId, status ?? null, tableId ?? null],
  );
  const views = [];
  for (const row of result.rows) {
    const view = await getOrderView(row.id);
    if (view) views.push(view);
  }
  return views;
}

waiterRouter.get('/orders', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const status = req.query.status ? z.enum(['new', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled']).parse(String(req.query.status)) : undefined;
  const tableId = req.query.tableId ? parseId(String(req.query.tableId), 'tableId') : undefined;
  ok(res, await ordersForWaiter(restaurantId, branchId, status, tableId));
}));

waiterRouter.get('/requests', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const status = req.query.status ? requestStatusSchema.parse(String(req.query.status)) : undefined;
  const assignedOnly = req.query.assignedOnly === 'true';
  const result = await getDb().query(
    `SELECT sr.*, t.code AS table_code, t.label AS table_label, u.name AS assignee_name
       FROM service_requests sr
       LEFT JOIN tables t ON t.id = sr.table_id
       LEFT JOIN users u ON u.id = sr.assigned_to
      WHERE sr.restaurant_id = $1 AND sr.branch_id = $2
        AND ($3::text IS NULL OR sr.status = $3)
        AND ($4::boolean IS FALSE OR sr.assigned_to = $5)
      ORDER BY sr.created_at DESC LIMIT 200`,
    [restaurantId, branchId, status ?? null, assignedOnly, req.ctx.user?.id ?? null],
  );
  ok(res, result.rows);
}));

async function advanceRequest(req: Parameters<typeof requireRestaurant>[0], target: 'accepted' | 'resolved') {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const requestId = parseId(req.params.id, 'requestId');
  const db = getDb();
  const current = await db.query<{ status: string; request_type: string; table_id: string | null; assigned_to: string | null }>(
    `SELECT status, request_type, table_id, assigned_to FROM service_requests
      WHERE id = $1 AND restaurant_id = $2 AND branch_id = $3`,
    [requestId, restaurantId, branchId],
  );
  const row = current.rows[0];
  if (!row) throw errors.notFound('Service request not found');
  if (row.status !== 'pending' && !(target === 'resolved' && row.status === 'accepted')) {
    throw errors.unprocessable(`Request is already ${row.status}`);
  }
  if (target === 'accepted' && row.assigned_to && row.assigned_to !== req.ctx.user?.id && !req.ctx.user?.permissions.includes(PERMISSIONS.WAITER_ACCESS)) {
    // Waiters may claim unassigned requests; assigned requests remain with their assignee.
    throw errors.forbidden('Request is assigned to another staff member');
  }
  await db.query(
    `UPDATE service_requests SET status = $1, assigned_to = COALESCE(assigned_to, $2),
       accepted_at = COALESCE(accepted_at, CASE WHEN $1 = 'accepted' THEN now() END),
       resolved_at = CASE WHEN $1 = 'resolved' THEN now() END
     WHERE id = $3`,
    [target, req.ctx.user?.id ?? null, requestId],
  );
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: `waiter.request.${target}`, entity: 'service_request', entityId: requestId,
    before: { status: row.status }, after: { status: target },
  });
  const payload = { requestId, status: target, requestType: row.request_type, tableId: row.table_id, assignedTo: row.assigned_to ?? req.ctx.user?.id ?? null };
  await publishRequest(restaurantId, branchId, target, payload);
  return payload;
}

waiterRouter.post('/requests/:id/accept', asyncHandler(async (req, res) => {
  ok(res, await advanceRequest(req, 'accepted'));
}));

waiterRouter.post('/requests/:id/resolve', asyncHandler(async (req, res) => {
  ok(res, await advanceRequest(req, 'resolved'));
}));

waiterRouter.post('/assistance', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const body = z.object({
    tableId: z.string().uuid().optional().nullable(),
    note: z.string().trim().min(1).max(1000),
  }).parse(req.body);
  const assignedTo = await managerId(restaurantId, branchId);
  const inserted = await getDb().query<{
    id: string; request_type: string; status: string; assigned_to: string | null; created_at: Date;
  }>(
    `INSERT INTO service_requests (restaurant_id, branch_id, table_id, request_type, note, status, assigned_to, created_by)
     VALUES ($1,$2,$3,'assistance',$4,'pending',$5,$6)
     RETURNING id, request_type, status, assigned_to, created_at`,
    [restaurantId, branchId, body.tableId ?? null, body.note, assignedTo, req.ctx.user?.id ?? null],
  );
  const request = inserted.rows[0];
  await notify({
    restaurantId,
    branchId,
    userId: assignedTo,
    template: 'assistance.requested',
    title: 'Manager assistance requested',
    body: body.note,
    data: { requestId: request.id, tableId: body.tableId ?? null },
    channels: ['in_app', 'browser'],
  });
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.assistance', entity: 'service_request', entityId: request.id, after: request,
  });
  await publishRequest(restaurantId, branchId, 'created', {
    requestId: request.id, requestType: 'assistance', status: 'pending', tableId: body.tableId ?? null, assignedTo,
  });
  ok(res, request, 201);
}));

async function employeeFor(req: Parameters<typeof requireRestaurant>[0], restaurantId: string, branchId: string) {
  const employee = await getDb().query<{ id: string }>(
    `SELECT id FROM employees WHERE restaurant_id = $1 AND user_id = $2
       AND (branch_id IS NULL OR branch_id = $3) AND status = 'active' LIMIT 1`,
    [restaurantId, req.ctx.user?.id ?? '', branchId],
  );
  if (!employee.rows.length) throw errors.forbidden('No active employee record for this account');
  return employee.rows[0].id;
}

waiterRouter.post('/attendance/check-in', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const employeeId = await employeeFor(req, restaurantId, branchId);
  const db = getDb();
  const open = await db.query<{ id: string }>(
    `SELECT id FROM shifts WHERE restaurant_id = $1 AND branch_id = $2 AND employee_id = $3 AND ended_at IS NULL
      ORDER BY started_at DESC LIMIT 1`,
    [restaurantId, branchId, employeeId],
  );
  if (open.rows.length) throw errors.conflict('A shift is already open');
  const inserted = await db.query<{ id: string; employee_id: string; started_at: Date; ended_at: Date | null }>(
    `INSERT INTO shifts (restaurant_id, branch_id, employee_id) VALUES ($1,$2,$3)
     RETURNING id, employee_id, started_at, ended_at`,
    [restaurantId, branchId, employeeId],
  );
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.attendance.check_in', entity: 'shift', entityId: inserted.rows[0].id,
  });
  ok(res, inserted.rows[0], 201);
}));

waiterRouter.post('/attendance/check-out', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const employeeId = await employeeFor(req, restaurantId, branchId);
  const db = getDb();
  const open = await db.query<{ id: string; started_at: Date }>(
    `SELECT id, started_at FROM shifts WHERE restaurant_id = $1 AND branch_id = $2 AND employee_id = $3
      AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`,
    [restaurantId, branchId, employeeId],
  );
  if (!open.rows.length) throw errors.conflict('No open shift to close');
  const stats = await db.query<{ total: number; count: number }>(
    `SELECT COALESCE(SUM(total), 0)::int AS total, COUNT(*)::int AS count
       FROM orders WHERE restaurant_id = $1 AND branch_id = $2 AND created_by = $3 AND created_at >= $4`,
    [restaurantId, branchId, req.ctx.user?.id ?? '', open.rows[0].started_at],
  );
  const updated = await db.query<{ id: string; employee_id: string; started_at: Date; ended_at: Date; sales_total: number; order_count: number }>(
    `UPDATE shifts SET ended_at = now(), sales_total = $2, order_count = $3 WHERE id = $1
     RETURNING id, employee_id, started_at, ended_at, sales_total, order_count`,
    [open.rows[0].id, Number(stats.rows[0]?.total ?? 0), Number(stats.rows[0]?.count ?? 0)],
  );
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, req,
    action: 'waiter.attendance.check_out', entity: 'shift', entityId: open.rows[0].id, after: updated.rows[0],
  });
  ok(res, updated.rows[0]);
}));

waiterRouter.get('/sales', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const range = req.query.range === '7d' ? 7 : req.query.range === '90d' ? 90 : 30;
  const result = await getDb().query(
    `SELECT u.id AS user_id, u.name AS waiter_name, COUNT(o.id)::int AS orders,
       COALESCE(SUM(o.total), 0)::int AS sales_minor
       FROM orders o JOIN users u ON u.id = o.created_by
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.status <> 'cancelled'
        AND o.created_at >= now() - ($3::int || ' days')::interval
      GROUP BY u.id, u.name ORDER BY sales_minor DESC`,
    [restaurantId, branchId, range],
  );
  ok(res, { rangeDays: range, waiters: result.rows });
}));
