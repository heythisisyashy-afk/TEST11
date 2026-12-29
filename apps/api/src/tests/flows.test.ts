import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDatabase } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();

interface Session {
  token: string;
  user: { id: string; restaurantId: string; branchIds: string[]; permissions: string[]; isPlatform?: boolean };
}

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const uniquePhone = () => `+9198${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

async function login(email: string, password: string): Promise<Session> {
  const response = await request(app).post('/api/auth/login').send({ email, password });
  expect(response.status, `login failed for ${email}: ${JSON.stringify(response.body)}`).toBe(200);
  return { token: response.body.data.accessToken as string, user: response.body.data.user };
}

function auth(token: string, branchId?: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...(branchId ? { 'x-branch-id': branchId } : {}) };
}

const binaryParser = (res: any, callback: (err: Error | null, body: Buffer) => void): void => {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer) => chunks.push(chunk));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
};

let owner: Session;
let chef: Session;
let cashier: Session;
let waiter: Session;
let mainBranchId: string;
let harborBranchId: string;
let paneerItemId: string;
let naanItemId: string;
let t01TableId: string;

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  owner = await login('owner@spiceroute.dev', 'Owner@123');
  chef = await login('chef@spiceroute.dev', 'Chef@123');
  cashier = await login('cashier@spiceroute.dev', 'Cashier@123');
  waiter = await login('waiter@spiceroute.dev', 'Waiter@123');

  const branches = await request(app).get('/api/restaurant/branches').set(auth(owner.token));
  expect(branches.status).toBe(200);
  const main = branches.body.data.find((b: any) => b.code === 'MAIN');
  const harbor = branches.body.data.find((b: any) => b.code === 'HARB');
  expect(main).toBeTruthy();
  expect(harbor).toBeTruthy();
  mainBranchId = main.id;
  harborBranchId = harbor.id;

  const menu = await request(app).get('/api/restaurant/menu-items').set(auth(owner.token, mainBranchId));
  expect(menu.status).toBe(200);
  const items: any[] = menu.body.data.items;
  paneerItemId = items.find((i) => i.name === 'Paneer Tikka Masala').id;
  naanItemId = items.find((i) => i.name === 'Garlic Naan').id;
});

describe('QR ordering to invoice lifecycle', () => {
  it('runs table QR -> customer order -> kitchen -> payment -> invoice -> tracking', async () => {
    // 1. Owner fetches tables and generates a signed QR for T01.
    const tables = await request(app).get('/api/restaurant/tables').set(auth(owner.token, mainBranchId));
    expect(tables.status).toBe(200);
    const t01 = tables.body.data.find((t: any) => t.code === 'T01');
    expect(t01).toBeTruthy();
    t01TableId = t01.id;

    const qr = await request(app).get(`/api/restaurant/tables/${t01TableId}/qr`).set(auth(owner.token, mainBranchId));
    expect(qr.status).toBe(200);
    expect(qr.body.data.token).toBeTruthy();
    expect(qr.body.data.dataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(qr.body.data.url).toContain('/m/');
    const qrToken = qr.body.data.token as string;

    // 2. Customer session + menu with the QR token.
    const session = await request(app).get('/api/customer/session').set('x-qr-token', qrToken);
    expect(session.status).toBe(200);
    expect(session.body.data.table.code).toBe('T01');
    expect(session.body.data.branch.id).toBe(mainBranchId);
    expect(session.body.data.restaurant.name).toBe('Spice Route');
    expect(session.body.data.geo.required).toBe(false);

    const menu = await request(app).get('/api/customer/menu').set('x-qr-token', qrToken);
    expect(menu.status).toBe(200);
    expect(Array.isArray(menu.body.data.categories)).toBe(true);
    expect(menu.body.data.items.some((i: any) => i.id === paneerItemId)).toBe(true);

    // 3. Customer places a pay-at-counter order; repeating the idempotency key returns the same order.
    const orderKey = `qa-order-${suffix()}`;
    const orderBody = {
      serviceType: 'dine_in',
      customerPhone: '+919820000201',
      customerName: 'Isha Sharma',
      lines: [
        { menuItemId: paneerItemId, quantity: 1 },
        { menuItemId: naanItemId, quantity: 2 },
      ],
      notes: 'QA lifecycle order',
    };
    const created = await request(app).post('/api/customer/orders')
      .set('x-qr-token', qrToken).set('Idempotency-Key', orderKey).send(orderBody);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const order = created.body.data;
    expect(order.id).toBeTruthy();
    expect(order.publicId).toBeTruthy();
    expect(order.status).toBe('new');
    expect(order.paymentStatus).toBe('pending');
    expect(order.source).toBe('qr');
    expect(order.tableCode).toBe('T01');
    expect(order.totals.total).toBeGreaterThan(0);
    expect(order.trackingToken).toBeTruthy();
    expect(order.trackingUrl).toBe(`/o/${order.publicId}`);

    const replay = await request(app).post('/api/customer/orders')
      .set('x-qr-token', qrToken).set('Idempotency-Key', orderKey).send(orderBody);
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(order.id);

    const missingKey = await request(app).post('/api/customer/orders')
      .set('x-qr-token', qrToken).send(orderBody);
    expect(missingKey.status).toBe(400);

    // 4. Kitchen sees and accepts the order, moves dishes and the order forward.
    const kitchenQueue = await request(app).get('/api/kitchen/orders').set(auth(chef.token, mainBranchId));
    expect(kitchenQueue.status).toBe(200);
    const cards: any[] = Array.isArray(kitchenQueue.body.data) ? kitchenQueue.body.data : kitchenQueue.body.data.cards;
    expect(cards.some((c: any) => c.id === order.id)).toBe(true);

    const accepted = await request(app).post(`/api/kitchen/orders/${order.id}/accept`).set(auth(chef.token, mainBranchId)).send({});
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.data.status).toBe('accepted');

    const acceptedReplay = await request(app).post(`/api/kitchen/orders/${order.id}/accept`).set(auth(chef.token, mainBranchId)).send({});
    expect(acceptedReplay.status).toBe(422);

    for (const line of order.lines as any[]) {
      const prep = await request(app).patch(`/api/kitchen/items/${line.id}/status`).set(auth(chef.token, mainBranchId)).send({ status: 'preparing' });
      expect(prep.status).toBe(200);
      const ready = await request(app).patch(`/api/kitchen/items/${line.id}/status`).set(auth(chef.token, mainBranchId)).send({ status: 'ready' });
      expect(ready.status).toBe(200);
      expect(ready.body.data.status).toBe('ready');
    }
    const afterKitchen = await request(app).get(`/api/pos/orders/${order.id}`).set(auth(cashier.token, mainBranchId));
    expect(afterKitchen.status).toBe(200);
    expect(afterKitchen.body.data.status).toBe('ready');

    const backward = await request(app).patch(`/api/kitchen/orders/${order.id}/status`).set(auth(chef.token, mainBranchId)).send({ status: 'new' });
    expect(backward.status).toBe(422);

    // 5. Cashier settles the full balance; idempotent replay returns the same payment.
    const payKey = `qa-pay-${suffix()}`;
    const payment = await request(app).post(`/api/pos/orders/${order.id}/payments`)
      .set(auth(cashier.token, mainBranchId)).set('Idempotency-Key', payKey)
      .send({ amount: order.totals.total, method: 'upi', idempotencyKey: payKey });
    expect(payment.status, JSON.stringify(payment.body)).toBe(201);
    expect(payment.body.data.payment.status).toBe('paid');
    expect(payment.body.data.order.paymentStatus).toBe('paid');

    const paymentReplay = await request(app).post(`/api/pos/orders/${order.id}/payments`)
      .set(auth(cashier.token, mainBranchId)).set('Idempotency-Key', payKey)
      .send({ amount: order.totals.total, method: 'upi', idempotencyKey: payKey });
    expect(paymentReplay.status).toBe(201);
    expect(paymentReplay.body.data.payment.id).toBe(payment.body.data.payment.id);

    const overpay = await request(app).post(`/api/pos/orders/${order.id}/payments`)
      .set(auth(cashier.token, mainBranchId)).set('Idempotency-Key', `qa-over-${suffix()}`)
      .send({ amount: 100, method: 'cash' });
    expect(overpay.status).toBe(400);

    // 6. Invoice generation, list, PDF and public share endpoints.
    const invoiceRes = await request(app).post(`/api/invoices/orders/${order.id}/generate`)
      .set(auth(cashier.token, mainBranchId)).send({});
    expect(invoiceRes.status, JSON.stringify(invoiceRes.body)).toBe(201);
    const invoice = invoiceRes.body.data.invoice;
    expect(invoice.invoiceNo).toMatch(/^INV-MAIN-\d+$/);
    expect(invoice.shareToken).toMatch(/^[a-f0-9]{48}$/);
    expect(invoice.totals.total).toBe(order.totals.total);

    const regenerate = await request(app).post(`/api/invoices/orders/${order.id}/generate`)
      .set(auth(cashier.token, mainBranchId)).send({});
    expect(regenerate.status).toBe(200);
    expect(regenerate.body.data.invoice.id).toBe(invoice.id);

    const list = await request(app).get('/api/invoices').query({ all: 'true', q: invoice.invoiceNo }).set(auth(owner.token));
    expect(list.status).toBe(200);
    expect(list.body.data.items.some((i: any) => i.id === invoice.id)).toBe(true);
    expect(list.body.data.summary.total).toBeGreaterThanOrEqual(invoice.totals.total);
    expect(list.body.data.items[0].orderNo).toBe(order.orderNo);

    const pdf = await request(app).get(`/api/invoices/${invoice.id}/pdf`).set(auth(cashier.token, mainBranchId))
      .buffer(true).parse(binaryParser);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(Buffer.isBuffer(pdf.body)).toBe(true);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');

    const shared = await request(app).get(`/api/invoices/share/${invoice.shareToken}`);
    expect(shared.status).toBe(200);
    expect(shared.body.data.invoice.id).toBe(invoice.id);
    expect(shared.body.data.orderNo).toBe(order.orderNo);
    expect(shared.body.data.restaurant.name).toBe('Spice Route');

    const sharedPdf = await request(app).get(`/api/invoices/share/${invoice.shareToken}/pdf`).buffer(true).parse(binaryParser);
    expect(sharedPdf.status).toBe(200);
    expect(sharedPdf.headers['content-type']).toContain('application/pdf');

    const badShare = await request(app).get('/api/invoices/share/not-a-token');
    expect(badShare.status).toBe(404);

    // 7. Public tracking works with the signed token and with the public id.
    const trackingByToken = await request(app).get(`/api/customer/orders/${order.trackingToken}/tracking`);
    expect(trackingByToken.status).toBe(200);
    expect(trackingByToken.body.data.id).toBe(order.id);
    expect(trackingByToken.body.data.status).toBe('ready');
    expect(trackingByToken.body.data.paymentStatus).toBe('paid');
    expect(trackingByToken.body.data.timeline.length).toBeGreaterThanOrEqual(6);
    expect(trackingByToken.body.data.timeline.some((t: any) => t.status === 'ready' && t.done)).toBe(true);

    const trackingByPublicId = await request(app).get(`/api/customer/orders/${order.publicId}/tracking`).set('x-order-token', order.trackingToken);
    expect(trackingByPublicId.status).toBe(200);
    expect(trackingByPublicId.body.data.orderNo).toBe(order.orderNo);
    expect(trackingByPublicId.body.data.lines.length).toBe(2);

    const badTracking = await request(app).get('/api/customer/orders/not-a-real-order/tracking');
    expect(badTracking.status).toBe(404);

    // 8. Complete the order in the kitchen; it should free the table.
    const completed = await request(app).patch(`/api/kitchen/orders/${order.id}/status`).set(auth(chef.token, mainBranchId)).send({ status: 'completed' });
    expect(completed.status).toBe(200);
    expect(completed.body.data.status).toBe('completed');

    const tableAfter = await request(app).get('/api/restaurant/tables').set(auth(owner.token, mainBranchId));
    expect(tableAfter.body.data.find((t: any) => t.id === t01TableId).status).toBe('available');
  });

  it('supports guest service requests flowing to the waiter', async () => {
    const tables = await request(app).get('/api/restaurant/tables').set(auth(owner.token, mainBranchId));
    const table = tables.body.data.find((t: any) => t.code === 'T02');
    const qr = await request(app).get(`/api/restaurant/tables/${table.id}/qr`).set(auth(owner.token, mainBranchId));
    const qrToken = qr.body.data.token as string;

    const created = await request(app).post('/api/customer/requests').set('x-qr-token', qrToken)
      .send({ requestType: 'water', note: 'No ice please' });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('pending');
    const requestId = created.body.data.id as string;

    const mine = await request(app).get('/api/customer/requests/mine').set('x-qr-token', qrToken);
    expect(mine.status).toBe(200);
    expect(mine.body.data.some((r: any) => r.id === requestId)).toBe(true);

    const queue = await request(app).get('/api/waiter/requests').set(auth(waiter.token, mainBranchId));
    expect(queue.status).toBe(200);
    expect(JSON.stringify(queue.body.data)).toContain(requestId);

    const accepted = await request(app).post(`/api/waiter/requests/${requestId}/accept`).set(auth(waiter.token, mainBranchId)).send({});
    expect(accepted.status).toBe(200);
    const resolved = await request(app).post(`/api/waiter/requests/${requestId}/resolve`).set(auth(waiter.token, mainBranchId)).send({});
    expect(resolved.status).toBe(200);

    const queueAfter = await request(app).get('/api/waiter/requests?status=resolved').set(auth(waiter.token, mainBranchId));
    expect(queueAfter.status).toBe(200);
    expect(JSON.stringify(queueAfter.body.data)).toContain(requestId);
  });
});

describe('public table links and kiosk', () => {
  it('resolves friendly /t/:tableCode links and handles ambiguous or unknown codes', async () => {
    const resolved = await request(app).get('/api/customer/table/T01').query({ branch: 'MAIN' });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);
    expect(resolved.body.data.tableCode).toBe('T01');
    expect(resolved.body.data.branchId).toBe(mainBranchId);
    expect(resolved.body.data.token).toBeTruthy();

    const session = await request(app).get('/api/customer/session').set('x-qr-token', resolved.body.data.token);
    expect(session.status).toBe(200);
    expect(session.body.data.table.code).toBe('T01');

    // T01 exists in both MAIN and HARB, so without a branch code it must ask for clarification.
    const ambiguous = await request(app).get('/api/customer/table/T01');
    expect(ambiguous.status).toBe(409);

    const harbor = await request(app).get('/api/customer/table/T01').query({ branch: 'HARB' });
    expect(harbor.status).toBe(200);
    expect(harbor.body.data.branchId).toBe(harborBranchId);

    const missing = await request(app).get('/api/customer/table/T99');
    expect(missing.status).toBe(404);
  });

  it('lets a kiosk list branches, bootstrap the menu and place an idempotent order', async () => {
    const branches = await request(app).get('/api/kiosk/branches');
    expect(branches.status).toBe(200);
    expect(branches.body.data.some((b: any) => b.id === mainBranchId && b.code === 'MAIN')).toBe(true);

    const bootstrap = await request(app).get('/api/kiosk/bootstrap').query({ branchId: mainBranchId });
    expect(bootstrap.status, JSON.stringify(bootstrap.body)).toBe(200);
    expect(bootstrap.body.data.branch.id).toBe(mainBranchId);
    expect(Array.isArray(bootstrap.body.data.tables)).toBe(true);
    expect(bootstrap.body.data.tables.some((t: any) => t.code === 'T01')).toBe(true);
    expect(bootstrap.body.data.items.some((i: any) => i.id === paneerItemId)).toBe(true);

    const key = `qa-kiosk-${suffix()}`;
    const body = {
      branchId: mainBranchId,
      serviceType: 'takeaway',
      customerName: 'Kiosk QA Guest',
      lines: [{ menuItemId: paneerItemId, quantity: 1 }],
    };
    const created = await request(app).post('/api/kiosk/orders').set('Idempotency-Key', key).send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const order = created.body.data;
    expect(order.id).toBeTruthy();
    expect(order.source).toBe('kiosk');
    expect(order.serviceType).toBe('takeaway');
    expect(order.paymentStatus).toBe('pending');

    const replay = await request(app).post('/api/kiosk/orders').set('Idempotency-Key', key).send(body);
    expect(replay.status).toBe(201);
    expect(replay.body.data.id).toBe(order.id);

    const receipt = await request(app).get(`/api/kiosk/orders/${order.id}/receipt`);
    expect(receipt.status).toBe(200);
    expect(receipt.body.data.receiptText).toContain(order.orderNo);
    expect(receipt.body.data.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });
});

describe('tenant isolation and platform access control', () => {
  it('prevents a different restaurant from reading Spice Route data or calling platform APIs', async () => {
    const id = suffix();
    const register = await request(app).post('/api/auth/register').send({
      restaurantName: `Isolation QA ${id}`, slug: `qa-iso-${id}`, ownerName: 'Iso Owner',
      email: `qa-iso-${id}@example.com`, phone: uniquePhone(), password: 'Owner@123',
    });
    expect(register.status, JSON.stringify(register.body)).toBe(201);
    const otherToken = register.body.data.accessToken as string;
    const otherRestaurantId = register.body.data.restaurantId as string;

    // Create a POS order at Spice Route MAIN as the cashier.
    const posKey = `qa-pos-${suffix()}`;
    const posOrder = await request(app).post('/api/pos/orders')
      .set(auth(cashier.token, mainBranchId)).set('Idempotency-Key', posKey)
      .send({ serviceType: 'takeaway', lines: [{ menuItemId: naanItemId, quantity: 1 }], idempotencyKey: posKey });
    expect(posOrder.status, JSON.stringify(posOrder.body)).toBe(201);
    const spiceOrderId = posOrder.body.data.id as string;

    const foreignOrder = await request(app).get(`/api/pos/orders/${spiceOrderId}`).set(auth(otherToken));
    expect([403, 404]).toContain(foreignOrder.status);

    const foreignCustomer = await request(app).get('/api/crm/customers').set(auth(otherToken));
    expect(foreignCustomer.status).toBe(200);
    expect(JSON.stringify(foreignCustomer.body.data)).not.toContain('Isha Sharma');

    const foreignBranch = await request(app).get('/api/restaurant/tables').set(auth(otherToken, mainBranchId));
    expect(foreignBranch.status).toBe(403);

    const platformAttempt = await request(app).get('/api/platform/analytics').set(auth(otherToken));
    expect(platformAttempt.status).toBe(403);

    const platformUsers = await request(app).get('/api/platform/users').set(auth(otherToken));
    expect(platformUsers.status).toBe(403);

    expect(register.body.data.user.isPlatform).toBe(false);
    expect(register.body.data.user.permissions).not.toContain('platform.admin');

    // Owner token belongs to Spice Route, never the QA tenant.
    expect(owner.user.restaurantId).not.toBe(otherRestaurantId);
    expect(owner.user.isPlatform).toBe(false);
  });
});
