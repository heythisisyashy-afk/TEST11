import { config } from '../config.js';
import { closeDatabase, createDatabase } from './index.js';
import { runMigrations } from './migrate.js';
import { seed } from './seed.js';

if (config.isProd) throw new Error('db:reset is disabled in production');

const db = await createDatabase();
const { readdirSync } = await import('node:fs');
const { join } = await import('node:path');
const objects = readdirSync(join(process.cwd(), 'src/db/migrations')).filter((f) => f.endsWith('.sql'));
for (const _file of objects.reverse()) {
  const sql = await import('node:fs').then((fs) => fs.readFileSync(join(process.cwd(), 'src/db/migrations', _file), 'utf8'));
  const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+([a-z_]+)/g)].map((m) => m[1]!);
  for (const table of tables) await db.exec(`DROP TABLE IF EXISTS ${table} CASCADE`);
  const sequences = [...sql.matchAll(/CREATE SEQUENCE IF NOT EXISTS\s+([a-z_]+)/g)].map((m) => m[1]!);
  for (const seq of sequences) await db.exec(`DROP SEQUENCE IF EXISTS ${seq} CASCADE`);
}
await db.exec('DROP TABLE IF EXISTS schema_migrations CASCADE');
await runMigrations();
await seed();
console.log('[reset] database rebuilt and seeded');
await closeDatabase();
