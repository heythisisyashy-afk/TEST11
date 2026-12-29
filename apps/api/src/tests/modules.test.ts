import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDatabase } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const uniquePhone = () => `+9198${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
const dateOnly = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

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
let mainBranchId: string;
let harborBranchId: string;
let paneerItemId: string;

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  owner = await login('owner@spiceroute.dev', 'Owner@123');

  const branches = await request(app).get('/api/restaurant/branches').set(auth(owner.token));
  expect(branches.status).toBe(200);
  mainBranchId = branches.body.data.find((b: any) => b.code === 'MAIN').id;
  harborBranchId = branches.body.data.find((b: any) => b.code === 'HARB').id;

  const menu = await request(app).get('/api/restaurant/menu-items').set(auth(owner.token, mainBranchId));
  paneerItemId = menu.body.data.items.find((i: any) => i.name === 'Paneer Tikka Masala').id;
});

describe('CRM and loyalty', () => {
  it('lists customers, adjusts and redeems loyalty, runs a campaign and captures feedback', async () => {
    const list = await request(app).get('/api/crm/customers').query({ q: 'Isha' }).set(auth(owner.token));
    expect(list.status).toBe(200);
    const isha = list.body.data.customers.find((c: any) => c.phone === '+919820000201');
    expect(isha).toBeTruthy();
    expect(isha.name).toBe('Isha Sharma');

    const detail = await request(app).get(`/api/crm/customers/${isha.id}`).set(auth(owner.token));
    expect(detail.status).toBe(200);
    expect(Array.isArray(detail.body.data.recentOrders)).toBe(true);
    expect(Array.isArray(detail.body.data.loyaltyHistory)).toBe(true);
    const pointsBefore = Number(detail.body.data.loyaltyPoints);
    const creditBefore = Number(detail.body.data.storeCredit);

    const adjusted = await request(app).post(`/api/crm/customers/${isha.id}/loyalty`).set(auth(owner.token))
      .send({ points: 50, reason: 'QA bonus points' });
    expect(adjusted.status, JSON.stringify(adjusted.body)).toBe(201);
    expect(adjusted.body.data.loyaltyPoints).toBe(pointsBefore + 50);
    expect(adjusted.body.data.value).toBe(500);

    const redeem = await request(app).post(`/api/crm/customers/${isha.id}/redeem`).set(auth(owner.token))
      .send({ points: 10 });
    expect(redeem.status, JSON.stringify(redeem.body)).toBe(201);
    expect(redeem.body.data.pointsRedeemed).toBe(10);
    expect(redeem.body.data.value).toBe(100);
    expect(redeem.body.data.loyaltyPoints).toBe(pointsBefore + 40);
    expect(redeem.body.data.storeCredit).toBe(creditBefore + 100);

    const tooMany = await request(app).post(`/api/crm/customers/${isha.id}/redeem`).set(auth(owner.token))
      .send({ points: 10_000_000 });
    expect(tooMany.status).toBe(422);

    const card = await request(app).get(`/api/crm/customers/${isha.id}/card`).set(auth(owner.token));
    expect(card.status).toBe(200);
    expect(card.body.data.memberCode).toMatch(/^SR-/);
    expect(card.body.data.tier).toBeTruthy();

    const segments = await request(app).get('/api/crm/segments').set(auth(owner.token));
    expect(segments.status).toBe(200);
    expect(segments.body.data.totalCustomers).toBeGreaterThanOrEqual(1);
    expect(segments.body.data.segments.some((s: any) => s.code === 'all')).toBe(true);

    const campaign = await request(app).post('/api/crm/campaigns').set(auth(owner.token)).send({
      name: `QA In-app Campaign ${suffix()}`, segment: 'all', channel: 'in_app',
      template: 'Hi {{name}}, enjoy a treat at {{restaurant}}!',
    });
    expect(campaign.status, JSON.stringify(campaign.body)).toBe(201);
    expect(campaign.body.data.status).toBe('draft');
    const campaignId = campaign.body.data.id as string;

    const campaigns = await request(app).get('/api/crm/campaigns').set(auth(owner.token));
    expect(campaigns.status).toBe(200);
    expect(campaigns.body.data.some((c: any) => c.id === campaignId)).toBe(true);

    const sent = await request(app).post(`/api/crm/campaigns/${campaignId}/send`).set(auth(owner.token)).send({});
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.data.status).toBe('sent');
    expect(sent.body.data.targeted).toBeGreaterThanOrEqual(1);
    expect(sent.body.data.sent).toBeGreaterThanOrEqual(1);

    const resend = await request(app).post(`/api/crm/campaigns/${campaignId}/send`).set(auth(owner.token)).send({});
    expect(resend.status).toBe(409);

    const feedback = await request(app).post('/api/crm/feedback').set(auth(owner.token)).send({
      customerId: isha.id, phone: isha.phone, rating: 2, comment: 'QA feedback: slower service than usual',
    });
    expect(feedback.status, JSON.stringify(feedback.body)).toBe(201);
    expect(feedback.body.data.rating).toBe(2);

    const feedbackList = await request(app).get('/api/crm/feedback').query({ rating: '2' }).set(auth(owner.token));
    expect(feedbackList.status).toBe(200);
    expect(feedbackList.body.data.items.some((f: any) => f.id === feedback.body.data.id)).toBe(true);
    expect(feedbackList.body.data.summary.count).toBeGreaterThanOrEqual(1);
  });
});

describe('reservations and waitlist', () => {
  it('handles public availability, booking, seating and cancellation', async () => {
    const future = new Date();
    future.setDate(future.getDate() + 45);
    const date = dateOnly(future);

    const availability = await request(app).get('/api/reservations/availability')
      .query({ restaurantSlug: 'spice-route', date, guests: '2' });
    expect(availability.status, JSON.stringify(availability.body)).toBe(200);
    expect(availability.body.data.branchId).toBe(mainBranchId);
    expect(availability.body.data.slots.length).toBeGreaterThan(0);
    expect(availability.body.data.availableSlots).toContain('19:00');

    const publicBooking = await request(app).post('/api/reservations/public').send({
      restaurantSlug: 'spice-route', name: 'QA Diner', phone: uniquePhone(), guests: 2,
      reservedAt: `${date}T19:00:00`, notes: 'Window seat if possible',
    });
    expect(publicBooking.status, JSON.stringify(publicBooking.body)).toBe(201);
    expect(publicBooking.body.data.status).toBe('confirmed');
    expect(publicBooking.body.data.source).toBe('online');
    const publicReservationId = publicBooking.body.data.id as string;

    const listed = await request(app).get('/api/reservations/reservations').query({ date }).set(auth(owner.token, mainBranchId));
    expect(listed.status).toBe(200);
    expect(listed.body.data.some((r: any) => r.id === publicReservationId)).toBe(true);

    // A dedicated table keeps seating deterministic even when other orders/tables are busy.
    const tableCode = `Q${suffix().slice(0, 8).toUpperCase()}`;
    const table = await request(app).post('/api/restaurant/tables').set(auth(owner.token, mainBranchId))
      .send({ code: tableCode, label: 'QA Reservation Table', seats: 6, section: 'Patio' });
    expect(table.status, JSON.stringify(table.body)).toBe(201);
    const tableId = table.body.data.id as string;

    const staffBooking = await request(app).post('/api/reservations/reservations').set(auth(owner.token, mainBranchId)).send({
      name: 'QA Phone Guest', phone: uniquePhone(), guests: 4, reservedAt: `${date}T20:00:00`, tableId, notes: 'Phone booking',
    });
    expect(staffBooking.status, JSON.stringify(staffBooking.body)).toBe(201);
    const staffReservationId = staffBooking.body.data.id as string;
    expect(staffBooking.body.data.tableId).toBe(tableId);

    const seated = await request(app).post(`/api/reservations/reservations/${staffReservationId}/seat`)
      .set(auth(owner.token, mainBranchId)).send({ tableId });
    expect(seated.status, JSON.stringify(seated.body)).toBe(200);
    expect(seated.body.data.status).toBe('seated');
    expect(seated.body.data.tableId).toBe(tableId);

    const cancelled = await request(app).post(`/api/reservations/reservations/${publicReservationId}/cancel`)
      .set(auth(owner.token, mainBranchId)).send({ reason: 'Guest requested cancellation' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');

    const cancelAgain = await request(app).post(`/api/reservations/reservations/${publicReservationId}/cancel`)
      .set(auth(owner.token, mainBranchId)).send({});
    expect(cancelAgain.status).toBe(422);

    // Release and deactivate the QA table so repeated runs never exhaust tables.
    await request(app).patch(`/api/restaurant/tables/${tableId}/status`).set(auth(owner.token, mainBranchId)).send({ status: 'available' });
    const removed = await request(app).delete(`/api/restaurant/tables/${tableId}`).set(auth(owner.token, mainBranchId));
    expect(removed.status).toBe(200);
  });

  it('manages the waitlist from add to notify', async () => {
    const phone = uniquePhone();
    const added = await request(app).post('/api/reservations/waitlist').set(auth(owner.token, mainBranchId))
      .send({ name: 'QA Walk-in', phone, guests: 3 });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    expect(added.body.data.status).toBe('waiting');
    expect(added.body.data.estimatedMinutes).toBeGreaterThan(0);
    const waitlistId = added.body.data.id as string;

    const listed = await request(app).get('/api/reservations/waitlist').set(auth(owner.token, mainBranchId));
    expect(listed.status).toBe(200);
    expect(listed.body.data.some((w: any) => w.id === waitlistId)).toBe(true);

    const updated = await request(app).patch(`/api/reservations/waitlist/${waitlistId}`).set(auth(owner.token, mainBranchId))
      .send({ estimatedMinutes: 25, guests: 4 });
    expect(updated.status).toBe(200);
    expect(updated.body.data.estimatedMinutes).toBe(25);
    expect(updated.body.data.guests).toBe(4);

    const notified = await request(app).post(`/api/reservations/waitlist/${waitlistId}/notify`).set(auth(owner.token, mainBranchId)).send({});
    expect(notified.status, JSON.stringify(notified.body)).toBe(200);
    expect(notified.body.data.status).toBe('notified');
    expect(Array.isArray(notified.body.data.deliveries)).toBe(true);
    expect(notified.body.data.notificationIds.length).toBeGreaterThan(0);

    const seated = await request(app).patch(`/api/reservations/waitlist/${waitlistId}`).set(auth(owner.token, mainBranchId))
      .send({ status: 'seated' });
    expect(seated.status).toBe(200);
    expect(seated.body.data.status).toBe('seated');
  });
});

describe('delivery management', () => {
  it('creates a delivery order, assigns a rider and enforces status transitions', async () => {
    const partner = await request(app).post('/api/delivery/partners').set(auth(owner.token, mainBranchId)).send({
      name: `QA Rider ${suffix()}`, phone: uniquePhone(), partnerType: 'in_house',
    });
    expect(partner.status, JSON.stringify(partner.body)).toBe(201);
    const partnerId = partner.body.data.id as string;

    const partners = await request(app).get('/api/delivery/partners').set(auth(owner.token, mainBranchId));
    expect(partners.status).toBe(200);
    expect(partners.body.data.some((p: any) => p.id === partnerId)).toBe(true);

    const created = await request(app).post('/api/delivery/deliveries').set(auth(owner.token, mainBranchId)).send({
      phone: uniquePhone(),
      customerName: 'QA Delivery Guest',
      address: { line1: '42 QA Street', city: 'Mumbai', pincode: '400001' },
      deliveryCharge: 2000,
      lines: [{ menuItemId: paneerItemId, quantity: 1 }],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const delivery = created.body.data;
    expect(delivery.status).toBe('pending');
    expect(delivery.orderId).toBeTruthy();
    expect(delivery.trackingToken).toMatch(/^[0-9a-f-]{36}$/i);
    expect(delivery.trackUrl).toBe(`/track/${delivery.trackingToken}`);
    expect(delivery.addressText).toContain('42 QA Street');

    const list = await request(app).get('/api/delivery/deliveries').set(auth(owner.token, mainBranchId));
    expect(list.status).toBe(200);
    expect(list.body.data.deliveries.some((d: any) => d.id === delivery.id)).toBe(true);
    expect(list.body.data.branchId).toBe(mainBranchId);

    const trackPending = await request(app).get(`/api/delivery/track/${delivery.trackingToken}`);
    expect(trackPending.status).toBe(200);
    expect(trackPending.body.data.status).toBe('pending');
    expect(trackPending.body.data.timeline.length).toBe(5);

    const assigned = await request(app).post(`/api/delivery/deliveries/${delivery.id}/assign`)
      .set(auth(owner.token, mainBranchId)).send({ partnerId });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    expect(assigned.body.data.status).toBe('assigned');
    expect(assigned.body.data.partnerId).toBe(partnerId);

    // assigned -> delivered is not a legal jump.
    const invalidJump = await request(app).patch(`/api/delivery/deliveries/${delivery.id}/status`)
      .set(auth(owner.token, mainBranchId)).send({ status: 'delivered' });
    expect(invalidJump.status).toBe(422);

    const pickedUp = await request(app).patch(`/api/delivery/deliveries/${delivery.id}/status`)
      .set(auth(owner.token, mainBranchId)).send({ status: 'picked_up' });
    expect(pickedUp.status, JSON.stringify(pickedUp.body)).toBe(200);
    expect(pickedUp.body.data.status).toBe('picked_up');

    const onTheWay = await request(app).patch(`/api/delivery/deliveries/${delivery.id}/status`)
      .set(auth(owner.token, mainBranchId)).send({ status: 'on_the_way', note: 'Rider left the kitchen' });
    expect(onTheWay.status).toBe(200);
    expect(onTheWay.body.data.status).toBe('on_the_way');

    const trackOnTheWay = await request(app).get(`/api/delivery/track/${delivery.trackingToken}`);
    expect(trackOnTheWay.status).toBe(200);
    expect(trackOnTheWay.body.data.status).toBe('on_the_way');
    expect(trackOnTheWay.body.data.etaMinutes).toBe(15);
    expect(trackOnTheWay.body.data.order.id).toBe(delivery.orderId);

    const delivered = await request(app).patch(`/api/delivery/deliveries/${delivery.id}/status`)
      .set(auth(owner.token, mainBranchId)).send({ status: 'delivered' });
    expect(delivered.status, JSON.stringify(delivered.body)).toBe(200);
    expect(delivered.body.data.status).toBe('delivered');
    expect(delivered.body.data.deliveredAt).toBeTruthy();

    // Delivering the order completes the linked kitchen order.
    const detail = await request(app).get(`/api/delivery/deliveries/${delivery.id}`).set(auth(owner.token, mainBranchId));
    expect(detail.status).toBe(200);
    expect(detail.body.data.order.status).toBe('completed');
    expect(detail.body.data.timeline.find((t: any) => t.status === 'delivered').done).toBe(true);

    const trackDelivered = await request(app).get(`/api/delivery/track/${delivery.trackingToken}`);
    expect(trackDelivered.status).toBe(200);
    expect(trackDelivered.body.data.status).toBe('delivered');

    const afterDelivered = await request(app).patch(`/api/delivery/deliveries/${delivery.id}/status`)
      .set(auth(owner.token, mainBranchId)).send({ status: 'cancelled' });
    expect(afterDelivered.status).toBe(422);

    const missingTrack = await request(app).get('/api/delivery/track/00000000-0000-0000-0000-000000000000');
    expect(missingTrack.status).toBe(404);
  });
});

describe('inventory operations', () => {
  it('tracks stock, movements, wastage, branch transfers and forecast', async () => {
    const stock = await request(app).get('/api/inventory/stock').set(auth(owner.token, mainBranchId));
    expect(stock.status).toBe(200);
    expect(stock.body.data.items.length).toBeGreaterThan(0);
    expect(stock.body.data.branchId).toBe(mainBranchId);
    const ingredientId = stock.body.data.items[0].ingredientId as string;
    const beforeQty = Number(stock.body.data.items[0].quantity);

    const purchase = await request(app).post('/api/inventory/stock-movements').set(auth(owner.token, mainBranchId)).send({
      ingredientId, movementType: 'purchase', quantity: 5, note: 'QA supplier delivery', branchId: mainBranchId,
    });
    expect(purchase.status, JSON.stringify(purchase.body)).toBe(201);
    expect(purchase.body.data.quantity).toBeCloseTo(beforeQty + 5, 3);

    const movements = await request(app).get('/api/inventory/stock-movements').query({ ingredientId }).set(auth(owner.token, mainBranchId));
    expect(movements.status).toBe(200);
    expect(movements.body.data.items.some((m: any) => m.movementType === 'purchase' && m.note === 'QA supplier delivery')).toBe(true);

    const wastage = await request(app).post('/api/inventory/wastage').set(auth(owner.token, mainBranchId)).send({
      ingredientId, quantity: 1, reason: 'QA spoilage', branchId: mainBranchId,
    });
    expect(wastage.status, JSON.stringify(wastage.body)).toBe(201);
    expect(wastage.body.data.remainingStock).toBeCloseTo(beforeQty + 4, 3);

    const transfer = await request(app).post('/api/inventory/transfers').set(auth(owner.token, mainBranchId)).send({
      fromBranchId: mainBranchId, toBranchId: harborBranchId, ingredientId, quantity: 1, note: 'QA branch transfer',
    });
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(201);
    expect(transfer.body.data.status).toBe('received');
    expect(transfer.body.data.fromBranchId).toBe(mainBranchId);
    expect(transfer.body.data.toBranchId).toBe(harborBranchId);

    const sameBranch = await request(app).post('/api/inventory/transfers').set(auth(owner.token, mainBranchId)).send({
      fromBranchId: mainBranchId, toBranchId: mainBranchId, ingredientId, quantity: 1,
    });
    expect(sameBranch.status).toBe(400);

    const harborStock = await request(app).get('/api/inventory/stock').set(auth(owner.token, harborBranchId));
    expect(harborStock.status).toBe(200);
    const moved = harborStock.body.data.items.find((i: any) => i.ingredientId === ingredientId);
    expect(moved).toBeTruthy();
    expect(Number(moved.quantity)).toBeGreaterThanOrEqual(1);

    const forecast = await request(app).get('/api/inventory/forecast').query({ days: '7' }).set(auth(owner.token, mainBranchId));
    expect(forecast.status).toBe(200);
    expect(forecast.body.data.days).toBe(7);
    expect(Array.isArray(forecast.body.data.ingredients)).toBe(true);
    expect(forecast.body.data.summary.totalIngredients).toBeGreaterThan(0);
  });
});

describe('reports, admin analytics and AI', () => {
  it('serves branch-scoped reports and multi-branch admin analytics', async () => {
    const today = new Date();
    const fromDate = new Date(today);
    fromDate.setDate(fromDate.getDate() - 7);
    const from = dateOnly(fromDate);
    const to = dateOnly(today);

    const daily = await request(app).get('/api/reports/daily').query({ from, to }).set(auth(owner.token, mainBranchId));
    expect(daily.status, JSON.stringify(daily.body)).toBe(200);
    expect(Array.isArray(daily.body.data.days)).toBe(true);
    expect(daily.body.data.totals.sales).toBeGreaterThanOrEqual(0);

    const payments = await request(app).get('/api/reports/payments').query({ from, to }).set(auth(owner.token, mainBranchId));
    expect(payments.status).toBe(200);
    expect(Array.isArray(payments.body.data.byPaymentMethod)).toBe(true);
    expect(payments.body.data.totals.collected).toBeGreaterThanOrEqual(0);

    const shifts = await request(app).get('/api/reports/shifts').query({ from, to }).set(auth(owner.token, mainBranchId));
    expect(shifts.status).toBe(200);
    expect(Array.isArray(shifts.body.data)).toBe(true);

    const cashiers = await request(app).get('/api/reports/cashier-performance').query({ from, to }).set(auth(owner.token, mainBranchId));
    expect(cashiers.status).toBe(200);
    expect(Array.isArray(cashiers.body.data)).toBe(true);

    // Reports always resolve a single branch (from the x-branch-id header, defaulting to the caller's first branch).
    const noBranch = await request(app).get('/api/reports/daily').set(auth(owner.token));
    expect(noBranch.status).toBe(200);
    expect(Array.isArray(noBranch.body.data.days)).toBe(true);

    // A branch-scoped staff member cannot request another branch through the header.
    const manager = await login('manager@spiceroute.dev', 'Manager@123');
    const foreignBranch = await request(app).get('/api/reports/daily').set(auth(manager.token, harborBranchId));
    expect(foreignBranch.status).toBe(403);

    const overview = await request(app).get('/api/admin/overview').query({ branchId: 'all' }).set(auth(owner.token));
    expect(overview.status, JSON.stringify(overview.body)).toBe(200);
    expect(overview.body.data).toBeTruthy();

    const sales = await request(app).get('/api/admin/analytics/sales').query({ branchId: 'all' }).set(auth(owner.token));
    expect(sales.status).toBe(200);
    expect(Array.isArray(sales.body.data.series)).toBe(true);
    expect(sales.body.data.totals).toBeTruthy();

    const branches = await request(app).get('/api/admin/analytics/branches').query({ branchId: 'all' }).set(auth(owner.token));
    expect(branches.status).toBe(200);
    expect(branches.body.data.branches.length).toBeGreaterThanOrEqual(2);

    const upsell = await request(app).get('/api/admin/upsell-report').query({ branchId: 'all' }).set(auth(owner.token));
    expect(upsell.status).toBe(200);
    expect(upsell.body.data.summary).toBeTruthy();

    const geo = await request(app).get('/api/admin/geo-report').query({ branchId: 'all' }).set(auth(owner.token));
    expect(geo.status).toBe(200);
    expect(geo.body.data.summary).toBeTruthy();
  });

  it('serves AI configuration, assistant and grounded analytics', async () => {
    const config = await request(app).get('/api/ai/config').set(auth(owner.token, mainBranchId));
    expect(config.status).toBe(200);
    expect(config.body.data.provider).toBeTruthy();
    expect(config.body.data.apiKey).toBeUndefined();
    expect(typeof config.body.data.hasApiKey).toBe('boolean');

    const updated = await request(app).put('/api/ai/config').set(auth(owner.token, mainBranchId)).send({
      enabled: true, provider: 'builtin', features: { assistant: true, forecasting: true, menuIntelligence: true, upselling: true },
    });
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(updated.body.data.enabled).toBe(true);
    expect(updated.body.data.provider).toBe('builtin');
    expect(updated.body.data.apiKey).toBeUndefined();

    const assistant = await request(app).post('/api/ai/assistant').set(auth(owner.token, mainBranchId))
      .send({ question: 'How were sales today?' });
    expect(assistant.status, JSON.stringify(assistant.body)).toBe(200);
    expect(assistant.body.data.intent).toBe('sales');
    expect(assistant.body.data.answer).toContain('sales');
    expect(assistant.body.data.handledBy).toBe('restroos-rules-engine');
    expect(Array.isArray(assistant.body.data.sources)).toBe(true);
    expect(assistant.body.data.caveats.length).toBeGreaterThan(0);

    const inventoryAssistant = await request(app).post('/api/ai/assistant').set(auth(owner.token, mainBranchId))
      .send({ question: 'What is low in stock?' });
    expect(inventoryAssistant.status).toBe(200);
    expect(inventoryAssistant.body.data.intent).toBe('inventory');

    // The docs use "all" as a query scope, not as a branchId body value.
    const badScope = await request(app).post('/api/ai/assistant').set(auth(owner.token)).send({ question: 'sales', branchId: 'all' });
    expect(badScope.status).toBe(400);

    const forecast = await request(app).get('/api/ai/forecast/sales').query({ days: '7' }).set(auth(owner.token, mainBranchId));
    expect(forecast.status).toBe(200);
    expect(forecast.body.data.forecast.length).toBe(7);
    expect(forecast.body.data.history.length).toBeGreaterThanOrEqual(14);
    expect(forecast.body.data.summary).toBeTruthy();

    const demand = await request(app).get('/api/ai/forecast/demand').query({ days: '2' }).set(auth(owner.token, mainBranchId));
    expect(demand.status).toBe(200);
    expect(Array.isArray(demand.body.data.items)).toBe(true);
    expect(demand.body.data.targetDates.length).toBe(2);
    expect(demand.body.data.summary).toBeTruthy();

    const intelligence = await request(app).get('/api/ai/menu-intelligence').set(auth(owner.token, mainBranchId));
    expect(intelligence.status).toBe(200);
    expect(intelligence.body.data.items.length).toBeGreaterThan(0);
    expect(intelligence.body.data.summary.star).toBeTruthy();

    const insights = await request(app).get('/api/ai/insights').set(auth(owner.token, mainBranchId));
    expect(insights.status).toBe(200);
    expect(Array.isArray(insights.body.data.insights)).toBe(true);
  });
});
