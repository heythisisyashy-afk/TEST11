import { Router } from 'express';
import type { Request } from 'express';
import { haversineMeters, PERMISSIONS, type QrSession } from '@restro/shared';
import { z } from 'zod';
import { authenticate, requirePerm, sha256, verifyQrToken } from '../../core/auth.js';
import { audit } from '../../core/audit.js';
import { requireBranch, requireRestaurant } from '../../core/context.js';
import { getDb } from '../../db/index.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';

export const geoRouter = Router();

interface QrSessionRow {
  id: string;
  restaurant_id: string;
  branch_id: string;
  table_id: string;
  guest_id: string;
  expires_at: string | Date;
  table_code: string;
  table_label: string | null;
  table_branch_id: string;
  table_restaurant_id: string;
  table_active: boolean;
}

export interface VerifiedQrContext {
  sessionId: string;
  guestId: string;
  tableId: string;
  tableCode: string;
  tableName: string | null;
  restaurantId: string;
  branchId: string;
}

async function lookupQrSession(qr: QrSession & { token: string }): Promise<QrSessionRow | null> {
  const rows = await getDb().query<QrSessionRow>(
    `SELECT qs.id, qs.restaurant_id, qs.branch_id, qs.table_id, qs.guest_id, qs.expires_at,
            t.code AS table_code, t.label AS table_label, t.branch_id AS table_branch_id,
            t.restaurant_id AS table_restaurant_id, t.is_active AS table_active
       FROM qr_sessions qs
       JOIN tables t ON t.id = qs.table_id
      WHERE qs.token_hash = $1`,
    [sha256(qr.token)],
  );
  return rows.rows[0] ?? null;
}

function sessionMatches(row: QrSessionRow, qr: QrSession): boolean {
  return row.restaurant_id === qr.restaurantId
    && row.branch_id === qr.branchId
    && row.table_id === qr.tableId
    && row.guest_id === qr.guestId
    && row.table_branch_id === qr.branchId
    && row.table_restaurant_id === qr.restaurantId
    && row.table_active
    && new Date(row.expires_at).getTime() > Date.now();
}

/** Verify that the signed QR token still has a live session and correct table. */
export async function assertQrSession(qr: QrSession & { token: string }): Promise<VerifiedQrContext> {
  const row = await lookupQrSession(qr);
  if (!row || !sessionMatches(row, qr)) throw errors.unauthorized('QR session is invalid or expired');
  return {
    sessionId: row.id,
    guestId: row.guest_id,
    tableId: row.table_id,
    tableCode: row.table_code,
    tableName: row.table_label,
    restaurantId: row.restaurant_id,
    branchId: row.branch_id,
  };
}

export interface GuestLocationInput {
  qr: QrSession & { token: string };
  latitude?: number | null;
  longitude?: number | null;
  req?: Request;
}

export interface GuestLocationResult {
  verified: boolean;
  withinRadius: boolean;
  withinGrace: boolean;
  distanceMeters: number | null;
  radiusMeters: number | null;
  message: string;
  requiresFallback: boolean;
  reason: 'verified' | 'outside' | 'flagged' | 'fallback' | 'skipped';
  riskScore: number;
  verificationId: string;
  reasons: string[];
}

interface GeofenceRow {
  id: string;
  latitude: number;
  longitude: number;
  radius_meters: number;
  grace_meters: number;
  enabled: boolean;
  require_for_qr: boolean;
  require_for_kiosk: boolean;
  risk_threshold: number;
}

function staffChannels(restaurantId: string, branchId: string): string[] {
  return [`tenant:${restaurantId}`, `branch:${branchId}`];
}

/**
 * Server-side geofence check. Missing configuration, a disabled fence or
 * missing GPS never blocks a QR guest — the check is recorded as "skipped".
 */
export async function verifyGuestLocation(input: GuestLocationInput): Promise<GuestLocationResult> {
  const db = getDb();
  const { qr } = input;
  const sessionRow = await lookupQrSession(qr);
  const mismatch = !sessionRow || !sessionMatches(sessionRow, qr);
  const configRows = await db.query<GeofenceRow>(
    `SELECT id, latitude, longitude, radius_meters, grace_meters, enabled,
            require_for_qr, require_for_kiosk, risk_threshold
       FROM geofence_configs WHERE restaurant_id = $1 AND branch_id = $2`,
    [qr.restaurantId, qr.branchId],
  );
  const config = configRows.rows[0];
  const hasGps = Number.isFinite(input.latitude ?? NaN) && Number.isFinite(input.longitude ?? NaN);

  const insertVerification = async (data: {
    result: GuestLocationResult['reason'];
    verified: boolean;
    withinRadius: boolean;
    distanceMeters: number | null;
    radiusMeters: number | null;
    riskScore: number;
    reasons: string[];
    fallbackUsed?: boolean;
  }): Promise<string> => {
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO location_verifications
        (restaurant_id, branch_id, table_id, qr_session_id, latitude, longitude, distance_meters,
         radius_meters, within_radius, result, risk_score, reasons, fallback_used)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
      [
        qr.restaurantId, qr.branchId, qr.tableId, sessionRow?.id ?? null,
        hasGps ? input.latitude! : null, hasGps ? input.longitude! : null,
        data.distanceMeters, data.radiusMeters, data.withinRadius, data.result,
        data.riskScore, JSON.stringify(data.reasons), data.fallbackUsed ?? false,
      ],
    );
    return inserted.rows[0]!.id;
  };

  // No enforced fence, no GPS, or GPS not required for QR: keep the guest flowing.
  if (!config || !config.enabled || !config.require_for_qr || !hasGps) {
    const reason = !config ? 'no geofence configured' : !config.enabled ? 'geofence disabled'
      : !config.require_for_qr ? 'GPS not required for QR orders' : 'location not provided';
    const id = await insertVerification({
      result: 'skipped', verified: true, withinRadius: false, distanceMeters: null,
      radiusMeters: config?.radius_meters ?? null, riskScore: 0, reasons: [`skipped:${reason}`],
    });
    return {
      verified: true, withinRadius: false, withinGrace: false, distanceMeters: null,
      radiusMeters: config?.radius_meters ?? null, reason: 'skipped', riskScore: 0,
      message: 'Location check was not required for this session; you can continue ordering.',
      requiresFallback: false, verificationId: id, reasons: [`skipped:${reason}`],
    };
  }

  const subject = sessionRow?.guest_id ?? qr.guestId;
  const tableId = qr.tableId;
  const suspiciousRows = await db.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM suspicious_activities
      WHERE restaurant_id = $1 AND branch_id = $2 AND created_at > now() - interval '15 minutes'
        AND kind LIKE 'geo_%' AND (subject = $3 OR subject = $4 OR subject = $5)`,
    [qr.restaurantId, qr.branchId, subject, tableId, sessionRow?.id ?? qr.sessionId],
  );
  if (Number(suspiciousRows.rows[0]?.count ?? 0) >= 5) {
    throw errors.tooMany('Too many suspicious location attempts. Please ask staff for assistance.');
  }

  const attempts = await db.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM location_verifications lv
       LEFT JOIN qr_sessions qs ON qs.id = lv.qr_session_id
      WHERE lv.restaurant_id = $1 AND lv.branch_id = $2
        AND lv.created_at > now() - interval '15 minutes'
        AND (lv.qr_session_id = $3 OR lv.table_id = $4 OR qs.guest_id = $5)`,
    [qr.restaurantId, qr.branchId, sessionRow?.id ?? qr.sessionId, tableId, subject],
  );
  const recentAttempts = Number(attempts.rows[0]?.count ?? 0);

  const orderRows = await db.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM orders
      WHERE restaurant_id = $1 AND branch_id = $2 AND created_at > now() - interval '15 minutes'
        AND (guest_id = $3 OR table_id = $4)`,
    [qr.restaurantId, qr.branchId, subject, tableId],
  );
  const recentOrders = Number(orderRows.rows[0]?.count ?? 0);

  const distanceMeters = haversineMeters(Number(config.latitude), Number(config.longitude), Number(input.latitude), Number(input.longitude));
  const radiusMeters = Number(config.radius_meters);
  const graceMeters = Number(config.grace_meters ?? 0);
  const withinRadius = distanceMeters <= radiusMeters;
  const withinGrace = distanceMeters <= radiusMeters + graceMeters;

  const reasons: string[] = [];
  let riskScore = 0;
  if (!withinGrace) {
    riskScore += 45;
    reasons.push(`distance ${distanceMeters}m exceeds radius ${radiusMeters}m plus ${graceMeters}m grace`);
  }
  if (recentAttempts >= 3) {
    riskScore += 25;
    reasons.push(`${recentAttempts} verification attempts in the last 15 minutes`);
  }
  if (recentOrders >= 4) {
    riskScore += 20;
    reasons.push(`${recentOrders} orders from this guest/table in the last 15 minutes`);
  }
  if (mismatch) {
    riskScore += 60;
    reasons.push('QR session does not match the restaurant, branch, table or guest on record');
  }
  riskScore = Math.min(100, riskScore);
  const threshold = Number(config.risk_threshold ?? 70);
  const flagged = mismatch || riskScore >= threshold;
  if (flagged && !reasons.includes('risk threshold exceeded')) reasons.push(`risk score ${riskScore} reached threshold ${threshold}`);

  const result: GuestLocationResult['reason'] = flagged ? 'flagged' : !withinGrace ? 'outside' : 'verified';
  const verified = !flagged && withinGrace;
  const verificationId = await insertVerification({
    result, verified, withinRadius: withinGrace,
    distanceMeters, radiusMeters, riskScore, reasons,
  });

  if (flagged) {
    await db.query(
      `INSERT INTO suspicious_activities (restaurant_id, branch_id, kind, subject, details, severity)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        qr.restaurantId, qr.branchId, mismatch ? 'geo_qr_mismatch' : 'geo_fence',
        subject, JSON.stringify({ verificationId, tableId, sessionId: sessionRow?.id ?? null, distanceMeters, radiusMeters, reasons, riskScore }),
        riskScore,
      ],
    );
    await audit({
      restaurantId: qr.restaurantId, branchId: qr.branchId, actorId: sessionRow?.id ?? null, actorType: 'guest',
      action: 'geo.flagged', entity: 'location_verification', entityId: verificationId, after: { riskScore, reasons }, req: input.req,
    });
    realtime.publish(staffChannels(qr.restaurantId, qr.branchId), 'geo.flagged', {
      verificationId, tableId, guestId: subject, riskScore, reasons,
    });
  }

  const message = result === 'verified'
    ? 'Location verified successfully.'
    : result === 'outside'
      ? 'You appear to be outside the restaurant area. Please ask staff to approve this location.'
      : 'This location check needs staff approval. Please ask a staff member for help.';

  return {
    verified, withinRadius, withinGrace, distanceMeters, radiusMeters, message,
    requiresFallback: !verified, reason: result, riskScore, verificationId, reasons,
  };
}

const configSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusMeters: z.union([z.literal(100), z.literal(200), z.literal(300), z.literal(500)]),
  graceMeters: z.number().int().min(0).max(500).default(25),
  enabled: z.boolean().default(false),
  requireForQr: z.boolean().default(true),
  requireForKiosk: z.boolean().default(false),
  riskThreshold: z.number().int().min(0).max(100).default(70),
});

function configView(row: GeofenceRow): Record<string, unknown> {
  return {
    id: row.id,
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    radiusMeters: Number(row.radius_meters),
    graceMeters: Number(row.grace_meters),
    enabled: Boolean(row.enabled),
    requireForQr: Boolean(row.require_for_qr),
    requireForKiosk: Boolean(row.require_for_kiosk),
    riskThreshold: Number(row.risk_threshold),
    updatedAt: new Date().toISOString(),
  };
}

geoRouter.get('/config', authenticate, requirePerm(PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = req.ctx.activeBranchId ?? null;
  const rows = await getDb().query<GeofenceRow>(
    `SELECT id, latitude, longitude, radius_meters, grace_meters, enabled,
            require_for_qr, require_for_kiosk, risk_threshold
       FROM geofence_configs
      WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2)`,
    [restaurantId, branchId],
  );
  ok(res, {
    configs: rows.rows.map(configView),
    config: rows.rows.length === 1 ? configView(rows.rows[0]!) : null,
  });
}));

geoRouter.put('/config', authenticate, requirePerm(PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = requireBranch(req);
  const body = configSchema.parse(req.body);
  const existing = await getDb().query<{ id: string }>(
    'SELECT id FROM geofence_configs WHERE restaurant_id = $1 AND branch_id = $2',
    [restaurantId, branchId],
  );
  const upserted = await getDb().query<GeofenceRow>(
    `INSERT INTO geofence_configs
      (restaurant_id, branch_id, latitude, longitude, radius_meters, grace_meters, enabled,
       require_for_qr, require_for_kiosk, risk_threshold, created_by, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now())
     ON CONFLICT (branch_id) DO UPDATE SET
       latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
       radius_meters = EXCLUDED.radius_meters, grace_meters = EXCLUDED.grace_meters,
       enabled = EXCLUDED.enabled, require_for_qr = EXCLUDED.require_for_qr,
       require_for_kiosk = EXCLUDED.require_for_kiosk, risk_threshold = EXCLUDED.risk_threshold,
       updated_at = now()
     RETURNING id, latitude, longitude, radius_meters, grace_meters, enabled,
       require_for_qr, require_for_kiosk, risk_threshold`,
    [
      restaurantId, branchId, body.latitude, body.longitude, body.radiusMeters, body.graceMeters,
      body.enabled, body.requireForQr, body.requireForKiosk, body.riskThreshold, req.ctx.user?.id ?? null,
    ],
  );
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, action: 'geo.config.updated',
    entity: 'geofence_config', entityId: upserted.rows[0]!.id,
    before: existing.rows[0] ?? null, after: body, req,
  });
  ok(res, configView(upserted.rows[0]!));
}));

geoRouter.post('/verify', asyncHandler(async (req, res) => {
  const token = req.get('x-qr-token') ?? (req.query.qrToken as string | undefined) ?? '';
  if (!token) throw errors.unauthorized('QR session required');
  const qr = verifyQrToken(token);
  const body = z.object({
    latitude: z.number().min(-90).max(90).optional().nullable(),
    longitude: z.number().min(-180).max(180).optional().nullable(),
  }).parse(req.body ?? {});
  const result = await verifyGuestLocation({
    qr, latitude: body.latitude, longitude: body.longitude, req,
  });
  ok(res, {
    verified: result.verified,
    withinRadius: result.withinRadius,
    distanceMeters: result.distanceMeters,
    radiusMeters: result.radiusMeters,
    message: result.message,
    requiresFallback: result.requiresFallback,
    reason: result.reason,
    riskScore: result.riskScore,
    verificationId: result.verificationId,
    ...(process.env.NODE_ENV !== 'production' ? { reasons: result.reasons } : {}),
  });
}));

geoRouter.use(authenticate);

const fallbackSchema = z.object({
  verificationId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  guestId: z.string().min(1).optional(),
  tableId: z.string().uuid().optional(),
  note: z.string().max(500).optional(),
}).refine((value) => Boolean(value.verificationId || value.guestId || value.tableId || value.sessionId), {
  message: 'Provide a verification, session, guest or table to approve',
});

geoRouter.post('/fallback', requirePerm(PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = req.ctx.activeBranchId ?? null;
  const body = fallbackSchema.parse(req.body);
  const db = getDb();

  let guestId = body.guestId ?? null;
  let tableId = body.tableId ?? null;
  let sessionId = body.sessionId ?? null;
  if (body.verificationId) {
    const original = await db.query<{ qr_session_id: string | null; table_id: string | null; branch_id: string; restaurant_id: string }>(
      `SELECT qr_session_id, table_id, branch_id, restaurant_id FROM location_verifications WHERE id = $1`,
      [body.verificationId],
    );
    const row = original.rows[0];
    if (!row || row.restaurant_id !== restaurantId || (branchId && row.branch_id !== branchId)) {
      throw errors.notFound('Verification not found');
    }
    sessionId = row.qr_session_id ?? sessionId;
    tableId = row.table_id ?? tableId;
    if (sessionId && !guestId) {
      const session = await db.query<{ guest_id: string }>('SELECT guest_id FROM qr_sessions WHERE id = $1', [sessionId]);
      guestId = session.rows[0]?.guest_id ?? null;
    }
  }
  if (tableId) {
    const table = await db.query<{ branch_id: string; restaurant_id: string }>(
      'SELECT branch_id, restaurant_id FROM tables WHERE id = $1', [tableId],
    );
    if (!table.rows[0] || table.rows[0].restaurant_id !== restaurantId || (branchId && table.rows[0].branch_id !== branchId)) {
      throw errors.forbidden('Table is not part of this branch');
    }
  }

  const reasons = ['manager_approved', ...(body.note ? [`note:${body.note}`] : [])];
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO location_verifications
      (restaurant_id, branch_id, table_id, qr_session_id, distance_meters, radius_meters, within_radius,
       result, risk_score, reasons, fallback_used)
     VALUES ($1,$2,$3,$4,NULL,NULL,true,'fallback',0,$5,true) RETURNING id`,
    [restaurantId, branchId, tableId, sessionId, JSON.stringify(reasons)],
  );
  await db.query(
    `UPDATE suspicious_activities SET resolved = true
      WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND resolved = false
        AND (($3::text IS NOT NULL AND subject = $3)
          OR ($4::uuid IS NOT NULL AND details->>'tableId' = $4::text)
          OR ($5::uuid IS NOT NULL AND details->>'verificationId' = $5::text))`,
    [restaurantId, branchId, guestId, tableId, body.verificationId ?? null],
  );
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, action: 'geo.fallback.approved',
    entity: 'location_verification', entityId: inserted.rows[0]!.id, after: { ...body }, req,
  });
  if (guestId) {
    await notify({
      restaurantId, branchId, guestId, template: 'geo_fallback_approved',
      title: 'Location check approved', body: 'A staff member approved your location. You can continue ordering.',
      data: { verificationId: inserted.rows[0]!.id }, channels: ['in_app'],
    });
  }
  realtime.publish([...staffChannels(restaurantId, branchId ?? ''), ...(sessionId ? [`qr:${sessionId}`] : [])], 'geo.fallback', {
    verificationId: inserted.rows[0]!.id, tableId, guestId, approvedBy: req.ctx.user?.id ?? null,
  });
  ok(res, { verified: true, fallbackUsed: true, verificationId: inserted.rows[0]!.id });
}));

geoRouter.get('/report', requirePerm(PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = req.ctx.activeBranchId ?? null;
  const db = getDb();
  const rows = await db.query<Record<string, unknown>>(
    `SELECT b.id AS branch_id, b.name AS branch_name,
            COUNT(lv.id)::int AS total,
            COUNT(*) FILTER (WHERE lv.result = 'verified')::int AS verified,
            COUNT(*) FILTER (WHERE lv.result = 'outside')::int AS outside,
            COUNT(*) FILTER (WHERE lv.result = 'flagged')::int AS flagged,
            COUNT(*) FILTER (WHERE lv.result = 'fallback')::int AS fallback,
            COUNT(*) FILTER (WHERE lv.result = 'skipped')::int AS skipped,
            ROUND(AVG(lv.risk_score))::int AS avg_risk
       FROM branches b
       LEFT JOIN location_verifications lv ON lv.branch_id = b.id AND lv.restaurant_id = b.restaurant_id
      WHERE b.restaurant_id = $1 AND ($2::uuid IS NULL OR b.id = $2)
      GROUP BY b.id, b.name ORDER BY b.name`,
    [restaurantId, branchId],
  );
  const flagged = await db.query<Record<string, unknown>>(
    `SELECT branch_id, COUNT(*)::int AS suspicious FROM suspicious_activities
      WHERE restaurant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND resolved = false
      GROUP BY branch_id`,
    [restaurantId, branchId],
  );
  const suspiciousByBranch = new Map(flagged.rows.map((r) => [String(r.branch_id), Number(r.suspicious)]));
  const branches = rows.rows.map((row) => ({
    branchId: String(row.branch_id),
    branchName: String(row.branch_name),
    total: Number(row.total),
    verified: Number(row.verified),
    outside: Number(row.outside),
    flagged: Number(row.flagged),
    fallback: Number(row.fallback),
    skipped: Number(row.skipped),
    avgRisk: Number(row.avg_risk ?? 0),
    suspicious: suspiciousByBranch.get(String(row.branch_id)) ?? 0,
  }));
  ok(res, {
    branches,
    totals: branches.reduce((acc, branch) => ({
      total: acc.total + branch.total,
      verified: acc.verified + branch.verified,
      outside: acc.outside + branch.outside,
      flagged: acc.flagged + branch.flagged,
      fallback: acc.fallback + branch.fallback,
      skipped: acc.skipped + branch.skipped,
      suspicious: acc.suspicious + branch.suspicious,
    }), { total: 0, verified: 0, outside: 0, flagged: 0, fallback: 0, skipped: 0, suspicious: 0 }),
  });
}));

geoRouter.get('/flagged', requirePerm(PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = req.ctx.activeBranchId ?? null;
  const page = pagination(req);
  const kind = typeof req.query.kind === 'string' ? req.query.kind : null;
  const rows = await getDb().query<Record<string, unknown>>(
    `SELECT sa.*
       FROM suspicious_activities sa
      WHERE sa.restaurant_id = $1 AND ($2::uuid IS NULL OR sa.branch_id = $2)
        AND ($3::text IS NULL OR sa.kind = $3)
      ORDER BY sa.created_at DESC LIMIT $4 OFFSET $5`,
    [restaurantId, branchId, kind, page.limit, page.offset],
  );
  ok(res, {
    items: rows.rows.map((row) => ({
      id: String(row.id),
      branchId: String(row.branch_id),
      kind: String(row.kind),
      subject: row.subject ? String(row.subject) : null,
      details: row.details ?? {},
      severity: Number(row.severity),
      resolved: Boolean(row.resolved),
      createdAt: new Date(String(row.created_at)).toISOString(),
    })),
    page: page.page,
    limit: page.limit,
  });
}));

geoRouter.patch('/flagged/:id/resolve', requirePerm(PERMISSIONS.GEO_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = req.ctx.activeBranchId ?? null;
  const id = parseId(String(req.params.id ?? ''), 'flag id');
  const existing = await getDb().query<{ id: string; resolved: boolean }>(
    `SELECT id, resolved FROM suspicious_activities
      WHERE id = $1 AND restaurant_id = $2 AND ($3::uuid IS NULL OR branch_id = $3)`,
    [id, restaurantId, branchId],
  );
  if (!existing.rows[0]) throw errors.notFound('Flagged activity not found');
  await getDb().query('UPDATE suspicious_activities SET resolved = true WHERE id = $1', [id]);
  await audit({
    restaurantId, branchId, actorId: req.ctx.user?.id ?? null, action: 'geo.flag.resolved',
    entity: 'suspicious_activity', entityId: id, before: { resolved: existing.rows[0].resolved }, after: { resolved: true }, req,
  });
  ok(res, { id, resolved: true });
}));
