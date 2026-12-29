import { randomUUID } from 'node:crypto';
import type {
  CreateOrderInput, DietaryTag, DishStatus, MoneyBreakdown, OrderLineInput, OrderSource,
  OrderStatus, OrderView, PaymentMethod, ServiceType,
} from '@restro/shared';
import { getDb } from '../db/index.js';
import { audit } from './audit.js';
import { errors } from './errors.js';
import { calcTotals } from './money.js';
import { notify } from './notifications.js';
import { processPayment } from './payments.js';
import { realtime } from './realtime.js';

export interface CreateOrderParams {
  restaurantId: string;
  branchId: string;
  tableId?: string | null;
  customerId?: string | null;
  customerPhone?: string | null;
  customerName?: string | null;
  guestId?: string | null;
  source: OrderSource;
  serviceType: ServiceType;
  lines: OrderLineInput[];
  couponCode?: string | null;
  discountAmount?: number;
  paymentMethod?: PaymentMethod;
  payAtCounter?: boolean;
  notes?: string | null;
  createdBy?: string | null;
  idempotencyKey: string;
}

interface PricedLine {
  input: OrderLineInput;
  menuItemId: string;
  name: string;
  variantName: string | null;
  unitPrice: number;
  optionPrice: number;
  lineTotal: number;
  dietary: DietaryTag[];
  allergens: string[];
  stationId: string | null;
  prepSeconds: number;
  options: { choiceId: string | null; name: string; priceDelta: number }[];
}

const jsonArray = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];

function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (from === to) return;
  if (from === 'cancelled' || from === 'completed') throw errors.unprocessable(`Cannot change a ${from} order`);
  const flow: OrderStatus[] = ['new', 'accepted', 'preparing', 'ready', 'served', 'completed'];
  if (to === 'cancelled') return;
  if (flow.indexOf(to) < flow.indexOf(from)) throw errors.unprocessable(`Invalid status change ${from} -> ${to}`);
}

export async function createOrder(params: CreateOrderParams): Promise<OrderView> {
  const db = getDb();
  if (!params.lines?.length) throw errors.badRequest('Add at least one item to the order');
  if (params.lines.length > 100) throw errors.badRequest('Too many items in one order');
  for (const line of params.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 50) throw errors.badRequest('Invalid item quantity');
  }

  const branchRow = await db.query<{ code: string; tax_configuration: Record<string, unknown> }>(
    `SELECT code, tax_configuration FROM branches WHERE id = $1 AND restaurant_id = $2`,
    [params.branchId, params.restaurantId],
  );
  const branch = branchRow.rows[0];
  if (!branch) throw errors.forbidden('Branch not found for this restaurant');
  if (params.tableId) {
    const table = await db.query('SELECT id FROM tables WHERE id = $1 AND branch_id = $2 AND is_active = true', [params.tableId, params.branchId]);
    if (!table.rows.length) throw errors.badRequest('Table is not valid for this branch');
  }

  const itemIds = [...new Set(params.lines.map((l) => l.menuItemId))];
  const itemRows = await db.query<{
    id: string; name: string; base_price: number; available: boolean; dietary: unknown; allergens: unknown;
    station_id: string | null; prep_minutes: number;
  }>(`SELECT id, name, base_price, available, dietary, allergens, station_id, prep_minutes
        FROM menu_items WHERE id = ANY($1::uuid[]) AND branch_id = $2`, [itemIds, params.branchId]);
  const itemMap = new Map(itemRows.rows.map((r) => [r.id, r]));
  if (itemMap.size !== itemIds.length) throw errors.badRequest('One or more menu items are unavailable');

  const variantIds = params.lines.map((l) => l.variantId).filter(Boolean) as string[];
  const variantRows = variantIds.length
    ? await db.query<{ id: string; menu_item_id: string; name: string; price_delta: number; available: boolean }>(
        `SELECT id, menu_item_id, name, price_delta, available FROM menu_variants WHERE id = ANY($1::uuid[])`, [variantIds],
      )
    : { rows: [] };
  const variantMap = new Map(variantRows.rows.map((r) => [r.id, r]));

  const choiceIds = [...new Set(params.lines.flatMap((l) => l.optionChoiceIds ?? []))];
  const choiceRows = choiceIds.length
    ? await db.query<{
        id: string; option_group_id: string; name: string; price_delta: number; available: boolean; dietary: unknown;
      }>(`SELECT id, option_group_id, name, price_delta, available, dietary FROM option_choices WHERE id = ANY($1::uuid[])`, [choiceIds])
    : { rows: [] };
  const choiceMap = new Map(choiceRows.rows.map((r) => [r.id, r]));

  const groupRows = await db.query<{
    id: string; menu_item_id: string; name: string; required: boolean; min_selections: number; max_selections: number;
  }>(`SELECT id, menu_item_id, name, required, min_selections, max_selections FROM option_groups WHERE menu_item_id = ANY($1::uuid[])`, [itemIds]);
  const groupsByItem = new Map<string, typeof groupRows.rows>();
  for (const group of groupRows.rows) {
    const list = groupsByItem.get(group.menu_item_id) ?? [];
    list.push(group);
    groupsByItem.set(group.menu_item_id, list);
  }

  const priced: PricedLine[] = params.lines.map((line) => {
    const item = itemMap.get(line.menuItemId)!;
    if (!item.available) throw errors.unprocessable(`${item.name} is currently unavailable`);
    const variant = line.variantId ? variantMap.get(line.variantId) : undefined;
    if (line.variantId && (!variant || variant.menu_item_id !== item.id || !variant.available)) throw errors.badRequest('Invalid variant selected');
    const selected = (line.optionChoiceIds ?? []).map((id) => {
      const choice = choiceMap.get(id);
      if (!choice || !choice.available) throw errors.badRequest('Invalid option selected');
      const group = groupRows.rows.find((g) => g.id === choice.option_group_id);
      if (!group || group.menu_item_id !== item.id) throw errors.badRequest('Option does not belong to this item');
      return { choice, group };
    });
    for (const group of groupsByItem.get(item.id) ?? []) {
      const count = selected.filter((s) => s.group.id === group.id).length;
      if (group.required && count < group.min_selections) throw errors.badRequest(`${group.name} requires ${group.min_selections} selection(s)`);
      if (count > group.max_selections) throw errors.badRequest(`Too many selections for ${group.name}`);
    }
    const optionPrice = selected.reduce((sum, s) => sum + s.choice.price_delta, 0);
    const unitPrice = item.base_price + (variant?.price_delta ?? 0) + optionPrice;
    const dietary = new Set<DietaryTag>(jsonArray(item.dietary) as DietaryTag[]);
    selected.forEach((s) => jsonArray(s.choice.dietary).forEach((d) => dietary.add(d as DietaryTag)));
    return {
      input: line,
      menuItemId: item.id,
      name: item.name,
      variantName: variant?.name ?? null,
      unitPrice,
      optionPrice,
      lineTotal: unitPrice * line.quantity,
      dietary: [...dietary],
      allergens: jsonArray(item.allergens),
      stationId: item.station_id,
      prepSeconds: item.prep_minutes * 60,
      options: selected.map((s) => ({ choiceId: s.choice.id, name: s.choice.name, priceDelta: s.choice.price_delta })),
    };
  });

  const subtotal = priced.reduce((sum, line) => sum + line.lineTotal, 0);
  let discount = Math.max(0, Math.round(params.discountAmount ?? 0));
  let couponId: string | null = null;
  if (params.couponCode) {
    const coupon = await db.query<{
      id: string; type: string; value: number; min_order: number; max_discount: number | null; usage_limit: number | null; used_count: number;
    }>(
      `SELECT id, type, value, min_order, max_discount, usage_limit, used_count FROM coupons
        WHERE restaurant_id = $1 AND upper(code) = upper($2) AND active = true
          AND (branch_id IS NULL OR branch_id = $3)
          AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())
          AND (usage_limit IS NULL OR used_count < usage_limit) AND min_order <= $4`,
      [params.restaurantId, params.couponCode, params.branchId, subtotal],
    );
    const row = coupon.rows[0];
    if (!row) throw errors.unprocessable('Coupon is invalid, expired or not applicable');
    discount = row.type === 'percent' ? Math.round((subtotal * row.value) / 100) : row.value;
    if (row.max_discount != null) discount = Math.min(discount, row.max_discount);
    discount = Math.min(subtotal, discount);
    couponId = row.id;
  }
  discount = Math.min(subtotal, discount);

  const taxBps = Number(branch.tax_configuration?.taxBps ?? 500);
  const serviceChargeBps = Number(branch.tax_configuration?.serviceChargeBps ?? 0);
  const totals: MoneyBreakdown = calcTotals({
    subtotal, discount, taxBps, serviceChargeBps, roundOff: branch.tax_configuration?.roundOff !== false,
  });

  const lowStock: { ingredientId: string; ingredient: string }[] = [];
  const order = await db.transaction(async (tx) => {
    if (couponId) await tx.query('UPDATE coupons SET used_count = used_count + 1 WHERE id = $1', [couponId]);
    const sequence = await tx.query<{ nextval: string }>("SELECT nextval('order_no_seq')::text AS nextval");
    const orderNo = `${branch.code}-${sequence.rows[0]!.nextval}`;
    const publicId = randomUUID();
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO orders
        (restaurant_id, branch_id, table_id, order_no, public_id, service_type, source, status, payment_status,
         customer_id, guest_id, customer_name, customer_phone, notes, subtotal, discount, taxable, tax,
         service_charge, rounding, total, coupon_code, idempotency_key, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'new','pending',$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       RETURNING id`,
      [
        params.restaurantId, params.branchId, params.tableId ?? null, orderNo, publicId, params.serviceType, params.source,
        params.customerId ?? null, params.guestId ?? null, params.customerName ?? null, params.customerPhone ?? null,
        params.notes ?? null, totals.subtotal, totals.discount, totals.taxable, totals.tax, totals.serviceCharge,
        totals.rounding, totals.total, params.couponCode ?? null, params.idempotencyKey, params.createdBy ?? null,
      ],
    );
    const orderId = inserted.rows[0]!.id;

    for (const line of priced) {
      const itemInsert = await tx.query<{ id: string }>(
        `INSERT INTO order_items
          (order_id, menu_item_id, variant_id, name_snapshot, variant_name, quantity, unit_price, option_price,
           line_total, instructions, dietary, allergens, status, station_id, prep_seconds, guest_id, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'new',$13,$14,$15,now()) RETURNING id`,
        [
          orderId, line.menuItemId, line.input.variantId ?? null, line.name, line.variantName, line.input.quantity,
          line.unitPrice, line.optionPrice, line.lineTotal, line.input.instructions ?? null,
          JSON.stringify(line.dietary), JSON.stringify(line.allergens), line.stationId, line.prepSeconds, line.input.guestId ?? params.guestId ?? null,
        ],
      );
      for (const option of line.options) {
        await tx.query(`INSERT INTO order_item_options (order_item_id, choice_id, name_snapshot, price_delta) VALUES ($1,$2,$3,$4)`,
          [itemInsert.rows[0]!.id, option.choiceId, option.name, option.priceDelta]);
      }
    }

    await tx.query(`INSERT INTO order_status_history (order_id, from_status, to_status, actor_type) VALUES ($1,NULL,'new',$2)`,
      [orderId, params.source === 'qr' ? 'customer' : 'staff']);

    const recipeRows = await tx.query<{
      menu_item_id: string; ingredient_id: string; quantity: string; waste_percent: string; name: string;
    }>(
      `SELECT r.menu_item_id, r.ingredient_id, r.quantity::text, r.waste_percent::text, i.name
         FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
        WHERE r.menu_item_id = ANY($1::uuid[]) AND r.restaurant_id = $2`,
      [itemIds, params.restaurantId],
    );
    for (const recipe of recipeRows.rows) {
      const qty = priced.filter((p) => p.menuItemId === recipe.menu_item_id).reduce((sum, p) => sum + p.input.quantity, 0);
      const consumed = Number(recipe.quantity) * qty * (1 + Number(recipe.waste_percent) / 100);
      const stock = await tx.query<{ id: string; quantity: string; min_quantity: string }>(
        `SELECT id, quantity::text, min_quantity::text FROM inventory WHERE branch_id = $1 AND ingredient_id = $2`,
        [params.branchId, recipe.ingredient_id],
      );
      if (!stock.rows[0]) continue;
      const remaining = Math.max(0, Number(stock.rows[0].quantity) - consumed);
      await tx.query('UPDATE inventory SET quantity = $1, updated_at = now() WHERE id = $2', [remaining, stock.rows[0].id]);
      await tx.query(
        `INSERT INTO stock_movements (restaurant_id, branch_id, ingredient_id, movement_type, quantity, reference_type, reference_id, note)
         VALUES ($1,$2,$3,'consumption',$4,'order',$5,$6)`,
        [params.restaurantId, params.branchId, recipe.ingredient_id, -consumed, orderId, `Auto deduction for order ${orderNo}`],
      );
      if (remaining < Number(stock.rows[0].min_quantity)) lowStock.push({ ingredientId: recipe.ingredient_id, ingredient: recipe.name });
    }
    if (params.serviceType === 'dine_in' && params.tableId) {
      await tx.query(`UPDATE tables SET status = 'occupied' WHERE id = $1`, [params.tableId]);
    }
    return orderId;
  });

  if (!params.payAtCounter && params.paymentMethod) {
    await processPayment({
      restaurantId: params.restaurantId,
      branchId: params.branchId,
      orderId: order,
      amount: totals.total,
      method: params.paymentMethod,
      createdBy: params.createdBy ?? null,
      customerId: params.customerId ?? null,
      customerPhone: params.customerPhone ?? null,
      guestId: params.guestId ?? null,
      metadata: { source: params.source, orderNo: `${branch.code}-${order}` },
    });
  }

  const view = await getOrderView(order);
  await audit({
    restaurantId: params.restaurantId, branchId: params.branchId, actorId: params.createdBy,
    actorType: params.source === 'qr' ? 'customer' : 'staff',
    action: 'order.created', entity: 'order', entityId: order, after: { orderNo: view?.orderNo, total: totals.total, source: params.source },
  });
  realtime.publish(
    [`tenant:${params.restaurantId}`, `branch:${params.branchId}`, 'public'],
    'order.created',
    { orderId: order, orderNo: view?.orderNo, tableCode: view?.tableCode, source: params.source, status: 'new' },
  );
  realtime.publish(`kitchen:${params.branchId}`, 'kitchen.new', { orderId: order, branchId: params.branchId });
  if (params.guestId) realtime.publish(`qr:${params.guestId}`, 'order.created', { orderId: order, orderNo: view?.orderNo, status: 'new' });

  await notify({
    restaurantId: params.restaurantId, branchId: params.branchId,
    customerId: params.customerId ?? null, guestId: params.guestId ?? null, phone: params.customerPhone ?? null,
    template: 'order_confirmed', title: 'Order confirmed',
    body: `Your order ${view?.orderNo ?? ''} has been received. Estimated preparation time: ${view?.estimateMinutes ?? 15} minutes.`,
    data: { orderId: order, orderNo: view?.orderNo, total: totals.total, publicId: view?.publicId },
    channels: ['in_app', ...(params.customerPhone ? (['whatsapp'] as const) : [])],
  });
  await notify({
    restaurantId: params.restaurantId, branchId: params.branchId,
    template: 'kitchen.new_order', title: 'New kitchen order',
    body: `New order ${view?.orderNo ?? ''}${view?.tableCode ? ` — Table ${view.tableCode}` : ''} received.`,
    data: { orderId: order, orderNo: view?.orderNo, tableCode: view?.tableCode },
    channels: ['in_app', 'browser'],
  });
  for (const item of lowStock) {
    realtime.publish(`tenant:${params.restaurantId}`, 'inventory.low', { ingredientId: item.ingredientId, ingredient: item.ingredient, branchId: params.branchId });
  }
  return view!;
}

export async function getOrderView(orderId: string): Promise<OrderView | null> {
  const db = getDb();
  const rows = await db.query<Record<string, unknown>>(
    `SELECT o.*, t.code AS table_code
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id
      WHERE o.id = $1`,
    [orderId],
  );
  const row = rows.rows[0];
  if (!row) return null;
  const lines = await db.query<Record<string, unknown>>(
    `SELECT oi.*, COALESCE(json_aggregate.options, '[]'::json) AS options
       FROM order_items oi
       LEFT JOIN (
         SELECT order_item_id, json_agg(json_build_object('name', name_snapshot, 'priceDelta', price_delta)) AS options
         FROM order_item_options GROUP BY order_item_id
       ) json_aggregate ON json_aggregate.order_item_id = oi.id
      WHERE oi.order_id = $1 ORDER BY oi.created_at, oi.id`,
    [orderId],
  );
  const estimate = Math.max(5, Math.ceil(lines.rows.reduce((max, l) => Math.max(max, Number(l.prep_seconds ?? 600)), 600) / 60));
  return {
    id: String(row.id),
    publicId: String(row.public_id),
    orderNo: String(row.order_no),
    restaurantId: String(row.restaurant_id),
    branchId: String(row.branch_id),
    tableId: row.table_id ? String(row.table_id) : null,
    tableCode: row.table_code ? String(row.table_code) : null,
    serviceType: row.service_type as ServiceType,
    source: row.source as OrderSource,
    status: row.status as OrderStatus,
    paymentStatus: String(row.payment_status) as OrderView['paymentStatus'],
    guestId: row.guest_id ? String(row.guest_id) : null,
    customerId: row.customer_id ? String(row.customer_id) : null,
    customerName: row.customer_name ? String(row.customer_name) : null,
    totals: {
      subtotal: Number(row.subtotal), discount: Number(row.discount), taxable: Number(row.taxable),
      tax: Number(row.tax), serviceCharge: Number(row.service_charge), rounding: Number(row.rounding), total: Number(row.total),
    },
    lines: lines.rows.map((l) => ({
      id: String(l.id),
      menuItemId: String(l.menu_item_id),
      name: String(l.name_snapshot),
      variantName: l.variant_name ? String(l.variant_name) : null,
      quantity: Number(l.quantity),
      unitPrice: Number(l.unit_price),
      lineTotal: Number(l.line_total),
      instructions: l.instructions ? String(l.instructions) : null,
      dietary: (l.dietary as DietaryTag[]) ?? [],
      status: l.status as DishStatus,
      stationId: l.station_id ? String(l.station_id) : null,
      prepMinutes: Math.round(Number(l.prep_seconds ?? 600) / 60),
      options: Array.isArray(l.options) ? l.options : [],
    })),
    createdAt: new Date(String(row.created_at)).toISOString(),
    acceptedAt: row.accepted_at ? new Date(String(row.accepted_at)).toISOString() : null,
    readyAt: row.ready_at ? new Date(String(row.ready_at)).toISOString() : null,
    completedAt: row.completed_at ? new Date(String(row.completed_at)).toISOString() : null,
    estimateMinutes: estimate,
  };
}

export async function updateOrderStatus(input: {
  orderId: string; restaurantId: string; branchId: string; to: OrderStatus;
  actorId?: string | null; actorType?: string; note?: string | null; guestNotify?: boolean;
}): Promise<OrderView> {
  const db = getDb();
  const current = await db.query<{ status: OrderStatus; customer_phone: string | null; customer_id: string | null; guest_id: string | null; order_no: string }>(
    `SELECT status, customer_phone, customer_id, guest_id, order_no FROM orders WHERE id = $1 AND restaurant_id = $2`,
    [input.orderId, input.restaurantId],
  );
  const row = current.rows[0];
  if (!row) throw errors.notFound('Order not found');
  assertTransition(row.status, input.to);
  const timestampField: Partial<Record<OrderStatus, string>> = {
    accepted: 'accepted_at', ready: 'ready_at', served: 'served_at', completed: 'completed_at', cancelled: 'cancelled_at',
  };
  const field = timestampField[input.to];
  await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE orders SET status = $1, updated_at = now()${field ? `, ${field} = now()` : ''} WHERE id = $2`,
      [input.to, input.orderId],
    );
    await tx.query(
      `INSERT INTO order_status_history (order_id, from_status, to_status, actor_id, actor_type, note)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [input.orderId, row.status, input.to, input.actorId ?? null, input.actorType ?? 'staff', input.note ?? null],
    );
    if (input.to === 'completed' || input.to === 'cancelled') {
      const tables = await tx.query<{ table_id: string | null }>('SELECT table_id FROM orders WHERE id = $1', [input.orderId]);
      if (tables.rows[0]?.table_id) await tx.query(`UPDATE tables SET status = 'available' WHERE id = $1`, [tables.rows[0].table_id]);
    }
  });

  const messages: Partial<Record<OrderStatus, string>> = {
    accepted: 'The kitchen has accepted your order.',
    preparing: 'Your order is now being prepared.',
    ready: 'Your order is ready!',
    served: 'Your order has been served. Enjoy your meal!',
    completed: 'Thank you for dining with us. We hope you enjoyed it.',
    cancelled: 'Your order was cancelled. Please contact staff if you need help.',
  };
  if (input.guestNotify !== false && messages[input.to]) {
    await notify({
      restaurantId: input.restaurantId, branchId: input.branchId,
      customerId: row.customer_id ?? null, guestId: row.guest_id ?? null, phone: row.customer_phone ?? null,
      template: `order_${input.to}`, title: `Order ${row.order_no} ${input.to}`,
      body: messages[input.to]!, data: { orderId: input.orderId, status: input.to },
      channels: ['in_app', ...(row.customer_phone ? (['whatsapp'] as const) : [])],
    });
  }
  await audit({ restaurantId: input.restaurantId, branchId: input.branchId, actorId: input.actorId, action: 'order.status', entity: 'order', entityId: input.orderId, before: { status: row.status }, after: { status: input.to } });
  realtime.publish(
    [`order:${input.orderId}`, `tenant:${input.restaurantId}`, `branch:${input.branchId}`, `kitchen:${input.branchId}`],
    'order.status', { orderId: input.orderId, status: input.to, from: row.status, at: new Date().toISOString() },
  );
  if (row.guest_id) realtime.publish(`qr:${row.guest_id}`, 'order.status', { orderId: input.orderId, status: input.to });
  return (await getOrderView(input.orderId))!;
}

export async function updateItemStatus(input: {
  itemId: string; restaurantId: string; branchId: string; to: DishStatus;
  actorId?: string | null; unavailable?: boolean;
}): Promise<void> {
  const db = getDb();
  const item = await db.query<{ id: string; order_id: string; status: DishStatus; name_snapshot: string }>(
    `SELECT oi.id, oi.order_id, oi.status, oi.name_snapshot, o.restaurant_id
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE oi.id = $1 AND o.restaurant_id = $2`,
    [input.itemId, input.restaurantId],
  );
  const row = item.rows[0];
  if (!row) throw errors.notFound('Order item not found');
  const field = input.to === 'preparing' ? 'started_at' : input.to === 'ready' ? 'ready_at' : input.to === 'served' ? 'served_at' : null;
  await db.query(
    `UPDATE order_items SET status = $1${field ? `, ${field} = COALESCE(${field}, now())` : ''} WHERE id = $2`,
    [input.to, input.itemId],
  );
  if (input.unavailable) {
    await db.query(`INSERT INTO suspicious_activities (restaurant_id, branch_id, kind, subject, details, severity)
      VALUES ($1,$2,'item_unavailable',$3,$4,20)`, [input.restaurantId, input.branchId, row.name_snapshot, JSON.stringify({ itemId: input.itemId, orderId: row.order_id })]);
  }
  const remaining = await db.query<{ status: string }>('SELECT status FROM order_items WHERE order_id = $1', [row.order_id]);
  await audit({ restaurantId: input.restaurantId, branchId: input.branchId, actorId: input.actorId, action: input.unavailable ? 'item.unavailable' : 'item.status', entity: 'order_item', entityId: input.itemId, before: { status: row.status }, after: { status: input.to } });
  realtime.publish(
    [`order:${row.order_id}`, `kitchen:${input.branchId}`, `tenant:${input.restaurantId}`],
    'item.status', { itemId: input.itemId, orderId: row.order_id, status: input.to, unavailable: Boolean(input.unavailable) },
  );

  const statuses = remaining.rows.map((r) => r.status);
  const active = statuses.filter((s) => s !== 'cancelled');
  if (active.length && active.every((s) => s === 'ready')) await updateOrderStatus({ orderId: row.order_id, restaurantId: input.restaurantId, branchId: input.branchId, to: 'ready', actorId: input.actorId, actorType: 'kitchen' });
  else if (active.length && active.every((s) => s === 'served')) await updateOrderStatus({ orderId: row.order_id, restaurantId: input.restaurantId, branchId: input.branchId, to: 'served', actorId: input.actorId, actorType: 'kitchen' });
}

export { processPayment };
