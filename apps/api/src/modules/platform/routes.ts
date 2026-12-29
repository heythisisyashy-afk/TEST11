import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { authenticate, requirePlatform } from '../../core/auth.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';

export const platformRouter = Router();
platformRouter.use(authenticate, requirePlatform);

function paginationClause(req: Request, maxLimit = 100): { page: number; limit: number; offset: number } {
  const { page, limit, offset } = pagination(req);
  return { page, limit: Math.min(maxLimit, limit), offset };
}

/* -------------------------------- restaurants ------------------------------ */
platformRouter.get('/restaurants', asyncHandler(async (req, res) => {
  const { page, limit, offset } = paginationClause(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const status = typeof req.query.status === 'string' && ['pending', 'approved', 'suspended'].includes(req.query.status) ? req.query.status : null;
  const db = getDb();
  const where = `($1 = '' OR r.name ILIKE $2 OR r.slug ILIKE $2 OR COALESCE(r.email, '') ILIKE $2) AND ($3::text IS NULL OR r.status = $3)`;
  const [rows, count, summary] = await Promise.all([
    db.query(
      `SELECT r.*,
              (SELECT COUNT(*)::int FROM branches b WHERE b.restaurant_id = r.id AND b.is_active = true) AS branch_count,
              (SELECT COUNT(*)::int FROM employees e WHERE e.restaurant_id = r.id AND e.status = 'active') AS staff_count,
              (SELECT COUNT(*)::int FROM orders o WHERE o.restaurant_id = r.id AND o.status <> 'cancelled') AS order_count,
              (SELECT COALESCE(SUM(o.total), 0)::int FROM orders o WHERE o.restaurant_id = r.id AND o.status <> 'cancelled'
                 AND o.created_at >= now() - interval '30 days') AS gmv_30d,
              (SELECT COUNT(*)::int FROM customers c WHERE c.restaurant_id = r.id) AS customer_count,
              (SELECT row_to_json(sub) FROM (
                 SELECT p.id, p.code, p.name, s.status, s.current_period_start, s.current_period_end, s.trial_ends_at
                   FROM subscriptions s JOIN plans p ON p.id = s.plan_id
                  WHERE s.restaurant_id = r.id ORDER BY s.created_at DESC LIMIT 1
               ) sub) AS subscription,
              (SELECT u.name FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id JOIN users u ON u.id = ur.user_id
                WHERE ur.restaurant_id = r.id AND ro.code = 'owner' LIMIT 1) AS owner_name,
              (SELECT u.email FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id JOIN users u ON u.id = ur.user_id
                WHERE ur.restaurant_id = r.id AND ro.code = 'owner' LIMIT 1) AS owner_email
         FROM restaurants r
        WHERE ${where}
        ORDER BY r.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      [q, `%${q}%`, status]),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM restaurants r WHERE ${where}`, [q, `%${q}%`, status]),
    db.query(`SELECT COUNT(*)::int AS total,
                     COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
                     COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
                     COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended,
                     COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d
                FROM restaurants`),
  ]);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    summary: summary.rows[0] ?? {},
    restaurants: rows.rows.map((r: any) => ({
      id: r.id, name: r.name, slug: r.slug, legalName: r.legal_name, gstin: r.gstin, phone: r.phone, email: r.email,
      address: r.address ?? {}, currency: r.currency, timezone: r.timezone, status: r.status,
      approvedAt: r.approved_at, createdAt: r.created_at, updatedAt: r.updated_at,
      branchCount: Number(r.branch_count ?? 0), staffCount: Number(r.staff_count ?? 0), orderCount: Number(r.order_count ?? 0),
      gmv30d: Number(r.gmv_30d ?? 0), customerCount: Number(r.customer_count ?? 0),
      ownerName: r.owner_name ?? null, ownerEmail: r.owner_email ?? null,
      subscription: r.subscription ? {
        id: r.subscription.id, planCode: r.subscription.code, planName: r.subscription.name, status: r.subscription.status,
        currentPeriodStart: r.subscription.current_period_start, currentPeriodEnd: r.subscription.current_period_end,
        trialEndsAt: r.subscription.trial_ends_at,
      } : null,
    })),
  });
}));

platformRouter.patch('/restaurants/:id/status', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'restaurant id');
  const input = z.object({
    status: z.enum(['pending', 'approved', 'suspended']),
    reason: z.string().trim().max(500).optional(),
  }).parse(req.body);
  const db = getDb();
  const existing = await db.query<{ id: string; name: string; status: string }>(`SELECT id, name, status FROM restaurants WHERE id = $1`, [id]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('Restaurant not found');
  await db.query(
    `UPDATE restaurants SET status = $1,
            approved_at = CASE WHEN $1 = 'approved' THEN COALESCE(approved_at, now()) ELSE approved_at END,
            updated_at = now()
      WHERE id = $2`, [input.status, id]);
  const staff = await db.query<{ user_id: string }>(
    `SELECT DISTINCT ur.user_id FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.restaurant_id = $1 AND u.status = 'active'`, [id]);
  let notifications = 0;
  if (staff.rows.length && before.status !== input.status) {
    const title = input.status === 'approved' ? `${before.name} is approved on RestroOS`
      : input.status === 'suspended' ? `${before.name} has been suspended` : `${before.name} status updated`;
    const body = input.status === 'approved'
      ? 'Your restaurant has been approved. You can now go live with QR ordering, POS, KDS and more.'
      : input.status === 'suspended'
        ? `Your restaurant account has been suspended${input.reason ? `: ${input.reason}` : '.'} Contact support for help.`
        : 'Your restaurant account status was updated by the RestroOS team.';
    for (const member of staff.rows) {
      const ids = await notify({
        restaurantId: id, userId: member.user_id, template: 'platform.status', title, body,
        data: { restaurantId: id, status: input.status, reason: input.reason ?? null }, channels: ['in_app'],
      });
      notifications += ids.length;
    }
  }
  realtime.publish(`tenant:${id}`, 'platform.status', { restaurantId: id, status: input.status });
  await audit({
    actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.restaurant.status', entity: 'restaurant', entityId: id,
    before: { status: before.status }, after: { status: input.status, reason: input.reason ?? null }, req,
  });
  ok(res, { id, name: before.name, previousStatus: before.status, status: input.status, notificationsSent: notifications });
}));

/* ----------------------------------- plans --------------------------------- */
function mapPlan(p: any) {
  return {
    id: p.id, code: p.code, name: p.name, description: p.description,
    priceMonthly: Number(p.price_monthly ?? 0), priceYearly: Number(p.price_yearly ?? 0),
    featureLimits: p.feature_limits ?? {}, isActive: Boolean(p.is_active), createdAt: p.created_at,
    activeSubscriptions: p.active_subscriptions === undefined ? undefined : Number(p.active_subscriptions),
    mrr: p.mrr === undefined ? undefined : Number(p.mrr),
  };
}

platformRouter.get('/plans', asyncHandler(async (_req, res) => {
  const rows = await getDb().query(
    `SELECT p.*, COUNT(s.id) FILTER (WHERE s.status IN ('active', 'trialing'))::int AS active_subscriptions,
            COALESCE(SUM(CASE WHEN s.status = 'active' THEN p.price_monthly ELSE 0 END), 0)::int AS mrr
       FROM plans p LEFT JOIN subscriptions s ON s.plan_id = p.id
      GROUP BY p.id ORDER BY p.price_monthly ASC, p.name ASC`);
  ok(res, rows.rows.map(mapPlan));
}));

const planSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[a-z0-9_]+$/, 'Use lowercase letters, numbers and underscores'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().optional(),
  priceMonthly: z.number().int().min(0).max(100_000_000),
  priceYearly: z.number().int().min(0).max(1_000_000_000).default(0),
  featureLimits: z.record(z.unknown()).optional(),
  isActive: z.boolean().optional(),
});

platformRouter.post('/plans', asyncHandler(async (req, res) => {
  const input = planSchema.parse(req.body);
  const inserted = await getDb().query(
    `INSERT INTO plans (code, name, description, price_monthly, price_yearly, feature_limits, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [input.code, input.name, input.description ?? null, input.priceMonthly, input.priceYearly, JSON.stringify(input.featureLimits ?? {}), input.isActive ?? true]);
  const row = inserted.rows[0] as any;
  await audit({ actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.plan.created', entity: 'plan', entityId: row.id, after: { code: input.code, name: input.name }, req });
  ok(res, mapPlan(row), 201);
}));

platformRouter.patch('/plans/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'plan id');
  const input = planSchema.partial().parse(req.body);
  const db = getDb();
  const existing = await db.query(`SELECT * FROM plans WHERE id = $1`, [id]);
  const before = existing.rows[0] as any;
  if (!before) throw errors.notFound('Plan not found');
  const updated = await db.query(
    `UPDATE plans SET code = $1, name = $2, description = $3, price_monthly = $4, price_yearly = $5, feature_limits = $6, is_active = $7
      WHERE id = $8 RETURNING *`,
    [input.code ?? before.code, input.name ?? before.name, input.description === undefined ? before.description : input.description,
      input.priceMonthly ?? before.price_monthly, input.priceYearly ?? before.price_yearly,
      JSON.stringify(input.featureLimits ?? before.feature_limits ?? {}), input.isActive ?? before.is_active, id]);
  await audit({ actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.plan.updated', entity: 'plan', entityId: id, before: mapPlan(before), after: input, req });
  ok(res, mapPlan(updated.rows[0]));
}));

/* ------------------------------- subscriptions ----------------------------- */
platformRouter.get('/subscriptions', asyncHandler(async (req, res) => {
  const { page, limit, offset } = paginationClause(req);
  const status = typeof req.query.status === 'string' && ['trialing', 'active', 'past_due', 'cancelled', 'expired'].includes(req.query.status) ? req.query.status : null;
  const planId = typeof req.query.planId === 'string' && req.query.planId ? parseId(req.query.planId, 'planId') : null;
  const where = `($1::text IS NULL OR s.status = $1) AND ($2::uuid IS NULL OR s.plan_id = $2)`;
  const db = getDb();
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT s.*, p.code AS plan_code, p.name AS plan_name, p.price_monthly, p.price_yearly, r.name AS restaurant_name, r.slug AS restaurant_slug, r.status AS restaurant_status
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id JOIN restaurants r ON r.id = s.restaurant_id
        WHERE ${where} ORDER BY s.created_at DESC LIMIT ${limit} OFFSET ${offset}`, [status, planId]),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM subscriptions s WHERE ${where}`, [status, planId]),
  ]);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    subscriptions: rows.rows.map((s: any) => ({
      id: s.id, restaurantId: s.restaurant_id, restaurantName: s.restaurant_name, restaurantSlug: s.restaurant_slug, restaurantStatus: s.restaurant_status,
      planId: s.plan_id, planCode: s.plan_code, planName: s.plan_name,
      priceMonthly: Number(s.price_monthly ?? 0), priceYearly: Number(s.price_yearly ?? 0), status: s.status,
      trialEndsAt: s.trial_ends_at, currentPeriodStart: s.current_period_start, currentPeriodEnd: s.current_period_end, createdAt: s.created_at,
    })),
  });
}));

platformRouter.patch('/subscriptions/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'subscription id');
  const input = z.object({
    status: z.enum(['trialing', 'active', 'past_due', 'cancelled', 'expired']).optional(),
    planId: z.string().uuid().optional(),
    currentPeriodEnd: z.string().datetime().nullable().optional(),
    trialEndsAt: z.string().datetime().nullable().optional(),
  }).parse(req.body);
  const db = getDb();
  const existing = await db.query(`SELECT * FROM subscriptions WHERE id = $1`, [id]);
  const before = existing.rows[0] as any;
  if (!before) throw errors.notFound('Subscription not found');
  if (input.planId) {
    const plan = await db.query(`SELECT id FROM plans WHERE id = $1`, [input.planId]);
    if (!plan.rows.length) throw errors.badRequest('Plan not found');
  }
  const updated = await db.query(
    `UPDATE subscriptions SET status = $1, plan_id = $2, current_period_end = $3, trial_ends_at = $4 WHERE id = $5 RETURNING *`,
    [input.status ?? before.status, input.planId ?? before.plan_id,
      input.currentPeriodEnd === undefined ? before.current_period_end : input.currentPeriodEnd,
      input.trialEndsAt === undefined ? before.trial_ends_at : input.trialEndsAt, id]);
  await audit({ actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.subscription.updated', entity: 'subscription', entityId: id, before: { status: before.status, planId: before.plan_id }, after: input, req });
  ok(res, updated.rows[0]);
}));

/* ----------------------------------- users --------------------------------- */
platformRouter.get('/users', asyncHandler(async (req, res) => {
  const { page, limit, offset } = paginationClause(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const role = typeof req.query.role === 'string' && req.query.role ? req.query.role : null;
  const where = `($1 = '' OR u.name ILIKE $2 OR COALESCE(u.email, '') ILIKE $2 OR COALESCE(u.phone, '') ILIKE $2)
    AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id WHERE ur2.user_id = u.id AND r2.code = $3))`;
  const db = getDb();
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT u.id, u.name, u.email, u.phone, u.status, u.is_platform, u.last_login_at, u.created_at,
              COALESCE((SELECT json_agg(jsonb_build_object('code', r.code, 'roleName', r.name, 'restaurantId', ur.restaurant_id, 'branchId', ur.branch_id))
                          FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '[]'::json) AS roles,
              (SELECT string_agg(DISTINCT r2.name, ', ') FROM user_roles ur2 JOIN roles r2 ON r2.id = ur2.role_id
                JOIN restaurants r2rest ON r2rest.id = ur2.restaurant_id WHERE ur2.user_id = u.id) AS restaurant_names
         FROM users u
        WHERE ${where}
        ORDER BY u.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      [q, `%${q}%`, role]),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM users u WHERE ${where}`, [q, `%${q}%`, role]),
  ]);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    users: rows.rows.map((u: any) => ({
      id: u.id, name: u.name, email: u.email, phone: u.phone, status: u.status, isPlatform: Boolean(u.is_platform),
      lastLoginAt: u.last_login_at, createdAt: u.created_at,
      roles: Array.isArray(u.roles) ? u.roles : [], restaurantNames: u.restaurant_names ? String(u.restaurant_names).split(', ') : [],
    })),
  });
}));

platformRouter.patch('/users/:id/status', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'user id');
  const input = z.object({ status: z.enum(['active', 'inactive', 'suspended']) }).parse(req.body);
  const db = getDb();
  const existing = await db.query<{ id: string; name: string; status: string; is_platform: boolean }>(`SELECT id, name, status, is_platform FROM users WHERE id = $1`, [id]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('User not found');
  if (before.is_platform && input.status !== 'active') throw errors.forbidden('Platform administrators cannot be suspended through this endpoint');
  if (id === req.ctx.user?.id && input.status !== 'active') throw errors.badRequest('You cannot deactivate your own account');
  await db.query(`UPDATE users SET status = $1, updated_at = now() WHERE id = $2`, [input.status, id]);
  if (input.status !== 'active') {
    await db.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [id]);
  }
  await audit({ actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.user.status', entity: 'user', entityId: id, before: { status: before.status }, after: { status: input.status }, req });
  ok(res, { id, name: before.name, previousStatus: before.status, status: input.status });
}));

/* --------------------------------- analytics ------------------------------- */
platformRouter.get('/analytics', asyncHandler(async (_req, res) => {
  const db = getDb();
  const [restaurants, users, commerce, plans, topRestaurants, growth, tickets, subsByStatus] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
                     COUNT(*) FILTER (WHERE status = 'pending')::int AS pending, COUNT(*) FILTER (WHERE status = 'suspended')::int AS suspended,
                     COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d,
                     COUNT(*) FILTER (WHERE approved_at >= date_trunc('month', now()))::int AS approved_this_month
                FROM restaurants`),
    db.query(`SELECT COUNT(*)::int AS total,
                     COUNT(*) FILTER (WHERE last_login_at >= now() - interval '30 days')::int AS active_30d,
                     COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS new_30d
                FROM users WHERE is_platform = false`),
    db.query(`SELECT COUNT(*)::int AS orders_total,
                     COUNT(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS orders_30d,
                     COUNT(*) FILTER (WHERE created_at >= date_trunc('day', now()))::int AS orders_today,
                     COALESCE(SUM(total) FILTER (WHERE status <> 'cancelled'), 0)::int AS gmv_total,
                     COALESCE(SUM(total) FILTER (WHERE status <> 'cancelled' AND created_at >= now() - interval '30 days'), 0)::int AS gmv_30d,
                     COALESCE(SUM(total) FILTER (WHERE status <> 'cancelled' AND created_at >= date_trunc('day', now())), 0)::int AS gmv_today
                FROM orders`),
    db.query(`SELECT p.id, p.code, p.name, p.price_monthly, p.price_yearly, p.is_active,
                     COUNT(s.id) FILTER (WHERE s.status IN ('active', 'trialing'))::int AS subscriptions,
                     COUNT(s.id) FILTER (WHERE s.status = 'active')::int AS active_subscriptions,
                     COALESCE(SUM(CASE WHEN s.status = 'active' THEN p.price_monthly ELSE 0 END), 0)::int AS mrr
                FROM plans p LEFT JOIN subscriptions s ON s.plan_id = p.id
               GROUP BY p.id ORDER BY mrr DESC, p.price_monthly DESC`),
    db.query(`SELECT r.id, r.name, r.slug, r.status, r.created_at,
                     COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= now() - interval '30 days'), 0)::int AS gmv_30d,
                     COUNT(o.id) FILTER (WHERE o.status <> 'cancelled' AND o.created_at >= now() - interval '30 days')::int AS orders_30d
                FROM restaurants r LEFT JOIN orders o ON o.restaurant_id = r.id
               GROUP BY r.id ORDER BY gmv_30d DESC, orders_30d DESC LIMIT 8`),
    db.query(`SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
                FROM restaurants WHERE created_at >= now() - interval '60 days' GROUP BY day ORDER BY day`),
    db.query(`SELECT COUNT(*) FILTER (WHERE status IN ('open', 'pending'))::int AS open,
                     COUNT(*) FILTER (WHERE priority IN ('high', 'urgent') AND status IN ('open', 'pending'))::int AS high_priority,
                     COUNT(*)::int AS total FROM support_tickets`),
    db.query(`SELECT status, COUNT(*)::int AS count FROM subscriptions GROUP BY status`),
  ]);
  const mrr = plans.rows.reduce((sum, p: any) => sum + Number(p.mrr ?? 0), 0);
  const activeSubs = plans.rows.reduce((sum, p: any) => sum + Number(p.active_subscriptions ?? 0), 0);
  const subsMap: Record<string, number> = {};
  for (const row of subsByStatus.rows as any[]) subsMap[row.status] = Number(row.count);
  ok(res, {
    generatedAt: new Date().toISOString(),
    restaurants: restaurants.rows[0],
    users: users.rows[0],
    commerce: commerce.rows[0],
    billing: { mrr, arr: mrr * 12, activeSubscriptions: activeSubs, arpa: activeSubs ? Math.round(mrr / activeSubs) : 0, subscriptionsByStatus: subsMap },
    plans: plans.rows.map((p: any) => ({
      id: p.id, code: p.code, name: p.name, priceMonthly: Number(p.price_monthly), priceYearly: Number(p.price_yearly),
      isActive: Boolean(p.is_active), subscriptions: Number(p.subscriptions ?? 0), activeSubscriptions: Number(p.active_subscriptions ?? 0), mrr: Number(p.mrr ?? 0),
    })),
    topRestaurants: topRestaurants.rows.map((r: any) => ({
      id: r.id, name: r.name, slug: r.slug, status: r.status, createdAt: r.created_at, gmv30d: Number(r.gmv_30d), orders30d: Number(r.orders_30d),
    })),
    restaurantGrowth: growth.rows.map((g: any) => ({ date: g.day, count: Number(g.count) })),
    tickets: tickets.rows[0],
  });
}));

/* ---------------------------------- tickets -------------------------------- */
platformRouter.get('/tickets', asyncHandler(async (req, res) => {
  const { page, limit, offset } = paginationClause(req);
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
  const priority = typeof req.query.priority === 'string' && req.query.priority ? req.query.priority : null;
  const where = `($1::text IS NULL OR t.status = $1) AND ($2::text IS NULL OR t.priority = $2)`;
  const db = getDb();
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT t.*, r.name AS restaurant_name, u.name AS opened_by_name, a.name AS assignee_name
         FROM support_tickets t LEFT JOIN restaurants r ON r.id = t.restaurant_id
         LEFT JOIN users u ON u.id = t.opened_by LEFT JOIN users a ON a.id = t.assignee_id
        WHERE ${where} ORDER BY t.created_at DESC LIMIT ${limit} OFFSET ${offset}`, [status, priority]),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM support_tickets t WHERE ${where}`, [status, priority]),
  ]);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    tickets: rows.rows.map((t: any) => ({
      id: t.id, restaurantId: t.restaurant_id, restaurantName: t.restaurant_name, subject: t.subject, body: t.body,
      status: t.status, priority: t.priority, openedByName: t.opened_by_name, assigneeId: t.assignee_id, assigneeName: t.assignee_name,
      createdAt: t.created_at, updatedAt: t.updated_at,
    })),
  });
}));

platformRouter.patch('/tickets/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id, 'ticket id');
  const input = z.object({
    status: z.enum(['open', 'pending', 'resolved', 'closed']).optional(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    assigneeId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const db = getDb();
  const existing = await db.query(`SELECT * FROM support_tickets WHERE id = $1`, [id]);
  const before = existing.rows[0] as any;
  if (!before) throw errors.notFound('Ticket not found');
  if (input.assigneeId) {
    const assignee = await db.query(`SELECT id FROM users WHERE id = $1`, [input.assigneeId]);
    if (!assignee.rows.length) throw errors.badRequest('Assignee not found');
  }
  const updated = await db.query(
    `UPDATE support_tickets SET status = $1, priority = $2, assignee_id = $3, updated_at = now() WHERE id = $4 RETURNING *`,
    [input.status ?? before.status, input.priority ?? before.priority,
      input.assigneeId === undefined ? before.assignee_id : input.assigneeId, id]);
  await audit({ actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.ticket.updated', entity: 'support_ticket', entityId: id, before: { status: before.status, priority: before.priority, assigneeId: before.assignee_id }, after: input, req });
  ok(res, updated.rows[0]);
}));

/* ------------------------------- announcements ----------------------------- */
platformRouter.get('/announcements', asyncHandler(async (_req, res) => {
  const rows = await getDb().query(
    `SELECT a.*, u.name AS created_by_name FROM announcements a LEFT JOIN users u ON u.id = a.created_by
      ORDER BY a.created_at DESC LIMIT 100`);
  ok(res, rows.rows.map((a: any) => ({
    id: a.id, title: a.title, body: a.body, audience: a.audience, publishedAt: a.published_at,
    createdByName: a.created_by_name, createdAt: a.created_at,
  })));
}));

platformRouter.post('/announcements', asyncHandler(async (req, res) => {
  const input = z.object({
    title: z.string().trim().min(2).max(160),
    body: z.string().trim().min(2).max(4000),
    audience: z.enum(['all', 'owners', 'staff']).default('all'),
    publishNow: z.boolean().default(true),
  }).parse(req.body);
  const db = getDb();
  const inserted = await db.query<{ id: string; created_at: string }>(
    `INSERT INTO announcements (title, body, audience, published_at, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`,
    [input.title, input.body, input.audience, input.publishNow ? new Date().toISOString() : null, req.ctx.user?.id ?? null]);
  const id = inserted.rows[0]!.id;
  let delivered = 0;
  if (input.publishNow) {
    const recipients = await db.query<{ user_id: string }>(
      `SELECT DISTINCT u.id AS user_id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'active' AND u.is_platform = false
          AND ($1 = 'all' OR ($1 = 'owners' AND r.code = 'owner') OR ($1 = 'staff' AND r.code <> 'owner'))
        LIMIT 500`, [input.audience]);
    for (const recipient of recipients.rows) {
      const ids = await notify({
        userId: recipient.user_id, template: 'announcement', title: input.title, body: input.body,
        data: { announcementId: id, audience: input.audience }, channels: ['in_app'],
      });
      delivered += ids.length;
    }
    realtime.publish('public', 'announcement.published', { id, title: input.title, audience: input.audience });
  }
  await audit({ actorId: req.ctx.user?.id, actorType: 'platform', action: 'platform.announcement.created', entity: 'announcement', entityId: id, after: { title: input.title, audience: input.audience, delivered }, req });
  ok(res, {
    id, title: input.title, body: input.body, audience: input.audience,
    publishedAt: input.publishNow ? new Date().toISOString() : null, delivered, createdAt: inserted.rows[0]!.created_at,
  }, 201);
}));

/* --------------------------------- activity -------------------------------- */
platformRouter.get('/activity', asyncHandler(async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
  const restaurantId = typeof req.query.restaurantId === 'string' && req.query.restaurantId ? parseId(req.query.restaurantId, 'restaurantId') : null;
  const action = typeof req.query.action === 'string' && req.query.action ? req.query.action : null;
  const rows = await getDb().query(
    `SELECT a.*, u.name AS actor_name, u.email AS actor_email, r.name AS restaurant_name, b.code AS branch_code
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       LEFT JOIN restaurants r ON r.id = a.restaurant_id LEFT JOIN branches b ON b.id = a.branch_id
      WHERE ($1::uuid IS NULL OR a.restaurant_id = $1) AND ($2::text IS NULL OR a.action ILIKE $2)
      ORDER BY a.created_at DESC LIMIT ${limit}`,
    [restaurantId, action ? `%${action}%` : null]);
  ok(res, rows.rows.map((a: any) => ({
    id: a.id, action: a.action, entity: a.entity, entityId: a.entity_id, actorId: a.actor_id, actorType: a.actor_type,
    actorName: a.actor_name ?? (a.actor_type === 'system' ? 'System' : a.actor_type === 'customer' ? 'Customer' : a.actor_type),
    actorEmail: a.actor_email, restaurantId: a.restaurant_id, restaurantName: a.restaurant_name, branchId: a.branch_id,
    branchCode: a.branch_code, before: a.before, after: a.after, ip: a.ip, createdAt: a.created_at,
  })));
}));
