import type { NotificationChannel } from '@restro/shared';
import { config } from '../config.js';
import { getDb } from '../db/index.js';

export interface NotifyInput {
  restaurantId?: string | null;
  branchId?: string | null;
  userId?: string | null;
  customerId?: string | null;
  guestId?: string | null;
  phone?: string | null;
  email?: string | null;
  template: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  channels: NotificationChannel[];
}

interface ProviderConfig {
  enabled?: boolean;
  baseUrl?: string;
  apiUrl?: string;
  token?: string;
  phoneNumberId?: string;
  from?: string;
}

async function providerConfig(restaurantId: string | null | undefined, provider: string): Promise<ProviderConfig> {
  if (!restaurantId) return {};
  const rows = await getDb().query<{ config: ProviderConfig }>(
    'SELECT config FROM integration_configs WHERE restaurant_id = $1 AND provider = $2 AND enabled = true',
    [restaurantId, provider],
  );
  return rows.rows[0]?.config ?? {};
}

async function deliverWhatsapp(phone: string, body: string, restaurantId?: string | null): Promise<{ ok: boolean; ref?: string; error?: string }> {
  const cfg = await providerConfig(restaurantId, 'whatsapp');
  const url = cfg.baseUrl || config.integrations.whatsappApiUrl;
  const token = cfg.token || config.integrations.whatsappToken;
  const phoneId = cfg.phoneNumberId || config.integrations.whatsappPhoneId;
  if (!url || !token || !phoneId) return { ok: false, error: 'WhatsApp provider is not configured' };
  try {
    const response = await fetch(`${url.replace(/\/$/, '')}/${phoneId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone.replace(/[^\d]/g, ''),
        type: 'text',
        text: { body, preview_url: false },
      }),
    });
    if (!response.ok) return { ok: false, error: `Provider returned ${response.status}` };
    const json = (await response.json()) as { messages?: { id?: string }[] };
    return { ok: true, ref: json.messages?.[0]?.id };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Delivery failed' };
  }
}

async function deliverWebhook(
  provider: string,
  payload: Record<string, unknown>,
  restaurantId?: string | null,
): Promise<{ ok: boolean; ref?: string; error?: string }> {
  const cfg = await providerConfig(restaurantId, provider);
  if (!cfg.apiUrl) return { ok: false, error: `${provider} provider is not configured` };
  try {
    const response = await fetch(cfg.apiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}) },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return { ok: false, error: `Provider returned ${response.status}` };
    return { ok: true, ref: response.headers.get('x-provider-ref') ?? undefined };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Delivery failed' };
  }
}

export async function notify(input: NotifyInput): Promise<string[]> {
  const db = getDb();
  const ids: string[] = [];
  for (const channel of [...new Set(input.channels)]) {
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO notifications
        (restaurant_id, branch_id, user_id, customer_id, guest_id, channel, template, title, body, data, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'queued') RETURNING id`,
      [
        input.restaurantId ?? null,
        input.branchId ?? null,
        input.userId ?? null,
        input.customerId ?? null,
        input.guestId ?? null,
        channel,
        input.template,
        input.title,
        input.body,
        JSON.stringify(input.data ?? {}),
      ],
    );
    const id = inserted.rows[0]!.id;
    ids.push(id);

    let result: { ok: boolean; ref?: string; error?: string } = { ok: true };
    let provider = 'database';
    if (channel === 'in_app' || channel === 'browser') {
      provider = 'database';
    } else if (channel === 'whatsapp') {
      provider = config.integrations.whatsappProvider;
      result = input.phone
        ? await deliverWhatsapp(input.phone, input.body, input.restaurantId)
        : { ok: false, error: 'No destination phone number' };
    } else if (channel === 'email') {
      provider = config.integrations.emailProvider;
      result = input.email
        ? await deliverWebhook('email', { to: input.email, subject: input.title, body: input.body, ...input.data }, input.restaurantId)
        : { ok: false, error: 'No destination email address' };
    } else if (channel === 'sms') {
      provider = config.integrations.smsProvider;
      result = input.phone
        ? await deliverWebhook('sms', { to: input.phone, body: input.body, ...input.data }, input.restaurantId)
        : { ok: false, error: 'No destination phone number' };
    }

    const status = result.ok ? 'sent' : 'failed';
    await db.query('UPDATE notifications SET status = $1 WHERE id = $2', [status, id]);
    await db.query(
      `INSERT INTO notification_deliveries (notification_id, channel, provider, provider_ref, status, attempted_at, error)
       VALUES ($1,$2,$3,$4,$5,now(),$6)`,
      [id, channel, provider, result.ref ?? null, status, result.error ?? null],
    );
  }
  return ids;
}

export async function listNotifications(
  restaurantId: string | undefined,
  userId: string | undefined,
  limit = 50,
): Promise<Record<string, unknown>[]> {
  const rows = await getDb().query(
    `SELECT * FROM notifications
      WHERE ($1::uuid IS NULL OR restaurant_id = $1)
        AND ($2::uuid IS NULL OR user_id = $2 OR guest_id = $2::text)
      ORDER BY created_at DESC LIMIT $3`,
    [restaurantId ?? null, userId ?? null, limit],
  );
  return rows.rows;
}

export async function markNotificationRead(id: string): Promise<void> {
  await getDb().query(`UPDATE notifications SET status = 'read', read_at = now() WHERE id = $1`, [id]);
}
