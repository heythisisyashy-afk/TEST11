import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createPlatformAdmin } from '../db/create-admin.js';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();
const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const uniquePhone = () => `+9196${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

let adminToken = '';
let adminUserId = '';
const createdUserIds: string[] = [];
const createdRestaurantIds: string[] = [];

async function loginToken(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data.accessToken as string;
}

async function registerOwner(label: string) {
  const res = await request(app).post('/api/auth/register').send({
    restaurantName: `Pricing Test ${label}`,
    slug: `pricing-test-${label}-${suffix()}`,
    ownerName: 'Pricing Owner',
    email: `pricing-${label}-${suffix()}@example.test`,
    phone: uniquePhone(),
    password: 'Owner@12345',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  createdUserIds.push(res.body.data.user.id as string);
  createdRestaurantIds.push(res.body.data.restaurantId as string);
  return {
    token: res.body.data.accessToken as string,
    restaurantId: res.body.data.restaurantId as string,
    branchId: res.body.data.user.branchIds[0] as string,
  };
}

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  const adminEmail = `platform-pricing-${suffix()}@restroos.test`;
  const admin = await createPlatformAdmin({ email: adminEmail, password: 'Platform-Passphrase-123', name: 'Pricing Admin' });
  adminUserId = admin.id;
  createdUserIds.push(admin.id);
  adminToken = await loginToken(adminEmail, 'Platform-Passphrase-123');
});

afterAll(async () => {
  const db = getDb();
  for (const id of createdRestaurantIds) {
    await db.query('DELETE FROM restaurants WHERE id = $1', [id]);
  }
  for (const id of createdUserIds) {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await db.query('DELETE FROM users WHERE id = $1', [id]);
  }
  expect(adminUserId).toBeTruthy();
});

describe('per-restaurant pricing (platform admin -> owner record)', () => {
  it('lets a platform admin set a custom price by plan name and records history', async () => {
    const owner = await registerOwner('a');
    const put = await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        planName: 'Growth',
        amountMinor: 199_900,
        billingCycle: 'monthly',
        status: 'active',
        note: 'Launch pricing',
      });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data.subscription.planName).toBe('Growth');
    expect(put.body.data.subscription.effectiveAmountMinor).toBe(199_900);
    expect(put.body.data.subscription.amountMinor).toBe(199_900);
    expect(put.body.data.historyEntry.newAmountMinor).toBe(199_900);
    expect(put.body.data.historyEntry.note).toBe('Launch pricing');

    const ownerView = await request(app)
      .get('/api/restaurant/billing/subscription')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-branch-id', owner.branchId);
    expect(ownerView.status, JSON.stringify(ownerView.body)).toBe(200);
    expect(ownerView.body.data.subscription.planName).toBe('Growth');
    expect(ownerView.body.data.subscription.effectiveAmountMinor).toBe(199_900);
    expect(ownerView.body.data.history).toHaveLength(1);
    expect(ownerView.body.data.history[0].note).toBe('Launch pricing');
  });

  it('records price changes with before/after values visible to admin and owner', async () => {
    const owner = await registerOwner('b');
    await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ planName: 'Starter', amountMinor: 99_900, billingCycle: 'monthly', status: 'active' })
      .expect(200);

    const second = await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ planName: 'Starter', amountMinor: 79_900, billingCycle: 'monthly', status: 'trialing', note: 'Intro discount' });
    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(second.body.data.subscription.effectiveAmountMinor).toBe(79_900);

    const adminView = await request(app)
      .get(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminView.status).toBe(200);
    expect(adminView.body.data.history).toHaveLength(2);
    expect(adminView.body.data.history[0].oldAmountMinor).toBe(99_900);
    expect(adminView.body.data.history[0].newAmountMinor).toBe(79_900);
    expect(adminView.body.data.history[0].note).toBe('Intro discount');
    expect(adminView.body.data.history[0].changedByEmail).toContain('@restroos.test');

    const ownerView = await request(app)
      .get('/api/restaurant/billing/subscription')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-branch-id', owner.branchId);
    expect(ownerView.body.data.subscription.effectiveAmountMinor).toBe(79_900);
    expect(ownerView.body.data.history).toHaveLength(2);
  });

  it('falls back to catalogue pricing when no custom amount is set', async () => {
    const owner = await registerOwner('c');
    const put = await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ planName: 'Growth', billingCycle: 'yearly', status: 'active' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    // 'Growth' plan was created in the first test with monthly 199900 -> yearly catalogue 199900*12.
    expect(put.body.data.subscription.amountMinor).toBeNull();
    expect(put.body.data.subscription.effectiveAmountMinor).toBe(199_900 * 12);
  });

  it('forbids non-platform users from pricing endpoints and isolates owner billing per restaurant', async () => {
    const ownerA = await registerOwner('d');
    const ownerB = await registerOwner('e');
    await request(app)
      .put(`/api/platform/restaurants/${ownerA.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ planName: 'Starter', amountMinor: 55_500, status: 'active' })
      .expect(200);

    const forbidden = await request(app)
      .get(`/api/platform/restaurants/${ownerA.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${ownerA.token}`)
      .set('x-branch-id', ownerA.branchId);
    expect(forbidden.status).toBe(403);

    const bView = await request(app)
      .get('/api/restaurant/billing/subscription')
      .set('Authorization', `Bearer ${ownerB.token}`)
      .set('x-branch-id', ownerB.branchId);
    expect(bView.status).toBe(200);
    // B only has the auto-created free-trial subscription from registration — never A's custom price.
    expect(bView.body.data.subscription?.planName).not.toBe('Starter');
    expect(bView.body.data.subscription?.effectiveAmountMinor).not.toBe(55_500);
    expect(bView.body.data.history).toHaveLength(0);
  });

  it('creates the first subscription when the restaurant has none yet', async () => {
    const owner = await registerOwner('g');
    // Simulate a hosted workspace registered before any plan existed (no subscription row).
    await getDb().query('DELETE FROM subscriptions WHERE restaurant_id = $1', [owner.restaurantId]);
    const put = await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ planName: 'Growth', amountMinor: 249_900, billingCycle: 'monthly', status: 'active', note: 'First plan' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data.subscription.effectiveAmountMinor).toBe(249_900);
    expect(put.body.data.historyEntry.action).toBe('subscription_created');
    expect(put.body.data.historyEntry.oldAmountMinor).toBeNull();

    const ownerView = await request(app)
      .get('/api/restaurant/billing/subscription')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-branch-id', owner.branchId);
    expect(ownerView.body.data.subscription.effectiveAmountMinor).toBe(249_900);
    expect(ownerView.body.data.history).toHaveLength(1);
  });

  it('validates pricing input', async () => {
    const owner = await registerOwner('f');
    const negative = await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ planName: 'Growth', amountMinor: -100, status: 'active' });
    expect(negative.status).toBe(400);

    const noPlan = await request(app)
      .put(`/api/platform/restaurants/${owner.restaurantId}/pricing`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amountMinor: 1000, status: 'active' });
    expect(noPlan.status).toBe(400);
  });
});
