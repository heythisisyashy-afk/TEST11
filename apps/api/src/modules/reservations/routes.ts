import { Router, type Request } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { assertBranchAllowed, requireBranch, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';

export const reservationsRouter = Router();

const serviceWindow = { openHour: 12, closeHour: 22, closeMinute: 30, slotMinutes: 30 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ------------------------------ public endpoints --------------------------- */
async function resolvePublicBranch(input: { branchId?: string | null; restaurantSlug?: string | null }): Promise<{ restaurantId: string; branchId: string; branchName: string; restaurantName: string }> {
  const db = getDb();
  let branchId = input.branchId ?? null;
  if (!branchId && input.restaurantSlug) {
    const slug = input.restaurantSlug.trim().toLowerCase();
    const found = await db.query<{ id: string; status: string }>(`SELECT id, status FROM restaurants WHERE slug = $1`, [slug]);
    if (!found.rows[0] || found.rows[0].status !== 'approved') throw errors.notFound('Restaurant not found');
    const branch = await db.query<{ id: string }>(
      `SELECT id FROM branches WHERE restaurant_id = $1 AND is_active = true ORDER BY created_at LIMIT 1`, [found.rows[0].id]);
    if (!branch.rows[0]) throw errors.notFound('No active branch found');
    branchId = branch.rows[0].id;
  }
  if (!branchId) throw errors.badRequest('branchId or restaurantSlug is required');
  if (!UUID_RE.test(branchId)) throw errors.badRequest('Invalid branchId');
  const rows = await db.query<{ id: string; name: string; restaurant_id: string; restaurant_name: string; restaurant_status: string }>(
    `SELECT b.id, b.name, b.restaurant_id, r.name AS restaurant_name, r.status AS restaurant_status
       FROM branches b JOIN restaurants r ON r.id = b.restaurant_id
      WHERE b.id = $1 AND b.is_active = true`, [branchId]);
  const row = rows.rows[0];
  if (!row || row.restaurant_status !== 'approved') throw errors.notFound('Branch not found');
  return { restaurantId: row.restaurant_id, branchId: row.id, branchName: row.name, restaurantName: row.restaurant_name };
}

async function branchCapacity(branchId: string): Promise<number> {
  const rows = await getDb().query<{ seats: string; tables: string }>(
    `SELECT COALESCE(SUM(seats), 0)::text AS seats, COUNT(*)::text AS tables FROM tables WHERE branch_id = $1 AND is_active = true`, [branchId]);
  return Number(rows.rows[0]?.seats ?? 0);
}

async function bookedGuests(branchId: string, start: Date, end: Date, excludeId?: string | null): Promise<number> {
  const rows = await getDb().query<{ guests: string }>(
    `SELECT COALESCE(SUM(guests), 0)::text AS guests FROM reservations
      WHERE branch_id = $1 AND status IN ('confirmed', 'seated')
        AND reserved_at < $3 AND reserved_at + (duration_minutes * interval '1 minute') > $2
        AND ($4::uuid IS NULL OR id <> $4)`,
    [branchId, start.toISOString(), end.toISOString(), excludeId ?? null]);
  return Number(rows.rows[0]?.guests ?? 0);
}

function slotDate(date: string, minutesFromMidnight: number): Date {
  const base = new Date(`${date}T00:00:00`);
  base.setMinutes(base.getMinutes() + minutesFromMidnight);
  return base;
}

reservationsRouter.get('/availability', asyncHandler(async (req, res) => {
  const date = typeof req.query.date === 'string' ? req.query.date : '';
  const time = typeof req.query.time === 'string' ? req.query.time : '';
  const guests = Math.max(1, Number(req.query.guests ?? 2) || 2);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw errors.badRequest('date is required in YYYY-MM-DD format');
  const branch = await resolvePublicBranch({
    branchId: typeof req.query.branchId === 'string' ? req.query.branchId : null,
    restaurantSlug: typeof req.query.restaurantSlug === 'string' ? req.query.restaurantSlug : null,
  });
  const capacity = await branchCapacity(branch.branchId);
  const now = new Date();
  const slots: { time: string; available: boolean; remainingSeats: number; reason?: string }[] = [];
  for (let m = serviceWindow.openHour * 60; m <= serviceWindow.closeHour * 60 + serviceWindow.closeMinute; m += serviceWindow.slotMinutes) {
    const start = slotDate(date, m);
    if (Number.isNaN(start.getTime())) continue;
    const end = new Date(start.getTime() + 90 * 60_000);
    const booked = await bookedGuests(branch.branchId, start, end);
    const remaining = Math.max(0, capacity - booked);
    const label = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const inPast = start.getTime() < now.getTime() - 5 * 60_000;
    slots.push({
      time: label,
      available: !inPast && remaining >= guests,
      remainingSeats: remaining,
      ...(inPast ? { reason: 'past' } : remaining < guests ? { reason: 'full' } : {}),
    });
  }
  const requested = time ? slots.find((s) => s.time === time.slice(0, 5)) ?? null : null;
  ok(res, {
    branchId: branch.branchId, branchName: branch.branchName, restaurantName: branch.restaurantName,
    date, guests, durationMinutes: 90, capacity,
    availableSlots: slots.filter((s) => s.available).map((s) => s.time),
    slots,
    requested: requested ?? (time ? { time, available: false, remainingSeats: 0, reason: 'invalid' } : null),
  });
}));

const publicReservationSchema = z.object({
  branchId: z.string().uuid().optional(),
  restaurantSlug: z.string().trim().max(120).optional(),
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(8).max(20),
  email: z.string().trim().email().max(160).nullable().optional(),
  guests: z.number().int().min(1).max(50),
  reservedAt: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/)),
  durationMinutes: z.number().int().min(30).max(300).optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
}).refine((v) => v.branchId || v.restaurantSlug, { message: 'branchId or restaurantSlug is required' });

async function findOrCreateCustomer(restaurantId: string, name: string, phone: string, email?: string | null): Promise<string> {
  const db = getDb();
  const existing = await db.query<{ id: string; name: string | null; email: string | null }>(
    `SELECT id, name, email FROM customers WHERE restaurant_id = $1 AND phone = $2`, [restaurantId, phone]);
  if (existing.rows[0]) {
    const row = existing.rows[0];
    if ((!row.name && name) || (!row.email && email)) {
      await db.query(`UPDATE customers SET name = COALESCE(name, $1), email = COALESCE(email, $2), updated_at = now() WHERE id = $3`,
        [name, email ?? null, row.id]);
    }
    return row.id;
  }
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO customers (restaurant_id, phone, name, email, consent) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [restaurantId, phone, name, email ?? null, JSON.stringify({ marketing: true, whatsapp: true })]);
  return inserted.rows[0]!.id;
}

interface ReservationRow {
  id: string; restaurant_id: string; branch_id: string; customer_id: string | null; name: string; phone: string;
  guests: number; reserved_at: Date | string; duration_minutes: number; status: string; table_id: string | null;
  notes: string | null; source: string; created_at: Date | string;
  table_code?: string | null; table_label?: string | null; branch_name?: string | null; branch_code?: string | null; customer_name?: string | null;
}

function mapReservation(r: ReservationRow) {
  return {
    id: r.id, branchId: r.branch_id, branchName: r.branch_name ?? null, branchCode: r.branch_code ?? null,
    customerId: r.customer_id, customerName: r.customer_name ?? null, name: r.name, phone: r.phone, guests: Number(r.guests),
    reservedAt: r.reserved_at, durationMinutes: Number(r.duration_minutes), status: r.status,
    tableId: r.table_id, tableCode: r.table_code ?? null, tableLabel: r.table_label ?? null,
    notes: r.notes, source: r.source, createdAt: r.created_at,
  };
}

const RESERVATION_SELECT = `
  SELECT r.*, t.code AS table_code, t.label AS table_label, b.name AS branch_name, b.code AS branch_code, c.name AS customer_name
    FROM reservations r
    LEFT JOIN tables t ON t.id = r.table_id
    JOIN branches b ON b.id = r.branch_id
    LEFT JOIN customers c ON c.id = r.customer_id`;

reservationsRouter.post('/public', asyncHandler(async (req, res) => {
  const input = publicReservationSchema.parse(req.body);
  const branch = await resolvePublicBranch({ branchId: input.branchId ?? null, restaurantSlug: input.restaurantSlug ?? null });
  const reservedAt = new Date(input.reservedAt);
  if (Number.isNaN(reservedAt.getTime())) throw errors.badRequest('Invalid reservation time');
  if (reservedAt.getTime() < Date.now() - 5 * 60_000) throw errors.badRequest('Reservation time must be in the future');
  const duration = input.durationMinutes ?? 90;
  const capacity = await branchCapacity(branch.branchId);
  const booked = await bookedGuests(branch.branchId, reservedAt, new Date(reservedAt.getTime() + duration * 60_000));
  if (capacity > 0 && booked + input.guests > capacity) {
    throw errors.unprocessable('Sorry, that time slot is fully booked. Please choose another time.');
  }
  const customerId = await findOrCreateCustomer(branch.restaurantId, input.name, input.phone, input.email ?? null);
  const inserted = await getDb().query<{ id: string }>(
    `INSERT INTO reservations (restaurant_id, branch_id, customer_id, name, phone, guests, reserved_at, duration_minutes, status, notes, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'confirmed',$9,'online') RETURNING id`,
    [branch.restaurantId, branch.branchId, customerId, input.name, input.phone, input.guests, reservedAt.toISOString(), duration, input.notes ?? null]);
  const reservationId = inserted.rows[0]!.id;
  await notify({
    restaurantId: branch.restaurantId, branchId: branch.branchId, customerId, phone: input.phone,
    template: 'reservation.created', title: `New reservation — ${input.name} (${input.guests} guests)`,
    body: `${input.name} booked a table for ${input.guests} on ${reservedAt.toLocaleString('en-IN')}. Phone: ${input.phone}.${input.notes ? ` Note: ${input.notes}` : ''}`,
    data: { reservationId, guests: input.guests, reservedAt: reservedAt.toISOString() }, channels: ['in_app', 'browser'],
  });
  realtime.publish([`tenant:${branch.restaurantId}`, `branch:${branch.branchId}`], 'reservation.created', { reservationId, guests: input.guests, reservedAt: reservedAt.toISOString() });
  const row = (await getDb().query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1`, [reservationId])).rows[0]!;
  await audit({ restaurantId: branch.restaurantId, branchId: branch.branchId, actorType: 'customer', action: 'reservation.created', entity: 'reservation', entityId: reservationId, after: { guests: input.guests, reservedAt: reservedAt.toISOString(), source: 'online' }, req });
  ok(res, {
    ...mapReservation(row), restaurantName: branch.restaurantName, branchName: branch.branchName,
    message: 'Your table is booked! We look forward to hosting you.',
  }, 201);
}));

/* ------------------------------ management (auth) -------------------------- */
reservationsRouter.use(authenticate);

const canRead = requirePerm(PERMISSIONS.WAITER_ACCESS, PERMISSIONS.TABLE_MANAGE, PERMISSIONS.ORDER_VIEW, PERMISSIONS.REPORT_VIEW, PERMISSIONS.RESTAURANT_MANAGE);
const canManage = requirePerm(PERMISSIONS.WAITER_ACCESS, PERMISSIONS.TABLE_MANAGE, PERMISSIONS.RESTAURANT_MANAGE);

function resolveListBranch(req: Request): string | null {
  const requested = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : null;
  if (requested) {
    const id = parseId(requested, 'branchId');
    assertBranchAllowed(req, id);
    return id;
  }
  return req.ctx.activeBranchId ?? null;
}

/* -------------------------------- reservations ----------------------------- */
reservationsRouter.get('/reservations', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveListBranch(req);
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
  const date = typeof req.query.date === 'string' && req.query.date ? req.query.date : null;
  const from = typeof req.query.from === 'string' && req.query.from ? new Date(req.query.from) : null;
  const to = typeof req.query.to === 'string' && req.query.to ? new Date(req.query.to) : null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw errors.badRequest('date must be YYYY-MM-DD');
  const dayStart = date ? new Date(`${date}T00:00:00`) : null;
  const dayEnd = dayStart ? new Date(dayStart.getTime() + 86_400_000) : null;
  let rangeEnd = dayEnd?.toISOString() ?? null;
  if (!rangeEnd && to) {
    const end = new Date(to);
    if (Number.isNaN(end.getTime())) throw errors.badRequest('Invalid to date');
    if (typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)) end.setDate(end.getDate() + 1);
    rangeEnd = end.toISOString();
  }
  if (from && Number.isNaN(from.getTime())) throw errors.badRequest('Invalid from date');
  const rows = await getDb().query<ReservationRow>(
    `${RESERVATION_SELECT}
      WHERE r.restaurant_id = $1 AND ($2::uuid IS NULL OR r.branch_id = $2) AND ($3::text IS NULL OR r.status = $3)
        AND ($4::timestamptz IS NULL OR r.reserved_at >= $4) AND ($5::timestamptz IS NULL OR r.reserved_at < $5)
      ORDER BY r.reserved_at ASC LIMIT 500`,
    [restaurantId, branchId, status, dayStart?.toISOString() ?? from?.toISOString() ?? null, rangeEnd],
  );
  ok(res, rows.rows.map(mapReservation));
}));

reservationsRouter.post('/reservations', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    branchId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(8).max(20),
    email: z.string().trim().email().max(160).nullable().optional(),
    guests: z.number().int().min(1).max(100),
    reservedAt: z.string().min(10),
    durationMinutes: z.number().int().min(30).max(480).optional(),
    tableId: z.string().uuid().nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    source: z.enum(['online', 'phone', 'walk_in', 'staff']).optional(),
  }).parse(req.body);
  const branchId = input.branchId ?? requireBranch(req);
  assertBranchAllowed(req, branchId);
  const db = getDb();
  const branch = await db.query(`SELECT id FROM branches WHERE id = $1 AND restaurant_id = $2 AND is_active = true`, [branchId, restaurantId]);
  if (!branch.rows.length) throw errors.badRequest('Branch not found for this restaurant');
  const reservedAt = new Date(input.reservedAt);
  if (Number.isNaN(reservedAt.getTime())) throw errors.badRequest('Invalid reservation time');
  if (input.tableId) {
    const table = await db.query(`SELECT id FROM tables WHERE id = $1 AND branch_id = $2 AND is_active = true`, [input.tableId, branchId]);
    if (!table.rows.length) throw errors.badRequest('Table not found for this branch');
  }
  const customerId = await findOrCreateCustomer(restaurantId, input.name, input.phone, input.email ?? null);
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO reservations (restaurant_id, branch_id, customer_id, name, phone, guests, reserved_at, duration_minutes, status, table_id, notes, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'confirmed',$9,$10,$11) RETURNING id`,
    [restaurantId, branchId, customerId, input.name, input.phone, input.guests, reservedAt.toISOString(),
      input.durationMinutes ?? 90, input.tableId ?? null, input.notes ?? null, input.source ?? 'staff']);
  const row = (await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1`, [inserted.rows[0]!.id])).rows[0]!;
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'reservation.created', entity: 'reservation', entityId: row.id, after: { guests: input.guests, reservedAt: reservedAt.toISOString() }, req });
  ok(res, mapReservation(row), 201);
}));

reservationsRouter.patch('/reservations/:id', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'reservation id');
  const input = z.object({
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().min(8).max(20).optional(),
    guests: z.number().int().min(1).max(100).optional(),
    reservedAt: z.string().min(10).optional(),
    durationMinutes: z.number().int().min(30).max(480).optional(),
    tableId: z.string().uuid().nullable().optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    status: z.enum(['confirmed', 'seated', 'completed', 'cancelled', 'no_show']).optional(),
  }).parse(req.body);
  const db = getDb();
  const existing = await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1 AND r.restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('Reservation not found');
  if (input.reservedAt !== undefined && Number.isNaN(new Date(input.reservedAt).getTime())) throw errors.badRequest('Invalid reservation time');
  if (input.tableId) {
    const table = await db.query(`SELECT id FROM tables WHERE id = $1 AND branch_id = $2 AND is_active = true`, [input.tableId, before.branch_id]);
    if (!table.rows.length) throw errors.badRequest('Table not found for this branch');
  }
  await db.query(
    `UPDATE reservations SET name = $1, phone = $2, guests = $3, reserved_at = $4, duration_minutes = $5,
            table_id = $6, notes = $7, status = $8 WHERE id = $9 AND restaurant_id = $10`,
    [
      input.name ?? before.name, input.phone ?? before.phone, input.guests ?? before.guests,
      input.reservedAt ? new Date(input.reservedAt).toISOString() : before.reserved_at,
      input.durationMinutes ?? before.duration_minutes,
      input.tableId === undefined ? before.table_id : input.tableId,
      input.notes === undefined ? before.notes : input.notes, input.status ?? before.status, id, restaurantId,
    ]);
  if (input.status === 'cancelled' && before.status !== 'cancelled') {
    await notify({
      restaurantId, branchId: before.branch_id, customerId: before.customer_id, phone: before.phone,
      template: 'reservation.cancelled', title: 'Reservation cancelled',
      body: `Hi ${before.name}, your reservation for ${before.guests} guests has been cancelled. Call us to rebook anytime.`,
      data: { reservationId: id }, channels: ['in_app'],
    });
  }
  const row = (await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1`, [id])).rows[0]!;
  await audit({ restaurantId, branchId: before.branch_id, actorId: req.ctx.user?.id, action: 'reservation.updated', entity: 'reservation', entityId: id, before: mapReservation(before), after: input, req });
  realtime.publish([`branch:${before.branch_id}`, `tenant:${restaurantId}`], 'reservation.updated', { reservationId: id, status: row.status });
  ok(res, mapReservation(row));
}));

reservationsRouter.post('/reservations/:id/seat', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'reservation id');
  const input = z.object({ tableId: z.string().uuid().nullable().optional() }).parse(req.body ?? {});
  const db = getDb();
  const existing = await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1 AND r.restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('Reservation not found');
  if (!['confirmed', 'seated'].includes(before.status)) throw errors.unprocessable(`Cannot seat a ${before.status} reservation`);
  let tableId = input.tableId ?? before.table_id;
  if (tableId) {
    const table = await db.query<{ id: string; status: string }>(`SELECT id, status FROM tables WHERE id = $1 AND branch_id = $2 AND is_active = true`, [tableId, before.branch_id]);
    if (!table.rows.length) throw errors.badRequest('Table not found for this branch');
    if (table.rows[0]!.status === 'occupied' && tableId !== before.table_id) throw errors.conflict('Selected table is already occupied');
  } else {
    const table = await db.query<{ id: string }>(
      `SELECT id FROM tables WHERE branch_id = $1 AND is_active = true AND status = 'available' AND seats >= $2
        ORDER BY seats ASC, code ASC LIMIT 1`, [before.branch_id, Number(before.guests)]);
    tableId = table.rows[0]?.id ?? null;
  }
  await db.transaction(async (tx) => {
    await tx.query(`UPDATE reservations SET status = 'seated', table_id = $1 WHERE id = $2`, [tableId ?? null, id]);
    if (tableId) await tx.query(`UPDATE tables SET status = 'occupied' WHERE id = $1`, [tableId]);
  });
  await notify({
    restaurantId, branchId: before.branch_id, customerId: before.customer_id, phone: before.phone,
    template: 'reservation.seated', title: 'Your table is ready',
    body: `Hi ${before.name}, your table is ready. Welcome to the restaurant!`,
    data: { reservationId: id, tableId }, channels: ['in_app'],
  });
  const row = (await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1`, [id])).rows[0]!;
  await audit({ restaurantId, branchId: before.branch_id, actorId: req.ctx.user?.id, action: 'reservation.seated', entity: 'reservation', entityId: id, after: { tableId }, req });
  realtime.publish([`branch:${before.branch_id}`, `tenant:${restaurantId}`], 'table.updated', { reservationId: id, tableId, status: 'seated' });
  ok(res, mapReservation(row));
}));

reservationsRouter.post('/reservations/:id/cancel', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'reservation id');
  const input = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
  const db = getDb();
  const existing = await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1 AND r.restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('Reservation not found');
  if (['completed', 'cancelled', 'no_show'].includes(before.status)) throw errors.unprocessable(`Reservation is already ${before.status}`);
  await db.query(`UPDATE reservations SET status = 'cancelled', notes = CASE WHEN $1::text IS NULL THEN notes ELSE COALESCE(notes || E'\\n', '') || $1 END WHERE id = $2`,
    [input.reason ? `Cancelled: ${input.reason}` : null, id]);
  await notify({
    restaurantId, branchId: before.branch_id, customerId: before.customer_id, phone: before.phone,
    template: 'reservation.cancelled', title: 'Reservation cancelled',
    body: `Hi ${before.name}, your reservation for ${before.guests} guests has been cancelled.${input.reason ? ` Reason: ${input.reason}` : ''}`,
    data: { reservationId: id }, channels: ['in_app'],
  });
  const row = (await db.query<ReservationRow>(`${RESERVATION_SELECT} WHERE r.id = $1`, [id])).rows[0]!;
  await audit({ restaurantId, branchId: before.branch_id, actorId: req.ctx.user?.id, action: 'reservation.cancelled', entity: 'reservation', entityId: id, after: { reason: input.reason ?? null }, req });
  realtime.publish([`branch:${before.branch_id}`, `tenant:${restaurantId}`], 'reservation.updated', { reservationId: id, status: 'cancelled' });
  ok(res, mapReservation(row));
}));

/* ---------------------------------- waitlist ------------------------------- */
interface WaitlistRow {
  id: string; restaurant_id: string; branch_id: string; name: string; phone: string; guests: number; status: string;
  estimated_minutes: number | null; notified_at: Date | string | null; seated_at: Date | string | null; created_at: Date | string;
  branch_name?: string | null;
}

function mapWaitlist(w: WaitlistRow) {
  return {
    id: w.id, branchId: w.branch_id, branchName: w.branch_name ?? null, name: w.name, phone: w.phone, guests: Number(w.guests),
    status: w.status, estimatedMinutes: w.estimated_minutes, estimatedWaitMinutes: w.estimated_minutes,
    notifiedAt: w.notified_at, seatedAt: w.seated_at, createdAt: w.created_at,
    waitingMinutes: Math.max(0, Math.round((Date.now() - new Date(w.created_at).getTime()) / 60_000)),
  };
}

const WAITLIST_SELECT = `SELECT w.*, b.name AS branch_name FROM waitlists w JOIN branches b ON b.id = w.branch_id`;

reservationsRouter.get('/waitlist', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveListBranch(req);
  const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : null;
  const rows = await getDb().query<WaitlistRow>(
    `${WAITLIST_SELECT}
      WHERE w.restaurant_id = $1 AND ($2::uuid IS NULL OR w.branch_id = $2)
        AND ($3::text IS NULL OR w.status = $3)
        AND ($3::text IS NOT NULL OR w.status IN ('waiting', 'notified'))
      ORDER BY w.created_at ASC LIMIT 300`,
    [restaurantId, branchId, status]);
  ok(res, rows.rows.map(mapWaitlist));
}));

reservationsRouter.post('/waitlist', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    branchId: z.string().uuid().nullable().optional(),
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(8).max(20),
    guests: z.number().int().min(1).max(100),
    estimatedMinutes: z.number().int().min(0).max(600).nullable().optional(),
  }).parse(req.body);
  const branchId = input.branchId ?? requireBranch(req);
  assertBranchAllowed(req, branchId);
  const db = getDb();
  const branch = await db.query(`SELECT id FROM branches WHERE id = $1 AND restaurant_id = $2`, [branchId, restaurantId]);
  if (!branch.rows.length) throw errors.badRequest('Branch not found for this restaurant');
  let estimated = input.estimatedMinutes;
  if (estimated === undefined || estimated === null) {
    const ahead = await db.query<{ guests: string }>(
      `SELECT COALESCE(SUM(guests), 0)::text AS guests FROM waitlists WHERE branch_id = $1 AND status = 'waiting'`, [branchId]);
    estimated = 10 + Math.ceil(Number(ahead.rows[0]?.guests ?? 0) / 4) * 5;
  }
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO waitlists (restaurant_id, branch_id, name, phone, guests, status, estimated_minutes)
     VALUES ($1,$2,$3,$4,$5,'waiting',$6) RETURNING id`,
    [restaurantId, branchId, input.name, input.phone, input.guests, estimated]);
  const row = (await db.query<WaitlistRow>(`${WAITLIST_SELECT} WHERE w.id = $1`, [inserted.rows[0]!.id])).rows[0]!;
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'waitlist.added', entity: 'waitlist', entityId: row.id, after: { guests: input.guests, estimatedMinutes: estimated }, req });
  realtime.publish([`branch:${branchId}`, `tenant:${restaurantId}`], 'waitlist.updated', { waitlistId: row.id, status: 'waiting' });
  ok(res, mapWaitlist(row), 201);
}));

reservationsRouter.patch('/waitlist/:id', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'waitlist id');
  const input = z.object({
    status: z.enum(['waiting', 'notified', 'seated', 'cancelled']).optional(),
    guests: z.number().int().min(1).max(100).optional(),
    estimatedMinutes: z.number().int().min(0).max(600).nullable().optional(),
  }).parse(req.body);
  const db = getDb();
  const existing = await db.query<WaitlistRow>(`${WAITLIST_SELECT} WHERE w.id = $1 AND w.restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('Waitlist entry not found');
  const status = input.status ?? before.status;
  await db.query(
    `UPDATE waitlists SET status = $1, guests = $2, estimated_minutes = $3,
            notified_at = CASE WHEN $1 = 'notified' AND notified_at IS NULL THEN now() ELSE notified_at END,
            seated_at = CASE WHEN $1 = 'seated' THEN COALESCE(seated_at, now()) ELSE seated_at END
      WHERE id = $4`,
    [status, input.guests ?? before.guests, input.estimatedMinutes === undefined ? before.estimated_minutes : input.estimatedMinutes, id]);
  const row = (await db.query<WaitlistRow>(`${WAITLIST_SELECT} WHERE w.id = $1`, [id])).rows[0]!;
  await audit({ restaurantId, branchId: before.branch_id, actorId: req.ctx.user?.id, action: 'waitlist.updated', entity: 'waitlist', entityId: id, before: { status: before.status }, after: { status }, req });
  realtime.publish([`branch:${before.branch_id}`, `tenant:${restaurantId}`], 'waitlist.updated', { waitlistId: id, status });
  ok(res, mapWaitlist(row));
}));

reservationsRouter.post('/waitlist/:id/notify', canManage, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'waitlist id');
  const db = getDb();
  const existing = await db.query<WaitlistRow>(`${WAITLIST_SELECT} WHERE w.id = $1 AND w.restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0];
  if (!before) throw errors.notFound('Waitlist entry not found');
  if (['seated', 'cancelled'].includes(before.status)) throw errors.unprocessable(`Cannot notify a ${before.status} waitlist entry`);
  const customer = await db.query<{ id: string }>(`SELECT id FROM customers WHERE restaurant_id = $1 AND phone = $2`, [restaurantId, before.phone]);
  const message = `Hi ${before.name}, your table for ${before.guests} is ready at ${before.branch_name ?? 'the restaurant'}. Please see the host within 10 minutes.`;
  const ids = await notify({
    restaurantId, branchId: before.branch_id, customerId: customer.rows[0]?.id ?? null, phone: before.phone,
    template: 'waitlist.ready', title: 'Your table is ready', body: message,
    data: { waitlistId: id, guests: before.guests }, channels: ['whatsapp', 'in_app'],
  });
  await db.query(`UPDATE waitlists SET status = 'notified', notified_at = now() WHERE id = $1`, [id]);
  const row = (await db.query<WaitlistRow>(`${WAITLIST_SELECT} WHERE w.id = $1`, [id])).rows[0]!;
  const statuses = await db.query<{ status: string; count: number }>(
    `SELECT status, COUNT(*)::int AS count FROM notifications WHERE id = ANY($1::uuid[]) GROUP BY status`, [ids]);
  await audit({ restaurantId, branchId: before.branch_id, actorId: req.ctx.user?.id, action: 'waitlist.notified', entity: 'waitlist', entityId: id, req });
  realtime.publish([`branch:${before.branch_id}`, `tenant:${restaurantId}`], 'waitlist.updated', { waitlistId: id, status: 'notified' });
  ok(res, {
    ...mapWaitlist(row), message, notificationIds: ids,
    deliveries: statuses.rows.map((s) => ({ status: s.status, count: Number(s.count) })),
  });
}));
