import { randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { getOrderView } from '../../core/orders.js';
import { getDb } from '../../db/index.js';

export const invoicesRouter = Router();

interface InvoiceRow {
  id: string; restaurant_id: string; branch_id: string; order_id: string; invoice_no: string;
  totals: Record<string, number>; tax_breakdown: { name: string; rateBps: number; amount: number }[];
  pdf_url: string | null; digital_url: string | null; share_token: string | null; issued_at: Date | string; created_at: Date | string;
}

function mapInvoice(row: InvoiceRow) {
  return {
    id: row.id,
    invoiceNo: row.invoice_no,
    orderId: row.order_id,
    branchId: row.branch_id,
    totals: row.totals,
    taxBreakdown: Array.isArray(row.tax_breakdown) ? row.tax_breakdown : [],
    pdfUrl: row.pdf_url,
    digitalUrl: row.digital_url,
    shareToken: row.share_token,
    issuedAt: row.issued_at,
    createdAt: row.created_at,
  };
}

async function loadInvoiceBundle(invoice: InvoiceRow) {
  const db = getDb();
  const [restaurant, branch, order] = await Promise.all([
    db.query<Record<string, unknown>>(`SELECT * FROM restaurants WHERE id = $1`, [invoice.restaurant_id]),
    db.query<Record<string, unknown>>(`SELECT * FROM branches WHERE id = $1`, [invoice.branch_id]),
    db.query<Record<string, unknown>>(`SELECT * FROM orders WHERE id = $1`, [invoice.order_id]),
  ]);
  const view = await getOrderView(invoice.order_id);
  return { restaurant: restaurant.rows[0] ?? {}, branch: branch.rows[0] ?? {}, orderRow: order.rows[0] ?? {}, view };
}

function moneyText(minor: number): string {
  return `Rs. ${(Number(minor ?? 0) / 100).toFixed(2)}`;
}

function buildInvoicePdf(input: {
  invoice: InvoiceRow;
  restaurant: Record<string, unknown>;
  branch: Record<string, unknown>;
  customerName: string;
  customerPhone: string | null;
  tableCode: string | null;
  orderNo: string;
  lines: { name: string; variantName?: string | null; quantity: number; unitPrice: number; lineTotal: number; options?: { name: string; priceDelta: number }[] }[];
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const totals = input.invoice.totals ?? {};
    doc.font('Helvetica-Bold').fontSize(20).text(String(input.restaurant.name ?? 'Restaurant'));
    doc.font('Helvetica').fontSize(9).fillColor('#555555');
    const address = (input.restaurant.address ?? {}) as Record<string, unknown>;
    const addressLine = [address.line1, address.city, address.state, address.pincode].filter(Boolean).join(', ');
    if (addressLine) doc.text(addressLine);
    if (input.restaurant.gstin) doc.text(`GSTIN: ${input.restaurant.gstin}`);
    if (input.restaurant.phone) doc.text(`Phone: ${input.restaurant.phone}`);
    doc.moveDown(1);
    doc.fillColor('#111111').font('Helvetica-Bold').fontSize(14).text('TAX INVOICE');
    doc.font('Helvetica').fontSize(10);
    doc.text(`Invoice No: ${input.invoice.invoice_no}`);
    doc.text(`Issued: ${new Date(input.invoice.issued_at).toLocaleString('en-IN')}`);
    doc.text(`Branch: ${String(input.branch.name ?? '')}`);
    doc.text(`Order No: ${input.orderNo}`);
    if (input.tableCode) doc.text(`Table: ${input.tableCode}`);
    doc.text(`Customer: ${input.customerName}${input.customerPhone ? ` (${input.customerPhone})` : ''}`);
    doc.moveDown(1);

    const startX = 48;
    let y = doc.y;
    const cols = [startX, startX + 250, startX + 320, startX + 400, startX + 490];
    doc.font('Helvetica-Bold').fontSize(9);
    doc.text('Item', cols[0]!, y, { width: 240 });
    doc.text('Qty', cols[1]!, y, { width: 60, align: 'right' });
    doc.text('Rate', cols[2]!, y, { width: 70, align: 'right' });
    doc.text('Amount', cols[3]!, y, { width: 90, align: 'right' });
    y += 16;
    doc.moveTo(startX, y).lineTo(547, y).strokeColor('#cccccc').stroke();
    y += 6;
    doc.font('Helvetica').fontSize(9);
    for (const line of input.lines) {
      const label = `${line.name}${line.variantName ? ` (${line.variantName})` : ''}${line.options?.length ? ` + ${line.options.map((o) => o.name).join(', ')}` : ''}`;
      const h = Math.max(14, doc.heightOfString(label, { width: 240 }));
      doc.text(label, cols[0]!, y, { width: 240 });
      doc.text(String(line.quantity), cols[1]!, y, { width: 60, align: 'right' });
      doc.text(moneyText(line.unitPrice), cols[2]!, y, { width: 70, align: 'right' });
      doc.text(moneyText(line.lineTotal), cols[3]!, y, { width: 90, align: 'right' });
      y += h + 4;
      if (y > 740) { doc.addPage(); y = 60; }
    }
    y += 6;
    doc.moveTo(startX, y).lineTo(547, y).strokeColor('#cccccc').stroke();
    y += 10;
    const rows: [string, string][] = [
      ['Subtotal', moneyText(totals.subtotal ?? 0)],
      ...(Number(totals.discount ?? 0) ? [['Discount', `- ${moneyText(totals.discount ?? 0)}`] as [string, string]] : []),
      ['Taxable value', moneyText(totals.taxable ?? 0)],
    ];
    for (const tax of input.invoice.tax_breakdown ?? []) rows.push([`${tax.name} (${(Number(tax.rateBps) / 100).toFixed(2)}%)`, moneyText(tax.amount)]);
    if (Number(totals.serviceCharge ?? 0)) rows.push(['Service charge', moneyText(totals.serviceCharge)]);
    if (Number(totals.rounding ?? 0)) rows.push(['Round off', moneyText(totals.rounding)]);
    for (const [label, value] of rows) {
      doc.font('Helvetica').fontSize(9).text(label, 330, y, { width: 120, align: 'right' });
      doc.text(value, 450, y, { width: 97, align: 'right' });
      y += 15;
    }
    doc.font('Helvetica-Bold').fontSize(11).text('Grand Total', 330, y, { width: 120, align: 'right' });
    doc.text(moneyText(totals.total ?? 0), 450, y, { width: 97, align: 'right' });
    y += 30;
    doc.font('Helvetica').fontSize(8).fillColor('#777777');
    doc.text('This is a computer-generated invoice. Thank you for dining with us!', 48, y, { width: 500, align: 'center' });
    doc.end();
  });
}

/* ------------------------------ public share ------------------------------- */
invoicesRouter.get('/share/:token', asyncHandler(async (req, res) => {
  const token = String(req.params.token);
  if (!/^[a-f0-9]{24,64}$/i.test(token)) throw errors.notFound('Invoice not found');
  const rows = await getDb().query<InvoiceRow>(`SELECT * FROM invoices WHERE share_token = $1`, [token]);
  const invoice = rows.rows[0];
  if (!invoice) throw errors.notFound('Invoice not found');
  const bundle = await loadInvoiceBundle(invoice);
  ok(res, {
    invoice: mapInvoice(invoice),
    order: bundle.view,
    orderNo: bundle.orderRow.order_no,
    customerName: bundle.orderRow.customer_name,
    tableCode: bundle.view?.tableCode ?? null,
    restaurant: {
      name: bundle.restaurant.name, logoUrl: bundle.restaurant.logo_url, gstin: bundle.restaurant.gstin,
      phone: bundle.restaurant.phone, address: bundle.restaurant.address ?? {}, currency: bundle.restaurant.currency,
    },
    branch: { name: bundle.branch.name, address: bundle.branch.address ?? {}, phone: bundle.branch.phone },
    pdfUrl: `/api/invoices/share/${token}/pdf`,
  });
}));

invoicesRouter.get('/share/:token/pdf', asyncHandler(async (req, res) => {
  const token = String(req.params.token);
  if (!/^[a-f0-9]{24,64}$/i.test(token)) throw errors.notFound('Invoice not found');
  const rows = await getDb().query<InvoiceRow>(`SELECT * FROM invoices WHERE share_token = $1`, [token]);
  const invoice = rows.rows[0];
  if (!invoice) throw errors.notFound('Invoice not found');
  const bundle = await loadInvoiceBundle(invoice);
  const pdf = await buildInvoicePdf({
    invoice, restaurant: bundle.restaurant, branch: bundle.branch,
    customerName: String(bundle.orderRow.customer_name ?? 'Guest'),
    customerPhone: bundle.orderRow.customer_phone ? String(bundle.orderRow.customer_phone) : null,
    tableCode: bundle.view?.tableCode ?? null,
    orderNo: String(bundle.orderRow.order_no ?? ''),
    lines: bundle.view?.lines ?? [],
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${invoice.invoice_no}.pdf"`);
  res.send(pdf);
}));

invoicesRouter.use(authenticate);

/* -------------------------------- list invoices ---------------------------- */
invoicesRouter.get('/', requirePerm(PERMISSIONS.BILL_GENERATE, PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const db = getDb();
  const { page, limit, offset } = pagination(req);
  const allBranches = req.query.all === 'true';
  const branchId = allBranches ? null : (req.ctx.activeBranchId ?? null);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const where: string[] = ['i.restaurant_id = $1', '($2::uuid IS NULL OR i.branch_id = $2)'];
  const params: unknown[] = [restaurantId, branchId];
  if (q) {
    params.push(`%${q}%`);
    where.push(`(i.invoice_no ILIKE $${params.length} OR o.order_no ILIKE $${params.length} OR o.customer_name ILIKE $${params.length} OR o.customer_phone ILIKE $${params.length})`);
  }
  if (typeof req.query.from === 'string' && req.query.from) {
    const from = new Date(req.query.from);
    if (!Number.isNaN(from.getTime())) { params.push(from.toISOString()); where.push(`i.created_at >= $${params.length}`); }
  }
  if (typeof req.query.to === 'string' && req.query.to) {
    const to = new Date(req.query.to);
    if (!Number.isNaN(to.getTime())) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to))) to.setUTCDate(to.getUTCDate() + 1);
      params.push(to.toISOString()); where.push(`i.created_at < $${params.length}`);
    }
  }
  const whereSql = where.join(' AND ');
  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const pageParams = [...params, limit, offset];
  const [count, sum, rows] = await Promise.all([
    db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM invoices i JOIN orders o ON o.id = i.order_id WHERE ${whereSql}`, params),
    db.query<{ total: string; tax: string }>(
      `SELECT COALESCE(SUM((i.totals->>'total')::int), 0)::text AS total, COALESCE(SUM((i.totals->>'tax')::int), 0)::text AS tax
         FROM invoices i JOIN orders o ON o.id = i.order_id WHERE ${whereSql}`, params),
    db.query<InvoiceRow & { order_no: string; customer_name: string | null; customer_phone: string | null; table_code: string | null; service_type: string; payment_status: string }>(
      `SELECT i.*, o.order_no, o.customer_name, o.customer_phone, o.service_type, o.payment_status, t.code AS table_code
         FROM invoices i JOIN orders o ON o.id = i.order_id LEFT JOIN tables t ON t.id = o.table_id
        WHERE ${whereSql} ORDER BY i.created_at DESC LIMIT $${limitParam} OFFSET $${offsetParam}`, pageParams),
  ]);
  ok(res, {
    items: rows.rows.map((row) => ({
      ...mapInvoice(row),
      orderNo: row.order_no,
      customerName: row.customer_name,
      customerPhone: row.customer_phone,
      tableCode: row.table_code,
      serviceType: row.service_type,
      paymentStatus: row.payment_status,
    })),
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    summary: { total: Number(sum.rows[0]?.total ?? 0), tax: Number(sum.rows[0]?.tax ?? 0) },
  });
}));

/* ------------------------------ generate invoice --------------------------- */
async function loadInvoiceOrThrow(req: Request, id: string) {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query<InvoiceRow>(`SELECT * FROM invoices WHERE id = $1 AND restaurant_id = $2`, [id, restaurantId]);
  if (!rows.rows[0]) throw errors.notFound('Invoice not found');
  return rows.rows[0];
}

invoicesRouter.post('/orders/:id/generate', requirePerm(PERMISSIONS.BILL_GENERATE, PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const orderId = parseId(req.params.id, 'order id');
  const db = getDb();
  const orderRows = await db.query<Record<string, unknown>>(
    `SELECT o.*, b.code AS branch_code, b.tax_configuration FROM orders o JOIN branches b ON b.id = o.branch_id
      WHERE o.id = $1 AND o.restaurant_id = $2`,
    [orderId, restaurantId],
  );
  const order = orderRows.rows[0];
  if (!order) throw errors.notFound('Order not found');
  const force = Boolean((req.body as { regenerate?: boolean } | undefined)?.regenerate);
  const existing = await db.query<InvoiceRow>(`SELECT * FROM invoices WHERE order_id = $1 AND restaurant_id = $2 ORDER BY created_at DESC LIMIT 1`, [orderId, restaurantId]);
  if (existing.rows[0] && !force) {
    const view = await getOrderView(orderId);
    return ok(res, { invoice: mapInvoice(existing.rows[0]), order: view });
  }
  const totals = {
    subtotal: Number(order.subtotal ?? 0), discount: Number(order.discount ?? 0), taxable: Number(order.taxable ?? 0),
    tax: Number(order.tax ?? 0), serviceCharge: Number(order.service_charge ?? 0), rounding: Number(order.rounding ?? 0),
    total: Number(order.total ?? 0),
  };
  const taxConfig = (order.tax_configuration ?? {}) as Record<string, unknown>;
  const taxBps = Number(taxConfig.taxBps ?? 500);
  const taxBreakdown: { name: string; rateBps: number; amount: number }[] = [];
  if (totals.tax > 0) taxBreakdown.push({ name: 'GST', rateBps: taxBps, amount: totals.tax });
  const invoiceId = await db.transaction(async (tx) => {
    const seq = await tx.query<{ nextval: string }>("SELECT nextval('invoice_no_seq')::text AS nextval");
    const invoiceNo = `INV-${String(order.branch_code ?? 'BR')}-${seq.rows[0]!.nextval}`;
    const shareToken = randomBytes(24).toString('hex');
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO invoices (restaurant_id, branch_id, order_id, invoice_no, totals, tax_breakdown, share_token)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [restaurantId, order.branch_id, orderId, invoiceNo, JSON.stringify(totals), JSON.stringify(taxBreakdown), shareToken],
    );
    const id = inserted.rows[0]!.id;
    await tx.query(`UPDATE invoices SET pdf_url = $1, digital_url = $2 WHERE id = $3`, [
      `/api/invoices/${id}/pdf`, `/api/invoices/share/${shareToken}`, id,
    ]);
    return id;
  });
  const invoice = await loadInvoiceOrThrow(req, invoiceId);
  await audit({ restaurantId, branchId: String(order.branch_id), actorId: req.ctx.user?.id, action: 'invoice.generated', entity: 'invoice', entityId: invoice.id, after: { invoiceNo: invoice.invoice_no, orderId, total: totals.total }, req });
  const view = await getOrderView(orderId);
  ok(res, { invoice: mapInvoice(invoice), order: view }, 201);
}));

invoicesRouter.get('/:id/pdf', requirePerm(PERMISSIONS.BILL_GENERATE, PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const invoice = await loadInvoiceOrThrow(req, parseId(req.params.id, 'invoice id'));
  const bundle = await loadInvoiceBundle(invoice);
  const pdf = await buildInvoicePdf({
    invoice, restaurant: bundle.restaurant, branch: bundle.branch,
    customerName: String(bundle.orderRow.customer_name ?? 'Guest'),
    customerPhone: bundle.orderRow.customer_phone ? String(bundle.orderRow.customer_phone) : null,
    tableCode: bundle.view?.tableCode ?? null,
    orderNo: String(bundle.orderRow.order_no ?? ''),
    lines: bundle.view?.lines ?? [],
  });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${invoice.invoice_no}.pdf"`);
  res.send(pdf);
}));

invoicesRouter.post('/:id/send', requirePerm(PERMISSIONS.BILL_GENERATE, PERMISSIONS.ORDER_VIEW), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const invoice = await loadInvoiceOrThrow(req, parseId(req.params.id, 'invoice id'));
  const body = z.object({
    channel: z.enum(['whatsapp', 'email', 'sms', 'in_app']).default('whatsapp'),
    phone: z.string().trim().min(10).max(20).optional(),
    email: z.string().email().optional(),
  }).parse(req.body ?? {});
  const db = getDb();
  const orderRow = await db.query<{ customer_name: string | null; customer_phone: string | null; customer_id: string | null; order_no: string }>(
    `SELECT customer_name, customer_phone, customer_id, order_no FROM orders WHERE id = $1`, [invoice.order_id]);
  const order = orderRow.rows[0];
  let email = body.email;
  if (!email && order?.customer_id) {
    const customer = await db.query<{ email: string | null }>(`SELECT email FROM customers WHERE id = $1`, [order.customer_id]);
    email = customer.rows[0]?.email ?? undefined;
  }
  const phone = body.phone ?? order?.customer_phone ?? undefined;
  if (body.channel === 'whatsapp' || body.channel === 'sms') {
    if (!phone) throw errors.badRequest('A phone number is required to send the invoice over ' + body.channel);
  }
  if (body.channel === 'email' && !email) throw errors.badRequest('An email address is required to send the invoice by email');
  const shareUrl = `/api/invoices/share/${invoice.share_token}`;
  const ids = await notify({
    restaurantId, branchId: invoice.branch_id, customerId: order?.customer_id ?? null, phone, email,
    template: 'invoice', title: `Invoice ${invoice.invoice_no}`,
    body: `Thank you for dining with us! Your invoice ${invoice.invoice_no} for ${moneyText(Number(invoice.totals?.total ?? 0))} is ready: ${shareUrl}`,
    data: { invoiceId: invoice.id, invoiceNo: invoice.invoice_no, shareToken: invoice.share_token, shareUrl, total: invoice.totals?.total ?? 0 },
    channels: [body.channel],
  });
  await audit({ restaurantId, branchId: invoice.branch_id, actorId: req.ctx.user?.id, action: 'invoice.sent', entity: 'invoice', entityId: invoice.id, after: { channel: body.channel, to: phone ?? email ?? null }, req });
  ok(res, { sent: true, invoiceId: invoice.id, channel: body.channel, to: body.channel === 'email' ? email : phone, notificationIds: ids, shareUrl });
}));
