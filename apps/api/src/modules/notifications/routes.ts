import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { getDb } from '../../db/index.js';

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);

const CHANNELS = ['in_app', 'browser', 'email', 'whatsapp', 'sms'] as const;
const EVENTS = ['order_updates', 'kitchen_alerts', 'waiter_requests', 'inventory_low', 'daily_summary', 'campaigns', 'reservations', 'low_feedback'] as const;

/** Notifications visible to a staff member: directly addressed to them, or unassigned in-app broadcasts. */
const STAFF_VISIBLE = `n.restaurant_id = $1
  AND (n.user_id = $2 OR (n.user_id IS NULL AND n.customer_id IS NULL AND n.guest_id IS NULL AND n.channel IN ('in_app', 'browser')))`;

notificationsRouter.get('/', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const userId = req.ctx.user!.id;
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
  const unreadOnly = req.query.unread === 'true';
  const db = getDb();
  const rows = await db.query(
    `SELECT n.* FROM notifications n
      WHERE ${STAFF_VISIBLE} AND ($3::boolean = false OR n.status <> 'read')
      ORDER BY n.created_at DESC LIMIT ${limit}`,
    [restaurantId, userId, unreadOnly],
  );
  const unread = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM notifications n WHERE ${STAFF_VISIBLE} AND n.status <> 'read'`,
    [restaurantId, userId],
  );
  ok(res, {
    unreadCount: Number(unread.rows[0]?.count ?? 0),
    items: rows.rows.map((n: any) => ({
      id: n.id, channel: n.channel, template: n.template, title: n.title, body: n.body, data: n.data ?? {},
      status: n.status, readAt: n.read_at, createdAt: n.created_at, userId: n.user_id,
      unread: n.status !== 'read',
    })),
  });
}));

notificationsRouter.post('/read-all', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const userId = req.ctx.user!.id;
  const result = await getDb().query<{ id: string }>(
    `UPDATE notifications n SET status = 'read', read_at = now()
      WHERE ${STAFF_VISIBLE} AND n.status <> 'read' RETURNING n.id`,
    [restaurantId, userId],
  );
  ok(res, { marked: result.rows.length });
}));

notificationsRouter.post('/:id/read', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const userId = req.ctx.user!.id;
  const id = parseId(req.params.id, 'notification id');
  const updated = await getDb().query(
    `UPDATE notifications n SET status = 'read', read_at = COALESCE(read_at, now())
      WHERE n.id = $3 AND ${STAFF_VISIBLE} RETURNING n.id, n.status, n.read_at`,
    [restaurantId, userId, id],
  );
  if (!updated.rows[0]) throw errors.notFound('Notification not found');
  ok(res, { id, read: true, status: 'read' });
}));

/* ------------------------------- preferences ------------------------------- */
async function loadPreferences(restaurantId: string, userId: string) {
  const rows = await getDb().query<{ channel: string; event: string; enabled: boolean }>(
    `SELECT channel, event, enabled FROM notification_preferences WHERE restaurant_id = $1 AND user_id = $2`, [restaurantId, userId]);
  const stored = new Map(rows.rows.map((r) => [`${r.event}:${r.channel}`, Boolean(r.enabled)]));
  const defaults: Record<string, boolean> = {
    order_updates: true, kitchen_alerts: true, waiter_requests: true, inventory_low: true,
    daily_summary: true, campaigns: false, reservations: true, low_feedback: true,
  };
  const preferences: { event: string; channel: string; enabled: boolean }[] = [];
  for (const event of EVENTS) {
    for (const channel of CHANNELS) {
      const fallback = event === 'campaigns' ? false : channel === 'in_app' || channel === 'browser' || (channel === 'email' && event === 'daily_summary');
      preferences.push({ event, channel, enabled: stored.get(`${event}:${channel}`) ?? fallback });
    }
  }
  return preferences;
}

notificationsRouter.get('/preferences/mine', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  ok(res, {
    events: EVENTS, channels: CHANNELS,
    preferences: await loadPreferences(restaurantId, req.ctx.user!.id),
  });
}));

notificationsRouter.get('/preferences', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  ok(res, {
    events: EVENTS, channels: CHANNELS,
    preferences: await loadPreferences(restaurantId, req.ctx.user!.id),
  });
}));

notificationsRouter.put('/preferences', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const userId = req.ctx.user!.id;
  const input = z.object({
    preferences: z.array(z.object({
      event: z.enum(EVENTS),
      channel: z.enum(CHANNELS),
      enabled: z.boolean(),
    })).min(1).max(200),
  }).parse(req.body);
  const db = getDb();
  const seen = new Set<string>();
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM notification_preferences WHERE restaurant_id = $1 AND user_id = $2`, [restaurantId, userId]);
    for (const pref of input.preferences) {
      const key = `${pref.event}:${pref.channel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      await tx.query(
        `INSERT INTO notification_preferences (restaurant_id, user_id, channel, event, enabled) VALUES ($1,$2,$3,$4,$5)`,
        [restaurantId, userId, pref.channel, pref.event, pref.enabled],
      );
    }
  });
  await audit({ restaurantId, actorId: userId, action: 'notification_preferences.updated', entity: 'user', entityId: userId, after: { count: input.preferences.length }, req });
  ok(res, { events: EVENTS, channels: CHANNELS, preferences: await loadPreferences(restaurantId, userId) });
}));

/* ---------------------------------- test ----------------------------------- */
notificationsRouter.post('/test', requirePerm(PERMISSIONS.NOTIFICATION_MANAGE, PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.RESTAURANT_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const user = req.ctx.user!;
  const input = z.object({
    channel: z.enum(CHANNELS).default('in_app'),
    title: z.string().trim().min(1).max(160).default('Test notification'),
    body: z.string().trim().min(1).max(1000).default('This is a test notification from RestroOS. If you can see this, notifications are working.'),
    phone: z.string().trim().min(8).max(20).optional(),
    email: z.string().email().optional(),
  }).parse(req.body ?? {});
  const profile = await getDb().query<{ phone: string | null; email: string | null }>(`SELECT phone, email FROM users WHERE id = $1`, [user.id]);
  const phone = input.phone ?? profile.rows[0]?.phone ?? undefined;
  const email = input.email ?? profile.rows[0]?.email ?? undefined;
  let destinationError: string | null = null;
  if ((input.channel === 'whatsapp' || input.channel === 'sms') && !phone) destinationError = 'Add a phone number to your profile or provide one to send this channel.';
  if (input.channel === 'email' && !email) destinationError = 'Add an email to your profile or provide one to send this channel.';
  if (destinationError) throw errors.badRequest(destinationError);
  const ids = await notify({
    restaurantId, branchId: req.ctx.activeBranchId ?? null, userId: user.id, phone, email,
    template: 'test', title: input.title, body: input.body,
    data: { test: true, sentBy: user.id }, channels: [input.channel],
  });
  const deliveries = await getDb().query(
    `SELECT d.id, d.notification_id, d.channel, d.provider, d.provider_ref, d.status, d.error, d.attempted_at
       FROM notification_deliveries d WHERE d.notification_id = ANY($1::uuid[])`, [ids]);
  ok(res, {
    sent: deliveries.rows.every((d: any) => d.status === 'sent'),
    notificationIds: ids,
    deliveries: deliveries.rows.map((d: any) => ({
      id: d.id, notificationId: d.notification_id, channel: d.channel, provider: d.provider, providerRef: d.provider_ref,
      status: d.status, error: d.error, attemptedAt: d.attempted_at,
    })),
    note: deliveries.rows.some((d: any) => d.status === 'failed')
      ? 'External providers (WhatsApp / email / SMS) must be configured under Settings → Integrations. The attempt has been logged.'
      : undefined,
  }, 201);
}));

/* --------------------------------- deliveries ------------------------------ */
notificationsRouter.get('/deliveries', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit ?? 50) || 50));
  const channel = typeof req.query.channel === 'string' && (CHANNELS as readonly string[]).includes(req.query.channel) ? req.query.channel : null;
  const status = typeof req.query.status === 'string' && ['queued', 'sent', 'failed'].includes(req.query.status) ? req.query.status : null;
  const db = getDb();
  const where = `n.restaurant_id = $1 AND ($2::text IS NULL OR d.channel = $2) AND ($3::text IS NULL OR d.status = $3)`;
  const [rows, summary] = await Promise.all([
    db.query(
      `SELECT d.*, n.title, n.template, n.customer_id, n.user_id
         FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE ${where} ORDER BY d.created_at DESC LIMIT ${limit}`,
      [restaurantId, channel, status]),
    db.query(
      `SELECT d.status, COUNT(*)::int AS count FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id
        WHERE n.restaurant_id = $1 GROUP BY d.status`, [restaurantId]),
  ]);
  const summaryMap: Record<string, number> = {};
  for (const row of summary.rows as any[]) summaryMap[row.status] = Number(row.count);
  ok(res, {
    summary: { sent: summaryMap.sent ?? 0, failed: summaryMap.failed ?? 0, queued: summaryMap.queued ?? 0 },
    items: rows.rows.map((d: any) => ({
      id: d.id, notificationId: d.notification_id, channel: d.channel, provider: d.provider, providerRef: d.provider_ref,
      status: d.status, error: d.error, attemptedAt: d.attempted_at, createdAt: d.created_at,
      title: d.title, template: d.template,
    })),
  });
}));
