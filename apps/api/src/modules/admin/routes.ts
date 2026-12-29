import { Router, type Request, type Response } from 'express';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { assertBranchAllowed, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { getDb } from '../../db/index.js';

export const adminRouter = Router();
adminRouter.use(authenticate);

/* --------------------------------- helpers --------------------------------- */
interface Scope { restaurantId: string; branchId: string | null; branchIds: string[] }

function resolveScope(req: Request): Scope {
  const restaurantId = requireRestaurant(req);
  const requested = typeof req.query.branchId === 'string' ? req.query.branchId : '';
  if (requested === 'all' || req.query.all === 'true') {
    return { restaurantId, branchId: null, branchIds: req.ctx.branchIds };
  }
  if (requested) {
    assertBranchAllowed(req, parseId(requested, 'branchId'));
    return { restaurantId, branchId: requested, branchIds: [requested] };
  }
  const active = req.ctx.activeBranchId ?? null;
  return { restaurantId, branchId: active, branchIds: active ? [active] : req.ctx.branchIds };
}

function rangeBounds(req: Request, defaultDays = 30): { from: string; to: string } {
  const now = new Date();
  let from = new Date(now.getTime() - defaultDays * 86_400_000);
  let to = new Date(now.getTime() + 60_000);
  const range = typeof req.query.range === 'string' ? req.query.range : '';
  const presets: Record<string, number> = { today: 0, '7d': 7, '30d': 30, '90d': 90, '365d': 365, year: 365 };
  if (range in presets) {
    if (range === 'today') {
      from = new Date(now); from.setUTCHours(0, 0, 0, 0);
    } else {
      from = new Date(now.getTime() - presets[range]! * 86_400_000);
    }
  }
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
    if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) d.setUTCDate(d.getUTCDate() + 1);
    to = d;
  }
  if (from > to) throw errors.badRequest('"from" must be before "to"');
  return { from: from.toISOString(), to: to.toISOString() };
}

const ORDER_IN_SCOPE = `o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2)`;

/* --------------------------------- overview -------------------------------- */
adminRouter.get('/overview', requirePerm(
  PERMISSIONS.REPORT_VIEW, PERMISSIONS.ORDER_VIEW, PERMISSIONS.POS_ACCESS, PERMISSIONS.KDS_ACCESS, PERMISSIONS.WAITER_ACCESS, PERMISSIONS.INVENTORY_MANAGE,
), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const db = getDb();
  const { restaurantId, branchId } = scope;
  const params = [restaurantId, branchId];
  const [
    today, yesterday, active, tables, lowStock, customers, newCustomers, requests, recent, topItems, trend, paymentSplit, branchBreakdown, rating,
  ] = await Promise.all([
    db.query(
      `SELECT COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS orders,
              COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
              COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS sales,
              COALESCE(SUM(o.tax) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS tax,
              COALESCE(SUM(o.discount) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS discount
         FROM orders o WHERE ${ORDER_IN_SCOPE} AND o.created_at >= date_trunc('day', now())`,
      params,
    ),
    db.query(
      `SELECT COALESCE(SUM(o.total), 0)::int AS sales, COUNT(*)::int AS orders
         FROM orders o WHERE ${ORDER_IN_SCOPE} AND o.status <> 'cancelled'
          AND o.created_at >= date_trunc('day', now()) - interval '1 day' AND o.created_at < date_trunc('day', now())`,
      params,
    ),
    db.query(
      `SELECT COUNT(*)::int AS active_orders,
              COUNT(*) FILTER (WHERE o.status = 'new')::int AS new_orders,
              COUNT(*) FILTER (WHERE o.status IN ('accepted','preparing'))::int AS preparing,
              COUNT(*) FILTER (WHERE o.status = 'ready')::int AS ready
         FROM orders o WHERE ${ORDER_IN_SCOPE} AND o.status NOT IN ('completed', 'cancelled')`,
      params,
    ),
    db.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied
         FROM tables WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND is_active = true`,
      params,
    ),
    db.query(
      `SELECT COUNT(*)::int AS low FROM inventory i JOIN ingredients ing ON ing.id = i.ingredient_id
        WHERE i.restaurant_id = $1 AND ($2::uuid IS NULL OR i.branch_id = $2) AND i.quantity <= i.min_quantity AND ing.active = true`,
      params,
    ),
    db.query(`SELECT COUNT(*)::int AS total FROM customers WHERE restaurant_id = $1`, [restaurantId]),
    db.query(
      `SELECT COUNT(*)::int AS total FROM customers WHERE restaurant_id = $1 AND created_at >= now() - interval '30 days'`, [restaurantId]),
    db.query(
      `SELECT COUNT(*)::int AS pending FROM service_requests
        WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND status = 'pending'`,
      params,
    ),
    db.query(
      `SELECT o.id, o.order_no, o.service_type, o.source, o.status, o.payment_status, o.total, o.created_at,
              o.customer_name, t.code AS table_code
         FROM orders o LEFT JOIN tables t ON t.id = o.table_id
        WHERE ${ORDER_IN_SCOPE} ORDER BY o.created_at DESC LIMIT 8`,
      params,
    ),
    db.query(
      `SELECT oi.name_snapshot AS name, SUM(oi.quantity)::int AS quantity, COALESCE(SUM(oi.line_total), 0)::int AS revenue
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE ${ORDER_IN_SCOPE} AND o.status <> 'cancelled' AND o.created_at >= now() - interval '30 days'
        GROUP BY oi.name_snapshot ORDER BY quantity DESC LIMIT 6`,
      params,
    ),
    db.query(
      `SELECT to_char(date_trunc('day', o.created_at), 'YYYY-MM-DD') AS day,
              COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS orders,
              COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS sales
         FROM orders o WHERE ${ORDER_IN_SCOPE} AND o.created_at >= now() - interval '13 days'
        GROUP BY day ORDER BY day`,
      params,
    ),
    db.query(
      `SELECT p.method, COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0)::int AS amount
         FROM payments p WHERE p.restaurant_id = $1 AND ($2::uuid IS NULL OR p.branch_id = $2)
          AND p.status IN ('paid', 'authorized') AND p.created_at >= date_trunc('day', now())
        GROUP BY p.method ORDER BY amount DESC`,
      params,
    ),
    db.query(
      `SELECT b.id, b.code, b.name,
              COUNT(o.id) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= date_trunc('day', now()))::int AS today_orders,
              COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= date_trunc('day', now())), 0)::int AS today_sales,
              COUNT(o.id) FILTER (WHERE o.status NOT IN ('completed','cancelled'))::int AS active_orders
         FROM branches b LEFT JOIN orders o ON o.branch_id = b.id
        WHERE b.restaurant_id = $1 AND b.is_active = true AND b.id = ANY($2::uuid[])
        GROUP BY b.id, b.code, b.name ORDER BY today_sales DESC`,
      [restaurantId, scope.branchIds],
    ),
    db.query(`SELECT COALESCE(AVG(rating), 0)::numeric AS avg, COUNT(*)::int AS count FROM feedback WHERE restaurant_id = $1`, [restaurantId]),
  ]);
  const t = today.rows[0] as any;
  const y = yesterday.rows[0] as any;
  const a = active.rows[0] as any;
  const tb = tables.rows[0] as any;
  const ratingRow = rating.rows[0] as any;
  const todaySales = Number(t?.sales ?? 0);
  const todayOrders = Number(t?.orders ?? 0);
  const yesterdaySales = Number(y?.sales ?? 0);
  ok(res, {
    scope: { branchId, allBranches: branchId === null },
    metrics: {
      todaySales, todayOrders, todayAov: todayOrders ? Math.round(todaySales / todayOrders) : 0,
      todayTax: Number(t?.tax ?? 0), todayDiscount: Number(t?.discount ?? 0), todayCancelled: Number(t?.cancelled ?? 0),
      yesterdaySales, salesGrowthPercent: yesterdaySales ? Math.round(((todaySales - yesterdaySales) / yesterdaySales) * 1000) / 10 : null,
      activeOrders: Number(a?.active_orders ?? 0), newOrders: Number(a?.new_orders ?? 0),
      preparingOrders: Number(a?.preparing ?? 0), readyOrders: Number(a?.ready ?? 0),
      occupiedTables: Number(tb?.occupied ?? 0), totalTables: Number(tb?.total ?? 0),
      lowStockCount: Number((lowStock.rows[0] as any)?.low ?? 0),
      totalCustomers: Number((customers.rows[0] as any)?.total ?? 0),
      newCustomers30d: Number((newCustomers.rows[0] as any)?.total ?? 0),
      pendingRequests: Number((requests.rows[0] as any)?.pending ?? 0),
      avgRating: Math.round(Number(ratingRow?.avg ?? 0) * 10) / 10, ratingCount: Number(ratingRow?.count ?? 0),
    },
    salesTrend: trend.rows.map((r: any) => ({ date: r.day, orders: Number(r.orders), sales: Number(r.sales) })),
    topItems: topItems.rows.map((r: any) => ({ name: r.name, quantity: Number(r.quantity), revenue: Number(r.revenue) })),
    paymentSplit: paymentSplit.rows.map((r: any) => ({ method: r.method, count: Number(r.count), amount: Number(r.amount) })),
    branchBreakdown: branchBreakdown.rows.map((r: any) => ({
      id: r.id, code: r.code, name: r.name, todayOrders: Number(r.today_orders), todaySales: Number(r.today_sales), activeOrders: Number(r.active_orders),
    })),
    recentOrders: recent.rows.map((r: any) => ({
      id: r.id, orderNo: r.order_no, serviceType: r.service_type, source: r.source, status: r.status, paymentStatus: r.payment_status,
      total: Number(r.total), createdAt: r.created_at, customerName: r.customer_name, tableCode: r.table_code,
    })),
  });
}));

/* ------------------------------ sales analytics ---------------------------- */
adminRouter.get('/analytics/sales', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const group = typeof req.query.group === 'string' && ['day', 'week', 'month', 'hour'].includes(req.query.group) ? req.query.group : 'day';
  const db = getDb();
  const trunc = group === 'hour' ? `CAST(EXTRACT(HOUR FROM o.created_at AT TIME ZONE COALESCE(b.timezone, 'Asia/Kolkata')) AS int)` : `date_trunc('${group}', o.created_at)`;
  const bucketExpr = group === 'hour'
    ? `lpad(${trunc}::text, 2, '0') || ':00'`
    : group === 'week' ? `to_char(${trunc}, 'IYYY-"W"IW')`
    : group === 'month' ? `to_char(${trunc}, 'YYYY-MM')` : `to_char(${trunc}, 'YYYY-MM-DD')`;
  const orderExpr = group === 'hour' ? `${trunc}` : `${trunc}`;
  const rows = await db.query(
    `SELECT ${bucketExpr} AS bucket,
            COUNT(*) FILTER (WHERE o.status <> 'cancelled')::int AS orders,
            COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
            COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS sales,
            COALESCE(SUM(o.subtotal) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS subtotal,
            COALESCE(SUM(o.tax) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS tax,
            COALESCE(SUM(o.discount) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS discount,
            COALESCE(SUM(o.service_charge) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS service_charge
       FROM orders o JOIN branches b ON b.id = o.branch_id
      WHERE ${ORDER_IN_SCOPE} AND o.created_at >= $3 AND o.created_at < $4
      GROUP BY ${bucketExpr}, ${orderExpr}
      ORDER BY ${group === 'hour' ? 'MIN(EXTRACT(HOUR FROM o.created_at AT TIME ZONE COALESCE(b.timezone, \'Asia/Kolkata\')))' : bucketExpr}`,
    [scope.restaurantId, scope.branchId, from, to],
  );
  const series = rows.rows.map((r: any) => {
    const orders = Number(r.orders);
    const sales = Number(r.sales);
    return {
      bucket: r.bucket, label: r.bucket, orders, cancelled: Number(r.cancelled), sales, subtotal: Number(r.subtotal),
      tax: Number(r.tax), discount: Number(r.discount), serviceCharge: Number(r.service_charge),
      avgOrderValue: orders ? Math.round(sales / orders) : 0,
    };
  });
  const totals = series.reduce((acc, row) => ({
    orders: acc.orders + row.orders, cancelled: acc.cancelled + row.cancelled, sales: acc.sales + row.sales,
    tax: acc.tax + row.tax, discount: acc.discount + row.discount, serviceCharge: acc.serviceCharge + row.serviceCharge,
  }), { orders: 0, cancelled: 0, sales: 0, tax: 0, discount: 0, serviceCharge: 0 });
  const best = [...series].sort((x, y) => y.sales - x.sales)[0] ?? null;
  ok(res, {
    group, from, to, series,
    totals: { ...totals, avgOrderValue: totals.orders ? Math.round(totals.sales / totals.orders) : 0, bestBucket: best ? { bucket: best.bucket, sales: best.sales } : null },
  });
}));

adminRouter.get('/analytics/categories', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const rows = await getDb().query(
    `SELECT c.id, c.name,
            COALESCE(SUM(oi.quantity) FILTER (WHERE o.id IS NOT NULL), 0)::int AS quantity,
            COALESCE(SUM(oi.line_total) FILTER (WHERE o.id IS NOT NULL), 0)::int AS revenue,
            COUNT(DISTINCT o.id)::int AS orders
       FROM categories c
       LEFT JOIN menu_items mi ON mi.category_id = c.id
       LEFT JOIN order_items oi ON oi.menu_item_id = mi.id
       LEFT JOIN orders o ON o.id = oi.order_id AND o.status <> 'cancelled' AND o.created_at >= $3 AND o.created_at < $4
             AND o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2)
      WHERE c.restaurant_id = $1 AND c.active = true
      GROUP BY c.id, c.name
      ORDER BY revenue DESC, c.name`,
    [scope.restaurantId, scope.branchId, from, to],
  );
  const total = rows.rows.reduce((sum, r: any) => sum + Number(r.revenue ?? 0), 0);
  ok(res, {
    from, to, total,
    categories: rows.rows.map((r: any) => ({
      id: r.id, name: r.name, quantity: Number(r.quantity ?? 0), revenue: Number(r.revenue ?? 0),
      orders: Number(r.orders ?? 0), sharePercent: total ? Math.round((Number(r.revenue ?? 0) / total) * 1000) / 10 : 0,
    })),
  });
}));

adminRouter.get('/analytics/items', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
  const rows = await getDb().query(
    `SELECT mi.id, mi.name, mi.base_price, c.name AS category_name,
            COALESCE(SUM(oi.quantity) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= $3 AND o.created_at < $4), 0)::int AS quantity,
            COALESCE(SUM(oi.line_total) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= $3 AND o.created_at < $4), 0)::int AS revenue,
            COUNT(DISTINCT o.id) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= $3 AND o.created_at < $4)::int AS orders
       FROM menu_items mi
       JOIN categories c ON c.id = mi.category_id
       LEFT JOIN order_items oi ON oi.menu_item_id = mi.id
       LEFT JOIN orders o ON o.id = oi.order_id AND o.restaurant_id = $1 AND ($2::uuid IS NULL OR o.branch_id = $2)
      WHERE mi.restaurant_id = $1 AND ($2::uuid IS NULL OR mi.branch_id = $2)
      GROUP BY mi.id, mi.name, mi.base_price, c.name
      ORDER BY revenue DESC, mi.name
      LIMIT ${limit}`,
    [scope.restaurantId, scope.branchId, from, to],
  );
  ok(res, {
    from, to,
    items: rows.rows.map((r: any) => ({
      id: r.id, name: r.name, category: r.category_name, basePrice: Number(r.base_price), quantity: Number(r.quantity),
      revenue: Number(r.revenue), orders: Number(r.orders),
    })),
  });
}));

adminRouter.get('/analytics/payments', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const db = getDb();
  const rows = await db.query(
    `SELECT p.method, COUNT(*)::int AS count, COALESCE(SUM(p.amount), 0)::int AS amount
       FROM payments p
      WHERE p.restaurant_id = $1 AND ($2::uuid IS NULL OR p.branch_id = $2)
        AND p.status IN ('paid', 'authorized') AND p.created_at >= $3 AND p.created_at < $4
      GROUP BY p.method ORDER BY amount DESC`,
    [scope.restaurantId, scope.branchId, from, to],
  );
  const refund = await db.query(
    `SELECT COUNT(*)::int AS count, COALESCE(SUM(r.amount), 0)::int AS amount
       FROM refunds r JOIN payments p ON p.id = r.payment_id
      WHERE r.restaurant_id = $1 AND ($2::uuid IS NULL OR p.branch_id = $2)
        AND r.status = 'processed' AND r.created_at >= $3 AND r.created_at < $4`,
    [scope.restaurantId, scope.branchId, from, to],
  );
  const total = rows.rows.reduce((sum, r: any) => sum + Number(r.amount ?? 0), 0);
  const refundRow = refund.rows[0] as any;
  ok(res, {
    from, to, totalCollected: total, refunds: Number(refundRow?.amount ?? 0), refundCount: Number(refundRow?.count ?? 0),
    methods: rows.rows.map((r: any) => ({
      method: r.method, count: Number(r.count), amount: Number(r.amount), sharePercent: total ? Math.round((Number(r.amount) / total) * 1000) / 10 : 0,
    })),
  });
}));

adminRouter.get('/analytics/staff', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const rows = await getDb().query(
    `SELECT u.id AS user_id, u.name, u.email,
            COUNT(o.id)::int AS orders,
            COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS sales,
            COALESCE(SUM(o.discount) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS discounts,
            COUNT(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled
       FROM orders o JOIN users u ON u.id = o.created_by
      WHERE ${ORDER_IN_SCOPE} AND o.created_at >= $3 AND o.created_at < $4
      GROUP BY u.id, u.name, u.email ORDER BY sales DESC`,
    [scope.restaurantId, scope.branchId, from, to],
  );
  ok(res, {
    from, to,
    staff: rows.rows.map((r: any) => ({
      userId: r.user_id, name: r.name, email: r.email, orders: Number(r.orders), sales: Number(r.sales),
      discounts: Number(r.discounts), cancelled: Number(r.cancelled),
      avgOrderValue: Number(r.orders) ? Math.round(Number(r.sales) / Number(r.orders)) : 0,
    })),
  });
}));

adminRouter.get('/analytics/branches', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const rows = await getDb().query(
    `SELECT b.id, b.code, b.name, b.is_active,
            COUNT(o.id) FILTER (WHERE o.status <> 'cancelled')::int AS orders,
            COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS sales,
            COALESCE(AVG(o.total) FILTER (WHERE o.status <> 'cancelled'), 0)::int AS avg_order_value,
            (SELECT COUNT(*)::int FROM tables t WHERE t.branch_id = b.id AND t.is_active = true) AS tables,
            (SELECT COUNT(*)::int FROM inventory i JOIN ingredients ing ON ing.id = i.ingredient_id WHERE i.branch_id = b.id AND i.quantity <= i.min_quantity AND ing.active = true) AS low_stock
       FROM branches b
       LEFT JOIN orders o ON o.branch_id = b.id AND o.restaurant_id = $1 AND o.created_at >= $2 AND o.created_at < $3
      WHERE b.restaurant_id = $1 AND b.id = ANY($4::uuid[])
      GROUP BY b.id, b.code, b.name, b.is_active ORDER BY sales DESC`,
    [scope.restaurantId, from, to, scope.branchIds],
  );
  ok(res, {
    from, to,
    branches: rows.rows.map((r: any) => ({
      id: r.id, code: r.code, name: r.name, isActive: Boolean(r.is_active), orders: Number(r.orders), sales: Number(r.sales),
      avgOrderValue: Number(r.avg_order_value ?? 0), tables: Number(r.tables), lowStockCount: Number(r.low_stock),
    })),
  });
}));

/* ---------------------------------- export --------------------------------- */
interface ExportColumn { key: string; header: string; width?: number }

async function sendExport(res: Response, opts: { format: string; report: string; title: string; columns: ExportColumn[]; rows: Record<string, unknown>[] }) {
  const stamp = new Date().toISOString().slice(0, 10);
  const base = `restroos-${opts.report}-${stamp}`;
  if (opts.format === 'csv') {
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [opts.columns.map((c) => esc(c.header)).join(','), ...opts.rows.map((r) => opts.columns.map((c) => esc(r[c.key])).join(','))].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
    res.send('\uFEFF' + csv);
    return;
  }
  if (opts.format === 'excel') {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'RestroOS';
    const sheet = workbook.addWorksheet(opts.title.slice(0, 31));
    sheet.columns = opts.columns.map((c) => ({ header: c.header, key: c.key, width: c.width ?? 20 }));
    sheet.getRow(1).font = { bold: true };
    for (const row of opts.rows) sheet.addRow(row);
    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    res.send(Buffer.from(buffer));
    return;
  }
  if (opts.format === 'pdf') {
    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32 });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.font('Helvetica-Bold').fontSize(16).text(opts.title);
      doc.font('Helvetica').fontSize(9).fillColor('#666666').text(`Generated ${new Date().toLocaleString('en-IN')} · ${opts.rows.length} rows`);
      doc.moveDown(0.8);
      const usable = 842 - 64;
      const colWidth = usable / opts.columns.length;
      let y = doc.y;
      const drawRow = (values: string[], bold = false) => {
        const heights = values.map((v, i) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).heightOfString(v, { width: colWidth - 6 }));
        const rowHeight = Math.max(...heights, 12) + 4;
        if (y + rowHeight > 560) { doc.addPage(); y = 36; }
        values.forEach((v, i) => {
          doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(bold ? '#111111' : '#222222')
            .text(v, 32 + i * colWidth, y, { width: colWidth - 6 });
        });
        y += rowHeight;
      };
      drawRow(opts.columns.map((c) => c.header), true);
      doc.moveTo(32, y - 2).lineTo(810, y - 2).strokeColor('#cccccc').stroke();
      for (const row of opts.rows.slice(0, 1500)) {
        drawRow(opts.columns.map((c) => { const v = row[c.key]; return v === null || v === undefined ? '' : String(v); }));
      }
      doc.end();
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    res.send(buffer);
    return;
  }
  throw errors.badRequest('Unsupported export type. Use csv, excel or pdf.');
}

adminRouter.get('/export', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const format = typeof req.query.type === 'string' && ['csv', 'excel', 'pdf'].includes(req.query.type) ? req.query.type : 'csv';
  const report = typeof req.query.report === 'string' && ['sales', 'orders', 'items', 'customers', 'inventory', 'payments', 'staff'].includes(req.query.report) ? req.query.report : 'sales';
  const db = getDb();
  let columns: ExportColumn[] = [];
  let rows: Record<string, unknown>[] = [];
  let title = 'Report';

  if (report === 'sales' || report === 'payments') {
    title = report === 'sales' ? 'Sales by day' : 'Payments by method';
    const result = report === 'sales'
      ? await db.query(
          `SELECT to_char(o.created_at, 'YYYY-MM-DD') AS day, COUNT(*)::int AS orders, COALESCE(SUM(o.total), 0)::int AS sales,
                  COALESCE(SUM(o.tax), 0)::int AS tax, COALESCE(SUM(o.discount), 0)::int AS discount
             FROM orders o WHERE ${ORDER_IN_SCOPE} AND o.status <> 'cancelled' AND o.created_at >= $3 AND o.created_at < $4
            GROUP BY day ORDER BY day`, [scope.restaurantId, scope.branchId, from, to])
      : await db.query(
          `SELECT p.method, COUNT(*)::int AS payments, COALESCE(SUM(p.amount), 0)::int AS amount
             FROM payments p WHERE p.restaurant_id = $1 AND ($2::uuid IS NULL OR p.branch_id = $2)
              AND p.status IN ('paid', 'authorized') AND p.created_at >= $3 AND p.created_at < $4
            GROUP BY p.method ORDER BY amount DESC`, [scope.restaurantId, scope.branchId, from, to]);
    rows = result.rows.map((r: any) => {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(r)) out[k] = typeof val === 'string' && /^\d+(\.\d+)?$/.test(val) ? Number(val) : val;
      return out;
    });
    columns = Object.keys(rows[0] ?? {}).map((key) => ({ key, header: key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) }));
    if (!columns.length) columns = [{ key: 'day', header: 'Day' }, { key: 'sales', header: 'Sales' }];
  } else if (report === 'orders') {
    title = 'Orders';
    const result = await db.query(
      `SELECT o.order_no, o.created_at, o.service_type, o.source, o.status, o.payment_status, o.customer_name,
              o.customer_phone, t.code AS table_code, o.subtotal, o.discount, o.tax, o.total
         FROM orders o LEFT JOIN tables t ON t.id = o.table_id
        WHERE ${ORDER_IN_SCOPE} AND o.created_at >= $3 AND o.created_at < $4
        ORDER BY o.created_at DESC LIMIT 5000`, [scope.restaurantId, scope.branchId, from, to]);
    rows = result.rows.map((r: any) => ({ ...r, created_at: new Date(r.created_at).toLocaleString('en-IN'), subtotal: Number(r.subtotal) / 100, discount: Number(r.discount) / 100, tax: Number(r.tax) / 100, total: Number(r.total) / 100 }));
    columns = [
      { key: 'order_no', header: 'Order No' }, { key: 'created_at', header: 'Created At', width: 22 }, { key: 'service_type', header: 'Service' },
      { key: 'source', header: 'Source' }, { key: 'status', header: 'Status' }, { key: 'payment_status', header: 'Payment' },
      { key: 'customer_name', header: 'Customer' }, { key: 'customer_phone', header: 'Phone' }, { key: 'table_code', header: 'Table' },
      { key: 'subtotal', header: 'Subtotal' }, { key: 'discount', header: 'Discount' }, { key: 'tax', header: 'Tax' }, { key: 'total', header: 'Total' },
    ];
  } else if (report === 'items') {
    title = 'Item sales';
    const result = await db.query(
      `SELECT oi.name_snapshot AS item, SUM(oi.quantity)::int AS quantity, COALESCE(SUM(oi.line_total), 0)::int AS revenue
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE ${ORDER_IN_SCOPE} AND o.status <> 'cancelled' AND o.created_at >= $3 AND o.created_at < $4
        GROUP BY oi.name_snapshot ORDER BY revenue DESC LIMIT 1000`, [scope.restaurantId, scope.branchId, from, to]);
    rows = result.rows.map((r: any) => ({ item: r.item, quantity: Number(r.quantity), revenue: (Number(r.revenue) / 100).toFixed(2) }));
    columns = [{ key: 'item', header: 'Item', width: 28 }, { key: 'quantity', header: 'Qty Sold' }, { key: 'revenue', header: 'Revenue' }];
  } else if (report === 'customers') {
    title = 'Customers';
    const result = await db.query(
      `SELECT c.name, c.phone, c.email, c.segment, c.loyalty_points, c.store_credit, c.created_at,
              COUNT(o.id)::int AS orders, COALESCE(SUM(o.total), 0)::int AS lifetime_spend
         FROM customers c LEFT JOIN orders o ON o.customer_id = c.id AND o.status <> 'cancelled'
        WHERE c.restaurant_id = $1 GROUP BY c.id ORDER BY lifetime_spend DESC LIMIT 5000`, [scope.restaurantId]);
    rows = result.rows.map((r: any) => ({
      name: r.name, phone: r.phone, email: r.email, segment: r.segment, loyalty_points: Number(r.loyalty_points),
      store_credit: (Number(r.store_credit) / 100).toFixed(2), orders: Number(r.orders), lifetime_spend: (Number(r.lifetime_spend) / 100).toFixed(2),
      joined: new Date(r.created_at).toLocaleDateString('en-IN'),
    }));
    columns = [
      { key: 'name', header: 'Name', width: 22 }, { key: 'phone', header: 'Phone' }, { key: 'email', header: 'Email', width: 26 },
      { key: 'segment', header: 'Segment' }, { key: 'loyalty_points', header: 'Points' }, { key: 'store_credit', header: 'Store Credit' },
      { key: 'orders', header: 'Orders' }, { key: 'lifetime_spend', header: 'Lifetime Spend' }, { key: 'joined', header: 'Joined' },
    ];
  } else {
    title = 'Inventory stock';
    const result = await db.query(
      `SELECT b.code AS branch, i.name AS ingredient, i.unit, st.quantity, st.min_quantity, i.cost_per_unit
         FROM inventory st JOIN ingredients i ON i.id = st.ingredient_id JOIN branches b ON b.id = st.branch_id
        WHERE st.restaurant_id = $1 AND ($2::uuid IS NULL OR st.branch_id = $2)
        ORDER BY b.code, i.name`, [scope.restaurantId, scope.branchId]);
    rows = result.rows.map((r: any) => ({
      branch: r.branch, ingredient: r.ingredient, unit: r.unit, quantity: Number(r.quantity), min_quantity: Number(r.min_quantity),
      stock_value: (Number(r.quantity) * Number(r.cost_per_unit) / 100).toFixed(2),
      status: Number(r.quantity) <= Number(r.min_quantity) ? 'LOW' : 'OK',
    }));
    columns = [
      { key: 'branch', header: 'Branch' }, { key: 'ingredient', header: 'Ingredient', width: 24 }, { key: 'unit', header: 'Unit' },
      { key: 'quantity', header: 'Quantity' }, { key: 'min_quantity', header: 'Min' }, { key: 'stock_value', header: 'Stock Value' }, { key: 'status', header: 'Status' },
    ];
  }
  await sendExport(res, { format, report, title, columns, rows });
  await audit({ restaurantId: scope.restaurantId, branchId: scope.branchId, actorId: req.ctx.user?.id, action: 'report.exported', entity: 'report', entityId: report, after: { format, rows: rows.length, from, to }, req });
}));

/* --------------------------- suspicious & geo reports ---------------------- */
adminRouter.get('/suspicious', requirePerm(PERMISSIONS.REPORT_VIEW, PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { page, limit, offset } = pagination(req);
  const resolved = req.query.resolved === 'true' ? true : req.query.resolved === 'false' ? false : null;
  const kind = typeof req.query.kind === 'string' && req.query.kind ? req.query.kind : null;
  const params: unknown[] = [scope.restaurantId, scope.branchId, resolved, kind];
  const where = `restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND ($3::boolean IS NULL OR resolved = $3) AND ($4::text IS NULL OR kind = $4)`;
  const db = getDb();
  const [rows, count, summary] = await Promise.all([
    db.query(
      `SELECT sa.*, b.name AS branch_name, b.code AS branch_code FROM suspicious_activities sa
         LEFT JOIN branches b ON b.id = sa.branch_id
        WHERE ${where.replace(/restaurant_id|branch_id|resolved|kind/g, (m) => `sa.${m}`)}
        ORDER BY sa.created_at DESC LIMIT ${limit} OFFSET ${offset}`, params),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM suspicious_activities WHERE ${where}`, params),
    db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE NOT resolved)::int AS unresolved,
              count(*) FILTER (WHERE severity >= 70)::int AS high_severity,
              COALESCE(AVG(severity), 0)::numeric AS avg_severity
         FROM suspicious_activities WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2)`,
      [scope.restaurantId, scope.branchId]),
  ]);
  const s = summary.rows[0] as any;
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    summary: { total: Number(s?.total ?? 0), unresolved: Number(s?.unresolved ?? 0), highSeverity: Number(s?.high_severity ?? 0), avgSeverity: Math.round(Number(s?.avg_severity ?? 0)) },
    items: rows.rows.map((r: any) => ({
      id: r.id, kind: r.kind, subject: r.subject, details: r.details ?? {}, severity: Number(r.severity),
      resolved: Boolean(r.resolved), branchId: r.branch_id, branchName: r.branch_name, createdAt: r.created_at,
    })),
  });
}));

adminRouter.patch('/suspicious/:id/resolve', requirePerm(PERMISSIONS.REPORT_VIEW, PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'suspicious activity id');
  const result = await getDb().query(
    `UPDATE suspicious_activities SET resolved = true WHERE id = $1 AND restaurant_id = $2 RETURNING id, resolved`, [id, restaurantId]);
  if (!result.rows[0]) throw errors.notFound('Activity not found');
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'suspicious.resolved', entity: 'suspicious_activity', entityId: id, req });
  ok(res, result.rows[0]);
}));

adminRouter.get('/upsell-report', requirePerm(PERMISSIONS.REPORT_VIEW), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const db = getDb();
  const [summary, byType, topSources, combos] = await Promise.all([
    db.query(
      `SELECT count(*) FILTER (WHERE event_type = 'displayed')::int AS displayed,
              count(*) FILTER (WHERE event_type = 'accepted')::int AS accepted,
              count(*) FILTER (WHERE event_type = 'dismissed')::int AS dismissed,
              count(*) FILTER (WHERE event_type = 'combo_accepted')::int AS combos_accepted,
              COALESCE(SUM(additional_revenue), 0)::int AS additional_revenue,
              COUNT(DISTINCT session_id)::int AS sessions
         FROM recommendation_events
        WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND created_at >= $3 AND created_at < $4`,
      [scope.restaurantId, scope.branchId, from, to]),
    db.query(
      `SELECT event_type, COUNT(*)::int AS count, COALESCE(SUM(additional_revenue), 0)::int AS revenue
         FROM recommendation_events
        WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND created_at >= $3 AND created_at < $4
        GROUP BY event_type ORDER BY count DESC`, [scope.restaurantId, scope.branchId, from, to]),
    db.query(
      `SELECT mi.id, mi.name,
              COUNT(*) FILTER (WHERE re.event_type = 'displayed')::int AS shown,
              COUNT(*) FILTER (WHERE re.event_type IN ('accepted', 'combo_accepted'))::int AS accepted,
              COALESCE(SUM(re.additional_revenue), 0)::int AS revenue
         FROM recommendation_events re JOIN menu_items mi ON mi.id = re.source_item_id
        WHERE re.restaurant_id = $1 AND ($2::uuid IS NULL OR re.branch_id = $2) AND re.created_at >= $3 AND re.created_at < $4
        GROUP BY mi.id, mi.name ORDER BY revenue DESC, accepted DESC LIMIT 20`, [scope.restaurantId, scope.branchId, from, to]),
    db.query(
      `SELECT combo_price, COUNT(*)::int AS times, COALESCE(SUM(additional_revenue), 0)::int AS revenue
         FROM recommendation_events
        WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND event_type = 'combo_accepted'
          AND created_at >= $3 AND created_at < $4
        GROUP BY combo_price ORDER BY times DESC LIMIT 10`, [scope.restaurantId, scope.branchId, from, to]),
  ]);
  const s = summary.rows[0] as any;
  const displayed = Number(s?.displayed ?? 0);
  const accepted = Number(s?.accepted ?? 0) + Number(s?.combos_accepted ?? 0);
  ok(res, {
    from, to,
    summary: {
      displayed, accepted, dismissed: Number(s?.dismissed ?? 0), combosAccepted: Number(s?.combos_accepted ?? 0),
      conversionRatePercent: displayed ? Math.round((accepted / displayed) * 1000) / 10 : 0,
      additionalRevenue: Number(s?.additional_revenue ?? 0), sessions: Number(s?.sessions ?? 0),
    },
    byType: byType.rows.map((r: any) => ({ eventType: r.event_type, count: Number(r.count), revenue: Number(r.revenue) })),
    topSources: topSources.rows.map((r: any) => ({
      menuItemId: r.id, name: r.name, shown: Number(r.shown), accepted: Number(r.accepted), revenue: Number(r.revenue),
      conversionRatePercent: Number(r.shown) ? Math.round((Number(r.accepted) / Number(r.shown)) * 1000) / 10 : 0,
    })),
    combos: combos.rows.map((r: any) => ({ comboPrice: r.combo_price == null ? null : Number(r.combo_price), times: Number(r.times), revenue: Number(r.revenue) })),
  });
}));

adminRouter.get('/geo-report', requirePerm(PERMISSIONS.REPORT_VIEW, PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const scope = resolveScope(req);
  const { from, to } = rangeBounds(req, 30);
  const db = getDb();
  const params = [scope.restaurantId, scope.branchId, from, to];
  const [summary, byResult, trend, recent] = await Promise.all([
    db.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE result = 'verified')::int AS verified,
              COUNT(*) FILTER (WHERE result = 'outside')::int AS outside,
              COUNT(*) FILTER (WHERE result = 'flagged')::int AS flagged,
              COUNT(*) FILTER (WHERE result = 'fallback')::int AS fallback,
              COUNT(*) FILTER (WHERE result = 'skipped')::int AS skipped,
              COALESCE(AVG(risk_score), 0)::numeric AS avg_risk, COALESCE(AVG(distance_meters), 0)::numeric AS avg_distance
         FROM location_verifications lv
        WHERE lv.restaurant_id = $1 AND ($2::uuid IS NULL OR lv.branch_id = $2) AND lv.created_at >= $3 AND lv.created_at < $4`,
      params),
    db.query(
      `SELECT result, COUNT(*)::int AS count FROM location_verifications lv
        WHERE lv.restaurant_id = $1 AND ($2::uuid IS NULL OR lv.branch_id = $2) AND lv.created_at >= $3 AND lv.created_at < $4
        GROUP BY result ORDER BY count DESC`, params),
    db.query(
      `SELECT to_char(date_trunc('day', lv.created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS checks,
              COUNT(*) FILTER (WHERE lv.result IN ('verified', 'skipped'))::int AS verified,
              COUNT(*) FILTER (WHERE lv.result IN ('flagged', 'outside'))::int AS blocked
         FROM location_verifications lv
        WHERE lv.restaurant_id = $1 AND ($2::uuid IS NULL OR lv.branch_id = $2) AND lv.created_at >= $3 AND lv.created_at < $4
        GROUP BY day ORDER BY day`, params),
    db.query(
      `SELECT lv.id, lv.branch_id, lv.table_id, lv.result, lv.risk_score, lv.distance_meters, lv.radius_meters,
              lv.reasons, lv.created_at, t.code AS table_code
         FROM location_verifications lv LEFT JOIN tables t ON t.id = lv.table_id
        WHERE lv.restaurant_id = $1 AND ($2::uuid IS NULL OR lv.branch_id = $2) AND lv.created_at >= $3 AND lv.created_at < $4
          AND lv.result IN ('flagged', 'outside')
        ORDER BY lv.created_at DESC LIMIT 25`, params),
  ]);
  const s = summary.rows[0] as any;
  ok(res, {
    from, to,
    summary: {
      total: Number(s?.total ?? 0), verified: Number(s?.verified ?? 0), outside: Number(s?.outside ?? 0),
      flagged: Number(s?.flagged ?? 0), fallback: Number(s?.fallback ?? 0), skipped: Number(s?.skipped ?? 0),
      avgRiskScore: Math.round(Number(s?.avg_risk ?? 0)), avgDistanceMeters: Math.round(Number(s?.avg_distance ?? 0)),
    },
    byResult: byResult.rows.map((r: any) => ({ result: r.result, count: Number(r.count) })),
    trend: trend.rows.map((r: any) => ({ date: r.day, checks: Number(r.checks), verified: Number(r.verified), blocked: Number(r.blocked) })),
    recentFlags: recent.rows.map((r: any) => ({
      id: r.id, branchId: r.branch_id, tableId: r.table_id, tableCode: r.table_code, result: r.result,
      riskScore: Number(r.risk_score), distanceMeters: r.distance_meters, radiusMeters: r.radius_meters,
      reasons: Array.isArray(r.reasons) ? r.reasons : [], createdAt: r.created_at,
    })),
  });
}));
