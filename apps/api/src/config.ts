import dotenv from 'dotenv';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

dotenv.config({ path: resolve(process.cwd(), '../../.env') });
dotenv.config({ path: resolve(process.cwd(), '.env') });

const nodeEnv = process.env.NODE_ENV ?? 'development';
const isProd = nodeEnv === 'production';

const databaseDriver = (process.env.DATABASE_DRIVER ?? 'pglite') as 'pglite' | 'pg';
const integrationSettings = {
  whatsappProvider: process.env.WHATSAPP_PROVIDER ?? 'dev',
  whatsappApiUrl: process.env.WHATSAPP_API_URL ?? '',
  whatsappToken: process.env.WHATSAPP_TOKEN ?? '',
  whatsappPhoneId: process.env.WHATSAPP_PHONE_ID ?? '',
  smsProvider: process.env.SMS_PROVIDER ?? 'dev',
  emailProvider: process.env.EMAIL_PROVIDER ?? 'dev',
  paymentProvider: process.env.PAYMENT_PROVIDER ?? 'dev',
  // Native Razorpay checkout (PAYMENT_PROVIDER=razorpay). dashboard values are often hard-wrapped
  // when pasted, so strip all whitespace. The key secret must only live in host env settings.
  razorpayKeyId: (process.env.RAZORPAY_KEY_ID ?? '').replace(/\s+/g, ''),
  razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET ?? '').replace(/\s+/g, ''),
  razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET ?? '').replace(/\s+/g, ''),
  aiProvider: process.env.AI_PROVIDER ?? 'none',
  aiApiKey: process.env.AI_API_KEY ?? '',
};

/** Returns a human-readable problem when `secret` is not safe for production, or null when it is. */
export function jwtSecretProblem(secret: string): string | null {
  if (secret.length < 32) return 'must be at least 32 characters long in production';
  if (/dev-only|change-before-production|replace-with|changeme/i.test(secret)) {
    return 'still looks like a placeholder/development value; generate a fresh random secret';
  }
  return null;
}

let jwtSecret = process.env.JWT_SECRET?.trim();
if (!jwtSecret) {
  if (isProd) {
    throw new Error('JWT_SECRET must be set in production. Generate one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
  }
  jwtSecret = randomBytes(48).toString('hex');
  console.warn('[config] JWT_SECRET not set; using an ephemeral development secret. Sessions will reset on restart.');
} else if (isProd) {
  const problem = jwtSecretProblem(jwtSecret);
  if (problem) {
    throw new Error(`JWT_SECRET ${problem}. Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`);
  }
}
if (isProd && databaseDriver !== 'pg' && process.env.ALLOW_PGLITE_IN_PRODUCTION !== 'true') {
  throw new Error(
    'DATABASE_DRIVER=pg is required in production: set DATABASE_URL to a PostgreSQL 15+ server. ' +
      '(ALLOW_PGLITE_IN_PRODUCTION=true is only for a single-instance demo with a persistent volume.)',
  );
}

const webOrigins = (process.env.WEB_ORIGIN ?? 'http://localhost:5173')
  .split(',').map((value) => value.trim().replace(/\/$/, '')).filter(Boolean);
const isLocalOrigin = (origin: string) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
// Public URL of the web app, used for links handed to customers (QR menu codes, emails, etc.). Prefer an
// explicit PUBLIC_WEB_URL, otherwise the first non-localhost entry of WEB_ORIGIN, otherwise the first entry.
const fallbackPublicWebUrl = webOrigins.find((origin) => !isLocalOrigin(origin)) ?? webOrigins[0] ?? 'http://localhost:5173';
const publicWebUrl = (process.env.PUBLIC_WEB_URL?.trim() || fallbackPublicWebUrl).replace(/\/$/, '');
const PAGES_PREVIEW_ORIGIN = /^https:\/\/[a-z0-9-]+\.restro-os\.pages\.dev$/i;

if (isProd) {
  // Production sanity warnings: development adapters never move real money or deliver real messages.
  const devProviderNotes: string[] = [];
  if (integrationSettings.paymentProvider === 'dev') devProviderNotes.push('PAYMENT_PROVIDER=dev: payments are marked paid without a real gateway');
  if (integrationSettings.whatsappProvider === 'dev') devProviderNotes.push('WHATSAPP_PROVIDER=dev: WhatsApp messages are only logged, never sent');
  if (integrationSettings.smsProvider === 'dev') devProviderNotes.push('SMS_PROVIDER=dev: SMS messages are only logged, never sent');
  if (integrationSettings.emailProvider === 'dev') devProviderNotes.push('EMAIL_PROVIDER=dev: emails are only logged, never sent');
  if (integrationSettings.paymentProvider === 'razorpay' && (!integrationSettings.razorpayKeyId || !integrationSettings.razorpayKeySecret)) {
    devProviderNotes.push('PAYMENT_PROVIDER=razorpay but RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET are missing: online payments will fail');
  }
  for (const note of devProviderNotes) console.warn(`[config] ${note}`);
  if (isLocalOrigin(publicWebUrl)) {
    console.warn('[config] PUBLIC_WEB_URL/WEB_ORIGIN point at localhost; guest QR codes will not open on customer phones.');
  }
  if (!webOrigins.some((origin) => !isLocalOrigin(origin))) {
    console.warn('[config] WEB_ORIGIN has no public site origin; browsers on other devices will be blocked by CORS.');
  }
}

/** True when `origin` is a browser origin allowed to call the API (configured web origins + Pages previews). */
export function isAllowedWebOrigin(origin: string): boolean {
  const normalized = origin.replace(/\/$/, '');
  return webOrigins.includes(normalized) || PAGES_PREVIEW_ORIGIN.test(normalized);
}

export const config = {
  nodeEnv,
  isProd,
  port: Number(process.env.PORT ?? 4000),
  webOrigin: webOrigins[0] ?? 'http://localhost:5173',
  webOrigins,
  publicWebUrl,
  database: {
    driver: databaseDriver,
    url: process.env.DATABASE_URL ?? 'postgres://restro:restro@localhost:5432/restro_os',
    pgliteDir: resolve(process.cwd(), process.env.PGLITE_DATA_DIR ?? './data/pglite'),
  },
  auth: {
    jwtSecret,
    accessTtl: process.env.JWT_ACCESS_TTL ?? '15m',
    refreshTtl: process.env.JWT_REFRESH_TTL ?? '30d',
    cookieName: 'restro_refresh',
  },
  integrations: integrationSettings,
  storage: {
    driver: process.env.STORAGE_DRIVER ?? 'local',
    uploadDir: resolve(process.cwd(), process.env.UPLOAD_DIR ?? './data/uploads'),
  },
  oauth: {
    // Google Identity Services client ID (…apps.googleusercontent.com). When set, "Continue with Google"
    // is enabled on the login/register pages (the API verifies the ID token audience against this value).
    // Strip ALL whitespace: client IDs pasted into hosting dashboards are often hard-wrapped across lines.
    googleClientId: (process.env.GOOGLE_CLIENT_ID ?? '').replace(/\s+/g, ''),
  },
} as const;
