import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import qrcode from 'qrcode';
import { z } from 'zod';
import type { DietaryTag, ServiceType } from '@restro/shared';
import { signOrderToken } from '../../core/auth.js';
import { getDb } from '../../db/index.js';
import { errors } from '../../core/errors.js';
import { asyncHandler, ok } from '../../core/http.js';
import { createOrder, getOrderView } from '../../core/orders.js';
import { idempotent } from '../../core/idempotency.js';

export const kioskRouter = Router();

const serviceTypeSchema = z.enum(['dine_in', 'takeaway', 'delivery']);
const lineSchema = z.object({
  menuItemId: z.string().uuid(),
  variantId: z.string().uuid().nullish(),
  quantity: z.number().int().min(1).max(50),
  optionChoiceIds: z.array(z.string().uuid()).max(20).default([]),
  instructions: z.string().trim().max(1000).nullish(),
});
const orderSchema = z.object({
  branchId: z.string().uuid(),
  serviceType: serviceTypeSchema,
  tableId: z.string().uuid().nullish(),
  lines: z.array(lineSchema).min(1).max(100),
  customerName: z.string().trim().max(120).nullish(),
  customerPhone: z.string().trim().max(30).nullish(),
  notes: z.string().trim().max(1000).nullish(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const jsonArray = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];

kioskRouter.get('/branches', asyncHandler(async (_req, res) => {
  const rows = await getDb().query<Record<string, unknown>>(
    `SELECT b.id, b.code, b.name, b.address, r.name AS restaurant_name, r.logo_url, r.currency
       FROM branches b JOIN restaurants r ON r.id = b.restaurant_id
      WHERE b.is_active = true AND r.status = 'approved'
      ORDER BY r.name, b.name`,
  );
  ok(res, rows.rows.map((row) => ({
    id: row.id, code: row.code, name: row.name, address: row.address ?? {},
    restaurantName: row.restaurant_name, logoUrl: row.logo_url, currency: row.currency,
  })));
}));

kioskRouter.get('/bootstrap', asyncHandler(async (req, res) => {
  const branchId = z.string().uuid().parse(req.query.branchId);
  const db = getDb();
  const branch = await db.query<{ restaurant_id: string }>(
    `SELECT b.restaurant_id FROM branches b JOIN restaurants r ON r.id = b.restaurant_id
      WHERE b.id = $1 AND b.is_active = true AND r.status = 'approved'`,
    [branchId],
  );
  const restaurantId = branch.rows[0]?.restaurant_id;
  if (!restaurantId) throw errors.notFound('Branch is not active');

  const restaurant = await db.query(
    `SELECT id, name, slug, logo_url, currency, locale, address, phone, email FROM restaurants WHERE id = $1`,
    [restaurantId],
  );
  const branchRow = await db.query(
    `SELECT id, code, name, address, phone, timezone, tax_configuration FROM branches WHERE id = $1`,
    [branchId],
  );
  const categories = await db.query(
    `SELECT id, name, description, image_url, sort_order FROM categories
      WHERE restaurant_id = $1 AND branch_id = $2 AND active = true ORDER BY sort_order, name`,
    [restaurantId, branchId],
  );
  const tables = await db.query(
    `SELECT id, code, label, seats, section FROM tables
      WHERE restaurant_id = $1 AND branch_id = $2 AND is_active = true ORDER BY code`,
    [restaurantId, branchId],
  );
  const items = await db.query<Record<string, unknown>>(
    `SELECT id, category_id, name, description, image_url, base_price, available, dietary, allergens,
            spiciness, prep_minutes, badges, translations, is_combo, sort_order, station_id
       FROM menu_items WHERE restaurant_id = $1 AND branch_id = $2 ORDER BY sort_order, name`,
    [restaurantId, branchId],
  );
  const itemIds = items.rows.map((row) => String(row.id));
  const [variants, groups, choices] = await Promise.all([
    itemIds.length
      ? db.query(`SELECT id, menu_item_id, name, price_delta, available FROM menu_variants WHERE menu_item_id = ANY($1::uuid[]) ORDER BY sort_order`, [itemIds])
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    itemIds.length
      ? db.query(`SELECT id, menu_item_id, name, required, min_selections, max_selections, selection_type, sort_order
                    FROM option_groups WHERE menu_item_id = ANY($1::uuid[]) ORDER BY sort_order`, [itemIds])
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    itemIds.length
      ? db.query<{ id: string; option_group_id: string; name: string; price_delta: number; available: boolean; dietary: unknown; sort_order: number }>(
          `SELECT oc.id, oc.option_group_id, oc.name, oc.price_delta, oc.available, oc.dietary, oc.sort_order
             FROM option_choices oc JOIN option_groups og ON og.id = oc.option_group_id
            WHERE og.menu_item_id = ANY($1::uuid[]) ORDER BY oc.sort_order`, [itemIds])
      : Promise.resolve({ rows: [] as { id: string; option_group_id: string; name: string; price_delta: number; available: boolean; dietary: unknown; sort_order: number }[] }),
  ]);

  const choicesByGroup = new Map<string, typeof choices.rows>();
  for (const choice of choices.rows) {
    const list = choicesByGroup.get(choice.option_group_id) ?? [];
    list.push(choice);
    choicesByGroup.set(choice.option_group_id, list);
  }
  const groupsByItem = new Map<string, typeof groups.rows>();
  for (const group of groups.rows) {
    const key = String(group.menu_item_id);
    const list = groupsByItem.get(key) ?? [];
    list.push(group);
    groupsByItem.set(key, list);
  }
  const variantsByItem = new Map<string, typeof variants.rows>();
  for (const variant of variants.rows) {
    const key = String(variant.menu_item_id);
    const list = variantsByItem.get(key) ?? [];
    list.push(variant);
    variantsByItem.set(key, list);
  }

  ok(res, {
    restaurant: restaurant.rows[0] ?? null,
    branch: branchRow.rows[0] ?? null,
    categories: categories.rows,
    tables: tables.rows,
    items: items.rows.map((item) => ({
      ...item,
      dietary: jsonArray(item.dietary) as DietaryTag[],
      allergens: jsonArray(item.allergens),
      badges: jsonArray(item.badges),
      translations: item.translations ?? {},
      variants: (variantsByItem.get(String(item.id)) ?? []).map((variant) => ({
        id: variant.id, name: variant.name, priceDelta: variant.price_delta, available: variant.available,
      })),
      optionGroups: (groupsByItem.get(String(item.id)) ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        required: group.required,
        min: group.min_selections,
        max: group.max_selections,
        type: group.selection_type,
        choices: (choicesByGroup.get(String(group.id)) ?? []).map((choice) => ({
          id: choice.id,
          name: choice.name,
          priceDelta: choice.price_delta,
          available: choice.available,
          dietary: jsonArray(choice.dietary) as DietaryTag[],
        })),
      })),
    })),
  });
}));

kioskRouter.post('/orders', idempotent('kiosk.order', async (req, res) => {
  const body = orderSchema.parse(req.body);
  const db = getDb();
  const branch = await db.query<{ restaurant_id: string }>(
    `SELECT b.restaurant_id FROM branches b JOIN restaurants r ON r.id = b.restaurant_id
      WHERE b.id = $1 AND b.is_active = true AND r.status = 'approved'`,
    [body.branchId],
  );
  const restaurantId = branch.rows[0]?.restaurant_id;
  if (!restaurantId) throw errors.notFound('Branch is not active');

  if (body.serviceType === 'dine_in' && body.tableId) {
    const table = await db.query(
      'SELECT id FROM tables WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [body.tableId, body.branchId],
    );
    if (!table.rows.length) throw errors.badRequest('Table is not valid for this branch');
  }
  const idempotencyKey = body.idempotencyKey ?? req.get('idempotency-key') ?? randomUUID();
  const view = await createOrder({
    restaurantId,
    branchId: body.branchId,
    tableId: body.tableId ?? null,
    customerName: body.customerName ?? null,
    customerPhone: body.customerPhone ?? null,
    source: 'kiosk',
    serviceType: body.serviceType as ServiceType,
    lines: body.lines.map((line) => ({
      menuItemId: line.menuItemId,
      variantId: line.variantId ?? null,
      quantity: line.quantity,
      optionChoiceIds: line.optionChoiceIds,
      instructions: line.instructions ?? null,
    })),
    notes: body.notes ?? null,
    payAtCounter: true,
    createdBy: null,
    idempotencyKey,
  });
  return { status: 201, body: { success: true, data: view } };
}));

kioskRouter.get('/orders/:id/receipt', asyncHandler(async (req, res) => {
  const orderId = z.string().uuid().parse(req.params.id);
  const view = await getOrderView(orderId);
  if (!view) throw errors.notFound('Order not found');
  const trackingToken = signOrderToken(view.id);
  const [restaurant, branch] = await Promise.all([
    getDb().query('SELECT id, name, logo_url, address, phone, gstin FROM restaurants WHERE id = $1', [view.restaurantId]),
    getDb().query('SELECT id, name, code, address, phone FROM branches WHERE id = $1', [view.branchId]),
  ]);
  const lines = view.lines.map((line) => `${line.quantity} x ${line.name} ${line.lineTotal}`);
  const receiptText = [
    restaurant.rows[0]?.name ?? 'RestroOS',
    branch.rows[0]?.name ?? '',
    view.orderNo,
    ...lines,
    `Total ${view.totals.total}`,
    `Track: ${trackingToken}`,
  ].filter(Boolean).join('\n');
  ok(res, {
    order: view,
    restaurant: restaurant.rows[0] ?? null,
    branch: branch.rows[0] ?? null,
    totalMinor: view.totals.total,
    currency: 'INR',
    trackingToken,
    qrDataUrl: await qrcode.toDataURL(JSON.stringify({ orderId: view.id, token: trackingToken })),
    receiptText,
  });
}));
