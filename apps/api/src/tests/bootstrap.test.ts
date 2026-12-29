import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createPlatformAdmin, validateAdminInput } from '../db/create-admin.js';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();
const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const createdUserIds: string[] = [];

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
});

afterAll(async () => {
  const db = getDb();
  for (const id of createdUserIds) {
    await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await db.query('DELETE FROM users WHERE id = $1', [id]);
  }
});

describe('platform admin bootstrap (create-admin)', () => {
  it('creates a platform admin who can sign in and read platform analytics', async () => {
    const email = `platform-${suffix()}@restroos.test`;
    const result = await createPlatformAdmin({ email, password: 'Initial-Passphrase-123', name: 'Ops Admin' });
    createdUserIds.push(result.id);
    expect(result.created).toBe(true);

    const login = await request(app).post('/api/auth/login').send({ email, password: 'Initial-Passphrase-123' });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    expect(login.body.data.user.isPlatform).toBe(true);
    expect(login.body.data.user.roles).toContain('super_admin');

    const analytics = await request(app)
      .get('/api/platform/analytics')
      .set('Authorization', `Bearer ${login.body.data.accessToken as string}`);
    expect(analytics.status).toBe(200);
  });

  it('resets the password of an existing account (case-insensitive email) and revokes refresh sessions', async () => {
    const email = `platform-${suffix()}@restroos.test`;
    const first = await createPlatformAdmin({ email, password: 'Initial-Passphrase-123', name: 'Ops Admin' });
    createdUserIds.push(first.id);
    const firstLogin = await request(app).post('/api/auth/login').send({ email, password: 'Initial-Passphrase-123' });
    expect(firstLogin.status).toBe(200);
    const refreshToken = firstLogin.body.data.refreshToken as string;

    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await createPlatformAdmin({ email: email.toUpperCase(), password: 'Rotated-Passphrase-456', name: 'Ops Admin 2' });
    expect(second.created).toBe(false);
    expect(second.id).toBe(first.id);

    const oldPassword = await request(app).post('/api/auth/login').send({ email, password: 'Initial-Passphrase-123' });
    expect(oldPassword.status).toBe(401);
    const oldRefresh = await request(app).post('/api/auth/refresh').send({ refreshToken });
    expect(oldRefresh.status).toBe(401);
    const newPassword = await request(app).post('/api/auth/login').send({ email, password: 'Rotated-Passphrase-456' });
    expect(newPassword.status).toBe(200);
    expect(newPassword.body.data.user.isPlatform).toBe(true);
    expect(newPassword.body.data.user.name).toBe('Ops Admin 2');
  });

  it('validates CLI input (email format and minimum password length)', () => {
    expect(() => validateAdminInput({ email: 'not-an-email', password: 'Long-Enough-Password-1' })).toThrow(/valid email/i);
    expect(() => validateAdminInput({ email: 'ops@example.com', password: 'short' })).toThrow(/at least 12 characters/i);
    expect(validateAdminInput({ email: ' Ops@Example.com ', password: 'Long-Enough-Password-1' })).toEqual({
      email: 'ops@example.com',
      password: 'Long-Enough-Password-1',
      name: 'Platform Admin',
    });
  });
});
