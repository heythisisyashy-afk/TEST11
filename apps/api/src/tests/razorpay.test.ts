import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { createRazorpayOrder, verifyRazorpaySignature } from '../core/payments.js';
import { createOrder } from '../core/orders.js';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();
const KEY_ID = 'rzp_test_1234567890';
const KEY_SECRET = 'test_secret_keep_out_of_git';
const integrations = config.integrations as unknown as Record<string, string>;
const ORIGINAL = {
  paymentProvider: integrations.paymentProvider,
  razorpayKeyId: integrations.razorpayKeyId,
  razorpayKeySecret: integrations.razorpayKeySecret,
};

const fetchMock = vi.fn();

const sign = (orderId: string, paymentId: string) =>
  createHmac('sha256', KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');

async function seededContext() {
  const db = getDb();
  const restaurant = await db.query<{ id: string }>("SELECT id FROM restaurants WHERE slug = 'spice-route'");
  const branch = await db.query<{ id: string }>("SELECT id FROM branches WHERE restaurant_id = $1 AND code = 'MAIN'", [restaurant.rows[0]!.id]);
  const item = await db.query<{ id: string }>("SELECT id FROM menu_items WHERE branch_id = $1 AND name = 'Paneer Tikka Masala'", [branch.rows[0]!.id]);
  const table = await db.query<{ id: string }>("SELECT id FROM tables WHERE branch_id = $1 AND code = 'T01'", [branch.rows[0]!.id]);
  return { restaurantId: restaurant.rows[0]!.id, branchId: branch.rows[0]!.id, menuItemId: item.rows[0]!.id, tableId: table.rows[0]!.id };
}

let ctx: Awaited<ReturnType<typeof seededContext>>;
let ownerToken = '';
let ownerBranch = '';

async function makeOrder(): Promise<{ id: string; total: number }> {
  const order = await createOrder({
    restaurantId: ctx.restaurantId,
    branchId: ctx.branchId,
    tableId: ctx.tableId,
    source: 'qr',
    serviceType: 'dine_in',
    guestId: `guest-${randomUUID()}`,
    lines: [{ menuItemId: ctx.menuItemId, quantity: 1 }],
    idempotencyKey: randomUUID(),
  } as Parameters<typeof createOrder>[0]) as { id: string };
  const row = await getDb().query<{ total: number }>('SELECT total FROM orders WHERE id = $1', [order.id]);
  return { id: order.id, total: Number(row.rows[0]!.total) };
}

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  integrations.paymentProvider = 'razorpay';
  integrations.razorpayKeyId = KEY_ID;
  integrations.razorpayKeySecret = KEY_SECRET;
  ctx = await seededContext();
  const login = await request(app).post('/api/auth/login').send({ email: 'owner@spiceroute.dev', password: 'Owner@123' });
  expect(login.status).toBe(200);
  ownerToken = login.body.data.accessToken as string;
  ownerBranch = login.body.data.user.branchIds[0] as string;
  vi.stubGlobal('fetch', fetchMock);
});

afterAll(() => {
  integrations.paymentProvider = ORIGINAL.paymentProvider;
  integrations.razorpayKeyId = ORIGINAL.razorpayKeyId;
  integrations.razorpayKeySecret = ORIGINAL.razorpayKeySecret;
  vi.unstubAllGlobals();
});

describe('Razorpay adapter (unit)', () => {
  it('verifies checkout signatures and rejects tampered ones', () => {
    const signature = sign('order_ABC', 'pay_XYZ');
    expect(verifyRazorpaySignature({ orderId: 'order_ABC', paymentId: 'pay_XYZ', signature })).toBe(true);
    expect(verifyRazorpaySignature({ orderId: 'order_ABC', paymentId: 'pay_NOPE', signature })).toBe(false);
    expect(verifyRazorpaySignature({ orderId: 'order_ABC', paymentId: 'pay_XYZ', signature: 'deadbeef' })).toBe(false);
  });

  it('creates a Razorpay order with basic auth and paise amount', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'order_RZP1', amount: 49900, currency: 'INR' }), { status: 200 }));
    const order = await createRazorpayOrder({
      amount: 49900,
      orderId: randomUUID(),
      restaurantId: ctx.restaurantId,
      branchId: ctx.branchId,
    });
    expect(order).toEqual({ id: 'order_RZP1', amount: 49900, currency: 'INR' });
    const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/orders');
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString('base64')}`,
    );
    expect(JSON.parse(String(init.body)).amount).toBe(49900);
  });
});

describe('Razorpay POS endpoints', () => {
  it('reports the gateway config (key id only, never the secret)', async () => {
    const order = await makeOrder();
    const res = await request(app)
      .get(`/api/pos/orders/${order.id}/payment-gateway`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-branch-id', ownerBranch);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ provider: 'razorpay', keyId: KEY_ID });
    expect(JSON.stringify(res.body)).not.toContain(KEY_SECRET);
  });

  it('creates a Razorpay order for the balance due', async () => {
    const order = await makeOrder();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'order_RZP2', amount: order.total, currency: 'INR' }), { status: 200 }));
    const res = await request(app)
      .post(`/api/pos/orders/${order.id}/payments/razorpay/create-order`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-branch-id', ownerBranch)
      .send({ amount: order.total });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.razorpayOrderId).toBe('order_RZP2');
    expect(res.body.data.keyId).toBe(KEY_ID);
  });

  it('verifies signature + captured payment and records it paid (upi)', async () => {
    const order = await makeOrder();
    const suffix = randomUUID().replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
    const razorpayOrderId = `order_RZP${suffix}`;
    const razorpayPaymentId = `pay_RZP${suffix}`;
    const signature = sign(razorpayOrderId, razorpayPaymentId);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      id: razorpayPaymentId, order_id: razorpayOrderId, status: 'captured', amount: order.total, currency: 'INR', method: 'upi',
    }), { status: 200 }));
    const res = await request(app)
      .post(`/api/pos/orders/${order.id}/payments/razorpay/verify`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-branch-id', ownerBranch)
      .send({
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature: signature,
        idempotencyKey: randomUUID(),
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.payment.status).toBe('paid');
    expect(res.body.data.payment.method).toBe('upi');
    expect(res.body.data.order.paymentStatus).toBe('paid');
  });

  it('rejects a tampered signature with 401', async () => {
    const order = await makeOrder();
    const res = await request(app)
      .post(`/api/pos/orders/${order.id}/payments/razorpay/verify`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-branch-id', ownerBranch)
      .send({
        razorpayOrderId: 'order_BAD',
        razorpayPaymentId: 'pay_BAD',
        razorpaySignature: '0'.repeat(64),
        idempotencyKey: randomUUID(),
      });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('PAYMENT_VERIFICATION_FAILED');
  });

  it('refuses to mark an online payment paid without Razorpay verification', async () => {
    const order = await makeOrder();
    const res = await request(app)
      .post(`/api/pos/orders/${order.id}/payments`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-branch-id', ownerBranch)
      .send({ amount: 100, method: 'upi', idempotencyKey: randomUUID() });
    expect(res.status).toBe(402);
  });

  it('still records cash payments directly while Razorpay is configured', async () => {
    const order = await makeOrder();
    const res = await request(app)
      .post(`/api/pos/orders/${order.id}/payments`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-branch-id', ownerBranch)
      .send({ amount: 100, method: 'cash', idempotencyKey: randomUUID() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.payment.status).toBe('paid');
  });
});
