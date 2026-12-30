import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
});

describe('authentication API', () => {
  it('exposes a health endpoint', async () => {
    const response = await request(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
  });

  it('logs in a seeded owner and returns scoped identity', async () => {
    const response = await request(app).post('/api/auth/login').send({
      email: 'owner@spiceroute.dev', password: 'Owner@123',
    });
    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.user.roles).toContain('owner');
    expect(response.body.data.user.permissions).toContain('pos.access');
    expect(response.body.data.accessToken).toBeTruthy();
    expect(response.body.data.user.branchIds.length).toBeGreaterThan(0);
  });

  it('tolerates a stale x-branch-id on /api/auth/me but still rejects it on data routes', async () => {
    const login = await request(app).post('/api/auth/login').send({
      email: 'owner@spiceroute.dev', password: 'Owner@123',
    });
    expect(login.status).toBe(200);
    const token = login.body.data.accessToken as string;
    const staleBranch = '00000000-0000-4000-8000-000000000000';

    const me = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .set('x-branch-id', staleBranch);
    expect(me.status).toBe(200);
    expect(me.body.data.activeBranchId).toBe(login.body.data.user.branchIds[0]);

    const tables = await request(app)
      .get('/api/restaurant/tables')
      .set('Authorization', `Bearer ${token}`)
      .set('x-branch-id', staleBranch);
    expect(tables.status).toBe(403);
  });

  it('rejects invalid credentials and unauthenticated access', async () => {
    const badLogin = await request(app).post('/api/auth/login').send({
      email: 'owner@spiceroute.dev', password: 'wrong-password',
    });
    expect(badLogin.status).toBe(401);
    const me = await request(app).get('/api/auth/me');
    expect(me.status).toBe(401);
  });

  it('registers a new restaurant pending approval', async () => {
    const slug = `qa-${Date.now().toString(36)}`;
    const response = await request(app).post('/api/auth/register').send({
      restaurantName: 'QA Kitchen', slug, ownerName: 'QA Owner',
      email: `${slug}@example.com`, phone: `+9198${Date.now().toString().slice(-8)}`,
      password: 'Owner@123',
    });
    expect(response.status).toBe(201);
    expect(response.body.data.user.restaurantId).toBeTruthy();

    const record = await getDb().query<{ status: string }>('SELECT status FROM restaurants WHERE slug = $1', [slug]);
    expect(record.rows[0]?.status).toBe('pending');
    const branch = await getDb().query('SELECT id FROM branches WHERE restaurant_id = $1 AND code = $2', [response.body.data.restaurantId, 'MAIN']);
    expect(branch.rows.length).toBe(1);
  });
});
