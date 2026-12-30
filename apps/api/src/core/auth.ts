import { createHash, randomBytes, randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { NextFunction, Request, Response } from 'express';
import jwt, { type SignOptions } from 'jsonwebtoken';
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS, type AuthUser, type Permission, type QrSession } from '@restro/shared';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { errors } from './errors.js';

export type TokenPayload = jwt.JwtPayload & {
  sub: string;
  type: 'access' | 'refresh' | 'qr' | 'order' | 'delivery';
  restaurantId?: string;
  branchId?: string;
  tableId?: string;
  tableCode?: string;
  sessionId?: string;
  guestId?: string;
  orderId?: string;
  deliveryId?: string;
};

const sign = (payload: TokenPayload, expiresIn: string): string =>
  jwt.sign(payload, config.auth.jwtSecret, { expiresIn: expiresIn as SignOptions['expiresIn'] });

export function verifyToken(token: string): TokenPayload {
  try {
    return jwt.verify(token, config.auth.jwtSecret) as TokenPayload;
  } catch {
    throw errors.unauthorized('Invalid or expired token');
  }
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function comparePassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function generateOtp(): string {
  return String(randomInt(100000, 999999));
}

export function hashOtp(phone: string, code: string): string {
  return sha256(`${phone}:${code}:${config.auth.jwtSecret}`);
}

export async function loadAuthUser(userId: string): Promise<AuthUser | null> {
  const db = getDb();
  const users = await db.query<{
    id: string; email: string | null; phone: string | null; name: string; is_platform: boolean;
  }>('SELECT id, email, phone, name, is_platform FROM users WHERE id = $1 AND status = $2', [userId, 'active']);
  const row = users.rows[0];
  if (!row) return null;

  const roleRows = await db.query<{
    code: string; restaurant_id: string | null; branch_id: string | null;
  }>(
    `SELECT r.code, ur.restaurant_id, ur.branch_id
       FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = $1`,
    [userId],
  );
  const roles = [...new Set(roleRows.rows.map((r) => r.code))];
  if (row.is_platform && !roles.length) roles.push(ROLES.SUPER_ADMIN);

  const restaurantIds = [...new Set(roleRows.rows.map((r) => r.restaurant_id).filter(Boolean) as string[])];
  // Branch-scoped roles only grant their assigned branches. A restaurant-wide role
  // (assigned with branch_id = NULL, such as the owner) grants every active branch.
  const branchIds = new Set(roleRows.rows.map((r) => r.branch_id).filter(Boolean) as string[]);
  const restaurantWideIds = [...new Set(
    roleRows.rows.filter((r) => r.restaurant_id && !r.branch_id).map((r) => r.restaurant_id as string),
  )];
  for (const restaurantId of restaurantWideIds) {
    const branches = await db.query<{ id: string }>('SELECT id FROM branches WHERE restaurant_id = $1 AND is_active = true', [restaurantId]);
    branches.rows.forEach((b) => branchIds.add(b.id));
  }

  const permissionRows = await db.query<{ code: string }>(
    `SELECT DISTINCT p.code
       FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = $1`,
    [userId],
  );
  const permissions = new Set<Permission>(permissionRows.rows.map((r) => r.code as Permission));
  for (const role of roles) (ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] ?? []).forEach((p) => permissions.add(p));
  if (row.is_platform) permissions.add(PERMISSIONS.PLATFORM_ADMIN);

  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    name: row.name,
    roles: roles as AuthUser['roles'],
    permissions: [...permissions],
    restaurantId: restaurantIds[0] ?? null,
    branchIds: [...branchIds],
    isPlatform: row.is_platform,
  };
}

export async function issueTokens(user: AuthUser, req?: Request): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
  const accessToken = sign(
    {
      sub: user.id,
      type: 'access',
      restaurantId: user.restaurantId ?? undefined,
      branchId: user.branchIds[0],
    },
    config.auth.accessTtl,
  );
  const refreshToken = sign({ sub: user.id, type: 'refresh', nonce: randomBytes(16).toString('hex') }, config.auth.refreshTtl);
  await getDb().query(
    `INSERT INTO sessions (user_id, refresh_token_hash, user_agent, ip, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '30 days')`,
    [user.id, sha256(refreshToken), req?.get('user-agent') ?? null, req?.ip ?? null],
  );
  const decoded = jwt.decode(accessToken) as jwt.JwtPayload;
  return { accessToken, refreshToken, expiresIn: (decoded.exp ?? 0) - (decoded.iat ?? 0) };
}

export async function rotateRefreshToken(token: string, req?: Request): Promise<AuthUser> {
  const payload = verifyToken(token);
  if (payload.type !== 'refresh') throw errors.unauthorized('Invalid refresh token');
  const hash = sha256(token);
  const session = await getDb().query<{ id: string }>(
    'SELECT id FROM sessions WHERE refresh_token_hash = $1 AND revoked_at IS NULL AND expires_at > now()',
    [hash],
  );
  if (!session.rows[0]) throw errors.unauthorized('Session expired');
  const user = await loadAuthUser(payload.sub);
  if (!user) throw errors.unauthorized('Account unavailable');
  await getDb().query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [session.rows[0].id]);
  return user;
}

export function signQrToken(session: QrSession): string {
  return sign(
    {
      sub: session.guestId,
      type: 'qr',
      restaurantId: session.restaurantId,
      branchId: session.branchId,
      tableId: session.tableId,
      tableCode: session.tableCode,
      sessionId: session.sessionId,
      guestId: session.guestId,
    },
    '12h',
  );
}

export function verifyQrToken(token: string): QrSession & { token: string } {
  const p = verifyToken(token);
  if (p.type !== 'qr' || !p.restaurantId || !p.branchId || !p.tableId || !p.sessionId || !p.guestId) {
    throw errors.unauthorized('Invalid QR session');
  }
  return {
    token,
    restaurantId: p.restaurantId,
    branchId: p.branchId,
    tableId: p.tableId,
    tableCode: p.tableCode ?? '',
    sessionId: p.sessionId,
    guestId: p.guestId,
  };
}

export function signOrderToken(orderId: string): string {
  return sign({ sub: orderId, type: 'order', orderId }, '7d');
}

export function verifyOrderTrackingToken(token: string): string {
  const p = verifyToken(token);
  if (p.type !== 'order' || !p.orderId) throw errors.unauthorized('Invalid tracking link');
  return p.orderId;
}

export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw errors.unauthorized();
    const payload = verifyToken(token);
    if (payload.type !== 'access') throw errors.unauthorized('Access token required');
    const user = await loadAuthUser(payload.sub);
    if (!user) throw errors.unauthorized();
    const requestedBranch = req.get('x-branch-id');
    const branchUsable = !requestedBranch || user.isPlatform || user.branchIds.includes(requestedBranch);
    // Session bootstrap must survive a stale branch header stored by the browser (e.g. a branch
    // UUID from a previous dataset/environment): /api/auth/me falls back to the user's first
    // branch instead of failing, so the client can repair its stored branch. Data routes keep
    // rejecting branch headers the account cannot use.
    const isSessionBootstrap = /(^|\/)api\/auth\/me(\?|$)/.test(req.originalUrl);
    if (!branchUsable && !isSessionBootstrap) {
      throw errors.forbidden('Branch is not available to this account');
    }
    req.ctx = {
      user,
      roles: user.roles,
      restaurantId: user.restaurantId,
      branchIds: user.branchIds,
      activeBranchId: branchUsable ? requestedBranch ?? user.branchIds[0] : user.branchIds[0],
      isPlatform: user.isPlatform,
      ip: req.ip,
      userAgent: req.get('user-agent') ?? undefined,
    };
    await getDb().query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    next();
  } catch (error) {
    next(error);
  }
}

export function requirePerm(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.ctx.user;
    if (!user) return next(errors.unauthorized());
    if (user.permissions.includes(PERMISSIONS.PLATFORM_ADMIN)) return next();
    if (!permissions.some((p) => user.permissions.includes(p))) return next(errors.forbidden('Permission denied'));
    next();
  };
}

export function requirePlatform(req: Request, _res: Response, next: NextFunction): void {
  if (!req.ctx.isPlatform) return next(errors.forbidden('Super admin access required'));
  next();
}

export function attachQrContext(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = req.get('x-qr-token') ?? (req.query.qrToken as string | undefined);
    if (!token) throw errors.unauthorized('QR session required');
    req.ctx.qr = verifyQrToken(token);
    next();
  } catch (error) {
    next(error);
  }
}
