import { Router, type Request } from 'express';
import { z } from 'zod';
import { PERMISSIONS } from '@restro/shared';
import { audit } from '../../core/audit.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { assertBranchAllowed, requireBranch, requireRestaurant } from '../../core/context.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { realtime } from '../../core/realtime.js';
import { getDb } from '../../db/index.js';

export const inventoryRouter = Router();
inventoryRouter.use(authenticate);

const canRead = requirePerm(PERMISSIONS.INVENTORY_MANAGE, PERMISSIONS.ORDER_VIEW, PERMISSIONS.REPORT_VIEW);
const canWrite = requirePerm(PERMISSIONS.INVENTORY_MANAGE);

/** Resolve the branch for stock operations from query/body or the active branch header. */
function resolveBranch(req: Request, bodyBranchId?: string | null): string {
  const raw = bodyBranchId ?? (typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : null);
  if (raw) {
    const branchId = parseId(raw, 'branchId');
    assertBranchAllowed(req, branchId);
    return branchId;
  }
  return requireBranch(req);
}

async function assertBranchInRestaurant(branchId: string, restaurantId: string): Promise<void> {
  const rows = await getDb().query('SELECT id FROM branches WHERE id = $1 AND restaurant_id = $2', [branchId, restaurantId]);
  if (!rows.rows.length) throw errors.badRequest('Branch does not belong to this restaurant');
}

async function upsertStockMovement(input: {
  restaurantId: string; branchId: string; ingredientId: string; movementType: string;
  delta: number; referenceType?: string | null; referenceId?: string | null; note?: string | null; actorId?: string | null;
}): Promise<{ quantity: number; minQuantity: number; low: boolean }> {
  const db = getDb();
  const ingredient = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM ingredients WHERE id = $1 AND restaurant_id = $2 AND active = true`,
    [input.ingredientId, input.restaurantId],
  );
  if (!ingredient.rows[0]) throw errors.notFound('Ingredient not found');
  const current = await db.query<{ quantity: string; min_quantity: string }>(
    `SELECT quantity::text, min_quantity::text FROM inventory WHERE branch_id = $1 AND ingredient_id = $2`,
    [input.branchId, input.ingredientId],
  );
  const currentQty = Number(current.rows[0]?.quantity ?? 0);
  const minQty = Number(current.rows[0]?.min_quantity ?? 0);
  const nextQty = currentQty + input.delta;
  if (nextQty < -0.0005) throw errors.unprocessable(`Insufficient stock for ${ingredient.rows[0].name}. Available: ${currentQty}`);
  const finalQty = Math.max(0, Math.round(nextQty * 1000) / 1000);
  await db.query(
    `INSERT INTO inventory (restaurant_id, branch_id, ingredient_id, quantity, min_quantity, updated_at)
     VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (branch_id, ingredient_id) DO UPDATE SET quantity = $4, updated_at = now()`,
    [input.restaurantId, input.branchId, input.ingredientId, finalQty, minQty],
  );
  await db.query(
    `INSERT INTO stock_movements (restaurant_id, branch_id, ingredient_id, movement_type, quantity, reference_type, reference_id, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [input.restaurantId, input.branchId, input.ingredientId, input.movementType, input.delta,
      input.referenceType ?? null, input.referenceId ?? null, input.note ?? null, input.actorId ?? null],
  );
  return { quantity: finalQty, minQuantity: minQty, low: finalQty <= minQty };
}

/* -------------------------------- ingredients ------------------------------ */
inventoryRouter.get('/ingredients', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const includeInactive = req.query.includeInactive === 'true';
  const rows = await getDb().query(
    `SELECT i.id, i.name, i.unit, i.category, i.cost_per_unit, i.shelf_life_days, i.supplier_id, i.active, i.created_at,
            s.name AS supplier_name,
            (SELECT COUNT(*)::int FROM recipes r WHERE r.ingredient_id = i.id) AS recipe_count
       FROM ingredients i LEFT JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.restaurant_id = $1 AND ($2 = '' OR i.name ILIKE $3 OR COALESCE(i.category,'') ILIKE $3)
        AND ($4::boolean OR i.active = true)
      ORDER BY i.name`,
    [restaurantId, q, `%${q}%`, includeInactive],
  );
  ok(res, rows.rows.map((r: any) => ({
    id: r.id, name: r.name, unit: r.unit, category: r.category, costPerUnit: Number(r.cost_per_unit),
    shelfLifeDays: r.shelf_life_days, supplierId: r.supplier_id, supplierName: r.supplier_name,
    active: Boolean(r.active), recipeCount: Number(r.recipe_count ?? 0), createdAt: r.created_at,
  })));
}));

const ingredientSchema = z.object({
  name: z.string().trim().min(1).max(120),
  unit: z.string().trim().min(1).max(20).default('kg'),
  category: z.string().trim().max(80).nullable().optional(),
  costPerUnit: z.number().int().min(0).max(100_000_000).default(0),
  shelfLifeDays: z.number().int().min(0).max(3650).nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  active: z.boolean().optional(),
});

async function assertSupplier(restaurantId: string, supplierId: string | null | undefined): Promise<void> {
  if (!supplierId) return;
  const rows = await getDb().query('SELECT id FROM suppliers WHERE id = $1 AND restaurant_id = $2', [supplierId, restaurantId]);
  if (!rows.rows.length) throw errors.badRequest('Supplier not found for this restaurant');
}

function mapIngredient(r: any) {
  return {
    id: r.id, name: r.name, unit: r.unit, category: r.category, costPerUnit: Number(r.cost_per_unit),
    shelfLifeDays: r.shelf_life_days, supplierId: r.supplier_id, active: Boolean(r.active),
  };
}

inventoryRouter.post('/ingredients', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = ingredientSchema.parse(req.body);
  await assertSupplier(restaurantId, input.supplierId);
  const inserted = await getDb().query(
    `INSERT INTO ingredients (restaurant_id, name, unit, category, cost_per_unit, shelf_life_days, supplier_id, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [restaurantId, input.name, input.unit, input.category ?? null, input.costPerUnit, input.shelfLifeDays ?? null, input.supplierId ?? null, input.active ?? true],
  );
  const row = inserted.rows[0] as any;
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'ingredient.created', entity: 'ingredient', entityId: row.id, after: { name: input.name }, req });
  ok(res, mapIngredient(row), 201);
}));

inventoryRouter.patch('/ingredients/:id', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'ingredient id');
  const input = ingredientSchema.partial().parse(req.body);
  await assertSupplier(restaurantId, input.supplierId);
  const existing = await getDb().query(`SELECT * FROM ingredients WHERE id = $1 AND restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0] as any;
  if (!before) throw errors.notFound('Ingredient not found');
  const updated = await getDb().query(
    `UPDATE ingredients SET name = $1, unit = $2, category = $3, cost_per_unit = $4, shelf_life_days = $5, supplier_id = $6, active = $7
      WHERE id = $8 AND restaurant_id = $9 RETURNING *`,
    [
      input.name ?? before.name, input.unit ?? before.unit, input.category === undefined ? before.category : input.category,
      input.costPerUnit ?? before.cost_per_unit, input.shelfLifeDays === undefined ? before.shelf_life_days : input.shelfLifeDays,
      input.supplierId === undefined ? before.supplier_id : input.supplierId, input.active ?? before.active, id, restaurantId,
    ],
  );
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'ingredient.updated', entity: 'ingredient', entityId: id, before: mapIngredient(before), after: input, req });
  ok(res, mapIngredient(updated.rows[0]));
}));

/* --------------------------------- suppliers ------------------------------- */
inventoryRouter.get('/suppliers', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const rows = await getDb().query(
    `SELECT s.*, (SELECT COUNT(*)::int FROM ingredients i WHERE i.supplier_id = s.id AND i.active = true) AS ingredient_count,
            (SELECT COUNT(*)::int FROM purchase_orders po WHERE po.supplier_id = s.id) AS po_count
       FROM suppliers s WHERE s.restaurant_id = $1 ORDER BY s.active DESC, s.name`,
    [restaurantId],
  );
  ok(res, rows.rows.map((r: any) => ({
    id: r.id, name: r.name, phone: r.phone, email: r.email, gstin: r.gstin, address: r.address ?? {},
    active: Boolean(r.active), ingredientCount: Number(r.ingredient_count ?? 0), purchaseOrderCount: Number(r.po_count ?? 0), createdAt: r.created_at,
  })));
}));

const supplierSchema = z.object({
  name: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(20).nullable().optional(),
  email: z.string().email().nullable().optional().or(z.literal('').transform(() => null)),
  gstin: z.string().trim().max(20).nullable().optional(),
  address: z.record(z.unknown()).optional(),
  active: z.boolean().optional(),
});

inventoryRouter.post('/suppliers', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = supplierSchema.parse(req.body);
  const inserted = await getDb().query(
    `INSERT INTO suppliers (restaurant_id, name, phone, email, gstin, address, active) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [restaurantId, input.name, input.phone ?? null, input.email ?? null, input.gstin ?? null, JSON.stringify(input.address ?? {}), input.active ?? true],
  );
  const row = inserted.rows[0] as any;
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'supplier.created', entity: 'supplier', entityId: row.id, after: { name: input.name }, req });
  ok(res, { id: row.id, name: row.name, phone: row.phone, email: row.email, gstin: row.gstin, address: row.address, active: Boolean(row.active), createdAt: row.created_at }, 201);
}));

inventoryRouter.patch('/suppliers/:id', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'supplier id');
  const input = supplierSchema.partial().parse(req.body);
  const existing = await getDb().query(`SELECT * FROM suppliers WHERE id = $1 AND restaurant_id = $2`, [id, restaurantId]);
  const before = existing.rows[0] as any;
  if (!before) throw errors.notFound('Supplier not found');
  const updated = await getDb().query(
    `UPDATE suppliers SET name = $1, phone = $2, email = $3, gstin = $4, address = $5, active = $6
      WHERE id = $7 AND restaurant_id = $8 RETURNING *`,
    [
      input.name ?? before.name, input.phone === undefined ? before.phone : input.phone,
      input.email === undefined ? before.email : input.email, input.gstin === undefined ? before.gstin : input.gstin,
      JSON.stringify(input.address ?? before.address ?? {}), input.active ?? before.active, id, restaurantId,
    ],
  );
  const row = updated.rows[0] as any;
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'supplier.updated', entity: 'supplier', entityId: id, after: input, req });
  ok(res, { id: row.id, name: row.name, phone: row.phone, email: row.email, gstin: row.gstin, address: row.address, active: Boolean(row.active), createdAt: row.created_at });
}));

/* ---------------------------------- stock ---------------------------------- */
inventoryRouter.get('/stock', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  const onlyLow = req.query.lowStock === 'true';
  const rows = await getDb().query(
    `SELECT i.id AS ingredient_id, i.name, i.unit, i.category, i.cost_per_unit, i.shelf_life_days,
            COALESCE(st.quantity, 0)::text AS quantity, COALESCE(st.min_quantity, 0)::text AS min_quantity,
            st.expiry_date, st.id AS stock_id, st.updated_at
       FROM ingredients i
       LEFT JOIN inventory st ON st.ingredient_id = i.id AND st.branch_id = $2
      WHERE i.restaurant_id = $1 AND i.active = true AND ($3 = '' OR i.name ILIKE $4 OR COALESCE(i.category,'') ILIKE $4)
      ORDER BY i.name`,
    [restaurantId, branchId, q, `%${q}%`],
  );
  const items = rows.rows.map((r: any) => {
    const quantity = Number(r.quantity ?? 0);
    const minQuantity = Number(r.min_quantity ?? 0);
    const costPerUnit = Number(r.cost_per_unit ?? 0);
    const status = quantity <= 0 ? 'out' : quantity <= minQuantity ? 'low' : 'ok';
    return {
      stockId: r.stock_id, ingredientId: r.ingredient_id, name: r.name, unit: r.unit, category: r.category,
      quantity, minQuantity, costPerUnit, stockValue: Math.round(quantity * costPerUnit), expiryDate: r.expiry_date,
      status, updatedAt: r.updated_at,
    };
  }).filter((item) => (onlyLow ? item.status !== 'ok' : true));
  ok(res, {
    branchId,
    items,
    summary: {
      total: items.length,
      low: items.filter((i) => i.status === 'low').length,
      out: items.filter((i) => i.status === 'out').length,
      totalValue: items.reduce((sum, i) => sum + i.stockValue, 0),
    },
  });
}));

inventoryRouter.patch('/stock/:ingredientId', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req, typeof req.body?.branchId === 'string' ? req.body.branchId : null);
  const ingredientId = parseId(req.params.ingredientId, 'ingredient id');
  const input = z.object({
    quantity: z.number().min(0).max(1_000_000_000).optional(),
    adjustment: z.number().min(-1_000_000_000).max(1_000_000_000).optional(),
    minQuantity: z.number().min(0).max(1_000_000_000).optional(),
    expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    note: z.string().trim().max(300).optional(),
    branchId: z.string().uuid().optional(),
  }).refine((v) => v.quantity !== undefined || v.adjustment !== undefined || v.minQuantity !== undefined || v.expiryDate !== undefined, {
    message: 'Provide quantity, adjustment, minQuantity or expiryDate',
  }).parse(req.body);
  const db = getDb();
  const ingredient = await db.query<{ name: string }>(`SELECT name FROM ingredients WHERE id = $1 AND restaurant_id = $2`, [ingredientId, restaurantId]);
  if (!ingredient.rows[0]) throw errors.notFound('Ingredient not found');
  const current = await db.query<{ id: string; quantity: string; min_quantity: string }>(
    `SELECT id, quantity::text, min_quantity::text FROM inventory WHERE branch_id = $1 AND ingredient_id = $2`, [branchId, ingredientId]);
  const currentQty = Number(current.rows[0]?.quantity ?? 0);
  let low = false;
  let finalQty = currentQty;
  if (input.quantity !== undefined || input.adjustment !== undefined) {
    const delta = input.quantity !== undefined ? input.quantity - currentQty : Number(input.adjustment ?? 0);
    const result = await upsertStockMovement({
      restaurantId, branchId, ingredientId, movementType: 'adjustment', delta,
      referenceType: 'manual', note: input.note ?? `Stock adjustment by ${currentQty} -> ${currentQty + delta}`, actorId: req.ctx.user?.id,
    });
    finalQty = result.quantity;
    low = result.low;
  }
  if (input.minQuantity !== undefined || input.expiryDate !== undefined) {
    await db.query(
      `INSERT INTO inventory (restaurant_id, branch_id, ingredient_id, quantity, min_quantity, expiry_date, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (branch_id, ingredient_id) DO UPDATE SET
         min_quantity = COALESCE($5, inventory.min_quantity),
         expiry_date = CASE WHEN $7::boolean THEN $6 ELSE inventory.expiry_date END,
         updated_at = now()`,
      [restaurantId, branchId, ingredientId, finalQty, input.minQuantity ?? null, input.expiryDate ?? null, input.expiryDate !== undefined],
    );
  }
  const stock = await db.query(
    `SELECT i.id AS ingredient_id, i.name, i.unit, COALESCE(st.quantity, 0)::text AS quantity,
            COALESCE(st.min_quantity, 0)::text AS min_quantity, st.expiry_date, st.updated_at
       FROM ingredients i LEFT JOIN inventory st ON st.ingredient_id = i.id AND st.branch_id = $2
      WHERE i.id = $1 AND i.restaurant_id = $3`,
    [ingredientId, branchId, restaurantId],
  );
  const row = stock.rows[0] as any;
  const quantity = Number(row?.quantity ?? 0);
  const minQuantity = Number(row?.min_quantity ?? 0);
  if (low || quantity <= minQuantity) {
    realtime.publish(`tenant:${restaurantId}`, 'inventory.low', { ingredientId, ingredient: ingredient.rows[0].name, branchId, quantity, minQuantity });
  }
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'stock.adjusted', entity: 'inventory', entityId: ingredientId, before: { quantity: currentQty }, after: input, req });
  ok(res, {
    ingredientId, name: row?.name, unit: row?.unit, quantity, minQuantity, expiryDate: row?.expiry_date, updatedAt: row?.updated_at,
    status: quantity <= 0 ? 'out' : quantity <= minQuantity ? 'low' : 'ok',
  });
}));

/* ----------------------------- stock movements ----------------------------- */
inventoryRouter.get('/stock-movements', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const { page, limit, offset } = pagination(req);
  const type = typeof req.query.type === 'string' && req.query.type ? req.query.type : null;
  const ingredientId = typeof req.query.ingredientId === 'string' && req.query.ingredientId ? parseId(req.query.ingredientId, 'ingredientId') : null;
  const where = `m.restaurant_id = $1 AND m.branch_id = $2 AND ($3::text IS NULL OR m.movement_type = $3) AND ($4::uuid IS NULL OR m.ingredient_id = $4)`;
  const db = getDb();
  const [rows, count] = await Promise.all([
    db.query(
      `SELECT m.*, i.name AS ingredient_name, i.unit, u.name AS actor_name
         FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id
         LEFT JOIN users u ON u.id = m.created_by
        WHERE ${where} ORDER BY m.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      [restaurantId, branchId, type, ingredientId],
    ),
    db.query<{ count: string }>(`SELECT count(*)::text AS count FROM stock_movements m WHERE ${where}`, [restaurantId, branchId, type, ingredientId]),
  ]);
  ok(res, {
    page, limit, total: Number(count.rows[0]?.count ?? 0),
    items: rows.rows.map((r: any) => ({
      id: r.id, ingredientId: r.ingredient_id, ingredientName: r.ingredient_name, unit: r.unit,
      movementType: r.movement_type, quantity: Number(r.quantity), referenceType: r.reference_type,
      referenceId: r.reference_id, note: r.note, actorName: r.actor_name, createdAt: r.created_at,
    })),
  });
}));

const movementTypes = ['purchase', 'consumption', 'adjustment', 'wastage', 'transfer_in', 'transfer_out'] as const;

inventoryRouter.post('/stock-movements', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    ingredientId: z.string().uuid(),
    movementType: z.enum(movementTypes),
    quantity: z.number().min(-1_000_000_000).max(1_000_000_000),
    referenceType: z.string().trim().max(40).nullable().optional(),
    referenceId: z.string().uuid().nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
    branchId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const branchId = resolveBranch(req, input.branchId ?? null);
  if (input.movementType !== 'adjustment' && input.quantity <= 0) throw errors.badRequest('Quantity must be positive');
  const signed = input.movementType === 'adjustment' ? input.quantity
    : input.movementType === 'purchase' || input.movementType === 'transfer_in' ? input.quantity : -input.quantity;
  const result = await upsertStockMovement({
    restaurantId, branchId, ingredientId: input.ingredientId, movementType: input.movementType, delta: signed,
    referenceType: input.referenceType ?? 'manual', referenceId: input.referenceId ?? null, note: input.note ?? null, actorId: req.ctx.user?.id,
  });
  if (result.low) {
    const name = await getDb().query<{ name: string }>('SELECT name FROM ingredients WHERE id = $1', [input.ingredientId]);
    realtime.publish(`tenant:${restaurantId}`, 'inventory.low', {
      ingredientId: input.ingredientId, ingredient: name.rows[0]?.name, branchId, quantity: result.quantity, minQuantity: result.minQuantity,
    });
  }
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'stock_movement.created', entity: 'stock_movement', after: { ingredientId: input.ingredientId, movementType: input.movementType, delta: signed }, req });
  ok(res, { ingredientId: input.ingredientId, movementType: input.movementType, delta: signed, quantity: result.quantity, minQuantity: result.minQuantity, low: result.low }, 201);
}));

/* ------------------------------ purchase orders ---------------------------- */
async function loadPurchaseOrders(restaurantId: string, id?: string) {
  const db = getDb();
  const orders = await db.query(
    `SELECT po.*, s.name AS supplier_name, b.code AS branch_code, b.name AS branch_name, u.name AS created_by_name
       FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
       JOIN branches b ON b.id = po.branch_id LEFT JOIN users u ON u.id = po.created_by
      WHERE po.restaurant_id = $1 ${id ? 'AND po.id = $2' : ''} ORDER BY po.created_at DESC LIMIT 200`,
    id ? [restaurantId, id] : [restaurantId],
  );
  if (!orders.rows.length) return [];
  const ids = orders.rows.map((o: any) => o.id);
  const items = await db.query(
    `SELECT poi.*, i.name AS ingredient_name, i.unit FROM purchase_order_items poi
       JOIN ingredients i ON i.id = poi.ingredient_id
      WHERE poi.purchase_order_id = ANY($1::uuid[]) ORDER BY i.name`, [ids],
  );
  return orders.rows.map((o: any) => ({
    id: o.id, poNo: o.po_no, status: o.status, total: Number(o.total), expectedAt: o.expected_at,
    supplierId: o.supplier_id, supplierName: o.supplier_name, branchId: o.branch_id, branchName: o.branch_name, branchCode: o.branch_code,
    createdByName: o.created_by_name, createdAt: o.created_at,
    items: items.rows.filter((it: any) => it.purchase_order_id === o.id).map((it: any) => ({
      id: it.id, ingredientId: it.ingredient_id, ingredientName: it.ingredient_name, unit: it.unit,
      quantity: Number(it.quantity), unitPrice: Number(it.unit_price), receivedQuantity: Number(it.received_quantity),
      lineTotal: Math.round(Number(it.quantity) * Number(it.unit_price)),
    })),
  }));
}

inventoryRouter.get('/purchase-orders', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  ok(res, await loadPurchaseOrders(restaurantId));
}));

inventoryRouter.post('/purchase-orders', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    supplierId: z.string().uuid(),
    expectedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
    branchId: z.string().uuid().nullable().optional(),
    items: z.array(z.object({
      ingredientId: z.string().uuid(),
      quantity: z.number().positive().max(1_000_000),
      unitPrice: z.number().int().min(0).max(100_000_000),
    })).min(1).max(100),
  }).parse(req.body);
  const branchId = resolveBranch(req, input.branchId ?? null);
  const db = getDb();
  const supplier = await db.query(`SELECT id FROM suppliers WHERE id = $1 AND restaurant_id = $2 AND active = true`, [input.supplierId, restaurantId]);
  if (!supplier.rows.length) throw errors.badRequest('Supplier not found for this restaurant');
  const ingredientIds = [...new Set(input.items.map((i) => i.ingredientId))];
  const ingredients = await db.query<{ id: string }>(`SELECT id FROM ingredients WHERE id = ANY($1::uuid[]) AND restaurant_id = $2`, [ingredientIds, restaurantId]);
  if (ingredients.rows.length !== ingredientIds.length) throw errors.badRequest('One or more ingredients are invalid');
  const total = input.items.reduce((sum, item) => sum + Math.round(item.quantity * item.unitPrice), 0);
  const count = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM purchase_orders WHERE restaurant_id = $1`, [restaurantId]);
  const poNo = `PO-${input.expectedAt ? input.expectedAt.slice(0, 4) : new Date().getFullYear()}-${String(Number(count.rows[0]?.n ?? 0) + 1).padStart(4, '0')}`;
  const poId = await db.transaction(async (tx) => {
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO purchase_orders (restaurant_id, branch_id, supplier_id, po_no, status, total, expected_at, created_by)
       VALUES ($1,$2,$3,$4,'draft',$5,$6,$7) RETURNING id`,
      [restaurantId, branchId, input.supplierId, poNo, total, input.expectedAt ?? null, req.ctx.user?.id ?? null],
    );
    const id = inserted.rows[0]!.id;
    for (const item of input.items) {
      await tx.query(
        `INSERT INTO purchase_order_items (purchase_order_id, ingredient_id, quantity, unit_price) VALUES ($1,$2,$3,$4)`,
        [id, item.ingredientId, item.quantity, item.unitPrice],
      );
    }
    return id;
  });
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'purchase_order.created', entity: 'purchase_order', entityId: poId, after: { poNo, total }, req });
  ok(res, (await loadPurchaseOrders(restaurantId, poId))[0], 201);
}));

inventoryRouter.post('/purchase-orders/:id/receive', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'purchase order id');
  const input = z.object({
    items: z.array(z.object({
      itemId: z.string().uuid().optional(),
      ingredientId: z.string().uuid().optional(),
      receivedQuantity: z.number().min(0).max(1_000_000),
    })).min(1).max(100).optional(),
  }).parse(req.body ?? {});
  const db = getDb();
  const po = await db.query<{ id: string; branch_id: string; po_no: string; status: string }>(
    `SELECT id, branch_id, po_no, status FROM purchase_orders WHERE id = $1 AND restaurant_id = $2`, [id, restaurantId]);
  const order = po.rows[0];
  if (!order) throw errors.notFound('Purchase order not found');
  if (order.status === 'received' || order.status === 'cancelled') throw errors.conflict(`Purchase order is already ${order.status}`);
  const items = await db.query<{ id: string; ingredient_id: string; quantity: string; unit_price: number; received_quantity: string }>(
    `SELECT id, ingredient_id, quantity::text, unit_price, received_quantity::text FROM purchase_order_items WHERE purchase_order_id = $1`, [id]);
  const updates: { itemId: string; ingredientId: string; add: number; unitPrice: number }[] = [];
  for (const item of items.rows) {
    const request = input.items?.find((x) => x.itemId === item.id || (x.ingredientId && x.ingredientId === item.ingredient_id));
    const already = Number(item.received_quantity);
    const remaining = Math.max(0, Number(item.quantity) - already);
    const add = request ? Math.min(remaining, Number(request.receivedQuantity)) : remaining;
    if (add > 0) updates.push({ itemId: item.id, ingredientId: item.ingredient_id, add, unitPrice: Number(item.unit_price) });
  }
  if (!updates.length) throw errors.unprocessable('Nothing left to receive on this purchase order');
  for (const update of updates) {
    await upsertStockMovement({
      restaurantId, branchId: order.branch_id, ingredientId: update.ingredientId, movementType: 'purchase', delta: update.add,
      referenceType: 'purchase_order', referenceId: id, note: `Received against ${order.po_no}`, actorId: req.ctx.user?.id,
    });
    await db.query(`UPDATE purchase_order_items SET received_quantity = received_quantity + $1 WHERE id = $2`, [update.add, update.itemId]);
  }
  const after = await db.query<{ remaining: string }>(
    `SELECT COALESCE(SUM(GREATEST(quantity - received_quantity, 0)), 0)::text AS remaining FROM purchase_order_items WHERE purchase_order_id = $1`, [id]);
  const remainingTotal = Number(after.rows[0]?.remaining ?? 0);
  const status = remainingTotal > 0 ? 'partial' : 'received';
  await db.query(`UPDATE purchase_orders SET status = $1 WHERE id = $2`, [status, id]);
  await audit({ restaurantId, branchId: order.branch_id, actorId: req.ctx.user?.id, action: 'purchase_order.received', entity: 'purchase_order', entityId: id, after: { status, received: updates.length }, req });
  ok(res, (await loadPurchaseOrders(restaurantId, id))[0]);
}));

/* ---------------------------------- recipes -------------------------------- */
inventoryRouter.get('/recipes', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const menuItemId = typeof req.query.menuItemId === 'string' && req.query.menuItemId ? parseId(req.query.menuItemId, 'menuItemId') : null;
  const rows = await getDb().query(
    `SELECT r.id, r.menu_item_id, mi.name AS menu_item_name, mi.base_price, r.ingredient_id, i.name AS ingredient_name,
            i.unit AS ingredient_unit, i.cost_per_unit, r.quantity::text AS quantity, r.unit, r.waste_percent::text AS waste_percent
       FROM recipes r JOIN menu_items mi ON mi.id = r.menu_item_id JOIN ingredients i ON i.id = r.ingredient_id
      WHERE r.restaurant_id = $1 AND ($2::uuid IS NULL OR r.menu_item_id = $2)
      ORDER BY mi.name, i.name`,
    [restaurantId, menuItemId],
  );
  ok(res, rows.rows.map((r: any) => ({
    id: r.id, menuItemId: r.menu_item_id, menuItemName: r.menu_item_name, ingredientId: r.ingredient_id,
    ingredientName: r.ingredient_name, quantity: Number(r.quantity), unit: r.unit, ingredientUnit: r.ingredient_unit,
    wastePercent: Number(r.waste_percent), costPerUnit: Number(r.cost_per_unit),
    costContribution: Math.round(Number(r.quantity) * (1 + Number(r.waste_percent) / 100) * Number(r.cost_per_unit)),
  })));
}));

const recipeSchema = z.object({
  menuItemId: z.string().uuid(),
  ingredientId: z.string().uuid(),
  quantity: z.number().positive().max(100_000),
  unit: z.string().trim().min(1).max(20).optional(),
  wastePercent: z.number().min(0).max(100).default(0),
  costPerUnit: z.number().int().min(0).max(100_000_000).optional(),
});

inventoryRouter.post('/recipes', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = recipeSchema.parse(req.body);
  const db = getDb();
  const [menuItem, ingredient] = await Promise.all([
    db.query(`SELECT id FROM menu_items WHERE id = $1 AND restaurant_id = $2`, [input.menuItemId, restaurantId]),
    db.query<{ unit: string }>(`SELECT unit FROM ingredients WHERE id = $1 AND restaurant_id = $2`, [input.ingredientId, restaurantId]),
  ]);
  if (!menuItem.rows.length) throw errors.badRequest('Menu item not found for this restaurant');
  if (!ingredient.rows[0]) throw errors.badRequest('Ingredient not found for this restaurant');
  const inserted = await db.query(
    `INSERT INTO recipes (restaurant_id, menu_item_id, ingredient_id, quantity, unit, waste_percent)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (menu_item_id, ingredient_id) DO UPDATE SET quantity = $4, unit = $5, waste_percent = $6
     RETURNING id, menu_item_id, ingredient_id, quantity::text AS quantity, unit, waste_percent::text AS waste_percent`,
    [restaurantId, input.menuItemId, input.ingredientId, input.quantity, input.unit ?? ingredient.rows[0].unit, input.wastePercent],
  );
  if (input.costPerUnit !== undefined) {
    await db.query(`UPDATE ingredients SET cost_per_unit = $1 WHERE id = $2 AND restaurant_id = $3`, [input.costPerUnit, input.ingredientId, restaurantId]);
  }
  const row = inserted.rows[0] as any;
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'recipe.saved', entity: 'recipe', entityId: row.id, after: { menuItemId: input.menuItemId, ingredientId: input.ingredientId, quantity: input.quantity }, req });
  ok(res, {
    id: row.id, menuItemId: row.menu_item_id, ingredientId: row.ingredient_id, quantity: Number(row.quantity),
    unit: row.unit, wastePercent: Number(row.waste_percent),
  }, 201);
}));

inventoryRouter.delete('/recipes/:id', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const id = parseId(req.params.id, 'recipe id');
  const deleted = await getDb().query(`DELETE FROM recipes WHERE id = $1 AND restaurant_id = $2 RETURNING id`, [id, restaurantId]);
  if (!deleted.rows[0]) throw errors.notFound('Recipe entry not found');
  await audit({ restaurantId, actorId: req.ctx.user?.id, action: 'recipe.deleted', entity: 'recipe', entityId: id, req });
  ok(res, { deleted: true, id });
}));

/* --------------------------------- wastage --------------------------------- */
inventoryRouter.post('/wastage', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    ingredientId: z.string().uuid(),
    quantity: z.number().positive().max(1_000_000),
    reason: z.string().trim().min(1).max(300),
    branchId: z.string().uuid().nullable().optional(),
  }).parse(req.body);
  const branchId = resolveBranch(req, input.branchId ?? null);
  const db = getDb();
  const result = await upsertStockMovement({
    restaurantId, branchId, ingredientId: input.ingredientId, movementType: 'wastage', delta: -input.quantity,
    referenceType: 'wastage', note: input.reason, actorId: req.ctx.user?.id,
  });
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO wastage (restaurant_id, branch_id, ingredient_id, quantity, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [restaurantId, branchId, input.ingredientId, input.quantity, input.reason, req.ctx.user?.id ?? null],
  );
  if (result.low) {
    const name = await db.query<{ name: string }>('SELECT name FROM ingredients WHERE id = $1', [input.ingredientId]);
    realtime.publish(`tenant:${restaurantId}`, 'inventory.low', {
      ingredientId: input.ingredientId, ingredient: name.rows[0]?.name, branchId, quantity: result.quantity, minQuantity: result.minQuantity,
    });
  }
  await audit({ restaurantId, branchId, actorId: req.ctx.user?.id, action: 'wastage.recorded', entity: 'wastage', entityId: inserted.rows[0]!.id, after: input, req });
  ok(res, {
    id: inserted.rows[0]!.id, ingredientId: input.ingredientId, quantity: input.quantity, reason: input.reason,
    branchId, remainingStock: result.quantity,
  }, 201);
}));

/* -------------------------------- transfers -------------------------------- */
inventoryRouter.post('/transfers', canWrite, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const input = z.object({
    fromBranchId: z.string().uuid().optional(),
    toBranchId: z.string().uuid(),
    ingredientId: z.string().uuid(),
    quantity: z.number().positive().max(1_000_000),
    note: z.string().trim().max(300).optional(),
  }).parse(req.body);
  const fromBranchId = resolveBranch(req, input.fromBranchId ?? null);
  assertBranchAllowed(req, input.toBranchId);
  if (fromBranchId === input.toBranchId) throw errors.badRequest('Source and destination branches must be different');
  await assertBranchInRestaurant(input.toBranchId, restaurantId);
  const db = getDb();
  await upsertStockMovement({
    restaurantId, branchId: fromBranchId, ingredientId: input.ingredientId, movementType: 'transfer_out', delta: -input.quantity,
    referenceType: 'transfer', note: input.note ?? `Transfer to branch ${input.toBranchId}`, actorId: req.ctx.user?.id,
  });
  const destination = await upsertStockMovement({
    restaurantId, branchId: input.toBranchId, ingredientId: input.ingredientId, movementType: 'transfer_in', delta: input.quantity,
    referenceType: 'transfer', note: input.note ?? `Transfer from branch ${fromBranchId}`, actorId: req.ctx.user?.id,
  });
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO stock_transfers (restaurant_id, from_branch_id, to_branch_id, ingredient_id, quantity, status, created_by)
     VALUES ($1,$2,$3,$4,$5,'received',$6) RETURNING id`,
    [restaurantId, fromBranchId, input.toBranchId, input.ingredientId, input.quantity, req.ctx.user?.id ?? null],
  );
  await audit({ restaurantId, branchId: fromBranchId, actorId: req.ctx.user?.id, action: 'stock.transferred', entity: 'stock_transfer', entityId: inserted.rows[0]!.id, after: { ...input, fromBranchId }, req });
  ok(res, {
    id: inserted.rows[0]!.id, fromBranchId, toBranchId: input.toBranchId, ingredientId: input.ingredientId,
    quantity: input.quantity, status: 'received', destinationStock: destination.quantity,
  }, 201);
}));

/* --------------------------------- forecast -------------------------------- */
inventoryRouter.get('/forecast', canRead, asyncHandler(async (req, res) => {
  const restaurantId = requireRestaurant(req);
  const branchId = resolveBranch(req);
  const days = Math.min(60, Math.max(1, Number(req.query.days ?? 7) || 7));
  const rows = await getDb().query(
    `SELECT i.id, i.name, i.unit, i.cost_per_unit,
            COALESCE(st.quantity, 0)::text AS current_qty, COALESCE(st.min_quantity, 0)::text AS min_qty,
            COALESCE(c.consumed, 0)::text AS consumed_30
       FROM ingredients i
       LEFT JOIN inventory st ON st.ingredient_id = i.id AND st.branch_id = $2
       LEFT JOIN (
         SELECT ingredient_id, COALESCE(SUM(ABS(quantity)), 0) AS consumed
           FROM stock_movements
          WHERE restaurant_id = $1 AND branch_id = $2 AND movement_type IN ('consumption','wastage')
            AND created_at >= now() - interval '30 days'
          GROUP BY ingredient_id
       ) c ON c.ingredient_id = i.id
      WHERE i.restaurant_id = $1 AND i.active = true
      ORDER BY i.name`,
    [restaurantId, branchId],
  );
  let totalEstimatedCost = 0;
  const ingredients = rows.rows.map((r: any) => {
    const currentQty = Number(r.current_qty ?? 0);
    const minQty = Number(r.min_qty ?? 0);
    const avgDailyUsage = Number(r.consumed_30 ?? 0) / 30;
    const daysUntilStockout = avgDailyUsage > 0.0001 ? currentQty / avgDailyUsage : null;
    const targetStock = avgDailyUsage * days + minQty;
    const suggestedOrderQty = Math.max(0, Math.ceil((targetStock - currentQty) * 1000) / 1000);
    const estimatedCost = Math.round(suggestedOrderQty * Number(r.cost_per_unit ?? 0));
    totalEstimatedCost += estimatedCost;
    let urgency: 'critical' | 'soon' | 'ok' | 'low' = 'ok';
    if (daysUntilStockout !== null && daysUntilStockout <= 2) urgency = 'critical';
    else if (daysUntilStockout !== null && daysUntilStockout <= days) urgency = 'soon';
    else if (currentQty <= minQty) urgency = 'low';
    return {
      ingredientId: r.id, name: r.name, unit: r.unit, currentQty, minQuantity: minQty,
      consumedLast30Days: Number(r.consumed_30 ?? 0), avgDailyUsage: Math.round(avgDailyUsage * 1000) / 1000,
      daysUntilStockout: daysUntilStockout === null ? null : Math.round(daysUntilStockout * 10) / 10,
      suggestedOrderQty, costPerUnit: Number(r.cost_per_unit ?? 0), estimatedCost, urgency,
    };
  });
  ok(res, {
    days, windowDays: 30, generatedAt: new Date().toISOString(),
    summary: {
      totalIngredients: ingredients.length,
      critical: ingredients.filter((i) => i.urgency === 'critical').length,
      soon: ingredients.filter((i) => i.urgency === 'soon').length,
      low: ingredients.filter((i) => i.urgency === 'low').length,
      totalEstimatedCost,
    },
    ingredients,
  });
}));
