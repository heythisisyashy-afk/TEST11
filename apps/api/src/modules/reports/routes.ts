import { Router, type Request } from 'express';
import { PERMISSIONS } from '@restro/shared';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireBranch, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok } from '../../core/http.js';
import { getDb } from '../../db/index.js';

export const reportsRouter = Router();
reportsRouter.use(authenticate);

function parseRange(req: Request, defaultDays = 30): { from: string; to: string } {
  const now = new Date();
  let from = new Date(now.getTime() - defaultDays * 86_400_000);
  let to = new Date(now.getTime() + 60_000);
  const fromRaw = typeof req.query.from === 'string' && req.query.from ? req.query.from : null;
  const toRaw = typeof req.query.to === 'string' && req.query.to ? req.query.to : null;
  if (fromRaw) {
    const d = new Date(fromRaw);
    if (Number.isNaN(d.getTime())) throw errors.badRequest('Invalid from date');
    from = d;
  }
  if (toRaw) {
    const d = new Date(toRaw);
    if (Number.isNaN(d.getTime())) throw errors.badRequest('Invalid to date');
    // Date-only upper bounds are inclusive of the entire day.
    if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) d.setUTCDate(d.getUTCDate() + 1);
    to = d;
  }
  if (from > to) throw errors.badRequest('"from" must be before "to"');
  return { from: from.toISOString(), to: to.toISOString() };
}

/* ---------------------------------- shifts ---------------------------------- */
reportsRouter.get('/shifts', requirePerm(PERMISSIONS.REPORT_VIEW, PERMISSIONS.POS_ACCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const { from, to } = parseRange(req, 30);
  const rows = await getDb().query(
    `SELECT s.id, s.employee_id, s.started_at, s.ended_at, s.sales_total, s.order_count,
            e.employee_code, e.designation, u.name AS staff_name, u.email AS staff_email,
            EXTRACT(EPOCH FROM (COALESCE(s.ended_at, now()) - s.started_at)) / 3600 AS hours
       FROM shifts s
       LEFT JOIN employees e ON e.id = s.employee_id
       LEFT JOIN users u ON u.id = e.user_id
      WHERE s.restaurant_id = $1 AND s.branch_id = $2 AND s.started_at >= $3 AND s.started_at < $4
      ORDER BY s.started_at DESC LIMIT 200`,
    [restaurantId, branchId, from, to],
  );
  ok(res, rows.rows.map((r: any) => ({
    id: r.id, employeeId: r.employee_id, employeeCode: r.employee_code, designation: r.designation,
    staffName: r.staff_name ?? 'Unassigned', staffEmail: r.staff_email, startedAt: r.started_at, endedAt: r.ended_at,
    active: !r.ended_at, hours: Math.round(Number(r.hours ?? 0) * 100) / 100,
    salesTotal: Number(r.sales_total ?? 0), orderCount: Number(r.order_count ?? 0),
    salesPerHour: Number(r.hours ?? 0) > 0 ? Math.round(Number(r.sales_total ?? 0) / Number(r.hours)) : 0,
  })));
}));

/* ----------------------------- cashier performance -------------------------- */
reportsRouter.get('/cashier-performance', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const { from, to } = parseRange(req, 30);
  const db = getDb();
  const [staff, refunds] = await Promise.all([
    db.query(
      `SELECT u.id AS user_id, u.name, u.email,
              COUNT(o.id)::int AS orders,
              COALESCE(SUM(o.total), 0)::int AS sales,
              COALESCE(SUM(o.discount), 0)::int AS discounts,
              COALESCE(ROUND(AVG(o.total)), 0)::int AS avg_order_value,
              COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled_orders
         FROM orders o JOIN users u ON u.id = o.created_by
        WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.created_at >= $3 AND o.created_at < $4
        GROUP BY u.id, u.name, u.email
        ORDER BY sales DESC`,
      [restaurantId, branchId, from, to],
    ),
    db.query(
      `SELECT p.created_by AS user_id, COALESCE(SUM(r.amount), 0)::int AS refunds
         FROM refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.restaurant_id = $1 AND p.branch_id = $2 AND r.created_at >= $3 AND r.created_at < $4 AND r.status = 'processed'
        GROUP BY p.created_by`,
      [restaurantId, branchId, from, to],
    ),
  ]);
  const refundMap = new Map(refunds.rows.map((r: any) => [String(r.user_id), Number(r.refunds ?? 0)]));
  ok(res, staff.rows.map((r: any) => ({
    userId: r.user_id, name: r.name, email: r.email, orders: Number(r.orders), sales: Number(r.sales),
    discounts: Number(r.discounts), avgOrderValue: Number(r.avg_order_value), cancelledOrders: Number(r.cancelled_orders),
    refunds: refundMap.get(String(r.user_id)) ?? 0,
  })));
}));

/* ----------------------------------- daily ---------------------------------- */
reportsRouter.get('/daily', requirePerm(PERMISSIONS.REPORT_VIEW, PERMISSIONS.POS_ACCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const { from, to } = parseRange(req, 14);
  const rows = await getDb().query(
    `SELECT to_char(o.created_at AT TIME ZONE COALESCE(b.timezone, 'Asia/Kolkata'), 'YYYY-MM-DD') AS day,
            COUNT(*)::int AS orders,
            COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
            COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS sales,
            COALESCE(SUM(o.tax) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS tax,
            COALESCE(SUM(o.discount) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS discount,
            COALESCE(SUM(o.service_charge) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS service_charge
       FROM orders o JOIN branches b ON b.id = o.branch_id
      WHERE o.restaurant_id = $1 AND o.branch_id = $2 AND o.created_at >= $3 AND o.created_at < $4
      GROUP BY day ORDER BY day`,
    [restaurantId, branchId, from, to],
  );
  const days = rows.rows.map((r: any) => {
    const orders = Number(r.orders);
    const sales = Number(r.sales);
    return {
      date: r.day, orders, cancelled: Number(r.cancelled), sales, tax: Number(r.tax), discount: Number(r.discount),
      serviceCharge: Number(r.service_charge), avgOrderValue: orders ? Math.round(sales / orders) : 0,
    };
  });
  const totals = days.reduce((acc, d) => ({
    orders: acc.orders + d.orders, cancelled: acc.cancelled + d.cancelled, sales: acc.sales + d.sales,
    tax: acc.tax + d.tax, discount: acc.discount + d.discount, serviceCharge: acc.serviceCharge + d.serviceCharge,
  }), { orders: 0, cancelled: 0, sales: 0, tax: 0, discount: 0, serviceCharge: 0 });
  ok(res, { from, to, days, totals: { ...totals, avgOrderValue: totals.orders ? Math.round(totals.sales / totals.orders) : 0 } });
}));

/* --------------------------------- payments --------------------------------- */
reportsRouter.get('/payments', requirePerm(PERMISSIONS.REPORT_VIEW, PERMISSIONS.POS_ACCESS), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const { from, to } = parseRange(req, 30);
  const db = getDb();
  const [byMethod, byDay, refunds] = await Promise.all([
    db.query(
      `SELECT method, status, COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::int AS amount
         FROM payments
        WHERE restaurant_id = $1 AND branch_id = $2 AND created_at >= $3 AND created_at < $4
        GROUP BY method, status ORDER BY method, status`,
      [restaurantId, branchId, from, to],
    ),
    db.query(
      `SELECT to_char(created_at, 'YYYY-MM-DD') AS day, method, COALESCE(SUM(amount), 0)::int AS amount, COUNT(*)::int AS count
         FROM payments
        WHERE restaurant_id = $1 AND branch_id = $2 AND created_at >= $3 AND created_at < $4 AND status IN ('paid', 'authorized')
        GROUP BY day, method ORDER BY day, method`,
      [restaurantId, branchId, from, to],
    ),
    db.query(
      `SELECT COUNT(*)::int AS count, COALESCE(SUM(amount), 0)::int AS amount FROM refunds
        WHERE restaurant_id = $1 AND created_at >= $2 AND created_at < $3 AND status = 'processed'`,
      [restaurantId, from, to],
    ),
  ]);
  const methodTotals = new Map<string, number>();
  for (const row of byMethod.rows as any[]) {
    if (row.status === 'paid' || row.status === 'authorized') {
      methodTotals.set(row.method, (methodTotals.get(row.method) ?? 0) + Number(row.amount));
    }
  }
  const collected = [...methodTotals.values()].reduce((a, b) => a + b, 0);
  const refundRow = refunds.rows[0] as any;
  ok(res, {
    from, to,
    byMethod: byMethod.rows.map((r: any) => ({ method: r.method, status: r.status, count: Number(r.count), amount: Number(r.amount) })),
    byDay: byDay.rows.map((r: any) => ({ date: r.day, method: r.method, amount: Number(r.amount), count: Number(r.count) })),
    byPaymentMethod: [...methodTotals.entries()].map(([method, amount]) => ({ method, amount, share: collected ? Math.round((amount / collected) * 1000) / 10 : 0 })),
    totals: { collected, refunds: Number(refundRow?.amount ?? 0), refundCount: Number(refundRow?.count ?? 0), net: collected - Number(refundRow?.amount ?? 0) },
  });
}));
