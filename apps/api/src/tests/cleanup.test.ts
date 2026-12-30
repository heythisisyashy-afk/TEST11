import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { cleanupTestData } from '../db/cleanup-test.js';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';

const app = createApp();

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
});

describe('test-workspace cleanup (cleanup-test)', () => {
  it('dry-run reports matches without deleting; confirm deletes the restaurant and its orphan owner', async () => {
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const slug = `cleanup-test-${suffix}`;
    const email = `cleanup-${suffix}@example.test`;
    const patterns = {
      slugPatterns: [`cleanup-test-${suffix}`] as const,
      emailPatterns: [`cleanup-${suffix}@example.test`] as const,
    };

    const registered = await request(app).post('/api/auth/register').send({
      restaurantName: 'Cleanup Test Kitchen',
      slug,
      ownerName: 'Cleanup Tester',
      email,
      phone: `+9198${suffix.replace(/[^0-9]/g, '').padStart(8, '0').slice(0, 8)}`,
      password: 'Owner@12345',
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const restaurantId = registered.body.data.restaurantId as string;

    const dryRun = await cleanupTestData({ confirm: false, ...patterns });
    expect(dryRun.deleted).toBe(false);
    expect(dryRun.restaurants.map((r) => r.slug)).toEqual([slug]);
    expect(dryRun.users.map((u) => u.email)).toEqual([email]);
    const db = getDb();
    expect((await db.query('SELECT id FROM restaurants WHERE id = $1', [restaurantId])).rows.length).toBe(1);

    const done = await cleanupTestData({ confirm: true, ...patterns });
    expect(done.deleted).toBe(true);
    expect((await db.query('SELECT id FROM restaurants WHERE id = $1', [restaurantId])).rows.length).toBe(0);
    expect((await db.query('SELECT id FROM users WHERE email = $1', [email])).rows.length).toBe(0);
  });
});
