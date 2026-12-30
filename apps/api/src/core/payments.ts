import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PaymentMethod } from '@restro/shared';
import { config } from '../config.js';
import { getDb, type Database } from '../db/index.js';
import { audit } from './audit.js';
import { errors } from './errors.js';
import { notify } from './notifications.js';
import { realtime } from './realtime.js';

export interface ProcessPaymentInput {
  restaurantId: string;
  branchId: string;
  orderId: string;
  amount: number;
  method: PaymentMethod;
  gatewayRef?: string | null;
  metadata?: Record<string, unknown>;
  createdBy?: string | null;
  customerPhone?: string | null;
  customerId?: string | null;
  guestId?: string | null;
}

export interface PaymentResult {
  id: string;
  status: 'pending' | 'authorized' | 'paid' | 'failed';
  amount: number;
  method: PaymentMethod;
  gatewayRef: string | null;
}

const ONLINE_PAYMENT_METHODS = ['upi', 'card', 'online'] as const;

export function razorpayConfigured(): boolean {
  return Boolean(config.integrations.razorpayKeyId && config.integrations.razorpayKeySecret);
}

function razorpayAuthHeader(): string {
  const raw = `${config.integrations.razorpayKeyId}:${config.integrations.razorpayKeySecret}`;
  return `Basic ${Buffer.from(raw).toString('base64')}`;
}

/** Creates a Razorpay order (amount in paise/minor units) for Checkout.js. */
export async function createRazorpayOrder(input: {
  amount: number;
  orderId: string;
  restaurantId: string;
  branchId: string;
}): Promise<{ id: string; amount: number; currency: string }> {
  if (!razorpayConfigured()) throw new Error('Razorpay is not configured on this server');
  const response = await fetch('https://api.razorpay.com/v1/orders', {
    method: 'POST',
    headers: { authorization: razorpayAuthHeader(), 'content-type': 'application/json' },
    body: JSON.stringify({
      amount: input.amount,
      currency: 'INR',
      receipt: input.orderId.slice(0, 40),
      payment_capture: 1,
      notes: { orderId: input.orderId, restaurantId: input.restaurantId, branchId: input.branchId },
    }),
  });
  const json = (await response.json().catch(() => ({}))) as {
    id?: string;
    amount?: number;
    currency?: string;
    error?: { description?: string };
  };
  if (!response.ok || !json.id) {
    throw new Error(`Razorpay order creation failed (${response.status})${json.error?.description ? `: ${json.error.description}` : ''}`);
  }
  return { id: json.id, amount: Number(json.amount ?? input.amount), currency: String(json.currency ?? 'INR') };
}

/** Verifies the Checkout.js signature: HMAC_SHA256(secret, razorpay_order_id + '|' + razorpay_payment_id). */
export function verifyRazorpaySignature(input: { orderId: string; paymentId: string; signature: string }): boolean {
  const secret = config.integrations.razorpayKeySecret;
  if (!secret) return false;
  const expected = createHmac('sha256', secret).update(`${input.orderId}|${input.paymentId}`).digest('hex');
  const actual = Buffer.from(input.signature.trim().toLowerCase(), 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

export interface RazorpayPaymentInfo {
  id: string;
  orderId: string;
  status: string;
  amount: number;
  currency: string;
  method: string;
}

/** Fetches a payment from Razorpay to confirm capture status and amount before recording it. */
export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPaymentInfo> {
  if (!razorpayConfigured()) throw new Error('Razorpay is not configured on this server');
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { authorization: razorpayAuthHeader() },
  });
  const json = (await response.json().catch(() => ({}))) as {
    id?: string;
    order_id?: string;
    status?: string;
    amount?: number;
    currency?: string;
    method?: string;
    error?: { description?: string };
  };
  if (!response.ok || !json.id) {
    throw new Error(`Razorpay payment lookup failed (${response.status})${json.error?.description ? `: ${json.error.description}` : ''}`);
  }
  return {
    id: json.id,
    orderId: String(json.order_id ?? ''),
    status: String(json.status ?? ''),
    amount: Number(json.amount ?? 0),
    currency: String(json.currency ?? 'INR'),
    method: String(json.method ?? 'online'),
  };
}

async function gatewayAuthorise(input: ProcessPaymentInput): Promise<{ ok: boolean; ref: string | null; status: 'paid' | 'authorized' | 'failed'; error?: string }> {
  const provider = config.integrations.paymentProvider;
  if (provider === 'dev') return { ok: true, ref: input.gatewayRef ?? `dev_${randomUUID()}`, status: 'paid' };
  if (provider === 'razorpay') {
    // Cash/other manual methods are recorded by staff as before. Online methods must arrive with a
    // Razorpay payment id that the verify endpoint has already signature-checked (pay_…).
    if (!(ONLINE_PAYMENT_METHODS as readonly string[]).includes(input.method)) {
      return { ok: true, ref: input.gatewayRef ?? null, status: 'paid' };
    }
    const ref = input.gatewayRef ?? '';
    if (!/^pay_[A-Za-z0-9]+$/.test(ref)) {
      return { ok: false, ref: null, status: 'failed', error: 'Online payments must be verified through Razorpay checkout first' };
    }
    const status = input.metadata?.razorpayStatus === 'authorized' ? 'authorized' : 'paid';
    return { ok: true, ref, status };
  }
  const settingsRow = await getDb().query<{ config: { apiUrl?: string; token?: string } }>(
    `SELECT config FROM integration_configs WHERE restaurant_id = $1 AND provider = 'payment' AND enabled = true`,
    [input.restaurantId],
  );
  const settings = settingsRow.rows[0]?.config;
  if (!settings?.apiUrl) return { ok: false, ref: null, status: 'failed', error: 'Payment gateway is not configured' };
  try {
    const response = await fetch(settings.apiUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(settings.token ? { authorization: `Bearer ${settings.token}` } : {}),
        'idempotency-key': input.gatewayRef ?? randomUUID(),
      },
      body: JSON.stringify({
        amount: input.amount,
        currency: 'INR',
        method: input.method,
        orderId: input.orderId,
        metadata: input.metadata ?? {},
      }),
    });
    if (!response.ok) return { ok: false, ref: null, status: 'failed', error: `Gateway returned ${response.status}` };
    const json = (await response.json()) as { id?: string; status?: string };
    const status = json.status === 'authorized' ? 'authorized' : json.status === 'paid' ? 'paid' : 'failed';
    return { ok: status !== 'failed', ref: json.id ?? null, status };
  } catch (error) {
    return { ok: false, ref: null, status: 'failed', error: error instanceof Error ? error.message : 'Gateway error' };
  }
}

export async function processPayment(input: ProcessPaymentInput, tx?: Database): Promise<PaymentResult> {
  const db = tx ?? getDb();
  const gateway = await gatewayAuthorise(input);
  const status = gateway.ok ? gateway.status : 'failed';
  if (!gateway.ok) {
    const failed = await db.query<{ id: string }>(
      `INSERT INTO payments (restaurant_id, branch_id, order_id, amount, method, status, gateway, gateway_ref, metadata, created_by)
       VALUES ($1,$2,$3,$4,$5,'failed',$6,$7,$8,$9) RETURNING id`,
      [input.restaurantId, input.branchId, input.orderId, input.amount, input.method, config.integrations.paymentProvider, gateway.ref, JSON.stringify({ ...input.metadata, error: gateway.error }), input.createdBy ?? null],
    );
    return { id: failed.rows[0]!.id, status: 'failed', amount: input.amount, method: input.method, gatewayRef: gateway.ref };
  }

  const inserted = await db.query<{ id: string }>(
    `INSERT INTO payments (restaurant_id, branch_id, order_id, amount, method, status, gateway, gateway_ref, metadata, paid_at, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $6 = 'paid' THEN now() ELSE NULL END,$10) RETURNING id`,
    [input.restaurantId, input.branchId, input.orderId, input.amount, input.method, status, config.integrations.paymentProvider, gateway.ref, JSON.stringify(input.metadata ?? {}), input.createdBy ?? null],
  );
  const paymentId = inserted.rows[0]!.id;

  const totals = await db.query<{ total: number; subtotal: number }>('SELECT total, subtotal FROM orders WHERE id = $1', [input.orderId]);
  const paid = await db.query<{ sum: string | null }>(
    `SELECT SUM(amount)::text AS sum FROM payments WHERE order_id = $1 AND status IN ('paid','authorized')`,
    [input.orderId],
  );
  const paidAmount = Number(paid.rows[0]?.sum ?? 0);
  const total = totals.rows[0]?.total ?? 0;
  const paymentStatus = paidAmount >= total ? 'paid' : paidAmount > 0 ? 'partial' : 'pending';
  await db.query('UPDATE orders SET payment_status = $1, updated_at = now() WHERE id = $2', [paymentStatus, input.orderId]);

  if (!tx) {
    await audit({ restaurantId: input.restaurantId, branchId: input.branchId, actorId: input.createdBy, action: 'payment.recorded', entity: 'payment', entityId: paymentId, after: { amount: input.amount, method: input.method, status } });
    await notify({
      restaurantId: input.restaurantId, branchId: input.branchId, customerId: input.customerId ?? null,
      guestId: input.guestId ?? null, phone: input.customerPhone ?? null,
      template: 'payment_confirmed', title: 'Payment confirmed',
      body: `Payment of Rs ${(input.amount / 100).toFixed(2)} received for your order.`,
      data: { orderId: input.orderId, amount: input.amount, method: input.method },
      channels: ['in_app', ...(input.customerPhone ? (['whatsapp'] as const) : [])],
    });
    const orderRow = await db.query<{ public_id: string }>('SELECT public_id FROM orders WHERE id = $1', [input.orderId]);
    realtime.publish([`order:${input.orderId}`, `tenant:${input.restaurantId}`, `branch:${input.branchId}`], 'payment.updated', { orderId: input.orderId, paymentStatus, amount: input.amount });
    if (orderRow.rows[0]) realtime.publish(`qr:${input.guestId ?? ''}`, 'payment.updated', { orderId: input.orderId, amount: input.amount, status: paymentStatus });
  }

  return { id: paymentId, status, amount: input.amount, method: input.method, gatewayRef: gateway.ref };
}

export async function refundPayment(input: {
  paymentId: string; orderId: string; restaurantId: string; branchId: string; amount: number; reason?: string;
  requestedBy?: string | null; approvedBy?: string | null;
}): Promise<string> {
  const db = getDb();
  const payment = await db.query<{ amount: number; status: string }>('SELECT amount, status FROM payments WHERE id = $1 AND restaurant_id = $2', [input.paymentId, input.restaurantId]);
  if (!payment.rows[0]) throw errors.notFound('Payment not found');
  if (input.amount <= 0 || input.amount > payment.rows[0].amount) throw errors.badRequest('Invalid refund amount');
  const result = await db.query<{ id: string }>(
    `INSERT INTO refunds (restaurant_id, payment_id, order_id, amount, reason, status, requested_by, approved_by, processed_at)
     VALUES ($1,$2,$3,$4,$5,'processed',$6,$7,now()) RETURNING id`,
    [input.restaurantId, input.paymentId, input.orderId, input.amount, input.reason ?? null, input.requestedBy ?? null, input.approvedBy ?? null],
  );
  await db.query(`UPDATE payments SET status = 'refunded' WHERE id = $1`, [input.paymentId]);
  await db.query(`UPDATE orders SET payment_status = 'refunded', updated_at = now() WHERE id = $1`, [input.orderId]);
  await audit({ restaurantId: input.restaurantId, branchId: input.branchId, actorId: input.approvedBy, action: 'refund.processed', entity: 'refund', entityId: result.rows[0]!.id, after: { amount: input.amount } });
  return result.rows[0]!.id;
}
