import { closeDatabase, getDb } from './index.js';
import { runMigrations } from './migrate.js';

/**
 * Removes throwaway verification workspaces created while testing the hosted deployment
 * (registration/stale-branch checks), which must not linger in a production database.
 *
 * Dry-run by default — lists what would be removed. Pass --confirm to delete:
 *
 *   npm run cleanup-test --workspace @restro/api
 *   npm run cleanup-test --workspace @restro/api -- --confirm
 *
 * Restaurant rows cascade to branches, roles, orders, etc. (ON DELETE CASCADE in the schema).
 * Test owner users are deleted only once they have no roles/employees left.
 */

export const TEST_SLUG_PATTERNS = ['verify-stale-%', 'e2e-stalefix-%'] as const;
export const TEST_EMAIL_PATTERNS = ['verify-stale-branch-%@example.test', 'e2e-stale-%@example.test'] as const;

export interface CleanupResult {
  restaurants: { id: string; slug: string }[];
  users: { id: string; email: string }[];
  deleted: boolean;
}

export async function cleanupTestData(options: {
  confirm: boolean;
  slugPatterns?: readonly string[];
  emailPatterns?: readonly string[];
}): Promise<CleanupResult> {
  const slugPatterns = options.slugPatterns ?? TEST_SLUG_PATTERNS;
  const emailPatterns = options.emailPatterns ?? TEST_EMAIL_PATTERNS;
  await runMigrations();
  const db = getDb();

  const restaurants = (
    await db.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM restaurants
        WHERE ${slugPatterns.map((_, i) => `slug LIKE $${i + 1}`).join(' OR ')}
        ORDER BY slug`,
      [...slugPatterns] as never[],
    )
  ).rows;

  const users = (
    await db.query<{ id: string; email: string }>(
      `SELECT id, email FROM users
        WHERE (${emailPatterns.map((_, i) => `email LIKE $${i + 1}`).join(' OR ')})
        ORDER BY email`,
      [...emailPatterns] as never[],
    )
  ).rows;

  if (!options.confirm) {
    return { restaurants, users, deleted: false };
  }

  for (const restaurant of restaurants) {
    await db.query('DELETE FROM restaurants WHERE id = $1', [restaurant.id]);
  }
  // After the workspaces are gone their owner accounts have no roles/employees left; sessions cascade.
  const deletableUsers = (
    await db.query<{ id: string; email: string }>(
      `SELECT id, email FROM users
        WHERE (${emailPatterns.map((_, i) => `email LIKE $${i + 1}`).join(' OR ')})
          AND NOT EXISTS (SELECT 1 FROM user_roles WHERE user_roles.user_id = users.id)
          AND NOT EXISTS (SELECT 1 FROM employees WHERE employees.user_id = users.id)
        ORDER BY email`,
      [...emailPatterns] as never[],
    )
  ).rows;
  for (const user of deletableUsers) {
    await db.query('DELETE FROM users WHERE id = $1', [user.id]);
  }
  return { restaurants, users: deletableUsers, deleted: true };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop() ?? '')) {
  const confirm = process.argv.includes('--confirm');
  cleanupTestData({ confirm })
    .then((result) => {
      for (const restaurant of result.restaurants) {
        console.log(`[cleanup-test] restaurant ${restaurant.slug} (${restaurant.id})`);
      }
      for (const user of result.users) {
        console.log(`[cleanup-test] user ${user.email} (${user.id})`);
      }
      console.log(
        result.deleted
          ? `[cleanup-test] deleted ${result.restaurants.length} restaurant(s) and ${result.users.length} user(s).`
          : `[cleanup-test] dry-run only — ${result.restaurants.length} restaurant(s) and ${result.users.length} user(s) matched. Re-run with --confirm to delete them.`,
      );
    })
    .catch((error: unknown) => {
      console.error(`[cleanup-test] failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    })
    .finally(() => closeDatabase());
}
