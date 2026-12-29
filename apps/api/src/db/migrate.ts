import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, closeDatabase } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, 'migrations');

export async function runMigrations(): Promise<string[]> {
  const db = await createDatabase();
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  const applied = new Set((await db.query<{ filename: string }>('SELECT filename FROM schema_migrations')).rows.map((r) => r.filename));
  const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    await db.exec(sql);
    await db.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
    ran.push(file);
    console.log(`[migrate] applied ${file}`);
  }
  if (!ran.length) console.log('[migrate] schema already current');
  return ran;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop() ?? '')) {
  runMigrations()
    .then(() => closeDatabase())
    .catch((error) => {
      console.error('[migrate] failed', error);
      process.exitCode = 1;
    });
}
