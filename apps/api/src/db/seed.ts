import { PERMISSIONS, ROLE_PERMISSIONS, ROLES, toMinor } from '@restro/shared';
import { hashPassword } from '../core/auth.js';
import { closeDatabase, createDatabase, type Database } from './index.js';

const password = async (plain: string) => hashPassword(plain);

export async function seed(): Promise<void> {
  const db = await createDatabase();
  const existing = await db.query<{ id: string }>("SELECT id FROM restaurants WHERE slug = 'spice-route'");
  if (existing.rows.length) {
    console.log('[seed] demo restaurant already present; skipping');
    return;
  }

  await db.transaction(async (tx) => {
    await seedPlans(tx);
    const superId = await ensureUser(tx, { email: 'admin@restroos.dev', name: 'Platform Admin', password: await password('Admin@123'), isPlatform: true });

    const restaurantId = await insert(tx, `INSERT INTO restaurants (name, slug, legal_name, gstin, phone, email, address, status, approved_at, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'approved',now(),$8) RETURNING id`, [
      'Spice Route', 'spice-route', 'Spice Route Hospitality Pvt Ltd', '27AABCS1234A1Z5',
      '+912266551234', 'hello@spiceroute.example', JSON.stringify({ line1: '12 Marine Drive', city: 'Mumbai', state: 'Maharashtra', pincode: '400020' }), superId,
    ]);

    const mainBranchId = await insert(tx, `INSERT INTO branches (restaurant_id, code, name, address, phone, tax_configuration)
      VALUES ($1,'MAIN','Marine Drive',$2,$3,$4) RETURNING id`, [
      restaurantId, JSON.stringify({ line1: '12 Marine Drive', city: 'Mumbai' }), '+912266551234',
      JSON.stringify({ taxBps: 500, serviceChargeBps: 0, roundOff: true }),
    ]);
    const harborBranchId = await insert(tx, `INSERT INTO branches (restaurant_id, code, name, address, phone, tax_configuration)
      VALUES ($1,'HARB','Bandra West',$2,$3,$4) RETURNING id`, [
      restaurantId, JSON.stringify({ line1: '4 Linking Road', city: 'Mumbai' }), '+912266551999',
      JSON.stringify({ taxBps: 500, serviceChargeBps: 0, roundOff: true }),
    ]);

    await seedPermissionsAndRoles(tx, restaurantId);

    const ownerId = await ensureUser(tx, { email: 'owner@spiceroute.dev', name: 'Aarav Mehta', phone: '+919820000101', password: await password('Owner@123') });
    const managerId = await ensureUser(tx, { email: 'manager@spiceroute.dev', name: 'Neha Rao', phone: '+919820000102', password: await password('Manager@123') });
    const cashierId = await ensureUser(tx, { email: 'cashier@spiceroute.dev', name: 'Rohan Kulkarni', phone: '+919820000103', password: await password('Cashier@123') });
    const waiterId = await ensureUser(tx, { email: 'waiter@spiceroute.dev', name: 'Imran Khan', phone: '+919820000104', password: await password('Waiter@123') });
    const chefId = await ensureUser(tx, { email: 'chef@spiceroute.dev', name: 'Chef Priya Nair', phone: '+919820000105', password: await password('Chef@123') });

    await assignRole(tx, ownerId, ROLES.OWNER, restaurantId, null);
    await assignRole(tx, managerId, ROLES.MANAGER, restaurantId, mainBranchId);
    await assignRole(tx, cashierId, ROLES.CASHIER, restaurantId, mainBranchId);
    await assignRole(tx, waiterId, ROLES.WAITER, restaurantId, mainBranchId);
    await assignRole(tx, chefId, ROLES.CHEF, restaurantId, mainBranchId);
    await assignRole(tx, chefId, ROLES.CHEF, restaurantId, harborBranchId);

    await tx.query(`INSERT INTO employees (restaurant_id, branch_id, user_id, employee_code, designation) VALUES
      ($1,$2,$3,'EMP-001','Owner'),($1,$2,$4,'EMP-002','Manager'),($1,$2,$5,'EMP-003','Cashier'),($1,$2,$6,'EMP-004','Captain'),($1,$2,$7,'EMP-005','Head Chef')`,
      [restaurantId, mainBranchId, ownerId, managerId, cashierId, waiterId, chefId]);

    for (const branchId of [mainBranchId, harborBranchId]) {
      const count = branchId === mainBranchId ? 12 : 8;
      for (let i = 1; i <= count; i++) {
        await tx.query(`INSERT INTO tables (restaurant_id, branch_id, code, label, seats, section)
          VALUES ($1,$2,$3,$4,$5,$6)`, [restaurantId, branchId, `T${String(i).padStart(2, '0')}`, `Table ${i}`, i % 4 === 0 ? 6 : 4, i <= 6 ? 'Window' : 'Main Hall']);
      }
    }

    await tx.query(`INSERT INTO geofence_configs (restaurant_id, branch_id, latitude, longitude, radius_meters, grace_meters, enabled)
      VALUES ($1,$2,19.0760,72.8777,200,25,false),($1,$3,19.0596,72.8360,200,25,false)`,
      [restaurantId, mainBranchId, harborBranchId]);

    const stationIds = {
      kitchen: await insert(tx, `INSERT INTO kitchen_stations (restaurant_id, branch_id, name, code) VALUES ($1,$2,'Main Kitchen','KITCHEN') RETURNING id`, [restaurantId, mainBranchId]),
      tandoor: await insert(tx, `INSERT INTO kitchen_stations (restaurant_id, branch_id, name, code, sort_order) VALUES ($1,$2,'Tandoor','TANDOOR',1) RETURNING id`, [restaurantId, mainBranchId]),
      drinks: await insert(tx, `INSERT INTO kitchen_stations (restaurant_id, branch_id, name, code, sort_order) VALUES ($1,$2,'Beverages','DRINKS',2) RETURNING id`, [restaurantId, mainBranchId]),
    };

    const cat = {
      starters: await insert(tx, `INSERT INTO categories (restaurant_id, branch_id, name, sort_order) VALUES ($1,$2,'Starters',1) RETURNING id`, [restaurantId, mainBranchId]),
      mains: await insert(tx, `INSERT INTO categories (restaurant_id, branch_id, name, sort_order) VALUES ($1,$2,'Mains',2) RETURNING id`, [restaurantId, mainBranchId]),
      breads: await insert(tx, `INSERT INTO categories (restaurant_id, branch_id, name, sort_order) VALUES ($1,$2,'Breads & Rice',3) RETURNING id`, [restaurantId, mainBranchId]),
      drinks: await insert(tx, `INSERT INTO categories (restaurant_id, branch_id, name, sort_order) VALUES ($1,$2,'Beverages',4) RETURNING id`, [restaurantId, mainBranchId]),
      desserts: await insert(tx, `INSERT INTO categories (restaurant_id, branch_id, name, sort_order) VALUES ($1,$2,'Desserts',5) RETURNING id`, [restaurantId, mainBranchId]),
    };

    const items = [
      ['Paneer Tikka Masala', cat.starters, 32900, 'Char-grilled paneer in a creamy tomato masala sauce.', 'https://images.unsplash.com/photo-1565557623262-b51c2513a641?w=800', ['veg', 'spicy'], stationIds.tandoor, 18, ['no_onion', 'no_garlic', 'jain', 'less_spicy']],
      ['Butter Chicken', cat.starters, 35900, 'Tandoori chicken in a silky butter tomato gravy.', 'https://images.unsplash.com/photo-1603894584373-5ac82b2ae398?w=800', ['nonveg', 'spicy'], stationIds.kitchen, 20, ['less_spicy', 'no_dairy']],
      ['Garlic Naan', cat.breads, 6990, 'Leavened bread brushed with garlic butter.', 'https://images.unsplash.com/photo-1601050690597-df0568f70950?w=800', ['veg'], stationIds.tandoor, 8, ['no_garlic', 'jain']],
      ['Jeera Rice', cat.breads, 12900, 'Basmati rice tempered with cumin.', 'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?w=800', ['veg'], stationIds.kitchen, 10, ['jain']],
      ['Classic Burger', cat.mains, 24900, 'Juicy patty with lettuce, tomato and house sauce.', 'https://images.unsplash.com/photo-1568901346375-23c9450c58cd?w=800', ['nonveg'], stationIds.kitchen, 14, ['extra_cheese', 'no_onion']],
      ['Margherita Pizza', cat.mains, 29900, 'Thin crust, tomato sauce and fresh mozzarella.', 'https://images.unsplash.com/photo-1574071318508-1cdbab80d002?w=800', ['veg'], stationIds.tandoor, 16, ['extra_cheese', 'jain']],
      ['French Fries', cat.starters, 9900, 'Crisp golden fries with sea salt.', 'https://images.unsplash.com/photo-1573080496219-bb080dd4f877?w=800', ['veg'], stationIds.kitchen, 7, ['less_spicy']],
      ['Mojito', cat.drinks, 11900, 'Fresh mint, lime and soda.', 'https://images.unsplash.com/photo-1551024709-8f23befc6f87?w=800', ['veg', 'vegan'], stationIds.drinks, 5, ['no_dairy']],
      ['Cold Coffee', cat.drinks, 13900, 'Chilled espresso with milk and ice.', 'https://images.unsplash.com/photo-1461023058943-07fcbe16d735?w=800', ['veg'], stationIds.drinks, 5, ['no_dairy']],
      ['Gulab Jamun', cat.desserts, 9900, 'Warm milk dumplings in cardamom syrup.', 'https://images.unsplash.com/photo-1666190092859-8c7f4c3e6e5b?w=800', ['veg'], stationIds.kitchen, 6, []],
    ] as const;

    const itemIds: Record<string, string> = {};
    for (const [name, categoryId, price, description, imageUrl, dietary, stationId, prepMinutes, choices] of items) {
      itemIds[name] = await insert(tx, `INSERT INTO menu_items (restaurant_id, branch_id, category_id, name, description, image_url, base_price, dietary, station_id, prep_minutes, translations)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [
        restaurantId, mainBranchId, categoryId, name, description, imageUrl, price,
        JSON.stringify(dietary), stationId, prepMinutes,
        JSON.stringify({ hi: { name: name === 'Mojito' ? 'मोजिटो' : name }, mr: { name } }),
      ]);
      const groupId = await insert(tx, `INSERT INTO option_groups (menu_item_id, name, required, min_selections, max_selections, selection_type)
        VALUES ($1,'Customise',false,0,3,'multiple') RETURNING id`, [itemIds[name]!]);
      for (const choice of choices) {
        await tx.query(`INSERT INTO option_choices (option_group_id, name, price_delta) VALUES ($1,$2,$3)`, [groupId, choice.replace(/_/g, ' '), choice === 'extra_cheese' ? 5000 : 0]);
      }
      await tx.query(`INSERT INTO menu_variants (menu_item_id, name, price_delta) VALUES ($1,'Regular',0),($1,'Large',6000)`, [itemIds[name]!]);
    }

    const pairings: [string, string][] = [
      ['Paneer Tikka Masala', 'Garlic Naan'], ['Paneer Tikka Masala', 'Jeera Rice'], ['Paneer Tikka Masala', 'Mojito'],
      ['Butter Chicken', 'Garlic Naan'], ['Butter Chicken', 'Jeera Rice'],
      ['Classic Burger', 'French Fries'], ['Classic Burger', 'Cold Coffee'],
      ['Margherita Pizza', 'Garlic Bread'], ['Margherita Pizza', 'Cold Coffee'], ['Margherita Pizza', 'French Fries'],
    ];
    for (const [source, target] of pairings) {
      if (!itemIds[target]) continue;
      await tx.query(`INSERT INTO recommendations (restaurant_id, branch_id, source_item_id, recommended_item_id, kind, score)
        VALUES ($1,$2,$3,$4,'complementary',80) ON CONFLICT DO NOTHING`, [restaurantId, mainBranchId, itemIds[source], itemIds[target]]);
    }

    await tx.query(`INSERT INTO combos (restaurant_id, branch_id, name, description, items, combo_price)
      VALUES ($1,$2,'Tandoor Feast','Paneer Tikka Masala + Garlic Naan + Mojito',$3,$4)`,
      [restaurantId, mainBranchId, JSON.stringify([
        { menuItemId: itemIds['Paneer Tikka Masala'], quantity: 1 },
        { menuItemId: itemIds['Garlic Naan'], quantity: 2 },
        { menuItemId: itemIds['Mojito'], quantity: 1 },
      ]), toMinor(449)]);

    await tx.query(`INSERT INTO tax_configurations (restaurant_id, branch_id, name, rate_bps, applies_to)
      VALUES ($1,$2,'GST 5%',500,'all'),($1,$2,'GST 12%',1200,'alcohol')`, [restaurantId, mainBranchId]);

    await tx.query(`INSERT INTO coupons (restaurant_id, branch_id, code, type, value, min_order, max_discount, valid_to)
      VALUES ($1,$2,'WELCOME10','percent',10,$3,5000, now() + interval '1 year') ON CONFLICT DO NOTHING`,
      [restaurantId, null, toMinor(200)]);

    const customerId = await insert(tx, `INSERT INTO customers (restaurant_id, phone, name, email, consent, loyalty_points, segment)
      VALUES ($1,'+919820000201','Isha Sharma','isha@example.com',$2,340,'regular') RETURNING id`,
      [restaurantId, JSON.stringify({ whatsapp: true, email: true, marketing: true })]);

    const ingredientIds = {
      paneer: await insert(tx, `INSERT INTO ingredients (restaurant_id, name, unit, cost_per_unit) VALUES ($1,'Paneer','kg',32000) RETURNING id`, [restaurantId]),
      tomato: await insert(tx, `INSERT INTO ingredients (restaurant_id, name, unit, cost_per_unit) VALUES ($1,'Tomato','kg',4000) RETURNING id`, [restaurantId]),
      rice: await insert(tx, `INSERT INTO ingredients (restaurant_id, name, unit, cost_per_unit) VALUES ($1,'Basmati Rice','kg',12000) RETURNING id`, [restaurantId]),
    };
    for (const [ingredientId, quantity] of Object.values(ingredientIds).map((id, i) => [id, [5, 12, 20][i]!] as const)) {
      await tx.query(`INSERT INTO inventory (restaurant_id, branch_id, ingredient_id, quantity, min_quantity) VALUES ($1,$2,$3,$4,2)`, [restaurantId, mainBranchId, ingredientId, quantity]);
    }
    await tx.query(`INSERT INTO recipes (restaurant_id, menu_item_id, ingredient_id, quantity, unit) VALUES
      ($1,$2,$3,0.2,'kg'),($1,$2,$4,0.3,'kg')`, [restaurantId, itemIds['Paneer Tikka Masala']!, ingredientIds.paneer, ingredientIds.tomato]);

    console.log(`[seed] created restaurant ${restaurantId} with 2 branches`);
  });
}

async function seedPlans(tx: Database): Promise<void> {
  await tx.query(`INSERT INTO plans (code,name,price_monthly,price_yearly,feature_limits) VALUES
    ('free_trial','Free Trial',0,0,'{"branches":1,"orders":50}'),
    ('starter','Starter',99900,999900,'{"branches":1,"orders":1000}'),
    ('professional','Professional',249900,2499900,'{"branches":3,"orders":-1,"ai":true}'),
    ('enterprise','Enterprise',0,0,'{"branches":-1,"orders":-1,"ai":true,"sso":true}')
    ON CONFLICT (code) DO NOTHING`);
}

async function ensureUser(tx: Database, input: { email?: string; name: string; phone?: string; password: string; isPlatform?: boolean }): Promise<string> {
  const found = await tx.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [input.email ?? null]);
  if (found.rows[0]) return found.rows[0].id;
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO users (email, phone, password_hash, name, is_platform) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [input.email ?? null, input.phone ?? null, input.password, input.name, input.isPlatform ?? false],
  );
  return inserted.rows[0]!.id;
}

async function assignRole(tx: Database, userId: string, code: string, restaurantId: string, branchId: string | null): Promise<void> {
  const role = await tx.query<{ id: string }>('SELECT id FROM roles WHERE restaurant_id = $1 AND code = $2', [restaurantId, code]);
  if (!role.rows[0]) throw new Error(`Missing role ${code}`);
  await tx.query(`INSERT INTO user_roles (user_id, role_id, restaurant_id, branch_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [userId, role.rows[0].id, restaurantId, branchId]);
}

async function seedPermissionsAndRoles(tx: Database, restaurantId: string): Promise<void> {
  for (const code of Object.values(PERMISSIONS)) {
    await tx.query('INSERT INTO permissions (code, description) VALUES ($1,$2) ON CONFLICT (code) DO NOTHING', [code, code]);
  }
  const permissionRows = await tx.query<{ id: string; code: string }>('SELECT id, code FROM permissions');
  const byCode = new Map(permissionRows.rows.map((p) => [p.code, p.id]));
  for (const [code, perms] of Object.entries(ROLE_PERMISSIONS)) {
    if (code === ROLES.SUPER_ADMIN) continue;
    const roleId = await insert(tx, `INSERT INTO roles (restaurant_id, code, name, is_system) VALUES ($1,$2,$3,true) RETURNING id`,
      [restaurantId, code, code.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())]);
    for (const perm of perms) {
      const permissionId = byCode.get(perm);
      if (permissionId) await tx.query('INSERT INTO role_permissions (role_id, permission_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [roleId, permissionId]);
    }
  }
}

async function insert(tx: Database, sql: string, params: unknown[]): Promise<string> {
  const result = await tx.query<{ id: string }>(sql, params);
  const id = result.rows[0]?.id;
  if (!id) throw new Error(`Insert did not return id: ${sql.slice(0, 80)}`);
  return id;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split(/[\\/]/).pop() ?? '')) {
  seed()
    .then(() => closeDatabase())
    .catch((error) => {
      console.error('[seed] failed', error);
      process.exitCode = 1;
    });
}
