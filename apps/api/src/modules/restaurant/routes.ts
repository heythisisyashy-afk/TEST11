import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { PERMISSIONS, ROLES } from '@restro/shared';
import { config, isAllowedWebOrigin } from '../../config.js';
import { audit } from '../../core/audit.js';
import { authenticate, hashPassword, requirePerm, sha256, signQrToken } from '../../core/auth.js';
import { assertBranchAllowed, requireBranch, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination } from '../../core/http.js';
import { getDb } from '../../db/index.js';

export const restaurantRouter = Router();
restaurantRouter.use(authenticate);

const uuid = z.string().uuid();
const money = z.number().int().min(0).max(100_000_000);

function scopedBranch(req: Parameters<typeof requireBranch>[0], candidate?: string | null): string {
  const branchId = candidate || requireBranch(req);
  assertBranchAllowed(req, branchId);
  return branchId;
}

async function assertBranchInRestaurant(restaurantId: string, branchId: string): Promise<void> {
  const row = await getDb().query('SELECT id FROM branches WHERE id = $1 AND restaurant_id = $2', [branchId, restaurantId]);
  if (!row.rows.length) throw errors.notFound('Branch not found');
}

async function loadMenu(restaurantId: string, branchId: string, opts: { categoryId?: string; search?: string; includeUnavailable?: boolean } = {}) {
  const db = getDb();
  const categories = await db.query<Record<string, unknown>>(
    `SELECT * FROM categories WHERE restaurant_id = $1 AND branch_id = $2 ORDER BY sort_order, name`, [restaurantId, branchId],
  );
  const params: unknown[] = [restaurantId, branchId];
  let where = 'restaurant_id = $1 AND branch_id = $2';
  if (opts.categoryId) { params.push(opts.categoryId); where += ` AND category_id = $${params.length}`; }
  if (opts.search) { params.push(`%${opts.search}%`); where += ` AND (name ILIKE $${params.length} OR description ILIKE $${params.length})`; }
  if (!opts.includeUnavailable) where += ' AND available = true';
  const items = await db.query<Record<string, unknown>>(`SELECT * FROM menu_items WHERE ${where} ORDER BY sort_order, name`, params);
  const ids = items.rows.map((i) => String(i.id));
  const [variants, groups, choices] = await Promise.all([
    ids.length ? db.query<Record<string, unknown>>(`SELECT * FROM menu_variants WHERE menu_item_id = ANY($1::uuid[]) ORDER BY sort_order`, [ids]) : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    ids.length ? db.query<Record<string, unknown>>(`SELECT * FROM option_groups WHERE menu_item_id = ANY($1::uuid[]) ORDER BY sort_order`, [ids]) : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    ids.length
      ? db.query<Record<string, unknown>>(
          `SELECT oc.* FROM option_choices oc JOIN option_groups og ON og.id = oc.option_group_id WHERE og.menu_item_id = ANY($1::uuid[]) ORDER BY oc.sort_order`, [ids],
        )
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
  ]);
  const choicesByGroup = new Map<string, Record<string, unknown>[]>();
  for (const choice of choices.rows) {
    const key = String(choice.option_group_id);
    choicesByGroup.set(key, [...(choicesByGroup.get(key) ?? []), choice]);
  }
  const groupsByItem = new Map<string, Record<string, unknown>[]>();
  for (const group of groups.rows) {
    const key = String(group.menu_item_id);
    groupsByItem.set(key, [...(groupsByItem.get(key) ?? []), {
      id: group.id, name: group.name, required: group.required, min: group.min_selections, max: group.max_selections,
      type: group.selection_type,
      choices: (choicesByGroup.get(String(group.id)) ?? []).map((c) => ({
        id: c.id, name: c.name, priceDelta: c.price_delta, available: c.available, dietary: c.dietary ?? [],
      })),
    }]);
  }
  const variantsByItem = new Map<string, Record<string, unknown>[]>();
  for (const variant of variants.rows) {
    const key = String(variant.menu_item_id);
    variantsByItem.set(key, [...(variantsByItem.get(key) ?? []), {
      id: variant.id, name: variant.name, priceDelta: variant.price_delta, available: variant.available,
    }]);
  }
  return {
    categories: categories.rows.map((c) => ({
      id: c.id, name: c.name, description: c.description, imageUrl: c.image_url, parentId: c.parent_id, sortOrder: c.sort_order, active: c.active,
    })),
    items: items.rows.map((i) => ({
      id: i.id, categoryId: i.category_id, name: i.name, description: i.description, imageUrl: i.image_url,
      price: i.base_price, basePrice: i.base_price, sku: i.sku, available: i.available, dietary: i.dietary ?? [],
      allergens: i.allergens ?? [], spiciness: i.spiciness, prepMinutes: i.prep_minutes, badges: i.badges ?? [],
      translations: i.translations ?? {}, isCombo: i.is_combo, stationId: i.station_id, sortOrder: i.sort_order,
      variants: variantsByItem.get(String(i.id)) ?? [], optionGroups: groupsByItem.get(String(i.id)) ?? [],
    })),
  };
}

/* ---------------------------------- Profile --------------------------------- */
restaurantRouter.get('/profile', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const db = getDb();
  const rows = await db.query<Record<string, unknown>>('SELECT * FROM restaurants WHERE id = $1', [restaurantId]);
  if (!rows.rows[0]) throw errors.notFound('Restaurant not found');
  const r = rows.rows[0];
  ok(res, {
    id: r.id, name: r.name, slug: r.slug, legalName: r.legal_name, gstin: r.gstin, currency: r.currency,
    timezone: r.timezone, locale: r.locale, logoUrl: r.logo_url, phone: r.phone, email: r.email,
    address: r.address ?? {}, status: r.status,
  });
}));

/* ------------------------------ Plan & billing ------------------------------- */
// The restaurant owner's own subscription/pricing record (set by the platform admin).
// Visible to owners (role check, so pre-existing owners without the permission row still work),
// managers with billing.view, and platform admins acting in a tenant context.
restaurantRouter.get('/billing/subscription', asyncHandler(async (req, res) => {
  const user = req.ctx.user;
  const allowed = Boolean(
    user?.isPlatform
    || req.ctx.roles.includes(ROLES.OWNER)
    || user?.permissions.includes(PERMISSIONS.BILLING_VIEW),
  );
  if (!allowed) throw errors.forbidden('Plan & billing is available to the restaurant owner');
  const restaurantId = requireRestaurant(req);
  const db = getDb();
  const [sub, events] = await Promise.all([
    db.query(
      `SELECT s.*, p.code AS plan_code, p.name AS plan_name, p.price_monthly, p.price_yearly
         FROM subscriptions s JOIN plans p ON p.id = s.plan_id
        WHERE s.restaurant_id = $1 ORDER BY s.created_at DESC LIMIT 1`, [restaurantId],
    ),
    db.query('SELECT * FROM subscription_events WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 50', [restaurantId]),
  ]);
  const s = sub.rows[0] as any;
  const effective = s
    ? (s.amount_minor !== null && s.amount_minor !== undefined ? Number(s.amount_minor) : s.billing_cycle === 'yearly' ? Number(s.price_yearly ?? 0) : Number(s.price_monthly ?? 0))
    : null;
  ok(res, {
    subscription: s ? {
      id: s.id, planId: s.plan_id, planCode: s.plan_code, planName: s.plan_name, status: s.status,
      amountMinor: s.amount_minor === null || s.amount_minor === undefined ? null : Number(s.amount_minor),
      billingCycle: s.billing_cycle ?? 'monthly', currency: s.currency ?? 'INR',
      effectiveAmountMinor: effective,
      priceMonthly: Number(s.price_monthly ?? 0), priceYearly: Number(s.price_yearly ?? 0),
      trialEndsAt: s.trial_ends_at, currentPeriodStart: s.current_period_start, currentPeriodEnd: s.current_period_end,
      createdAt: s.created_at, updatedAt: s.updated_at ?? null,
    } : null,
    history: events.rows.map((e: any) => ({
      id: e.id, action: e.action,
      oldPlanName: e.old_plan_name, newPlanName: e.new_plan_name,
      oldAmountMinor: e.old_amount_minor === null || e.old_amount_minor === undefined ? null : Number(e.old_amount_minor),
      newAmountMinor: e.new_amount_minor === null || e.new_amount_minor === undefined ? null : Number(e.new_amount_minor),
      oldBillingCycle: e.old_billing_cycle, newBillingCycle: e.new_billing_cycle,
      oldStatus: e.old_status, newStatus: e.new_status,
      note: e.note, createdAt: e.created_at,
    })),
  });
}));

restaurantRouter.patch('/profile', requirePerm(PERMISSIONS.SETTINGS_MANAGE, PERMISSIONS.RESTAURANT_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const body = z.object({
    name: z.string().min(2).max(120).optional(), legalName: z.string().max(200).nullable().optional(),
    gstin: z.string().max(20).nullable().optional(), logoUrl: z.string().url().nullable().optional(),
    phone: z.string().max(20).nullable().optional(), email: z.string().email().nullable().optional(),
    address: z.record(z.unknown()).optional(), currency: z.string().length(3).optional(),
    timezone: z.string().optional(), locale: z.string().optional(),
  }).parse(req.body);
  const map: Record<string, string> = { name: 'name', legalName: 'legal_name', gstin: 'gstin', logoUrl: 'logo_url', phone: 'phone', email: 'email', address: 'address', currency: 'currency', timezone: 'timezone', locale: 'locale' };
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, column] of Object.entries(map)) {
    if (body[key as keyof typeof body] !== undefined) {
      params.push(key === 'address' ? JSON.stringify(body.address) : body[key as keyof typeof body]);
      sets.push(`${column} = $${params.length}`);
    }
  }
  if (!sets.length) throw errors.badRequest('No changes supplied');
  params.push(restaurantId);
  const updated = await getDb().query<Record<string, unknown>>(`UPDATE restaurants SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length} RETURNING *`, params);
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'restaurant.updated', entity: 'restaurant', entityId: restaurantId, after: body, req });
  ok(res, updated.rows[0]);
}));

/* ---------------------------------- Branches -------------------------------- */
restaurantRouter.get('/branches', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query(
    `SELECT b.*, (SELECT count(*)::int FROM orders o WHERE o.branch_id = b.id AND o.created_at::date = current_date) AS today_orders,
            (SELECT COALESCE(sum(total),0)::int FROM orders o WHERE o.branch_id = b.id AND o.status <> 'cancelled' AND o.created_at::date = current_date) AS today_sales,
            (SELECT count(*)::int FROM tables t WHERE t.branch_id = b.id AND t.is_active = true) AS table_count
       FROM branches b WHERE b.restaurant_id = $1 ORDER BY b.name`, [restaurantId],
  );
  ok(res, rows.rows.filter((b) => req.ctx.isPlatform || req.ctx.branchIds.includes(String(b.id))));
}));

restaurantRouter.post('/branches', requirePerm(PERMISSIONS.BRANCH_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const body = z.object({
    code: z.string().min(2).max(12).regex(/^[A-Z0-9]+$/), name: z.string().min(2).max(100),
    address: z.record(z.unknown()).optional(), phone: z.string().max(20).optional(),
    taxConfiguration: z.record(z.unknown()).optional(),
  }).parse(req.body);
  const result = await getDb().query<Record<string, unknown>>(
    `INSERT INTO branches (restaurant_id, code, name, address, phone, tax_configuration) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [restaurantId, body.code, body.name, JSON.stringify(body.address ?? {}), body.phone ?? null, JSON.stringify(body.taxConfiguration ?? { taxBps: 500, serviceChargeBps: 0, roundOff: true })],
  );
  await audit({ restaurantId, branchId: String(result.rows[0]!.id), actorId: req.ctx.user?.id, action: 'branch.created', entity: 'branch', entityId: String(result.rows[0]!.id), after: body, req });
  ok(res, result.rows[0], 201);
}));

restaurantRouter.patch('/branches/:id', requirePerm(PERMISSIONS.BRANCH_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = uuid.parse(req.params.id);
  await assertBranchInRestaurant(restaurantId, branchId);
  const body = z.object({
    name: z.string().min(2).optional(), address: z.record(z.unknown()).optional(), phone: z.string().nullable().optional(),
    taxConfiguration: z.record(z.unknown()).optional(), isActive: z.boolean().optional(), timezone: z.string().optional(),
  }).parse(req.body);
  const result = await getDb().query(
    `UPDATE branches SET name = COALESCE($1,name), address = COALESCE($2,address), phone = COALESCE($3,phone),
       tax_configuration = COALESCE($4,tax_configuration), is_active = COALESCE($5,is_active), timezone = COALESCE($6,timezone)
     WHERE id = $7 AND restaurant_id = $8 RETURNING *`,
    [body.name ?? null, body.address ? JSON.stringify(body.address) : null, body.phone ?? null, body.taxConfiguration ? JSON.stringify(body.taxConfiguration) : null, body.isActive ?? null, body.timezone ?? null, branchId, restaurantId],
  );
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'branch.updated', entity: 'branch', entityId: branchId, after: body, req });
  ok(res, result.rows[0]);
}));

restaurantRouter.delete('/branches/:id', requirePerm(PERMISSIONS.BRANCH_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = uuid.parse(req.params.id);
  await assertBranchInRestaurant(restaurantId, branchId);
  await getDb().query('UPDATE branches SET is_active = false WHERE id = $1 AND restaurant_id = $2', [branchId, restaurantId]);
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'branch.deactivated', entity: 'branch', entityId: branchId, req });
  ok(res, { deactivated: true });
}));

/* ----------------------------------- Tables --------------------------------- */
restaurantRouter.get('/tables', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const db = getDb();
  const tables = await db.query(
    `SELECT t.*, o.id AS active_order_id, o.order_no AS active_order_no, o.total AS active_order_total, o.status AS active_order_status
       FROM tables t
       LEFT JOIN LATERAL (
         SELECT id, order_no, total, status FROM orders
          WHERE table_id = t.id AND status NOT IN ('completed','cancelled')
          ORDER BY created_at DESC LIMIT 1
       ) o ON true
      WHERE t.restaurant_id = $1 AND t.branch_id = $2 AND t.is_active = true ORDER BY t.code`,
    [restaurantId, branchId],
  );
  ok(res, tables.rows);
}));

restaurantRouter.post('/tables', requirePerm(PERMISSIONS.TABLE_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, req.body?.branchId);
  const body = z.object({ code: z.string().min(1).max(12), label: z.string().max(60).optional(), seats: z.number().int().min(1).max(50).default(2), section: z.string().max(60).optional() }).parse(req.body);
  const result = await getDb().query(
    `INSERT INTO tables (restaurant_id, branch_id, code, label, seats, section) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [restaurantId, branchId, body.code.toUpperCase(), body.label ?? `Table ${body.code}`, body.seats, body.section ?? null],
  );
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'table.created', entity: 'table', entityId: String(result.rows[0]!.id), after: body, req });
  ok(res, result.rows[0], 201);
}));

restaurantRouter.patch('/tables/:id', requirePerm(PERMISSIONS.TABLE_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const tableId = uuid.parse(req.params.id);
  const body = z.object({ label: z.string().max(60).optional(), seats: z.number().int().min(1).max(50).optional(), section: z.string().max(60).optional(), code: z.string().min(1).max(12).optional() }).parse(req.body);
  const result = await getDb().query(
    `UPDATE tables SET label = COALESCE($1,label), seats = COALESCE($2,seats), section = COALESCE($3,section), code = COALESCE($4,code)
     WHERE id = $5 AND restaurant_id = $6 RETURNING *`,
    [body.label ?? null, body.seats ?? null, body.section ?? null, body.code?.toUpperCase() ?? null, tableId, restaurantId],
  );
  if (!result.rows[0]) throw errors.notFound('Table not found');
  ok(res, result.rows[0]);
}));

restaurantRouter.patch('/tables/:id/status', requirePerm(PERMISSIONS.TABLE_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const tableId = uuid.parse(req.params.id);
  const { status } = z.object({ status: z.enum(['available', 'occupied', 'reserved', 'cleaning', 'disabled']) }).parse(req.body);
  const result = await getDb().query('UPDATE tables SET status = $1 WHERE id = $2 AND restaurant_id = $3 RETURNING id, code, status', [status, tableId, restaurantId]);
  if (!result.rows[0]) throw errors.notFound('Table not found');
  ok(res, result.rows[0]);
}));

restaurantRouter.delete('/tables/:id', requirePerm(PERMISSIONS.TABLE_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const tableId = uuid.parse(req.params.id);
  await getDb().query(`UPDATE tables SET is_active = false, status = 'disabled' WHERE id = $1 AND restaurant_id = $2`, [tableId, restaurantId]);
  ok(res, { deactivated: true });
}));

restaurantRouter.get('/tables/:id/qr', requirePerm(PERMISSIONS.TABLE_MANAGE, PERMISSIONS.SETTINGS_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const tableId = uuid.parse(req.params.id);
  const db = getDb();
  const tableRows = await db.query<{ id: string; branch_id: string; code: string; restaurant_id: string; is_active: boolean }>(
    'SELECT id, branch_id, code, restaurant_id, is_active FROM tables WHERE id = $1 AND restaurant_id = $2', [tableId, restaurantId],
  );
  const table = tableRows.rows[0];
  if (!table || !table.is_active) throw errors.notFound('Table not found');
  const guestId = `guest-${randomUUID()}`;
  const sessionId = randomUUID();
  const token = signQrToken({ restaurantId, branchId: table.branch_id, tableId, tableCode: table.code, sessionId, guestId });
  await db.query(
    `INSERT INTO qr_sessions (id, restaurant_id, branch_id, table_id, guest_id, token_hash, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + interval '12 hours')`,
    [sessionId, restaurantId, table.branch_id, tableId, guestId, sha256(token)],
  );
  await db.query('UPDATE tables SET qr_version = qr_version + 1 WHERE id = $1', [tableId]);
  // Build the guest menu link from the public site the staff member is using (e.g. https://restro-os.pages.dev),
  // never from a localhost dev address that only works on the server machine. Falls back to PUBLIC_WEB_URL.
  const requestOrigin = req.get('origin')?.trim().replace(/\/$/, '') ?? '';
  const webBase = requestOrigin && isAllowedWebOrigin(requestOrigin) ? requestOrigin : config.publicWebUrl;
  const url = `${webBase}/m/${token}`;
  const dataUrl = await QRCode.toDataURL(url, { width: 720, margin: 1, color: { dark: '#0f172a', light: '#ffffff' } });
  await audit({ restaurantId, branchId: table.branch_id, actorId: req.ctx.user?.id, action: 'table.qr.generated', entity: 'table', entityId: tableId, req });
  ok(res, { tableId, tableCode: table.code, branchId: table.branch_id, sessionId, guestId, token, url, dataUrl, expiresInHours: 12 });
}));

/* --------------------------------- Categories -------------------------------- */
restaurantRouter.get('/categories', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const rows = await getDb().query(
    `SELECT c.*, (SELECT count(*)::int FROM menu_items m WHERE m.category_id = c.id) AS item_count
       FROM categories c WHERE c.restaurant_id = $1 AND c.branch_id = $2 ORDER BY c.sort_order, c.name`, [restaurantId, branchId],
  );
  ok(res, rows.rows);
}));

restaurantRouter.post('/categories', requirePerm(PERMISSIONS.MENU_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, req.body?.branchId);
  const body = z.object({ name: z.string().min(1).max(80), description: z.string().max(300).optional(), imageUrl: z.string().url().optional(), sortOrder: z.number().int().default(0), active: z.boolean().default(true) }).parse(req.body);
  const result = await getDb().query(
    `INSERT INTO categories (restaurant_id, branch_id, name, description, image_url, sort_order, active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [restaurantId, branchId, body.name, body.description ?? null, body.imageUrl ?? null, body.sortOrder, body.active],
  );
  ok(res, result.rows[0], 201);
}));

restaurantRouter.patch('/categories/:id', requirePerm(PERMISSIONS.MENU_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const body = z.object({ name: z.string().min(1).optional(), description: z.string().nullable().optional(), imageUrl: z.string().url().nullable().optional(), sortOrder: z.number().int().optional(), active: z.boolean().optional() }).parse(req.body);
  const result = await getDb().query(
    `UPDATE categories SET name = COALESCE($1,name), description = COALESCE($2,description), image_url = COALESCE($3,image_url),
       sort_order = COALESCE($4,sort_order), active = COALESCE($5,active)
     WHERE id = $6 AND restaurant_id = $7 RETURNING *`,
    [body.name ?? null, body.description ?? null, body.imageUrl ?? null, body.sortOrder ?? null, body.active ?? null, id, restaurantId],
  );
  if (!result.rows[0]) throw errors.notFound('Category not found');
  ok(res, result.rows[0]);
}));

restaurantRouter.delete('/categories/:id', requirePerm(PERMISSIONS.MENU_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  await getDb().query('UPDATE categories SET active = false WHERE id = $1 AND restaurant_id = $2', [id, restaurantId]);
  await getDb().query('UPDATE menu_items SET available = false WHERE category_id = $1 AND restaurant_id = $2', [id, restaurantId]);
  ok(res, { deactivated: true });
}));

/* ---------------------------------- Menu items ------------------------------- */
const variantSchema = z.object({ name: z.string().min(1).max(60), priceDelta: money.default(0), available: z.boolean().default(true) });
const optionGroupSchema = z.object({
  name: z.string().min(1).max(60), required: z.boolean().default(false), min: z.number().int().min(0).default(0),
  max: z.number().int().min(1).default(1), type: z.enum(['single', 'multiple']).default('single'),
  choices: z.array(z.object({ name: z.string().min(1).max(80), priceDelta: money.default(0), available: z.boolean().default(true), dietary: z.array(z.string()).default([]) })).min(1),
});
const itemSchema = z.object({
  categoryId: uuid, name: z.string().min(1).max(120), description: z.string().max(1000).nullable().optional(),
  imageUrl: z.string().url().nullable().optional(), basePrice: money, sku: z.string().max(40).nullable().optional(),
  available: z.boolean().default(true), dietary: z.array(z.string()).default([]), allergens: z.array(z.string()).default([]),
  spiciness: z.number().int().min(0).max(3).default(0), prepMinutes: z.number().int().min(1).max(180).default(10),
  badges: z.array(z.string()).default([]), translations: z.record(z.unknown()).default({}), stationId: uuid.nullable().optional(),
  sortOrder: z.number().int().default(0), variants: z.array(variantSchema).optional(), optionGroups: z.array(optionGroupSchema).optional(),
});

async function replaceItemChildren(tx: import('../../db/index.js').Database, itemId: string, variants: z.infer<typeof variantSchema>[] | undefined, groups: z.infer<typeof optionGroupSchema>[] | undefined) {
  if (variants) {
    await tx.query('DELETE FROM menu_variants WHERE menu_item_id = $1', [itemId]);
    for (let i = 0; i < variants.length; i++) {
      await tx.query('INSERT INTO menu_variants (menu_item_id, name, price_delta, available, sort_order) VALUES ($1,$2,$3,$4,$5)', [itemId, variants[i]!.name, variants[i]!.priceDelta, variants[i]!.available, i]);
    }
  }
  if (groups) {
    await tx.query('DELETE FROM option_groups WHERE menu_item_id = $1', [itemId]);
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i]!;
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO option_groups (menu_item_id, name, required, min_selections, max_selections, selection_type, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [itemId, group.name, group.required, group.min, group.max, group.type, i],
      );
      for (let j = 0; j < group.choices.length; j++) {
        const choice = group.choices[j]!;
        await tx.query('INSERT INTO option_choices (option_group_id, name, price_delta, available, dietary, sort_order) VALUES ($1,$2,$3,$4,$5,$6)',
          [inserted.rows[0]!.id, choice.name, choice.priceDelta, choice.available, JSON.stringify(choice.dietary), j]);
      }
    }
  }
}

restaurantRouter.get('/menu-items', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const menu = await loadMenu(restaurantId, branchId, {
    categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
    search: typeof req.query.search === 'string' ? req.query.search : undefined,
    includeUnavailable: req.query.includeUnavailable === 'true',
  });
  ok(res, menu);
}));

restaurantRouter.post('/menu-items', requirePerm(PERMISSIONS.MENU_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, req.body?.branchId);
  const body = itemSchema.parse(req.body);
  const category = await getDb().query('SELECT id FROM categories WHERE id = $1 AND branch_id = $2 AND restaurant_id = $3', [body.categoryId, branchId, restaurantId]);
  if (!category.rows.length) throw errors.badRequest('Category not found in this branch');
  if (body.stationId) {
    const station = await getDb().query('SELECT id FROM kitchen_stations WHERE id = $1 AND branch_id = $2', [body.stationId, branchId]);
    if (!station.rows.length) throw errors.badRequest('Kitchen station not found in this branch');
  }
  const result = await getDb().transaction(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO menu_items (restaurant_id, branch_id, category_id, name, description, image_url, base_price, sku, available, dietary, allergens, spiciness, prep_minutes, badges, translations, station_id, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [restaurantId, branchId, body.categoryId, body.name, body.description ?? null, body.imageUrl ?? null, body.basePrice, body.sku ?? null, body.available,
       JSON.stringify(body.dietary), JSON.stringify(body.allergens), body.spiciness, body.prepMinutes, JSON.stringify(body.badges), JSON.stringify(body.translations), body.stationId ?? null, body.sortOrder],
    );
    await replaceItemChildren(tx, inserted.rows[0]!.id, body.variants, body.optionGroups);
    return inserted.rows[0]!.id;
  });
  const menu = await loadMenu(restaurantId, branchId, { includeUnavailable: true });
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'menu.item.created', entity: 'menu_item', entityId: result, after: { name: body.name, basePrice: body.basePrice }, req });
  ok(res, menu.items.find((i) => i.id === result), 201);
}));

restaurantRouter.patch('/menu-items/:id', requirePerm(PERMISSIONS.MENU_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const body = itemSchema.partial().parse(req.body);
  const existing = await getDb().query<{ id: string; branch_id: string }>('SELECT id, branch_id FROM menu_items WHERE id = $1 AND restaurant_id = $2', [id, restaurantId]);
  if (!existing.rows[0]) throw errors.notFound('Menu item not found');
  const map: Record<string, string> = {
    categoryId: 'category_id', name: 'name', description: 'description', imageUrl: 'image_url', basePrice: 'base_price', sku: 'sku',
    available: 'available', spiciness: 'spiciness', prepMinutes: 'prep_minutes', stationId: 'station_id', sortOrder: 'sort_order',
  };
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, column] of Object.entries(map)) {
    const value = body[key as keyof typeof body];
    if (value !== undefined) { params.push(value); sets.push(`${column} = $${params.length}`); }
  }
  for (const [key, column] of [['dietary', 'dietary'], ['allergens', 'allergens'], ['badges', 'badges'], ['translations', 'translations']] as const) {
    if (body[key] !== undefined) { params.push(JSON.stringify(body[key])); sets.push(`${column} = $${params.length}`); }
  }
  await getDb().transaction(async (tx) => {
    if (sets.length) {
      params.push(id, restaurantId);
      await tx.query(`UPDATE menu_items SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length - 1} AND restaurant_id = $${params.length}`, params);
    }
    await replaceItemChildren(tx, id, body.variants, body.optionGroups);
  });
  const menu = await loadMenu(restaurantId, existing.rows[0].branch_id, { includeUnavailable: true });
  await audit({ restaurantId, branchId: existing.rows[0].branch_id, actorId: req.ctx.user?.id, action: 'menu.item.updated', entity: 'menu_item', entityId: id, after: body, req });
  ok(res, menu.items.find((i) => i.id === id));
}));

restaurantRouter.patch('/menu-items/:id/availability', requirePerm(PERMISSIONS.MENU_MANAGE, PERMISSIONS.KDS_MODIFY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const { available } = z.object({ available: z.boolean() }).parse(req.body);
  const result = await getDb().query('UPDATE menu_items SET available = $1, updated_at = now() WHERE id = $2 AND restaurant_id = $3 RETURNING id, branch_id, name, available', [available, id, restaurantId]);
  if (!result.rows[0]) throw errors.notFound('Menu item not found');
  ok(res, result.rows[0]);
}));

restaurantRouter.delete('/menu-items/:id', requirePerm(PERMISSIONS.MENU_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const result = await getDb().query('UPDATE menu_items SET available = false, updated_at = now() WHERE id = $1 AND restaurant_id = $2 RETURNING id', [id, restaurantId]);
  if (!result.rows[0]) throw errors.notFound('Menu item not found');
  ok(res, { archived: true });
}));

/* ----------------------------------- Coupons --------------------------------- */
restaurantRouter.get('/coupons', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const rows = await getDb().query(
    `SELECT *, valid_from AS created_at FROM coupons
      WHERE restaurant_id = $1 AND (branch_id IS NULL OR branch_id = $2)
      ORDER BY valid_from DESC, code`, [restaurantId, branchId],
  );
  ok(res, rows.rows);
}));

restaurantRouter.post('/coupons', requirePerm(PERMISSIONS.MENU_MANAGE, PERMISSIONS.DISCOUNT_APPLY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const body = z.object({
    code: z.string().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/), type: z.enum(['percent', 'flat']), value: z.number().int().min(1),
    minOrder: money.default(0), maxDiscount: money.nullable().optional(), usageLimit: z.number().int().min(1).nullable().optional(),
    validTo: z.string().datetime().nullable().optional(), branchId: uuid.nullable().optional(), active: z.boolean().default(true),
  }).parse(req.body);
  if (body.branchId) await assertBranchInRestaurant(restaurantId, body.branchId);
  const result = await getDb().query(
    `INSERT INTO coupons (restaurant_id, branch_id, code, type, value, min_order, max_discount, usage_limit, valid_to, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [restaurantId, body.branchId ?? null, body.code.toUpperCase(), body.type, body.value, body.minOrder, body.maxDiscount ?? null, body.usageLimit ?? null, body.validTo ?? null, body.active],
  );
  ok(res, result.rows[0], 201);
}));

restaurantRouter.patch('/coupons/:id', requirePerm(PERMISSIONS.MENU_MANAGE, PERMISSIONS.DISCOUNT_APPLY), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const body = z.object({ active: z.boolean().optional(), validTo: z.string().datetime().nullable().optional(), usageLimit: z.number().int().min(1).nullable().optional() }).parse(req.body);
  const result = await getDb().query(
    `UPDATE coupons SET active = COALESCE($1,active), valid_to = COALESCE($2,valid_to), usage_limit = COALESCE($3,usage_limit)
     WHERE id = $4 AND restaurant_id = $5 RETURNING *`,
    [body.active ?? null, body.validTo ?? null, body.usageLimit ?? null, id, restaurantId],
  );
  if (!result.rows[0]) throw errors.notFound('Coupon not found');
  ok(res, result.rows[0]);
}));

/* ------------------------------- Tax configuration --------------------------- */
restaurantRouter.get('/tax-configurations', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const rows = await getDb().query('SELECT * FROM tax_configurations WHERE restaurant_id = $1 AND (branch_id IS NULL OR branch_id = $2) ORDER BY name', [restaurantId, branchId]);
  ok(res, rows.rows);
}));

restaurantRouter.post('/tax-configurations', requirePerm(PERMISSIONS.SETTINGS_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const body = z.object({ name: z.string().min(2), rateBps: z.number().int().min(0).max(5000), appliesTo: z.string().default('all'), inclusive: z.boolean().default(false), branchId: uuid.nullable().optional() }).parse(req.body);
  if (body.branchId) await assertBranchInRestaurant(restaurantId, body.branchId);
  const result = await getDb().query(
    `INSERT INTO tax_configurations (restaurant_id, branch_id, name, rate_bps, applies_to, inclusive) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [restaurantId, body.branchId ?? null, body.name, body.rateBps, body.appliesTo, body.inclusive],
  );
  ok(res, result.rows[0], 201);
}));

restaurantRouter.patch('/tax-configurations/:id', requirePerm(PERMISSIONS.SETTINGS_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const body = z.object({ name: z.string().min(2).optional(), rateBps: z.number().int().min(0).max(5000).optional(), active: z.boolean().optional() }).parse(req.body);
  const result = await getDb().query(
    `UPDATE tax_configurations SET name = COALESCE($1,name), rate_bps = COALESCE($2,rate_bps), active = COALESCE($3,active) WHERE id = $4 AND restaurant_id = $5 RETURNING *`,
    [body.name ?? null, body.rateBps ?? null, body.active ?? null, id, restaurantId],
  );
  if (!result.rows[0]) throw errors.notFound('Tax configuration not found');
  ok(res, result.rows[0]);
}));

/* ------------------------------- Kitchen stations ---------------------------- */
restaurantRouter.get('/kitchen-stations', asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, typeof req.query.branchId === 'string' ? req.query.branchId : null);
  const rows = await getDb().query('SELECT * FROM kitchen_stations WHERE restaurant_id = $1 AND branch_id = $2 ORDER BY sort_order, name', [restaurantId, branchId]);
  ok(res, rows.rows);
}));

restaurantRouter.post('/kitchen-stations', requirePerm(PERMISSIONS.KITCHEN_STATION_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = scopedBranch(req, req.body?.branchId);
  const body = z.object({ name: z.string().min(2), code: z.string().min(2).max(20), soundEnabled: z.boolean().default(true) }).parse(req.body);
  const result = await getDb().query(
    `INSERT INTO kitchen_stations (restaurant_id, branch_id, name, code, sound_enabled) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [restaurantId, branchId, body.name, body.code.toUpperCase(), body.soundEnabled],
  );
  ok(res, result.rows[0], 201);
}));

restaurantRouter.patch('/stations/:id', requirePerm(PERMISSIONS.KITCHEN_STATION_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const body = z.object({ name: z.string().min(2).optional(), soundEnabled: z.boolean().optional(), active: z.boolean().optional() }).parse(req.body);
  const result = await getDb().query(
    `UPDATE kitchen_stations SET name = COALESCE($1,name), sound_enabled = COALESCE($2,sound_enabled), active = COALESCE($3,active)
     WHERE id = $4 AND restaurant_id = $5 RETURNING *`,
    [body.name ?? null, body.soundEnabled ?? null, body.active ?? null, id, restaurantId],
  );
  if (!result.rows[0]) throw errors.notFound('Station not found');
  ok(res, result.rows[0]);
}));

/* ----------------------------------- Staff ----------------------------------- */
restaurantRouter.get('/staff', requirePerm(PERMISSIONS.STAFF_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query(
    `SELECT e.id, e.employee_code, e.designation, e.status, e.branch_id, e.joined_at, u.id AS user_id, u.name, u.email, u.phone,
            COALESCE(array_agg(DISTINCT r.code) FILTER (WHERE r.code IS NOT NULL), '{}') AS roles
       FROM employees e JOIN users u ON u.id = e.user_id
       LEFT JOIN user_roles ur ON ur.user_id = u.id AND ur.restaurant_id = e.restaurant_id
       LEFT JOIN roles r ON r.id = ur.role_id
      WHERE e.restaurant_id = $1
      GROUP BY e.id, u.id ORDER BY u.name`, [restaurantId],
  );
  ok(res, rows.rows);
}));

restaurantRouter.post('/staff', requirePerm(PERMISSIONS.STAFF_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const body = z.object({
    name: z.string().min(2), email: z.string().email(), phone: z.string().min(10).max(15), password: z.string().min(8),
    role: z.enum(['owner', 'manager', 'cashier', 'waiter', 'chef', 'inventory']), branchId: uuid.nullable().optional(),
    designation: z.string().max(60).optional(),
  }).parse(req.body);
  if (body.branchId) await assertBranchInRestaurant(restaurantId, body.branchId);
  const db = getDb();
  const role = await db.query<{ id: string }>('SELECT id FROM roles WHERE restaurant_id = $1 AND code = $2', [restaurantId, body.role]);
  if (!role.rows[0]) throw errors.badRequest('Role is not configured for this restaurant');
  const created = await db.transaction(async (tx) => {
    const existing = await tx.query<{ id: string }>('SELECT id FROM users WHERE email = $1 OR phone = $2', [body.email.toLowerCase(), body.phone]);
    if (existing.rows[0]) throw errors.conflict('A user with this email or phone already exists');
    const user = await tx.query<{ id: string }>(
      `INSERT INTO users (email, phone, password_hash, name) VALUES ($1,$2,$3,$4) RETURNING id`,
      [body.email.toLowerCase(), body.phone, await hashPassword(body.password), body.name],
    );
    const userId = user.rows[0]!.id;
    await tx.query('INSERT INTO user_roles (user_id, role_id, restaurant_id, branch_id) VALUES ($1,$2,$3,$4)', [userId, role.rows[0]!.id, restaurantId, body.branchId ?? null]);
    const count = await tx.query<{ count: string }>('SELECT count(*)::text AS count FROM employees WHERE restaurant_id = $1', [restaurantId]);
    const code = `EMP-${String(Number(count.rows[0]!.count) + 1).padStart(3, '0')}`;
    const employee = await tx.query(
      `INSERT INTO employees (restaurant_id, branch_id, user_id, employee_code, designation) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [restaurantId, body.branchId ?? null, userId, code, body.designation ?? body.role],
    );
    return employee.rows[0];
  });
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'staff.created', entity: 'employee', entityId: String((created as Record<string, unknown>).id), after: { email: body.email, role: body.role }, req });
  ok(res, created, 201);
}));

restaurantRouter.patch('/staff/:id', requirePerm(PERMISSIONS.STAFF_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = uuid.parse(req.params.id);
  const body = z.object({ status: z.enum(['active', 'on_leave', 'inactive']).optional(), designation: z.string().max(60).optional(), branchId: uuid.nullable().optional() }).parse(req.body);
  const result = await getDb().query(
    `UPDATE employees SET status = COALESCE($1,status), designation = COALESCE($2,designation), branch_id = COALESCE($3,branch_id)
     WHERE id = $4 AND restaurant_id = $5 RETURNING *`,
    [body.status ?? null, body.designation ?? null, body.branchId ?? null, id, restaurantId],
  );
  if (!result.rows[0]) throw errors.notFound('Employee not found');
  ok(res, result.rows[0]);
}));

/* -------------------------------- Integrations ------------------------------- */
restaurantRouter.get('/integrations', requirePerm(PERMISSIONS.SETTINGS_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query<{ provider: string; config: Record<string, unknown>; enabled: boolean }>(
    'SELECT provider, config, enabled FROM integration_configs WHERE restaurant_id = $1 ORDER BY provider', [restaurantId],
  );
  ok(res, rows.rows.map((r) => ({ provider: r.provider, enabled: r.enabled, configured: Object.keys(r.config ?? {}).length > 0, config: { ...r.config, token: r.config?.token ? '••••••••' : undefined } })));
}));

restaurantRouter.put('/integrations/:provider', requirePerm(PERMISSIONS.SETTINGS_MANAGE), asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const provider = z.enum(['whatsapp', 'payment', 'email', 'sms']).parse(req.params.provider);
  const body = z.object({ enabled: z.boolean().default(true), config: z.record(z.unknown()).default({}) }).parse(req.body);
  const clean = Object.fromEntries(Object.entries(body.config).filter(([, v]) => v !== '••••••••'));
  const result = await getDb().query(
    `INSERT INTO integration_configs (restaurant_id, provider, config, enabled) VALUES ($1,$2,$3,$4)
     ON CONFLICT (restaurant_id, provider) DO UPDATE SET config = EXCLUDED.config, enabled = EXCLUDED.enabled, updated_at = now()
     RETURNING provider, enabled, config`,
    [restaurantId, provider, JSON.stringify(clean), body.enabled],
  );
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'integration.updated', entity: 'integration_config', entityId: `${provider}`, after: { provider, enabled: body.enabled }, req });
  ok(res, result.rows[0]);
}));

void randomBytes;
void pagination;
void ROLES;
