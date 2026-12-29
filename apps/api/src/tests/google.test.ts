import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { config } from '../config.js';
import { resetGoogleCertCache } from '../core/google.js';
import { createDatabase } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();
const CLIENT_ID = 'test-google-client.apps.googleusercontent.com';
const ORIGINAL_CLIENT_ID = config.oauth.googleClientId;

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const uniquePhone = () => `+9196${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

const keyA = generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyB = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkA = { ...keyA.publicKey.export({ format: 'jwk' }), kid: 'google-key-a', alg: 'RS256', use: 'sig' };
const jwkB = { ...keyB.publicKey.export({ format: 'jwk' }), kid: 'google-key-b', alg: 'RS256', use: 'sig' };

let certsKeys: Record<string, unknown>[] = [jwkA];
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ keys: certsKeys }), { status: 200, headers: { 'content-type': 'application/json' } }));

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function signGoogleToken(
  claims: Record<string, unknown>,
  options: { key?: KeyObject; kid?: string } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: 'RS256', typ: 'JWT', kid: options.kid ?? 'google-key-a' });
  const payload = b64({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    iat: now,
    exp: now + 3600,
    email_verified: true,
    ...claims,
  });
  const signature = cryptoSign('RSA-SHA256', Buffer.from(`${header}.${payload}`), options.key ?? keyA.privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

async function login(email: string, password: string): Promise<{ token: string; branchIds: string[] }> {
  const response = await request(app).post('/api/auth/login').send({ email, password });
  expect(response.status, `login failed for ${email}: ${JSON.stringify(response.body)}`).toBe(200);
  return { token: response.body.data.accessToken as string, branchIds: response.body.data.user.branchIds as string[] };
}

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
  (config.oauth as { googleClientId: string }).googleClientId = CLIENT_ID;
  vi.stubGlobal('fetch', fetchMock);
  resetGoogleCertCache();
});

afterAll(() => {
  (config.oauth as { googleClientId: string }).googleClientId = ORIGINAL_CLIENT_ID;
  vi.unstubAllGlobals();
  resetGoogleCertCache();
});

describe('Google sign-in', () => {
  it('advertises the configured Google client through /api/auth/providers', async () => {
    const res = await request(app).get('/api/auth/providers');
    expect(res.status).toBe(200);
    expect(res.body.data.google).toEqual({ enabled: true, clientId: CLIENT_ID });
  });

  it('signs in an existing user with a valid Google ID token and returns usable session tokens', async () => {
    const credential = signGoogleToken({ sub: 'google-owner', email: 'owner@spiceroute.dev', name: 'Aarav via Google' });
    const res = await request(app).post('/api/auth/google').send({ credential });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.refreshToken).toBeTruthy();
    expect(res.body.data.user.email).toBe('owner@spiceroute.dev');

    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${res.body.data.accessToken as string}`);
    expect(me.status).toBe(200);
    expect(me.body.data.user.email).toBe('owner@spiceroute.dev');
  });

  it('refreshes the Google session like a password session', async () => {
    const credential = signGoogleToken({ sub: 'google-owner', email: 'owner@spiceroute.dev' });
    const login = await request(app).post('/api/auth/google').send({ credential });
    expect(login.status).toBe(200);
    const refreshed = await request(app).post('/api/auth/refresh').send({ refreshToken: login.body.data.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.data.accessToken).toBeTruthy();
  });

  it('rejects tokens issued for a different app (wrong audience)', async () => {
    const credential = signGoogleToken({ sub: 'x', email: 'owner@spiceroute.dev', aud: 'someone-elses-client.apps.googleusercontent.com' });
    const res = await request(app).post('/api/auth/google').send({ credential });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('rejects tokens with a bad signature, wrong key, expiry, wrong issuer or unverified email', async () => {
    const email = 'owner@spiceroute.dev';
    const cases = [
      signGoogleToken({ sub: 'x', email }, { key: keyB.privateKey }), // signed by a key that is not in the JWKS for this kid
      signGoogleToken({ sub: 'x', email, exp: Math.floor(Date.now() / 1000) - 3600 }),
      signGoogleToken({ sub: 'x', email, iss: 'https://evil.example.com' }),
      signGoogleToken({ sub: 'x', email, email_verified: false }),
      'not-a-jwt-but-long-enough-to-pass-input-validation',
    ];
    for (const credential of cases) {
      const res = await request(app).post('/api/auth/google').send({ credential });
      expect(res.status, `credential should be rejected: ${credential.slice(0, 40)}`).toBe(401);
    }
  });

  it('refreshes Google signing keys when Google rotates to an unknown kid', async () => {
    certsKeys = [jwkA, jwkB];
    const credential = signGoogleToken({ sub: 'x', email: 'owner@spiceroute.dev' }, { kid: 'google-key-b', key: keyB.privateKey });
    const res = await request(app).post('/api/auth/google').send({ credential });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('explains when no RestroOS account uses the Google email', async () => {
    const credential = signGoogleToken({ sub: 'new-person', email: `unknown-${suffix()}@example.com` });
    const res = await request(app).post('/api/auth/google').send({ credential });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('GOOGLE_ACCOUNT_NOT_FOUND');
  });

  it('creates a restaurant workspace with Google registration, then allows Google sign-in and blocks duplicates', async () => {
    const email = `google-owner-${suffix()}@gmail.com`;
    const credential = signGoogleToken({ sub: `sub-${suffix()}`, email, name: 'Maya Google', picture: 'https://lh3.googleusercontent.com/a/example' });
    const slug = `google-kitchen-${suffix()}`;
    const register = await request(app).post('/api/auth/google/register').send({
      credential, restaurantName: 'Google Kitchen', slug, phone: uniquePhone(), gstin: '27ABCDE1234F1Z5',
    });
    expect(register.status, JSON.stringify(register.body)).toBe(201);
    expect(register.body.data.accessToken).toBeTruthy();
    expect(register.body.data.user.name).toBe('Maya Google');
    expect(register.body.data.user.roles).toContain('owner');

    await new Promise((resolve) => setTimeout(resolve, 20));
    const signIn = await request(app).post('/api/auth/google').send({ credential });
    expect(signIn.status, JSON.stringify(signIn.body)).toBe(200);
    expect(signIn.body.data.user.email).toBe(email);

    const duplicate = await request(app).post('/api/auth/google/register').send({
      credential, restaurantName: 'Second Kitchen', slug: `google-kitchen-2-${suffix()}`, phone: uniquePhone(),
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('GOOGLE_ACCOUNT_EXISTS');
  });

  it('validates Google registration input', async () => {
    const credential = signGoogleToken({ sub: 'x', email: `another-${suffix()}@gmail.com` });
    const badSlug = await request(app).post('/api/auth/google/register').send({ credential, restaurantName: 'Bad Slug', slug: 'Not A Slug', phone: uniquePhone() });
    expect(badSlug.status).toBe(400);
    const missingPhone = await request(app).post('/api/auth/google/register').send({ credential, restaurantName: 'No Phone', slug: `no-phone-${suffix()}` });
    expect(missingPhone.status).toBe(400);
  });

  it('reports Google sign-in as disabled (503) when GOOGLE_CLIENT_ID is not configured', async () => {
    (config.oauth as { googleClientId: string }).googleClientId = '';
    const providers = await request(app).get('/api/auth/providers');
    expect(providers.status).toBe(200);
    expect(providers.body.data.google).toEqual({ enabled: false, clientId: null });

    const credential = signGoogleToken({ sub: 'x', email: 'owner@spiceroute.dev' });
    const res = await request(app).post('/api/auth/google').send({ credential });
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('GOOGLE_NOT_CONFIGURED');
  });
});

describe('Customer QR menu links', () => {
  it('uses the public site origin that generated the QR code, never localhost, for live requests', async () => {
    const owner = await login('owner@spiceroute.dev', 'Owner@123');
    const tables = await request(app).get('/api/restaurant/tables').set({ Authorization: `Bearer ${owner.token}`, 'x-branch-id': owner.branchIds[0]! });
    expect(tables.status).toBe(200);
    const table = tables.body.data[0] as { id: string };

    const viaLiveSite = await request(app).get(`/api/restaurant/tables/${table.id}/qr`)
      .set({ Authorization: `Bearer ${owner.token}`, 'x-branch-id': owner.branchIds[0]!, Origin: 'https://restro-os.pages.dev' });
    expect(viaLiveSite.status).toBe(200);
    expect(viaLiveSite.body.data.url.startsWith('https://restro-os.pages.dev/m/')).toBe(true);
    expect(viaLiveSite.body.data.url).not.toContain('localhost');

    // Requests without an Origin header (curl, server jobs) fall back to PUBLIC_WEB_URL / the public WEB_ORIGIN.
    const serverSide = await request(app).get(`/api/restaurant/tables/${table.id}/qr`)
      .set({ Authorization: `Bearer ${owner.token}`, 'x-branch-id': owner.branchIds[0]! });
    expect(serverSide.status).toBe(200);
    expect(serverSide.body.data.url).not.toContain('localhost');

    // The token in a live-site QR URL resolves to a real customer session + menu through the public API flow.
    const qrToken = viaLiveSite.body.data.token as string;
    const session = await request(app).get('/api/customer/session').set('x-qr-token', qrToken).set('Origin', 'https://restro-os.pages.dev');
    expect(session.status).toBe(200);
    const menu = await request(app).get('/api/customer/menu').set('x-qr-token', qrToken).set('Origin', 'https://restro-os.pages.dev');
    expect(menu.status).toBe(200);
    expect(Array.isArray(menu.body.data.categories)).toBe(true);
  });
});
