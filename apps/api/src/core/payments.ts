import { randomUUID } from 'node:crypto';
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

async function gatewayAuthorise(input: ProcessPaymentInput): Promise<{ ok: boolean; ref: string | null; status: 'paid' | 'authorized' | 'failed'; error?: string }> {
  const provider = config.integrations.paymentProvider;
  if (provider === 'dev') return { ok: true, ref: input.gatewayRef ?? `dev_${randomUUID()}`, status: 'paid' };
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
