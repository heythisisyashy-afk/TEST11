import { Router, type Request } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';

export const crmRouter = Router();
crmRouter.use(authenticate);

const canRead = requirePerm(PERMISSIONS.CRM_MANAGE, PERMISSIONS.POS_ACCESS, PERMISSIONS.ORDER_VIEW, PERMISSIONS.REPORT_VIEW);
const canManage = requirePerm(PERMISSIONS.CRM_MANAGE);

/** 1 loyalty point = 10 paise (₹0.10) of store credit when redeemed. */
const POINT_VALUE = 10;

interface CustomerRow {
  id: string; restaurant_id: string; phone: string; name: string | null; email: string | null;
  date_of_birth: Date | string | null; anniversary: Date | string | null;
  preferences: Record<string, unknown>; consent: Record<string, unknown>;
  loyalty_points: number; store_credit: number; segment: string | null; status: string;
  created_at: Date | string; updated_at: Date | string;
  orders?: number; total_spend?: number; last_order_at?: Date | string | null;
}

function dateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return new Date(value).toISOString().slice(0, 10);
}

function deriveSegments(row: CustomerRow, now = new Date()): string[] {
  const tags: string[] = [];
  const orders = Number(row.orders ?? 0);
  const spend = Number(row.total_spend ?? 0);
  const joined = new Date(row.created_at);
  const daysSinceJoined = (now.getTime() - joined.getTime()) / 86_400_000;
  const lastOrder = row.last_order_at ? new Date(row.last_order_at) : null;
  const daysSinceLastOrder = lastOrder ? (now.getTime() - lastOrder.getTime()) / 86_400_000 : null;
  if (daysSinceJoined <= 30) tags.push('new');
  if (orders >= 3) tags.push('regular');
  if (orders >= 10 || spend >= 500_000) tags.push('vip');
  if (Number(row.loyalty_points ?? 0) >= 200) tags.push('loyal');
  if (daysSinceLastOrder === null ? daysSinceJoined > 60 : daysSinceLastOrder > 60) tags.push('inactive');
  if (orders > 0 && spend / orders >= 100_000) tags.push('high_spender');
  const dob = row.date_of_birth ? new Date(row.date_of_birth) : null;
  if (dob && dob.getUTCMonth() === now.getUTCMonth()) tags.push('birthday_month');
  const ann = row.anniversary ? new Date(row.anniversary) : null;
  if (ann && ann.getUTCMonth() === now.getUTCMonth()) tags.push('anniversary_month');
  return tags;
}

function mapCustomer(row: CustomerRow) {
  const stats = {
    orders: Number(row.orders ?? 0),
    totalSpend: Number(row.total_spend ?? 0),
    avgOrderValue: Number(row.orders ?? 0) ? Math.round(Number(row.total_spend ?? 0) / Number(row.orders ?? 0)) : 0,
    lastOrderAt: row.last_order_at ?? null,
  };
  return {
    id: row.id,
    phone: row.phone,
    name: row.name,
    email: row.email,
    dateOfBirth: dateOnly(row.date_of_birth),
    anniversary: dateOnly(row.anniversary),
    preferences: row.preferences ?? {},
    consent: row.consent ?? {},
    loyaltyPoints: Number(row.loyalty_points ?? 0),
    storeCredit: Number(row.store_credit ?? 0),
    segment: row.segment,
    segments: deriveSegments(row),
    status: row.status,
    stats,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const CUSTOMER_SELECT = `
  SELECT c.*, COALESCE(o.orders, 0)::int AS orders, COALESCE(o.spend, 0)::int AS total_spend, o.last_order_at
    FROM customers c
    LEFT JOIN (
      SELECT customer_id, COUNT(*)::int AS orders, COALESCE(SUM(total), 0)::int AS spend, MAX(created_at) AS last_order_at
        FROM orders WHERE restaurant_id = $1 AND status <> 'cancelled' AND customer_id IS NOT NULL
       GROUP BY customer_id
    ) o ON o.customer_id = c.id`;

async function loadCustomer(req: Request, id: string): Promise<CustomerRow> {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query<CustomerRow>(`${CUSTOMER_SELECT} WHERE c.restaurant_id = $1 AND c.id = $2`, [restaurantId, id]);
  if (!rows.rows[0]) throw errors.notFound('Customer not found');
  return rows.rows[0];
}

/* -------------------------------- customers -------------------------------- */
crmRouter.get('/customers', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const { page, limit } = pagination(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const segment = typeof req.query.segment === 'string' ? req.query.segment.trim() : '';
  const rows = await getDb().query<CustomerRow>(
    `${CUSTOMER_SELECT}
      WHERE c.restaurant_id = $1 AND ($2 = '' OR c.name ILIKE $3 OR c.phone ILIKE $3 OR COALESCE(c.email, '') ILIKE $3)
      ORDER BY c.updated_at DESC LIMIT 2000`,
    [restaurantId, q, `%${q}%`],
  );
  let customers = rows.rows.map(mapCustomer);
  if (segment) customers = customers.filter((c) => c.segments.includes(segment) || c.segment === segment);
  const total = customers.length;
  const offset = (page - 1) * limit;
  ok(res, { page, limit, total, customers: customers.slice(offset, offset + limit) });
}));

const customerSchema = z.object({
  phone: z.string().trim().min(8).max(20),
  name: z.string().trim().max(120).nullable().optional(),
  email: z.string().trim().email().max(160).nullable().optional().or(z.literal('').transform(() => null)),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  anniversary: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  preferences: z.record(z.unknown()).optional(),
  consent: z.record(z.unknown()).optional(),
  segment: z.string().trim().max(40).nullable().optional(),
  status: z.string().trim().max(20).optional(),
  loyaltyPoints: z.number().int().min(0).max(10_000_000).optional(),
  storeCredit: z.number().int().min(0).max(100_000_000).optional(),
});

crmRouter.post('/customers', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = customerSchema.parse(req.body);
  const inserted = await getDb().query<{ id: string }>(
    `INSERT INTO customers (restaurant_id, phone, name, email, date_of_birth, anniversary, preferences, consent, segment, status, loyalty_points, store_credit)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [
      restaurantId, input.phone, input.name ?? null, input.email ?? null, input.dateOfBirth ?? null, input.anniversary ?? null,
      JSON.stringify(input.preferences ?? {}), JSON.stringify(input.consent ?? { marketing: true, whatsapp: true, email: true }),
      input.segment ?? null, input.status ?? 'active', input.loyaltyPoints ?? 0, input.storeCredit ?? 0,
    ],
  );
  const customer = await loadCustomer(req, inserted.rows[0]!.id);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'customer.created', entity: 'customer', entityId: customer.id, after: { phone: input.phone, name: input.name }, req });
  ok(res, mapCustomer(customer), 201);
}));

crmRouter.get('/customers/:id', canRead, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'customer id');
  const customer = await loadCustomer(req, id);
  const db = getDb();
  const restaurantId = requireRestaurant(req);
  const [orders, favorites, loyalty] = await Promise.all([
    db.query(
      `SELECT id, order_no, service_type, status, payment_status, total, created_at
         FROM orders WHERE restaurant_id = $1 AND customer_id = $2 ORDER BY created_at DESC LIMIT 5`,
      [restaurantId, id],
    ),
    db.query(
      `SELECT oi.name_snapshot AS name, SUM(oi.quantity)::int AS quantity, COUNT(DISTINCT o.id)::int AS orders
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.restaurant_id = $1 AND o.customer_id = $2 AND o.status <> 'cancelled'
        GROUP BY oi.name_snapshot ORDER BY quantity DESC LIMIT 5`,
      [restaurantId, id],
    ),
    db.query(
      `SELECT id, points, reason, reference_type, created_at FROM loyalty_points
        WHERE restaurant_id = $1 AND customer_id = $2 ORDER BY created_at DESC LIMIT 20`,
      [restaurantId, id],
    ),
  ]);
  ok(res, {
    ...mapCustomer(customer),
    recentOrders: orders.rows.map((o: any) => ({
      id: o.id, orderNo: o.order_no, serviceType: o.service_type, status: o.status, paymentStatus: o.payment_status,
      total: Number(o.total), createdAt: o.created_at,
    })),
    favoriteItems: favorites.rows.map((f: any) => ({ name: f.name, quantity: Number(f.quantity), orders: Number(f.orders) })),
    loyaltyHistory: loyalty.rows.map((l: any) => ({
      id: l.id, points: Number(l.points), reason: l.reason, referenceType: l.reference_type, createdAt: l.created_at,
    })),
  });
}));

crmRouter.patch('/customers/:id', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'customer id');
  const input = customerSchema.partial().parse(req.body);
  const before = await loadCustomer(req, id);
  const db = getDb();
  await db.query(
    `UPDATE customers SET phone = $1, name = $2, email = $3, date_of_birth = $4, anniversary = $5, preferences = $6,
            consent = $7, segment = $8, status = $9, loyalty_points = $10, store_credit = $11, updated_at = now()
      WHERE id = $12 AND restaurant_id = $13`,
    [
      input.phone ?? before.phone, input.name === undefined ? before.name : input.name,
      input.email === undefined ? before.email : input.email,
      input.dateOfBirth === undefined ? before.date_of_birth : input.dateOfBirth,
      input.anniversary === undefined ? before.anniversary : input.anniversary,
      JSON.stringify(input.preferences ?? before.preferences ?? {}),
      JSON.stringify(input.consent ?? before.consent ?? {}),
      input.segment === undefined ? before.segment : input.segment,
      input.status ?? before.status, input.loyaltyPoints ?? before.loyalty_points, input.storeCredit ?? before.store_credit,
      id, restaurantId,
    ],
  );
  if (input.loyaltyPoints !== undefined && input.loyaltyPoints !== Number(before.loyalty_points)) {
    const delta = input.loyaltyPoints - Number(before.loyalty_points);
    await db.query(
      `INSERT INTO loyalty_points (restaurant_id, customer_id, points, reason) VALUES ($1,$2,$3,'Manual adjustment')`,
      [restaurantId, id, delta],
    );
  }
  if (input.storeCredit !== undefined && input.storeCredit !== Number(before.store_credit)) {
    const delta = input.storeCredit - Number(before.store_credit);
    await db.query(
      `INSERT INTO store_credits (restaurant_id, customer_id, amount, reason) VALUES ($1,$2,$3,'Manual adjustment')`,
      [restaurantId, id, delta],
    );
  }
  const after = await loadCustomer(req, id);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'customer.updated', entity: 'customer', entityId: id, before: mapCustomer(before), after: input, req });
  ok(res, mapCustomer(after));
}));

crmRouter.get('/customers/:id/orders', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'customer id');
  await loadCustomer(req, id);
  const { page, limit, offset } = pagination(req);
  const db = getDb();
  const [orders, count] = await Promise.all([
    db.query(
      `SELECT o.id, o.order_no, o.service_type, o.source, o.status, o.payment_status, o.subtotal, o.discount, o.tax, o.total,
              o.created_at, t.code AS table_code,
              (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
         FROM orders o LEFT JOIN tables t ON t.id = o.table_id
        WHERE o.restaurant_id = $1 AND o.customer_id = $2
        ORDER BY o.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      [restaurantId, id],
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM orders WHERE restaurant_id = $1 AND customer_id = $2`, [restaurantId, id]),
  ]);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    orders: orders.rows.map((o: any) => ({
      id: o.id, orderNo: o.order_no, serviceType: o.service_type, source: o.source, status: o.status, paymentStatus: o.payment_status,
      subtotal: Number(o.subtotal), discount: Number(o.discount), tax: Number(o.tax), total: Number(o.total),
      createdAt: o.created_at, tableCode: o.table_code, itemCount: Number(o.item_count ?? 0),
    })),
  });
}));

/* --------------------------------- loyalty --------------------------------- */
crmRouter.post('/customers/:id/loyalty', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'customer id');
  const input = z.object({
    points: z.number().int().refine((n) => n !== 0, 'Points must be non-zero').refine((n) => Math.abs(n) <= 10_000_000, 'Points out of range'),
    reason: z.string().trim().min(1).max(200),
    referenceType: z.string().trim().max(40).nullable().optional(),
    referenceId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const before = await loadCustomer(req, id);
  if (Number(before.loyalty_points) + input.points < 0) throw errors.unprocessable('Customer does not have enough loyalty points');
  const db = getDb();
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO loyalty_points (restaurant_id, customer_id, points, reason, reference_type, reference_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [restaurantId, id, input.points, input.reason, input.referenceType ?? null, input.referenceId ?? null],
  );
  await db.query(
    `UPDATE customers SET loyalty_points = loyalty_points + $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3`,
    [input.points, id, restaurantId],
  );
  const after = await loadCustomer(req, id);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'loyalty.adjusted', entity: 'customer', entityId: id, after: { points: input.points, reason: input.reason }, req });
  ok(res, {
    id: inserted.rows[0]!.id, customerId: id, points: input.points, reason: input.reason,
    loyaltyPoints: Number(after.loyalty_points), storeCredit: Number(after.store_credit), value: input.points * POINT_VALUE,
  }, 201);
}));

crmRouter.post('/customers/:id/redeem', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'customer id');
  const input = z.object({
    points: z.number().int().positive().max(10_000_000),
    orderId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const before = await loadCustomer(req, id);
  if (Number(before.loyalty_points) < input.points) throw errors.unprocessable('Customer does not have enough loyalty points');
  const value = input.points * POINT_VALUE;
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE customers SET loyalty_points = loyalty_points - $1, store_credit = store_credit + $2, updated_at = now() WHERE id = $3 AND restaurant_id = $4`,
      [input.points, value, id, restaurantId],
    );
    await tx.query(
      `INSERT INTO loyalty_points (restaurant_id, customer_id, points, reason, reference_type, reference_id) VALUES ($1,$2,$3,'Loyalty redemption','order',$4)`,
      [restaurantId, id, -input.points, input.orderId ?? null],
    );
    await tx.query(
      `INSERT INTO loyalty_redemptions (restaurant_id, customer_id, points, value, order_id) VALUES ($1,$2,$3,$4,$5)`,
      [restaurantId, id, input.points, value, input.orderId ?? null],
    );
    await tx.query(
      `INSERT INTO store_credits (restaurant_id, customer_id, amount, reason, reference_type, reference_id) VALUES ($1,$2,$3,'Loyalty redemption','order',$4)`,
      [restaurantId, id, value, input.orderId ?? null],
    );
  });
  const after = await loadCustomer(req, id);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'loyalty.redeemed', entity: 'customer', entityId: id, after: { points: input.points, value }, req });
  ok(res, {
    customerId: id, pointsRedeemed: input.points, value, storeCredit: Number(after.store_credit),
    loyaltyPoints: Number(after.loyalty_points), rate: `1 point = ₹${(POINT_VALUE / 100).toFixed(2)}`,
  }, 201);
}));

/* -------------------------------- loyalty card ----------------------------- */
crmRouter.get('/customers/:id/card', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'customer id');
  const customer = await loadCustomer(req, id);
  const db = getDb();
  const [restaurant, lifetime, favorite] = await Promise.all([
    db.query<{ name: string; logo_url: string | null }>(`SELECT name, logo_url FROM restaurants WHERE id = $1`, [restaurantId]),
    db.query<{ earned: string }>(
      `SELECT COALESCE(SUM(points) FILTER (WHERE points > 0), 0)::text AS earned FROM loyalty_points WHERE restaurant_id = $1 AND customer_id = $2`,
      [restaurantId, id],
    ),
    db.query<{ name: string; quantity: number }>(
      `SELECT oi.name_snapshot AS name, SUM(oi.quantity)::int AS quantity FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.restaurant_id = $1 AND o.customer_id = $2 AND o.status <> 'cancelled'
        GROUP BY oi.name_snapshot ORDER BY quantity DESC LIMIT 1`,
      [restaurantId, id],
    ),
  ]);
  const lifetimePoints = Math.max(Number(lifetime.rows[0]?.earned ?? 0), Number(customer.loyalty_points ?? 0));
  const tiers = [
    { name: 'Silver', minPoints: 0 },
    { name: 'Gold', minPoints: 500 },
    { name: 'Platinum', minPoints: 2000 },
  ];
  let tierIndex = 0;
  tiers.forEach((tier, i) => { if (lifetimePoints >= tier.minPoints) tierIndex = i; });
  const current = tiers[tierIndex]!;
  const next = tiers[tierIndex + 1] ?? null;
  const phoneTail = customer.phone.replace(/\D/g, '').slice(-4).padStart(4, '0');
  const memberCode = `SR-${phoneTail}-${customer.id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  const mapped = mapCustomer(customer);
  ok(res, {
    customer: mapped,
    memberCode,
    tier: current.name,
    nextTier: next ? { name: next.name, minPoints: next.minPoints } : null,
    lifetimePoints,
    pointsToNextTier: next ? Math.max(0, next.minPoints - lifetimePoints) : 0,
    progressPercent: next ? Math.min(100, Math.round(((lifetimePoints - current.minPoints) / (next.minPoints - current.minPoints)) * 100)) : 100,
    favoriteItem: favorite.rows[0] ? { name: favorite.rows[0].name, quantity: Number(favorite.rows[0].quantity) } : null,
    restaurant: { name: restaurant.rows[0]?.name ?? '', logoUrl: restaurant.rows[0]?.logo_url ?? null },
  });
}));

/* --------------------------------- segments -------------------------------- */
crmRouter.get('/segments', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query<CustomerRow>(`${CUSTOMER_SELECT} WHERE c.restaurant_id = $1 AND c.status = 'active'`, [restaurantId]);
  const customers = rows.rows.map((row) => ({ row, tags: deriveSegments(row) }));
  const definitions: { code: string; label: string; description: string }[] = [
    { code: 'all', label: 'All customers', description: 'Every active customer in your database' },
    { code: 'new', label: 'New guests', description: 'Joined in the last 30 days' },
    { code: 'regular', label: 'Regulars', description: 'Placed 3 or more orders' },
    { code: 'vip', label: 'VIPs', description: '10+ orders or lifetime spend of ₹5,000+' },
    { code: 'loyal', label: 'Loyalty members', description: '200 or more loyalty points' },
    { code: 'high_spender', label: 'High spenders', description: 'Average order value of ₹1,000+' },
    { code: 'inactive', label: 'At risk / inactive', description: 'No order in the last 60 days' },
    { code: 'birthday_month', label: 'Birthday this month', description: 'Celebrate with a personalised offer' },
    { code: 'anniversary_month', label: 'Anniversary this month', description: 'Anniversary this month' },
  ];
  const segments = definitions.map((def) => {
    const matched = def.code === 'all' ? customers : customers.filter((c) => c.tags.includes(def.code));
    return {
      ...def,
      count: matched.length,
      totalSpend: matched.reduce((sum, c) => sum + Number(c.row.total_spend ?? 0), 0),
      avgSpend: matched.length ? Math.round(matched.reduce((sum, c) => sum + Number(c.row.total_spend ?? 0), 0) / matched.length) : 0,
    };
  });
  ok(res, { totalCustomers: customers.length, segments });
}));

/* --------------------------------- campaigns ------------------------------- */
crmRouter.get('/campaigns', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query(
    `SELECT c.*, u.name AS created_by_name FROM campaigns c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.restaurant_id = $1 ORDER BY c.created_at DESC LIMIT 200`, [restaurantId],
  );
  ok(res, rows.rows.map((r: any) => ({
    id: r.id, name: r.name, segment: r.segment ?? {}, channel: r.channel, template: r.template, status: r.status,
    scheduledAt: r.scheduled_at, createdByName: r.created_by_name, createdAt: r.created_at,
  })));
}));

crmRouter.post('/campaigns', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    name: z.string().trim().min(1).max(160),
    segment: z.union([z.string().trim().max(60), z.record(z.unknown())]).optional(),
    channel: z.enum(['whatsapp', 'email', 'sms', 'in_app']).default('whatsapp'),
    template: z.string().trim().min(1).max(2000),
    scheduledAt: z.string().datetime().nullable().optional(),
  }).parse(req.body);
  const segmentJson = typeof input.segment === 'string'
    ? { segment: input.segment }
    : input.segment ?? { segment: 'all' };
  const status = input.scheduledAt && new Date(input.scheduledAt) > new Date() ? 'scheduled' : 'draft';
  const inserted = await getDb().query(
    `INSERT INTO campaigns (restaurant_id, name, segment, channel, template, status, scheduled_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [restaurantId, input.name, JSON.stringify(segmentJson), input.channel, input.template, status, input.scheduledAt ?? null, req.ctx.user?.id ?? null],
  );
  const row = inserted.rows[0] as any;
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'campaign.created', entity: 'campaign', entityId: row.id, after: { name: input.name, channel: input.channel, segment: segmentJson }, req });
  ok(res, {
    id: row.id, name: row.name, segment: row.segment, channel: row.channel, template: row.template, status: row.status,
    scheduledAt: row.scheduled_at, createdAt: row.created_at,
  }, 201);
}));

crmRouter.post('/campaigns/:id/send', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'campaign id');
  const db = getDb();
  const campaignRows = await db.query(
    `SELECT * FROM campaigns WHERE id = $1 AND restaurant_id = $2`, [id, restaurantId]);
  const campaign = campaignRows.rows[0] as any;
  if (!campaign) throw errors.notFound('Campaign not found');
  if (campaign.status === 'sent') throw errors.conflict('Campaign has already been sent');
  if (campaign.status === 'cancelled') throw errors.conflict('Campaign was cancelled');
  const restaurantRows = await db.query<{ name: string }>(`SELECT name FROM restaurants WHERE id = $1`, [restaurantId]);
  const restaurantName = restaurantRows.rows[0]?.name ?? 'our restaurant';
  const rows = await db.query<CustomerRow>(
    `${CUSTOMER_SELECT} WHERE c.restaurant_id = $1 AND c.status = 'active' ORDER BY c.updated_at DESC LIMIT 5000`, [restaurantId]);
  const segmentFilter = (campaign.segment ?? {}) as { segment?: string; tags?: string[] };
  const wanted = segmentFilter.segment ?? (Array.isArray(segmentFilter.tags) ? segmentFilter.tags[0] : undefined) ?? 'all';
  const channel = campaign.channel as 'whatsapp' | 'email' | 'sms' | 'in_app';
  let targeted = 0;
  let skipped = 0;
  const notificationIds: string[] = [];
  for (const row of rows.rows) {
    const tags = deriveSegments(row);
    if (wanted !== 'all' && !tags.includes(wanted) && row.segment !== wanted) continue;
    targeted++;
    const consent = (row.consent ?? {}) as Record<string, unknown>;
    if (channel !== 'in_app' && consent.marketing === false) { skipped++; continue; }
    if (channel === 'email' && !row.email) { skipped++; continue; }
    if ((channel === 'whatsapp' || channel === 'sms') && !row.phone) { skipped++; continue; }
    const body = String(campaign.template)
      .replace(/\{\{\s*name\s*\}\}/gi, row.name || 'Guest')
      .replace(/\{\{\s*restaurant\s*\}\}/gi, restaurantName)
      .replace(/\{\{\s*points\s*\}\}/gi, String(Number(row.loyalty_points ?? 0)))
      .replace(/\{\{\s*credit\s*\}\}/gi, `₹${(Number(row.store_credit ?? 0) / 100).toFixed(2)}`);
    const ids = await notify({
      restaurantId, customerId: row.id, phone: row.phone, email: row.email,
      template: `campaign:${campaign.id}`, title: String(campaign.name), body,
      data: { campaignId: campaign.id, campaignName: campaign.name, customerId: row.id },
      channels: [channel],
    });
    notificationIds.push(...ids);
  }
  let sent = 0;
  let failed = 0;
  if (notificationIds.length) {
    const statuses = await db.query<{ status: string; count: number }>(
      `SELECT status, COUNT(*)::int AS count FROM notifications WHERE id = ANY($1::uuid[]) GROUP BY status`, [notificationIds]);
    for (const row of statuses.rows) {
      if (row.status === 'failed') failed += Number(row.count);
      else sent += Number(row.count);
    }
  }
  await db.query(`UPDATE campaigns SET status = 'sent' WHERE id = $1`, [id]);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'campaign.sent', entity: 'campaign', entityId: id, after: { targeted, sent, failed, skipped, channel }, req });
  realtime.publish(`tenant:${restaurantId}`, 'notification.new', { campaignId: id, sent, failed });
  ok(res, {
    campaignId: id, status: 'sent', targeted, sent, failed, skipped, channel,
    note: channel === 'whatsapp' || channel === 'email' || channel === 'sms'
      ? 'External delivery requires a configured provider; failed deliveries are recorded in notification deliveries.'
      : undefined,
  });
}));

/* --------------------------------- feedback -------------------------------- */
crmRouter.post('/feedback', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    orderId: z.string().uuid().nullable().optional(),
    customerId: z.string().uuid().nullable().optional(),
    phone: z.string().trim().max(20).nullable().optional(),
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(2000).nullable().optional(),
  }).parse(req.body);
  const db = getDb();
  let branchId: string | null = null;
  let customerId = input.customerId ?? null;
  let orderNo: string | null = null;
  if (input.orderId) {
    const order = await db.query<{ id: string; branch_id: string; customer_id: string | null; order_no: string }>(
      `SELECT id, branch_id, customer_id, order_no FROM orders WHERE id = $1 AND restaurant_id = $2`, [input.orderId, restaurantId]);
    if (!order.rows[0]) throw errors.notFound('Order not found');
    branchId = order.rows[0].branch_id;
    orderNo = order.rows[0].order_no;
    if (!customerId) customerId = order.rows[0].customer_id;
  }
  if (!customerId && input.phone) {
    const customer = await db.query<{ id: string }>(`SELECT id FROM customers WHERE restaurant_id = $1 AND phone = $2`, [restaurantId, input.phone]);
    customerId = customer.rows[0]?.id ?? null;
  }
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO feedback (restaurant_id, branch_id, order_id, customer_id, rating, comment) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [restaurantId, branchId, input.orderId ?? null, customerId, input.rating, input.comment ?? null],
  );
  const feedbackId = inserted.rows[0]!.id;
  if (input.rating <= 3) {
    await notify({
      restaurantId, branchId, template: 'feedback.low', title: `Low rating received (${input.rating}/5)`,
      body: `A guest rated their experience ${input.rating}/5${orderNo ? ` for order ${orderNo}` : ''}. ${input.comment ? `Comment: ${input.comment}` : 'Please follow up.'}`,
      data: { feedbackId, rating: input.rating, orderId: input.orderId ?? null }, channels: ['in_app', 'browser'],
    });
    realtime.publish([`tenant:${restaurantId}`, ...(branchId ? [`branch:${branchId}`] : [])], 'feedback.low', { feedbackId, rating: input.rating });
  }
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'feedback.created', entity: 'feedback', entityId: feedbackId, after: { rating: input.rating, orderId: input.orderId }, req });
  ok(res, { id: feedbackId, rating: input.rating, comment: input.comment ?? null, orderId: input.orderId ?? null, customerId }, 201);
}));

crmRouter.get('/feedback', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const { page, limit, offset } = pagination(req);
  const rating = typeof req.query.rating === 'string' && req.query.rating ? Number(req.query.rating) : null;
  const db = getDb();
  const where = `f.restaurant_id = $1 AND ($2::int IS NULL OR f.rating = $2)`;
  const [rows, count, summary, distribution] = await Promise.all([
    db.query(
      `SELECT f.*, c.name AS customer_name, c.phone AS customer_phone, o.order_no, b.code AS branch_code
         FROM feedback f LEFT JOIN customers c ON c.id = f.customer_id
         LEFT JOIN orders o ON o.id = f.order_id LEFT JOIN branches b ON b.id = f.branch_id
        WHERE ${where} ORDER BY f.created_at DESC LIMIT ${limit} OFFSET ${offset}`, [restaurantId, rating]),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM feedback f WHERE ${where}`, [restaurantId, rating]),
    db.query<{ avg: string; count: number }>(`SELECT COALESCE(AVG(rating), 0)::text AS avg, COUNT(*)::int AS count FROM feedback WHERE restaurant_id = $1`, [restaurantId]),
    db.query<{ rating: number; count: number }>(`SELECT rating, COUNT(*)::int AS count FROM feedback WHERE restaurant_id = $1 GROUP BY rating ORDER BY rating`, [restaurantId]),
  ]);
  const distMap = new Map(distribution.rows.map((d) => [Number(d.rating), Number(d.count)]));
  const totalCount = Number(summary.rows[0]?.count ?? 0);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    summary: {
      averageRating: Math.round(Number(summary.rows[0]?.avg ?? 0) * 10) / 10,
      count: totalCount,
      distribution: [5, 4, 3, 2, 1].map((stars) => ({ stars, count: distMap.get(stars) ?? 0, percent: totalCount ? Math.round(((distMap.get(stars) ?? 0) / totalCount) * 100) : 0 })),
    },
    items: rows.rows.map((f: any) => ({
      id: f.id, rating: Number(f.rating), comment: f.comment, orderId: f.order_id, orderNo: f.order_no,
      customerId: f.customer_id, customerName: f.customer_name, customerPhone: f.customer_phone,
      branchCode: f.branch_code, createdAt: f.created_at,
    })),
  });
}));
