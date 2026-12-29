# Architecture

## Monorepo

| Package | Responsibility |
| --- | --- |
| `packages/shared` | Domain types, role/permission matrix, money, geo and formatting helpers |
| `apps/api` | Express REST API, WebSocket hub, PostgreSQL/PGlite adapters, migrations, seed |
| `apps/web` | React 18 PWA with role-specific workspaces |

## Request lifecycle

```
Client → helmet/cors/compression/json/rate-limit → route
       → authenticate (JWT) or attachQrContext (signed QR token)
       → requirePerm / requirePlatform
       → zod validation
       → tenant-scoped SQL via getDb()
       → audit + notify + realtime publish
       → ok({success:true,data})
```

Tenant isolation is enforced by deriving `restaurantId`/`branchId` from the session or QR token. Request bodies never select a tenant. Branch-scoped staff roles can only use branches present in their `user_roles` rows; restaurant-wide roles (`branch_id = NULL`, e.g. owner) can access every active branch of their restaurant. Platform admins are explicitly flagged (`isPlatform`).

`/api/reports/*` and other single-branch modules resolve one branch from `x-branch-id` (default: caller's first allowed branch) and never widen via `?branchId=all`; multi-branch analytics (`/api/admin/*`, `/api/ai/*`) explicitly accept `?branchId=all` for restaurant-wide roles.

## Modules

- `auth` — login, refresh rotation, OTP, registration, identity loading.
- `restaurant` — branches, tables, QR, menu catalog, coupons, tax, stations.
- `customer` — public menu, cart/pricing helpers, recommendations, waiter requests, tracking.
- `geo` — geofence config, server-side distance validation, anti-fake risk scoring.
- `pos` / `invoices` — order entry, payments, refunds, splits, drawers, GST PDF invoices.
- `kitchen` — browser KDS, dish-wise statuses, timers, stations, analytics.
- `waiter` / `kiosk` — captain app and touchscreen self-ordering.
- `admin` / `reports` — KPIs, analytics, exports.
- `inventory` / `crm` — recipes, stock, suppliers, loyalty, campaigns, consent-aware messaging.
- `reservations` / `delivery` / `notifications` — booking, dispatch and unified notification engine.
- `ai` — explainable, read-only insight endpoints and owner configuration.
- `platform` — super-admin restaurant approval, plans, subscriptions, tickets, announcements.

## Order data flow

1. Customer/POS/kiosk/waiter calls `createOrder()` in `core/orders.ts`.
2. Core re-prices every line from the database (base price + variant + options), validates option groups, applies coupons, computes tax/service charge/rounding server-side.
3. A transaction inserts the order, items, status history, and deducts recipe ingredients from branch stock.
4. Payment adapter settles or marks pending; `payments` and `orders.payment_status` are updated.
5. Realtime events fan out to `kitchen:{branchId}`, `order:{id}`, `tenant:{id}` and `qr:{sessionId}` channels.
6. Notification engine persists in-app notifications and delivers via configured WhatsApp/email/SMS adapters.
7. KDS transitions call `updateOrderStatus`/`updateItemStatus`, which validate transitions, record history, notify the customer and free the table on completion.

## Reliability

- `idempotent(scope, handler)` stores responses in `idempotency_keys` so retries never duplicate orders or payments.
- WebSocket clients auto-reconnect with exponential backoff; server heartbeat terminates dead sockets.
- PGlite serialises transactions locally; PostgreSQL uses pooled clients with explicit `BEGIN/COMMIT/ROLLBACK`.
- Every state change writes `audit_logs`; rejected/fake orders write `suspicious_activities`.

## AI guardrails

The AI engine is deterministic and evidence-based: it reads authorized restaurant aggregates and menu relationships, returns sources and caveats, and never modifies orders, invoices, payments or stock. Recommendations are suggestions only; customers must explicitly accept them. Owners can disable recommendations and cap discounts.
