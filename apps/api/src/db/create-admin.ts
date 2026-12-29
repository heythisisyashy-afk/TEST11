import { hashPassword } from '../core/auth.js';
import { closeDatabase, getDb } from './index.js';
import { runMigrations } from './migrate.js';

/**
 * Creates or resets a platform super-admin account (no restaurant membership needed).
 *
 * Production databases start empty (no demo seed), so this is how the first platform admin is
 * bootstrapped, or how a forgotten admin password is recovered:
 *
 *   npm run create-admin --workspace @restro/api -- --email you@example.com --password 'a-long-passphrase' --name 'Your Name'
 *
 * Values can also come from PLATFORM_ADMIN_EMAIL / PLATFORM_ADMIN_PASSWORD / PLATFORM_ADMIN_NAME.
 * Existing refresh sessions of the account are revoked (access tokens already issued expire within
 * JWT_ACCESS_TTL, 15 minutes by default). The password is never logged.
 */

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  return value?.trim() ? value.trim() : undefined;
}

export function validateAdminInput(raw: { email?: string; password?: string; name?: string }): { email: string; password: string; name: string } {
  const email = (raw.email ?? '').trim().toLowerCase();
  const password = raw.password ?? '';
  const name = (raw.name ?? '').trim() || 'Platform Admin';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Provide a valid email with --email <email> (or PLATFORM_ADMIN_EMAIL).');
  }
  if (password.length < 12) {
    throw new Error('Provide a password of at least 12 characters with --password <password> (or PLATFORM_ADMIN_PASSWORD).');
  }
  return { email, password, name };
}

function readInput(): { email: string; password: string; name: string } {
  return validateAdminInput({
    email: arg('email') ?? process.env.PLATFORM_ADMIN_EMAIL,
    password: arg('password') ?? process.env.PLATFORM_ADMIN_PASSWORD,
    name: arg('name') ?? process.env.PLATFORM_ADMIN_NAME,
  });
}

export async function createPlatformAdmin(input: { email: string; password: string; name?: string }): Promise<{ id: string; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  const name = input.name?.trim() || 'Platform Admin';
  const passwordHash = await hashPassword(input.password);
  await runMigrations();
  const db = getDb();
  const existing = await db.query<{ id: string }>('SELECT id FROM users WHERE lower(email) = $1 LIMIT 1', [email]);
  if (existing.rows[0]) {
    const id = existing.rows[0].id;
    await db.query(
      `UPDATE users
          SET password_hash = $2, name = $3, is_platform = true, status = 'active',
              must_change_password = false, updated_at = now()
        WHERE id = $1`,
      [id, passwordHash, name],
    );
    // Changing the password must revoke every refresh session of that account.
    await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    return { id, created: false };
  }
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO users (email, password_hash, name, is_platform, status)
     VALUES ($1, $2, $3, true, 'active') RETURNING id`,
    [email, passwordHash, name],
  );
  return { id: inserted.rows[0]!.id, created: true };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop() ?? '')) {
  (async () => {
    const input = readInput();
    const result = await createPlatformAdmin(input);
    console.log(`[create-admin] ${result.created ? 'created' : 'updated'} platform admin ${input.email} (${result.id})`);
    console.log('[create-admin] sign in at /login with this email and password; no restaurant workspace is needed.');
  })()
    .catch((error: unknown) => {
      console.error(`[create-admin] failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    })
    .finally(() => closeDatabase());
}
