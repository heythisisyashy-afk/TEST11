import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { haversineMeters, toMinor } from '@restro/shared';
import { createDatabase, getDb } from '../db/index.js';
import { runMigrations } from '../db/migrate.js';
import { createOrder, getOrderView, updateItemStatus, updateOrderStatus } from '../core/orders.js';
import { calcTotals } from '../core/money.js';
import { AppError } from '../core/errors.js';

beforeAll(async () => {
  await createDatabase();
  await runMigrations();
});

async function seededContext() {
  const db = getDb();
  const restaurant = await db.query<{ id: string }>("SELECT id FROM restaurants WHERE slug = 'spice-route'");
  const branch = await db.query<{ id: string }>("SELECT id FROM branches WHERE restaurant_id = $1 AND code = 'MAIN'", [restaurant.rows[0]!.id]);
  const item = await db.query<{ id: string }>("SELECT id FROM menu_items WHERE branch_id = $1 AND name = 'Paneer Tikka Masala'", [branch.rows[0]!.id]);
  const table = await db.query<{ id: string }>("SELECT id FROM tables WHERE branch_id = $1 AND code = 'T01'", [branch.rows[0]!.id]);
  return {
    restaurantId: restaurant.rows[0]!.id,
    branchId: branch.rows[0]!.id,
    menuItemId: item.rows[0]!.id,
    tableId: table.rows[0]!.id,
  };
}

describe('money and geo helpers', () => {
  it('converts money without float drift', () => {
    expect(toMinor(329)).toBe(32900);
    expect(toMinor('0.1')).toBe(10);
  });

  it('computes tax, discount and round-off server-side', () => {
    const totals = calcTotals({ subtotal: 32900, taxBps: 500, discount: 0, serviceChargeBps: 0 });
    expect(totals.taxable).toBe(32900);
    expect(totals.tax).toBe(1645);
    expect(totals.total).toBe(34500);
    expect(totals.rounding).toBe(-45);
  });

  it('calculates distance for geofencing', () => {
    expect(haversineMeters(19.0760, 72.8777, 19.0760, 72.8777)).toBe(0);
    expect(haversineMeters(19.0760, 72.8777, 19.0770, 72.8777)).toBeGreaterThan(100);
  });
});

describe('order lifecycle', () => {
  it('creates, prices, serves and completes an order end to end', async () => {
    const ctx = await seededContext();
    const order = await createOrder({
      restaurantId: ctx.restaurantId,
      branchId: ctx.branchId,
      tableId: ctx.tableId,
      source: 'qr',
      serviceType: 'dine_in',
      guestId: `guest-${randomUUID()}`,
      lines: [{ menuItemId: ctx.menuItemId, quantity: 1 }],
      idempotencyKey: randomUUID(),
    });

    expect(order.status).toBe('new');
    expect(order.lines).toHaveLength(1);
    expect(order.totals.subtotal).toBe(32900);
    expect(order.totals.tax).toBe(1645);
    expect(order.totals.total).toBe(34500);

    const occupied = await getDb().query<{ status: string }>('SELECT status FROM tables WHERE id = $1', [ctx.tableId]);
    expect(occupied.rows[0]!.status).toBe('occupied');

    const accepted = await updateOrderStatus({ orderId: order.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'accepted' });
    expect(accepted.status).toBe('accepted');
    expect(accepted.acceptedAt).toBeTruthy();

    await updateOrderStatus({ orderId: order.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'preparing' });
    await updateItemStatus({ itemId: order.lines[0]!.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'ready' });
    const ready = await getOrderView(order.id);
    expect(ready?.status).toBe('ready');

    await updateItemStatus({ itemId: order.lines[0]!.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'served' });
    expect((await getOrderView(order.id))?.status).toBe('served');

    const completed = await updateOrderStatus({ orderId: order.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'completed' });
    expect(completed.status).toBe('completed');
    const freed = await getDb().query<{ status: string }>('SELECT status FROM tables WHERE id = $1', [ctx.tableId]);
    expect(freed.rows[0]!.status).toBe('available');
  });

  it('rejects invalid status transitions and missing menu items', async () => {
    const ctx = await seededContext();
    await expect(createOrder({
      restaurantId: ctx.restaurantId, branchId: ctx.branchId, source: 'pos', serviceType: 'takeaway',
      lines: [{ menuItemId: randomUUID(), quantity: 1 }], idempotencyKey: randomUUID(),
    })).rejects.toThrow();

    const order = await createOrder({
      restaurantId: ctx.restaurantId, branchId: ctx.branchId, source: 'pos', serviceType: 'takeaway',
      lines: [{ menuItemId: ctx.menuItemId, quantity: 1 }], idempotencyKey: randomUUID(),
    });
    await updateOrderStatus({ orderId: order.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'completed' });
    await expect(updateOrderStatus({ orderId: order.id, restaurantId: ctx.restaurantId, branchId: ctx.branchId, to: 'preparing' }))
      .rejects.toBeInstanceOf(AppError);
  });
});
