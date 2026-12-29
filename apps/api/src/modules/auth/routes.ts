import { randomBytes, randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS } from '@restro/shared';
import { config } from '../../config.js';
import {
  authenticate, comparePassword, generateOtp, hashOtp, hashPassword, issueTokens,
  loadAuthUser, rotateRefreshToken, verifyToken,
} from '../../core/auth.js';
import { AppError, errors } from '../../core/errors.js';
import { verifyGoogleIdToken } from '../../core/google.js';
import { asyncHandler, ok } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { getDb } from '../../db/index.js';

export const authRouter = Router();

function setRefreshCookie(res: Response, refreshToken: string): void {
  res.cookie(config.auth.cookieName, refreshToken, {
    httpOnly: true, secure: config.isProd, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60 * 1000, path: '/api/auth',
  });
}

/** Which social/SSO providers the login page should offer. The frontend reads this at runtime. */
authRouter.get('/providers', (_req, res) => {
  ok(res, {
    google: config.oauth.googleClientId
      ? { enabled: true, clientId: config.oauth.googleClientId }
      : { enabled: false, clientId: null },
  });
});

const loginSchema = z.object({
  email: z.string().email().optional(),
  phone: z.string().min(10).optional(),
  password: z.string().min(8),
}).refine((v) => v.email || v.phone, { message: 'Email or phone is required' });

authRouter.post('/login', asyncHandler(async (req, res) => {
  const input = loginSchema.parse(req.body);
  const db = getDb();
  const rows = await db.query<{ id: string; password_hash: string; status: string }>(
    `SELECT id, password_hash, status FROM users WHERE email = $1 OR phone = $2 LIMIT 1`,
    [input.email?.toLowerCase() ?? null, input.phone ?? null],
  );
  const user = rows.rows[0];
  if (!user || !(await comparePassword(input.password, user.password_hash))) throw errors.unauthorized('Invalid credentials');
  if (user.status !== 'active') throw errors.forbidden('Account is not active');
  const authUser = await loadAuthUser(user.id);
  if (!authUser) throw errors.unauthorized();
  const tokens = await issueTokens(authUser, req);
  setRefreshCookie(res, tokens.refreshToken);
  ok(res, { user: authUser, ...tokens });
}));

authRouter.post('/refresh', asyncHandler(async (req, res) => {
  const token = (req.body?.refreshToken as string | undefined) ?? req.cookies?.[config.auth.cookieName];
  if (!token) throw errors.unauthorized('Refresh token required');
  verifyToken(token);
  const user = await rotateRefreshToken(token, req);
  ok(res, { user, ...(await issueTokens(user, req)) });
}));

authRouter.post('/logout', authenticate, asyncHandler(async (req, res) => {
  const token = req.get('authorization')?.slice(7) ?? '';
  if (token) {
    const db = getDb();
    await db.query(`UPDATE sessions SET revoked_at = now() WHERE refresh_token_hash = $1`, [token]);
  }
  res.clearCookie(config.auth.cookieName, { path: '/api/auth' });
  ok(res, { loggedOut: true });
}));

authRouter.get('/me', authenticate, asyncHandler(async (req, res) => {
  const db = getDb();
  const branches = req.ctx.branchIds.length
    ? (await db.query<{ id: string; code: string; name: string }>(
        `SELECT id, code, name FROM branches WHERE id = ANY($1::uuid[]) ORDER BY name`, [req.ctx.branchIds],
      )).rows
    : [];
  ok(res, {
    user: req.ctx.user,
    branches,
    activeBranchId: req.ctx.activeBranchId ?? null,
    restaurantId: req.ctx.restaurantId ?? null,
  });
}));

authRouter.post('/otp/request', asyncHandler(async (req, res) => {
  const { phone, purpose } = z.object({ phone: z.string().min(10), purpose: z.string().default('login') }).parse(req.body);
  const code = generateOtp();
  await getDb().query(
    `INSERT INTO otp_codes (phone, code_hash, purpose, expires_at) VALUES ($1,$2,$3,now() + interval '5 minutes')`,
    [phone, hashOtp(phone, code), purpose],
  );
  // In development the code is logged. In production an SMS provider webhook is used.
  console.log(`[otp] ${phone} ${purpose}: ${code}`);
  if (process.env.NODE_ENV === 'production' && config.integrations.smsProvider === 'dev') {
    throw errors.internal('SMS provider is not configured');
  }
  await notify({
    phone, template: 'otp', title: 'Your verification code',
    body: `Your RestroOS verification code is ${code}. It expires in 5 minutes.`,
    channels: ['sms'],
  });
  ok(res, { sent: true, devCode: config.isProd ? undefined : code });
}));

authRouter.post('/otp/verify', asyncHandler(async (req, res) => {
  const { phone, code, purpose } = z.object({ phone: z.string().min(10), code: z.string().length(6), purpose: z.string().default('login') }).parse(req.body);
  const db = getDb();
  const rows = await db.query<{ id: string; attempts: number }>(
    `SELECT id, attempts FROM otp_codes
      WHERE phone = $1 AND purpose = $2 AND code_hash = $3 AND consumed_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`,
    [phone, purpose, hashOtp(phone, code)],
  );
  const record = rows.rows[0];
  if (!record) throw errors.unauthorized('Invalid or expired code');
  await db.query('UPDATE otp_codes SET consumed_at = now() WHERE id = $1', [record.id]);
  ok(res, { verified: true });
}));

const registerSchema = z.object({
  restaurantName: z.string().min(2).max(120),
  slug: z.string().min(2).max(60).regex(/^[a-z0-9-]+$/),
  ownerName: z.string().min(2),
  email: z.string().email(),
  phone: z.string().min(10),
  password: z.string().min(8),
  gstin: z.string().optional(),
});

interface WorkspaceInput {
  restaurantName: string;
  slug: string;
  ownerName: string;
  email: string;
  phone: string;
  password: string;
  gstin?: string;
}

/** Creates the owner account, restaurant, first branch, roles, subscription trial and owner membership. */
async function createWorkspace(input: WorkspaceInput): Promise<{ userId: string; restaurantId: string; branchId: string }> {
  const db = getDb();
  const exists = await db.query('SELECT id FROM restaurants WHERE slug = $1', [input.slug]);
  if (exists.rows.length) throw errors.conflict('This restaurant URL is already taken');

  return db.transaction(async (tx) => {
    const userRow = await tx.query<{ id: string }>(
      `INSERT INTO users (email, phone, password_hash, name) VALUES ($1,$2,$3,$4)
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [input.email.toLowerCase(), input.phone, await hashPassword(input.password), input.ownerName],
    );
    const userId = userRow.rows[0]!.id;
    const restaurantRow = await tx.query<{ id: string }>(
      `INSERT INTO restaurants (name, slug, legal_name, gstin, phone, email, status, created_by)
       VALUES ($1,$2,$1,$3,$4,$5,'pending',$6) RETURNING id`,
      [input.restaurantName, input.slug, input.gstin ?? null, input.phone, input.email.toLowerCase(), userId],
    );
    const restaurantId = restaurantRow.rows[0]!.id;
    const branchRow = await tx.query<{ id: string }>(
      `INSERT INTO branches (restaurant_id, code, name, phone) VALUES ($1,'MAIN','Main Branch',$2) RETURNING id`,
      [restaurantId, input.phone],
    );
    const branchId = branchRow.rows[0]!.id;

    for (const code of Object.values(PERMISSIONS)) {
      await tx.query('INSERT INTO permissions (code, description) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING', [code, code]);
    }
    const permissionRows = await tx.query<{ id: string; code: string }>('SELECT id, code FROM permissions');
    const permissionByCode = new Map(permissionRows.rows.map((p) => [p.code, p.id]));
    for (const [roleCode, perms] of Object.entries(ROLE_PERMISSIONS)) {
      if (roleCode === ROLES.SUPER_ADMIN) continue;
      const roleRow = await tx.query<{ id: string }>(
        `INSERT INTO roles (restaurant_id, code, name, is_system) VALUES ($1,$2,$3,true) RETURNING id`,
        [restaurantId, roleCode, roleCode.replace(/_/g, ' ')],
      );
      for (const perm of perms) {
        const permissionId = permissionByCode.get(perm);
        if (permissionId) await tx.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [roleRow.rows[0]!.id, permissionId]);
      }
    }
    const ownerRole = await tx.query<{ id: string }>('SELECT id FROM roles WHERE restaurant_id = $1 AND code = $2', [restaurantId, ROLES.OWNER]);
    await tx.query(`INSERT INTO user_roles (user_id, role_id, restaurant_id, branch_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [userId, ownerRole.rows[0]!.id, restaurantId, branchId]);
    await tx.query('INSERT INTO subscriptions (restaurant_id, plan_id, status, trial_ends_at) SELECT $1, id, $2, now() + interval \'14 days\' FROM plans WHERE code = $3',
      [restaurantId, 'trialing', 'free_trial']);
    return { userId, restaurantId, branchId };
  });
}

authRouter.post('/register', asyncHandler(async (req, res) => {
  const input = registerSchema.parse(req.body);
  const result = await createWorkspace(input);
  const authUser = await loadAuthUser(result.userId);
  if (!authUser) throw errors.internal('Could not load new account');
  ok(res, { user: authUser, restaurantId: result.restaurantId, ...(await issueTokens(authUser, req)) }, 201);
}));

/* ------------------------------- Google sign-in --------------------------------- */

const googleCredentialSchema = z.object({ credential: z.string().min(20) });

function googleClientId(): string {
  if (!config.oauth.googleClientId) {
    throw new AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured on this server yet.');
  }
  return config.oauth.googleClientId;
}

async function googleIdentity(credential: string) {
  return verifyGoogleIdToken(credential, googleClientId());
}

/** Sign in an existing RestroOS user (matched by verified Google email). */
authRouter.post('/google', asyncHandler(async (req, res) => {
  const { credential } = googleCredentialSchema.parse(req.body);
  const google = await googleIdentity(credential);
  const db = getDb();
  const rows = await db.query<{ id: string; status: string }>(
    'SELECT id, status FROM users WHERE lower(email) = $1 LIMIT 1', [google.email],
  );
  const user = rows.rows[0];
  if (!user) {
    throw new AppError(404, 'GOOGLE_ACCOUNT_NOT_FOUND', 'No RestroOS account uses this Google email yet. Create a restaurant account, or ask your owner to add you with this email.');
  }
  if (user.status !== 'active') throw errors.forbidden('Account is not active');
  const authUser = await loadAuthUser(user.id);
  if (!authUser) throw errors.unauthorized();
  await db.query('UPDATE users SET last_login_at = now(), avatar_url = COALESCE(avatar_url, $2) WHERE id = $1', [user.id, google.picture ?? null]);
  const tokens = await issueTokens(authUser, req);
  setRefreshCookie(res, tokens.refreshToken);
  ok(res, { user: authUser, ...tokens });
}));

const googleRegisterSchema = z.object({
  credential: z.string().min(20),
  restaurantName: z.string().min(2).max(120),
  slug: z.string().min(2).max(60).regex(/^[a-z0-9-]+$/),
  phone: z.string().min(10),
  gstin: z.string().optional(),
});

/** Create a new restaurant workspace whose owner signs in with Google (no password to remember). */
authRouter.post('/google/register', asyncHandler(async (req, res) => {
  const input = googleRegisterSchema.parse(req.body);
  const google = await googleIdentity(input.credential);
  const db = getDb();
  const existing = await db.query('SELECT id FROM users WHERE lower(email) = $1 LIMIT 1', [google.email]);
  if (existing.rows.length) {
    throw new AppError(409, 'GOOGLE_ACCOUNT_EXISTS', 'An account with this Google email already exists. Sign in with Google instead.');
  }
  const result = await createWorkspace({
    restaurantName: input.restaurantName,
    slug: input.slug,
    ownerName: google.name ?? google.email.split('@')[0] ?? 'Owner',
    email: google.email,
    phone: input.phone,
    // Random throwaway password: this account is accessed through Google, never through the password form.
    password: randomBytes(32).toString('base64url'),
    gstin: input.gstin,
  });
  await db.query('UPDATE users SET last_login_at = now(), avatar_url = COALESCE(avatar_url, $2) WHERE id = $1', [result.userId, google.picture ?? null]);
  const authUser = await loadAuthUser(result.userId);
  if (!authUser) throw errors.internal('Could not load new account');
  const tokens = await issueTokens(authUser, req);
  setRefreshCookie(res, tokens.refreshToken);
  ok(res, { user: authUser, restaurantId: result.restaurantId, ...tokens }, 201);
}));

authRouter.post('/dev/super-admin-token', asyncHandler(async (req, res) => {
  if (config.isProd) throw errors.notFound();
  const { secret } = z.object({ secret: z.string() }).parse(req.body);
  if (secret !== (process.env.DEV_SUPER_ADMIN_SECRET ?? 'restro-dev')) throw errors.unauthorized();
  const db = getDb();
  const row = await db.query<{ id: string }>('SELECT id FROM users WHERE is_platform = true LIMIT 1');
  if (!row.rows[0]) throw errors.notFound('No platform admin found. Run npm run db:reset.');
  const user = await loadAuthUser(row.rows[0].id);
  if (!user) throw errors.internal();
  ok(res, { user, ...(await issueTokens(user, req)), _dev: { id: randomUUID() } });
}));
