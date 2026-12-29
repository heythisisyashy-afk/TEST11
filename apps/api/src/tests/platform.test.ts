import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const uniquePhone = () => `+9198${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

interface Session {
  token: string;
  user: { id: string; name: string; email: string; isPlatform?: boolean; permissions: string[] };
}

async function login(email: string, password: string): Promise<Session> {
  const response = await request(app).post('/api/auth/login').send({ email, password });
  expect(response.status, `login failed for ${email}: ${JSON.stringify(response.body)}`).toBe(200);
  return { token: response.body.data.accessToken as string, user: response.body.data.user };
}

function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

let admin: Session;

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  admin = await login('admin@restroos.dev', 'Admin@123');
});

describe('super admin platform console', () => {
  it('logs in as a platform administrator with platform.admin permission', async () => {
    expect(admin.user.isPlatform).toBe(true);
    expect(admin.user.permissions).toContain('platform.admin');

    const me = await request(app).get('/api/auth/me').set(auth(admin.token));
    expect(me.status).toBe(200);
    expect(me.body.data.user.isPlatform).toBe(true);
    expect(me.body.data.user.id).toBe(admin.user.id);
  });

  it('serves platform analytics across tenants', async () => {
    const analytics = await request(app).get('/api/platform/analytics').set(auth(admin.token));
    expect(analytics.status, JSON.stringify(analytics.body)).toBe(200);
    const data = analytics.body.data;
    expect(data.restaurants.total).toBeGreaterThanOrEqual(1);
    expect(data.restaurants.approved).toBeGreaterThanOrEqual(1);
    expect(data.users.total).toBeGreaterThanOrEqual(1);
    expect(data.commerce).toBeTruthy();
    expect(typeof data.commerce.gmv_total).toBe('number');
    expect(data.billing).toBeTruthy();
    expect(Array.isArray(data.plans)).toBe(true);
    expect(data.plans.length).toBeGreaterThanOrEqual(4);
    expect(Array.isArray(data.topRestaurants)).toBe(true);
    expect(Array.isArray(data.restaurantGrowth)).toBe(true);
    expect(data.tickets).toBeTruthy();
  });

  it('approves and suspends a newly registered restaurant and records activity', async () => {
    const id = suffix();
    const slug = `qa-plat-${id}`;
    const email = `qa-plat-${id}@example.com`;
    const register = await request(app).post('/api/auth/register').send({
      restaurantName: `Platform QA ${id}`, slug, ownerName: 'Platform QA Owner',
      email, phone: uniquePhone(), password: 'Owner@123',
    });
    expect(register.status, JSON.stringify(register.body)).toBe(201);
    const restaurantId = register.body.data.restaurantId as string;
    const branchId = register.body.data.user.branchIds[0] as string;
    const ownerId = register.body.data.user.id as string;
    const ownerToken = register.body.data.accessToken as string;

    // Pending restaurants are not exposed through the public kiosk directory.
    const kioskBefore = await request(app).get('/api/kiosk/branches');
    expect(kioskBefore.body.data.some((b: any) => b.id === branchId)).toBe(false);

    const list = await request(app).get('/api/platform/restaurants').query({ q: slug }).set(auth(admin.token));
    expect(list.status).toBe(200);
    const found = list.body.data.restaurants.find((r: any) => r.id === restaurantId);
    expect(found).toBeTruthy();
    expect(found.status).toBe('pending');
    expect(found.ownerEmail).toBe(email);
    expect(found.subscription).toBeTruthy();
    expect(found.subscription.planCode).toBe('free_trial');

    const approved = await request(app).patch(`/api/platform/restaurants/${restaurantId}/status`)
      .set(auth(admin.token)).send({ status: 'approved' });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.data.previousStatus).toBe('pending');
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.notificationsSent).toBeGreaterThanOrEqual(1);

    const kioskAfter = await request(app).get('/api/kiosk/branches');
    expect(kioskAfter.body.data.some((b: any) => b.id === branchId)).toBe(true);

    const suspended = await request(app).patch(`/api/platform/restaurants/${restaurantId}/status`)
      .set(auth(admin.token)).send({ status: 'suspended', reason: 'QA billing hold' });
    expect(suspended.status).toBe(200);
    expect(suspended.body.data.previousStatus).toBe('approved');
    expect(suspended.body.data.status).toBe('suspended');

    const kioskSuspended = await request(app).get('/api/kiosk/branches');
    expect(kioskSuspended.body.data.some((b: any) => b.id === branchId)).toBe(false);

    const invalidStatus = await request(app).patch(`/api/platform/restaurants/${restaurantId}/status`)
      .set(auth(admin.token)).send({ status: 'closed' });
    expect(invalidStatus.status).toBe(400);

    const activity = await request(app).get('/api/platform/activity')
      .query({ action: 'platform.restaurant.status' }).set(auth(admin.token));
    expect(activity.status).toBe(200);
    const entries = activity.body.data as any[];
    expect(entries.some((a) => a.action === 'platform.restaurant.status' && a.entityId === restaurantId && a.after?.status === 'suspended')).toBe(true);

    // The QA owner token stays usable while the account is active; we use it for user-status tests below.
    const qaMe = await request(app).get('/api/auth/me').set(auth(ownerToken));
    expect(qaMe.status).toBe(200);
    expect(qaMe.body.data.user.id).toBe(ownerId);
  });

  it('creates and updates plans and manages subscriptions', async () => {
    const plans = await request(app).get('/api/platform/plans').set(auth(admin.token));
    expect(plans.status).toBe(200);
    const planList = plans.body.data as any[];
    expect(planList.map((p) => p.code)).toEqual(expect.arrayContaining(['free_trial', 'starter', 'professional', 'enterprise']));
    const starter = planList.find((p) => p.code === 'starter');

    const code = `qa_plan_${suffix()}`.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
    const created = await request(app).post('/api/platform/plans').set(auth(admin.token)).send({
      code, name: 'QA Growth Plan', description: 'Temporary plan for integration tests',
      priceMonthly: 49900, priceYearly: 499000, featureLimits: { branches: 3, staff: 25 },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.code).toBe(code);
    expect(created.body.data.priceMonthly).toBe(49900);
    expect(created.body.data.isActive).toBe(true);
    const planId = created.body.data.id as string;

    const updated = await request(app).patch(`/api/platform/plans/${planId}`).set(auth(admin.token)).send({
      name: 'QA Growth Plan Plus', priceMonthly: 59900, isActive: false,
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.name).toBe('QA Growth Plan Plus');
    expect(updated.body.data.priceMonthly).toBe(59900);
    expect(updated.body.data.isActive).toBe(false);

    const duplicate = await request(app).post('/api/platform/plans').set(auth(admin.token)).send({
      code, name: 'Duplicate QA Plan', priceMonthly: 1000, priceYearly: 0,
    });
    expect([400, 409, 500]).toContain(duplicate.status);

    // Every registered restaurant gets a free-trial subscription. Use a fresh one so this test is self-contained.
    const id = suffix();
    const register = await request(app).post('/api/auth/register').send({
      restaurantName: `Sub QA ${id}`, slug: `qa-sub-${id}`, ownerName: 'Sub QA Owner',
      email: `qa-sub-${id}@example.com`, phone: uniquePhone(), password: 'Owner@123',
    });
    expect(register.status).toBe(201);
    const restaurantId = register.body.data.restaurantId as string;

    const subs = await request(app).get('/api/platform/subscriptions').query({ status: 'trialing' }).set(auth(admin.token));
    expect(subs.status).toBe(200);
    const subscription = (subs.body.data.subscriptions as any[]).find((s) => s.restaurantId === restaurantId);
    expect(subscription, JSON.stringify(subs.body)).toBeTruthy();
    expect(subscription.planCode).toBe('free_trial');
    expect(subscription.status).toBe('trialing');

    const updatedSub = await request(app).patch(`/api/platform/subscriptions/${subscription.id}`).set(auth(admin.token)).send({
      status: 'active', planId: starter.id,
    });
    expect(updatedSub.status, JSON.stringify(updatedSub.body)).toBe(200);
    expect(updatedSub.body.data.status).toBe('active');
    expect(updatedSub.body.data.plan_id).toBe(starter.id);
    expect(updatedSub.body.data.restaurant_id).toBe(restaurantId);

    const missingSub = await request(app).patch('/api/platform/subscriptions/00000000-0000-0000-0000-000000000000')
      .set(auth(admin.token)).send({ status: 'active' });
    expect(missingSub.status).toBe(404);
  });

  it('lists platform users and guards user status changes', async () => {
    const id = suffix();
    const email = `qa-user-${id}@example.com`;
    const register = await request(app).post('/api/auth/register').send({
      restaurantName: `User QA ${id}`, slug: `qa-user-${id}`, ownerName: 'User QA Owner',
      email, phone: uniquePhone(), password: 'Owner@123',
    });
    expect(register.status).toBe(201);
    const qaUserId = register.body.data.user.id as string;
    const qaToken = register.body.data.accessToken as string;

    const users = await request(app).get('/api/platform/users').query({ q: email }).set(auth(admin.token));
    expect(users.status).toBe(200);
    expect(users.body.data.users.length).toBe(1);
    const qaUser = users.body.data.users[0];
    expect(qaUser.id).toBe(qaUserId);
    expect(qaUser.status).toBe('active');
    expect(qaUser.isPlatform).toBe(false);
    expect(qaUser.roles.some((r: any) => r.code === 'owner')).toBe(true);

    const allUsers = await request(app).get('/api/platform/users').query({ role: 'owner' }).set(auth(admin.token));
    expect(allUsers.status).toBe(200);
    expect(allUsers.body.data.users.some((u: any) => u.id === qaUserId)).toBe(true);

    const suspended = await request(app).patch(`/api/platform/users/${qaUserId}/status`).set(auth(admin.token)).send({ status: 'suspended' });
    expect(suspended.status, JSON.stringify(suspended.body)).toBe(200);
    expect(suspended.body.data.previousStatus).toBe('active');
    expect(suspended.body.data.status).toBe('suspended');

    // Suspension revokes sessions and blocks authentication immediately.
    const blocked = await request(app).get('/api/auth/me').set(auth(qaToken));
    expect(blocked.status).toBe(401);
    const blockedLogin = await request(app).post('/api/auth/login').send({ email, password: 'Owner@123' });
    expect(blockedLogin.status).toBe(403);

    const restored = await request(app).patch(`/api/platform/users/${qaUserId}/status`).set(auth(admin.token)).send({ status: 'active' });
    expect(restored.status).toBe(200);
    const restoredLogin = await request(app).post('/api/auth/login').send({ email, password: 'Owner@123' });
    expect(restoredLogin.status).toBe(200);

    const protectAdmin = await request(app).patch(`/api/platform/users/${admin.user.id}/status`).set(auth(admin.token)).send({ status: 'suspended' });
    expect(protectAdmin.status).toBe(403);

    const missingUser = await request(app).patch('/api/platform/users/00000000-0000-0000-0000-000000000000/status')
      .set(auth(admin.token)).send({ status: 'active' });
    expect(missingUser.status).toBe(404);
  });

  it('manages support tickets', async () => {
    const ticketRow = await getDb().query<{ id: string }>(
      `INSERT INTO support_tickets (subject, body, priority, status) VALUES ($1,$2,'normal','open') RETURNING id`,
      [`QA support ticket ${suffix()}`, 'Please help with QA integration test.'],
    );
    const ticketId = ticketRow.rows[0]!.id;

    const list = await request(app).get('/api/platform/tickets').query({ status: 'open' }).set(auth(admin.token));
    expect(list.status).toBe(200);
    expect(list.body.data.tickets.some((t: any) => t.id === ticketId)).toBe(true);
    const ticket = list.body.data.tickets.find((t: any) => t.id === ticketId);
    expect(ticket.priority).toBe('normal');

    const filtered = await request(app).get('/api/platform/tickets').query({ status: 'open', priority: 'high' }).set(auth(admin.token));
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.tickets.some((t: any) => t.id === ticketId)).toBe(false);

    const updated = await request(app).patch(`/api/platform/tickets/${ticketId}`).set(auth(admin.token)).send({
      status: 'resolved', priority: 'high', assigneeId: admin.user.id,
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.status).toBe('resolved');
    expect(updated.body.data.priority).toBe('high');
    expect(updated.body.data.assignee_id).toBe(admin.user.id);

    const invalid = await request(app).patch(`/api/platform/tickets/${ticketId}`).set(auth(admin.token)).send({ status: 'unknown' });
    expect(invalid.status).toBe(400);

    const missing = await request(app).patch('/api/platform/tickets/00000000-0000-0000-0000-000000000000')
      .set(auth(admin.token)).send({ status: 'resolved' });
    expect(missing.status).toBe(404);
  });

  it('publishes announcements and delivers them to matching audiences', async () => {
    const before = await request(app).get('/api/platform/announcements').set(auth(admin.token));
    expect(before.status).toBe(200);
    const beforeCount = before.body.data.length;

    const title = `QA platform announcement ${suffix()}`;
    const created = await request(app).post('/api/platform/announcements').set(auth(admin.token)).send({
      title, body: 'Scheduled maintenance tonight from 2 AM to 3 AM.', audience: 'owners', publishNow: true,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data.title).toBe(title);
    expect(created.body.data.audience).toBe('owners');
    expect(created.body.data.publishedAt).toBeTruthy();
    expect(created.body.data.delivered).toBeGreaterThanOrEqual(1);

    const after = await request(app).get('/api/platform/announcements').set(auth(admin.token));
    expect(after.status).toBe(200);
    expect(after.body.data.length).toBe(beforeCount + 1);
    expect(after.body.data.some((a: any) => a.id === created.body.data.id && a.createdByName === admin.user.name)).toBe(true);

    const draft = await request(app).post('/api/platform/announcements').set(auth(admin.token)).send({
      title: `QA draft announcement ${suffix()}`, body: 'Not published yet.', audience: 'staff', publishNow: false,
    });
    expect(draft.status).toBe(201);
    expect(draft.body.data.delivered).toBe(0);
    expect(draft.body.data.publishedAt).toBeNull();

    const invalid = await request(app).post('/api/platform/announcements').set(auth(admin.token)).send({ title: 'x', body: 'y' });
    expect(invalid.status).toBe(400);
  });
});
