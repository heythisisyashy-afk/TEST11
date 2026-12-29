import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDatabase } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const uniquePhone = () => `+9197${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

interface Session {
  token: string;
  user: { id: string; restaurantId: string; branchIds: string[]; permissions: string[] };
}

async function login(email: string, password: string): Promise<Session> {
  const response = await request(app).post('/api/auth/login').send({ email, password });
  expect(response.status, `login failed for ${email}: ${JSON.stringify(response.body)}`).toBe(200);
  return { token: response.body.data.accessToken as string, user: response.body.data.user };
}

function auth(token: string, branchId?: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...(branchId ? { 'x-branch-id': branchId } : {}) };
}

let owner: Session;
let manager: Session;
let chef: Session;
let waiter: Session;
let mainBranchId: string;
let harborBranchId: string;
let t01Id: string;
let paneerId: string;
let naanId: string;
let baseIngredientId: string;

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  owner = await login('owner@spiceroute.dev', 'Owner@123');
  manager = await login('manager@spiceroute.dev', 'Manager@123');
  chef = await login('chef@spiceroute.dev', 'Chef@123');
  waiter = await login('waiter@spiceroute.dev', 'Waiter@123');

  const branches = await request(app).get('/api/restaurant/branches').set(auth(owner.token));
  expect(branches.status).toBe(200);
  mainBranchId = branches.body.data.find((b: any) => b.code === 'MAIN').id;
  harborBranchId = branches.body.data.find((b: any) => b.code === 'HARB').id;

  const tables = await request(app).get('/api/restaurant/tables').set(auth(owner.token, mainBranchId));
  t01Id = tables.body.data.find((t: any) => t.code === 'T01').id;

  const menu = await request(app).get('/api/restaurant/menu-items').set(auth(owner.token, mainBranchId));
  paneerId = menu.body.data.items.find((i: any) => i.name === 'Paneer Tikka Masala').id;
  naanId = menu.body.data.items.find((i: any) => i.name === 'Garlic Naan').id;

  const ingredients = await request(app).get('/api/inventory/ingredients').set(auth(owner.token, mainBranchId));
  baseIngredientId = ingredients.body.data[0].id;
});

describe('HTTP error handling', () => {
  it('rejects malformed JSON bodies with 400 VALIDATION instead of 500', async () => {
    const malformed = await request(app).post('/api/auth/login').set('content-type', 'application/json').send('{"email":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.success).toBe(false);
    expect(malformed.body.error.code).toBe('VALIDATION');
  });
});

describe('POS billing lifecycle and cash drawer', () => {
  it('creates an order, edits lines, discounts, splits, pays, refunds and reconciles the drawer', async () => {
    const key = `qa-pos-${suffix()}`;
    const created = await request(app).post('/api/pos/orders').set(auth(manager.token, mainBranchId))
      .set('Idempotency-Key', key)
      .send({ serviceType: 'dine_in', tableId: t01Id, lines: [{ menuItemId: paneerId, quantity: 1 }], payAtCounter: true, idempotencyKey: key });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const orderId = created.body.data.id as string;

    const added = await request(app).post(`/api/pos/orders/${orderId}/items`).set(auth(manager.token, mainBranchId))
      .send({ menuItemId: naanId, quantity: 1 });
    expect(added.status, JSON.stringify(added.body)).toBe(201);

    const beforeDiscount = await request(app).get(`/api/pos/orders/${orderId}`).set(auth(manager.token, mainBranchId));
    expect(beforeDiscount.status).toBe(200);
    expect(beforeDiscount.body.data.lines.length).toBeGreaterThanOrEqual(2);

    const discounted = await request(app).post(`/api/pos/orders/${orderId}/discount`).set(auth(manager.token, mainBranchId))
      .send({ discountAmount: 1000, reason: 'QA discount' });
    expect(discounted.status, JSON.stringify(discounted.body)).toBe(200);

    const itemId = beforeDiscount.body.data.lines[0].id as string;
    const patched = await request(app).patch(`/api/pos/orders/${orderId}/items/${itemId}`).set(auth(manager.token, mainBranchId))
      .send({ quantity: 2 });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);

    const latest = await request(app).get(`/api/pos/orders/${orderId}`).set(auth(manager.token, mainBranchId));
    const total = Number(latest.body.data.totals.total);
    expect(total).toBeGreaterThan(0);

    const split = await request(app).post(`/api/pos/orders/${orderId}/split`).set(auth(manager.token, mainBranchId))
      .send({ mode: 'equal', parts: 2 });
    expect(split.status, JSON.stringify(split.body)).toBe(201);
    expect(split.body.data.splits.length).toBe(2);
    expect(split.body.data.splits.reduce((sum: number, s: any) => sum + Number(s.amount), 0)).toBe(total);

    const payKey = `qa-pay-${suffix()}`;
    const paid = await request(app).post(`/api/pos/orders/${orderId}/payments`).set(auth(manager.token, mainBranchId))
      .send({ amount: total, method: 'cash', idempotencyKey: payKey });
    expect(paid.status, JSON.stringify(paid.body)).toBe(201);
    const paymentId = paid.body.data.payment.id as string;

    const payments = await request(app).get(`/api/pos/orders/${orderId}/payments`).set(auth(manager.token, mainBranchId));
    expect(payments.status).toBe(200);

    const refunded = await request(app).post(`/api/pos/orders/${orderId}/refunds`).set(auth(manager.token, mainBranchId))
      .send({ paymentId, amount: 500, reason: 'QA refund' });
    expect([200, 201]).toContain(refunded.status);
  });

  it('opens and closes the drawer and runs a cashier shift', async () => {
    const current = await request(app).get('/api/pos/drawer/current').set(auth(manager.token, mainBranchId));
    expect(current.status, JSON.stringify(current.body)).toBe(200);

    const opened = await request(app).post('/api/pos/drawer/open').set(auth(manager.token, mainBranchId))
      .send({ openingFloat: 500_000, note: 'QA opening float' });
    expect([200, 201]).toContain(opened.status);

    const closed = await request(app).post('/api/pos/drawer/close').set(auth(manager.token, mainBranchId))
      .send({ countedCash: 500_000, note: 'QA close' });
    expect([200, 201]).toContain(closed.status);

    const started = await request(app).post('/api/pos/shifts/start').set(auth(manager.token, mainBranchId))
      .send({ openingFloat: 100_000 });
    expect([200, 201]).toContain(started.status);

    const ended = await request(app).post('/api/pos/shifts/end').set(auth(manager.token, mainBranchId))
      .send({ countedCash: 100_000, note: 'QA shift end' });
    expect([200, 201]).toContain(ended.status);
  });
});

describe('restaurant administration and floor operations', () => {
  it('manages categories, coupons, tables, tax configurations, staff and kitchen stations', async () => {
    const category = await request(app).post('/api/restaurant/categories').set(auth(owner.token, mainBranchId))
      .send({ name: `QA Category ${suffix()}`, description: 'Temporary QA category', sortOrder: 99, branchId: mainBranchId });
    expect([200, 201]).toContain(category.status);
    const categoryId = category.body.data.id as string;

    const patchedCategory = await request(app).patch(`/api/restaurant/categories/${categoryId}`).set(auth(owner.token, mainBranchId))
      .send({ name: 'QA Category Updated', active: false });
    expect(patchedCategory.status).toBe(200);

    const removedCategory = await request(app).delete(`/api/restaurant/categories/${categoryId}`).set(auth(owner.token, mainBranchId));
    expect([200, 201, 204]).toContain(removedCategory.status);

    // Regression: coupons table has no created_at column; listing must stay on valid columns.
    const couponCode = `QA${Math.floor(Math.random() * 9000 + 1000)}`;
    const coupon = await request(app).post('/api/restaurant/coupons').set(auth(owner.token, mainBranchId))
      .send({ code: couponCode, type: 'percent', value: 5, minOrder: 10_000, maxDiscount: 5_000, usageLimit: 50, validTo: new Date(Date.now() + 86_400_000).toISOString(), active: true });
    expect([200, 201]).toContain(coupon.status);
    const couponId = coupon.body.data.id as string;

    const patchedCoupon = await request(app).patch(`/api/restaurant/coupons/${couponId}`).set(auth(owner.token, mainBranchId))
      .send({ active: false });
    expect(patchedCoupon.status).toBe(200);

    const coupons = await request(app).get('/api/restaurant/coupons').set(auth(owner.token, mainBranchId));
    expect(coupons.status, JSON.stringify(coupons.body)).toBe(200);
    expect(Array.isArray(coupons.body.data)).toBe(true);
    const listedCoupon = coupons.body.data.find((c: any) => c.id === couponId);
    expect(listedCoupon).toBeTruthy();
    expect(listedCoupon.code).toBe(couponCode);
    expect(listedCoupon.active).toBe(false);

    const table = await request(app).post('/api/restaurant/tables').set(auth(owner.token, mainBranchId))
      .send({ code: `Q${Math.floor(Math.random() * 900 + 100)}`, label: 'QA Table', seats: 4, section: 'QA' });
    expect([200, 201]).toContain(table.status);
    const tableId = table.body.data.id as string;

    const occupied = await request(app).patch(`/api/waiter/tables/${tableId}/status`).set(auth(waiter.token, mainBranchId))
      .send({ status: 'occupied' });
    expect(occupied.status).toBe(200);
    const available = await request(app).patch(`/api/waiter/tables/${tableId}/status`).set(auth(waiter.token, mainBranchId))
      .send({ status: 'available' });
    expect(available.status).toBe(200);

    // Regression: waiter floor list aggregates jsonb orders alongside integer counts.
    const floor = await request(app).get('/api/waiter/tables').set(auth(waiter.token, mainBranchId));
    expect(floor.status, JSON.stringify(floor.body)).toBe(200);
    const floorRow = floor.body.data.find((t: any) => t.id === tableId) ?? floor.body.data[0];
    expect(Array.isArray(floorRow.orders)).toBe(true);
    expect(typeof floorRow.active_orders).toBe('number');

    const removedTable = await request(app).delete(`/api/restaurant/tables/${tableId}`).set(auth(owner.token, mainBranchId));
    expect([200, 201, 204]).toContain(removedTable.status);

    const tax = await request(app).post('/api/restaurant/tax-configurations').set(auth(owner.token, mainBranchId))
      .send({ name: `QA Tax ${suffix()}`, rateBps: 500, appliesTo: 'all', inclusive: false, branchId: harborBranchId });
    expect([200, 201]).toContain(tax.status);

    const staffEmail = `qa-staff-${suffix()}@example.com`;
    const staff = await request(app).post('/api/restaurant/staff').set(auth(owner.token, mainBranchId))
      .send({ name: 'QA Staff', email: staffEmail, phone: uniquePhone(), role: 'waiter', branchId: mainBranchId, password: 'Smoke@123', designation: 'QA Waiter' });
    expect([200, 201]).toContain(staff.status);
    const staffId = staff.body.data.id as string;
    const patchedStaff = await request(app).patch(`/api/restaurant/staff/${staffId}`).set(auth(owner.token, mainBranchId))
      .send({ status: 'inactive', designation: 'QA Tester' });
    expect(patchedStaff.status).toBe(200);

    const station = await request(app).post('/api/kitchen/stations').set(auth(owner.token, mainBranchId))
      .send({ code: `QS${Math.floor(Math.random() * 900 + 100)}`, name: 'QA Station', description: 'Temporary QA station' });
    expect([200, 201]).toContain(station.status);
  });

  it('transfers an order between tables, merges two tables and splits a bill', async () => {
    const makeTable = async (label: string) => {
      const res = await request(app).post('/api/restaurant/tables').set(auth(owner.token, mainBranchId))
        .send({ code: `Q${label}${Math.floor(Math.random() * 900 + 100)}`, label: `QA ${label}`, seats: 4, section: 'QA' });
      expect([200, 201]).toContain(res.status);
      return res.body.data.id as string;
    };
    const createPosOrder = async (tableId: string, menuItemId: string) => {
      const key = `qa-floor-${suffix()}`;
      const res = await request(app).post('/api/pos/orders').set(auth(manager.token, mainBranchId))
        .set('Idempotency-Key', key)
        .send({ serviceType: 'dine_in', tableId, lines: [{ menuItemId, quantity: 1 }], payAtCounter: true, idempotencyKey: key });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.data.id as string;
    };

    const tableA = await makeTable('A');
    const tableB = await makeTable('B');
    const tableC = await makeTable('C');

    // Transfer: move an order from A to C.
    const transferOrderId = await createPosOrder(tableA, paneerId);
    const transferred = await request(app).post(`/api/waiter/tables/${tableA}/transfer`).set(auth(waiter.token, mainBranchId))
      .send({ targetTableId: tableC });
    expect(transferred.status, JSON.stringify(transferred.body)).toBe(200);
    expect(transferred.body.data.orderIds).toContain(transferOrderId);
    const movedOrder = await request(app).get(`/api/pos/orders/${transferOrderId}`).set(auth(manager.token, mainBranchId));
    expect(movedOrder.body.data.tableId ?? movedOrder.body.data.table_id).toBe(tableC);
    const floorAfterTransfer = await request(app).get('/api/waiter/tables').set(auth(waiter.token, mainBranchId));
    expect(floorAfterTransfer.body.data.find((t: any) => t.id === tableC).orders.some((o: any) => o.id === transferOrderId)).toBe(true);

    // Merge: combine orders on A (primary) and B into the primary order.
    const primaryOrderId = await createPosOrder(tableA, paneerId);
    const secondaryOrderId = await createPosOrder(tableB, naanId);
    const primaryBefore = await request(app).get(`/api/pos/orders/${primaryOrderId}`).set(auth(manager.token, mainBranchId));
    const secondaryBefore = await request(app).get(`/api/pos/orders/${secondaryOrderId}`).set(auth(manager.token, mainBranchId));
    const expectedTotal = Number(primaryBefore.body.data.totals.total) + Number(secondaryBefore.body.data.totals.total);

    const merged = await request(app).post('/api/waiter/tables/merge').set(auth(waiter.token, mainBranchId))
      .send({ tableIds: [tableA, tableB], primaryTableId: tableA });
    expect(merged.status, JSON.stringify(merged.body)).toBe(200);
    expect(merged.body.data.primaryOrderId).toBe(primaryOrderId);
    expect(merged.body.data.mergedOrderIds).toContain(secondaryOrderId);
    expect(merged.body.data.totals.total).toBe(expectedTotal);
    const cancelledSecondary = await request(app).get(`/api/pos/orders/${secondaryOrderId}`).set(auth(manager.token, mainBranchId));
    expect(cancelledSecondary.body.data.status).toBe('cancelled');
    const primaryAfter = await request(app).get(`/api/pos/orders/${primaryOrderId}`).set(auth(manager.token, mainBranchId));
    expect(Number(primaryAfter.body.data.totals.total)).toBe(expectedTotal);

    // Split: derive an equal split on the primary table, then return the persisted rows on replay.
    const split = await request(app).post(`/api/waiter/tables/${tableA}/split`).set(auth(waiter.token, mainBranchId))
      .send({ mode: 'equal', parts: 2 });
    expect(split.status, JSON.stringify(split.body)).toBe(200);
    expect(split.body.data.source).toBe('computed');
    expect(split.body.data.splits.length).toBe(2);
    expect(split.body.data.splits.reduce((sum: number, s: any) => sum + Number(s.amount), 0)).toBe(expectedTotal);
    const replay = await request(app).post(`/api/waiter/tables/${tableA}/split`).set(auth(waiter.token, mainBranchId))
      .send({ mode: 'equal', parts: 2 });
    expect(replay.status).toBe(200);
    expect(replay.body.data.source).toBe('bill_splits');
    expect(replay.body.data.splits.length).toBe(2);
  });

  it('records waiter assistance and attendance', async () => {
    const assistance = await request(app).post('/api/waiter/assistance').set(auth(waiter.token, mainBranchId))
      .send({ tableId: t01Id, note: 'QA assistance' });
    expect([200, 201]).toContain(assistance.status);

    const checkIn = await request(app).post('/api/waiter/attendance/check-in').set(auth(waiter.token, mainBranchId)).send({});
    expect([200, 201]).toContain(checkIn.status);
    const checkOut = await request(app).post('/api/waiter/attendance/check-out').set(auth(waiter.token, mainBranchId)).send({});
    expect([200, 201]).toContain(checkOut.status);
  });
});

describe('inventory procurement, kitchen analytics and platform hygiene', () => {
  it('creates a supplier, ingredient, purchase order and recipe, then receives the order', async () => {
    const supplier = await request(app).post('/api/inventory/suppliers').set(auth(owner.token, mainBranchId))
      .send({ name: `QA Supplier ${suffix()}`, phone: uniquePhone(), email: 'qa-supplier@example.com', address: { line1: 'QA lane', city: 'Mumbai' } });
    expect([200, 201]).toContain(supplier.status);

    const ingredient = await request(app).post('/api/inventory/ingredients').set(auth(owner.token, mainBranchId))
      .send({ name: `QA Ingredient ${suffix()}`, unit: 'kg', costPerUnit: 12_000, shelfLifeDays: 30, category: 'QA' });
    expect([200, 201]).toContain(ingredient.status);
    const ingredientId = ingredient.body.data.id as string;

    const patched = await request(app).patch(`/api/inventory/ingredients/${ingredientId}`).set(auth(owner.token, mainBranchId))
      .send({ costPerUnit: 13_000, category: 'QA Updated' });
    expect(patched.status).toBe(200);

    const stock = await request(app).patch(`/api/inventory/stock/${ingredientId}`).set(auth(owner.token, mainBranchId))
      .send({ quantity: 12, minQuantity: 3 });
    expect(stock.status).toBe(200);

    const po = await request(app).post('/api/inventory/purchase-orders').set(auth(owner.token, mainBranchId))
      .send({ supplierId: supplier.body.data.id, items: [{ ingredientId: baseIngredientId, quantity: 2, unitPrice: 5_000 }], notes: 'QA PO' });
    expect([200, 201]).toContain(po.status);
    const received = await request(app).post(`/api/inventory/purchase-orders/${po.body.data.id}/receive`).set(auth(owner.token, mainBranchId)).send({});
    expect(received.status).toBe(200);

    const recipe = await request(app).post('/api/inventory/recipes').set(auth(owner.token, mainBranchId))
      .send({ menuItemId: paneerId, ingredientId, quantity: 0.1, wastePercent: 2 });
    expect([200, 201]).toContain(recipe.status);
    const removed = await request(app).delete(`/api/inventory/recipes/${recipe.body.data.id}`).set(auth(owner.token, mainBranchId));
    expect([200, 201, 204]).toContain(removed.status);
  });

  it('serves kitchen analytics, geofence config/flags and notification preferences', async () => {
    // Regression: removed invalid DISTINCT/FILTER SQL in station/dish analytics queries.
    const analytics = await request(app).get('/api/kitchen/analytics').set(auth(chef.token, mainBranchId));
    expect(analytics.status, JSON.stringify(analytics.body)).toBe(200);
    expect(analytics.body.data.windowDays).toBe(30);
    expect(Array.isArray(analytics.body.data.stationPerformance)).toBe(true);
    expect(Array.isArray(analytics.body.data.dishPerformance)).toBe(true);
    expect(Array.isArray(analytics.body.data.peakHours)).toBe(true);

    const config = await request(app).put('/api/geo/config').set(auth(owner.token, mainBranchId))
      .send({ enabled: false, latitude: 19.076, longitude: 72.8777, radiusMeters: 100, graceMeters: 25, requireForQr: true, requireForKiosk: false, riskThreshold: 70 });
    expect(config.status, JSON.stringify(config.body)).toBe(200);
    const configRead = await request(app).get('/api/geo/config').set(auth(owner.token, mainBranchId));
    expect(configRead.status).toBe(200);

    // Regression: flagged list no longer joins a non-existent suspicious_activities.actor_id column.
    const flagged = await request(app).get('/api/geo/flagged').set(auth(owner.token, mainBranchId)).query({ resolved: 'false', limit: 25 });
    expect(flagged.status, JSON.stringify(flagged.body)).toBe(200);
    expect(Array.isArray(flagged.body.data.items)).toBe(true);

    const prefs = await request(app).put('/api/notifications/preferences').set(auth(owner.token, mainBranchId))
      .send({ preferences: [{ event: 'order_updates', channel: 'in_app', enabled: true }, { event: 'kitchen_alerts', channel: 'in_app', enabled: true }] });
    expect(prefs.status, JSON.stringify(prefs.body)).toBe(200);

    const testNotification = await request(app).post('/api/notifications/test').set(auth(owner.token, mainBranchId))
      .send({ channel: 'in_app', title: 'QA test', body: 'QA test notification' });
    expect([200, 201]).toContain(testNotification.status);

    // Integration config write/read (whatsapp disabled with placeholder values).
    const integration = await request(app).put('/api/restaurant/integrations/whatsapp').set(auth(owner.token, mainBranchId))
      .send({ enabled: false, config: { phoneNumberId: 'qa', accessToken: '' } });
    expect(integration.status).toBe(200);
  });
});
