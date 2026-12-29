# RestroOS API contracts

## Conventions

- Base URL: `/api` (Vite proxies to `http://localhost:4000` in dev). `GET /health` is unauthenticated.
- Every response is `{ "success": true, "data": ... }` or `{ "success": false, "error": { "code", "message", "details?" } }`.
- Authenticated endpoints require `Authorization: Bearer <accessToken>` and usually `x-branch-id`.
- Customer QR endpoints require `x-qr-token` (issued by `/api/restaurant/tables/:id/qr` and embedded in the menu link).
- All money fields are **integer minor units** (paise). Never send floats.
- Mutating order/payment endpoints require `Idempotency-Key` (header, or body `idempotencyKey` on routes that accept it; `POST /api/pos/orders` requires `idempotencyKey` in the body as well as the header). Missing key → `400 Idempotency-Key header is required`; replaying a key returns the original response.
- Tenant scope comes from `req.ctx.restaurantId`; never accept a restaurant id from the request body for scoped data.
- **Branch scoping**: branch-scoped roles (manager, cashier, waiter, …) can only access their assigned branches. Restaurant-wide roles (`branch_id = NULL`, e.g. owner) can access every active branch. A foreign branch in `x-branch-id` → 403.
- Single-branch endpoints (`/api/reports/*`, most operational modules) resolve the branch from `x-branch-id`, defaulting to the caller's first allowed branch. Passing `?branchId=all` to these does **not** widen scope.
- Multi-branch analytics endpoints (`/api/admin/*`, `/api/ai/*`, `/api/admin/export`, `/api/admin/upsell-report`, `/api/admin/geo-report`) accept `?branchId=all`.
- Use `getDb()` from `../../db/index.js` and helpers in `../../core/*`. Do not open your own DB driver.
- Use `asyncHandler`, `ok`, `errors`, `requirePerm`, `authenticate`, `audit`, `notify`, `realtime`, `idempotent`.

## Shared helpers

```ts
import { asyncHandler, ok, pagination, parseId } from '../../core/http.js';
import { errors } from '../../core/errors.js';
import { authenticate, requirePerm } from '../../core/auth.js';
import { requireBranch, requireRestaurant } from '../../core/context.js';
import { getDb } from '../../db/index.js';
import { audit } from '../../core/audit.js';
import { notify } from '../../core/notifications.js';
import { realtime } from '../../core/realtime.js';
import { idempotent } from '../../core/idempotency.js';
import { calcTotals } from '../../core/money.js';
```

Realtime channels: `tenant:{restaurantId}`, `branch:{branchId}`, `order:{orderId}`, `table:{tableId}`, `qr:{sessionId}`, `delivery:{trackingToken}`, `user:{userId}`, `public`.

Events: `order.created`, `order.status`, `item.status`, `kitchen.new`, `delivery.created`, `delivery.updated`, `waiter.request`, `notification.new`, `inventory.low`, `ai.recommendation`.

Platform events are published on the `public` channel. `delivery.created` / `delivery.updated` are published to both `delivery:{trackingToken}` and `public` (unauthenticated tracking page).

## Module endpoints

### `/api/auth`
`POST /login` → `data.{ user, accessToken, refreshToken, ... }` (user includes `permissions`, `branchIds`, `isPlatform`), `POST /refresh`, `POST /logout`, `GET /me` → `{ user, branches, activeBranchId, restaurantId }`, `POST /otp/request`, `POST /otp/verify`, `POST /register`, `POST /dev/super-admin-token`.
Suspended accounts get `403 Account is not active`; revoked refresh sessions make `GET /me` return 401.

### `/api/customer` (public unless noted; QR token via `x-qr-token`)
- `GET /table/:code?branch=<branchCode>` — public. Resolves a friendly table link (`/t/:tableCode`) into `{ token, tableId, tableCode, branchId, restaurantName, branchName, branch, table, session, geo, locales }` with a freshly signed QR token (`token` is then sent as `x-qr-token`). `branch` is required when the table code exists in more than one branch (`409`); unknown code → `404`.
- `GET /session` — requires `x-qr-token`; returns restaurant branding, branch, table, geo rules, locales.
- `GET /menu?locale=en&dietary=veg` — categories with items, variants, option groups and availability.
- `GET /recommendations?itemIds=<csv>&limit=4` — explainable `Recommendation[]`.
- `POST /recommendations/event` — `{ eventType, items, comboPrice?, sourceItemId? }`.
- `POST /orders` — idempotent; `CreateOrderInput` from `@restro/shared`. `payNow: true` runs payment inline; `payNow: false` → pay at counter. Response includes `{ orderId, orderNo, publicId, trackingUrl, ... }`.
- `GET /orders/:publicId/tracking` — public. Accepts the order `publicId`, signed order token or QR token. Returns live status, estimate, timeline, invoice/payment summary.
- `POST /requests` — `{ requestType, note?, guestId? }` (guest service requests: water, cutlery, assistance, bill).
- `GET /requests/mine` — requests for this QR session.
- `POST /location/verify` — `{ latitude, longitude }`; geofence result with privacy-safe response.
- `GET /offers` — personalized offers for verified session/customer.
- `POST /reorder` — `{ orderId }` returns cart lines.
- `POST /bill/request` — notify staff.

Public SPA routes backed by these endpoints: `/m/:qrToken`, `/t/:tableCode`, `/o/:token`, `/i/:token`, `/track/:token`, `/k/:branchId?`.

### `/api/restaurant` (auth)
- `GET /profile`, `PATCH /profile`
- `GET|POST /branches`, `PATCH|DELETE /branches/:id`
- `GET|POST /tables`, `PATCH|DELETE /tables/:id`, `GET /tables/:id/qr`, `PATCH /tables/:id/status`
- `GET|POST /categories`, `PATCH|DELETE /categories/:id`
- `GET|POST /menu-items?includeUnavailable=true`, `PATCH|DELETE /menu-items/:id`, `PATCH /menu-items/:id/availability`
- `GET|POST /coupons`, `PATCH /coupons/:id` — create body `{ code, type: 'percent'|'flat', value, minOrder?, maxDiscount?, usageLimit?, validTo?, branchId?, active? }`. **No `name`, `discountType`, or `discountValue` fields.** Lists return rows with `type`, `value`, `min_order`, `max_discount`, `usage_limit`, `used_count`, `valid_to`, `active`, `valid_from AS created_at`.
- `GET|POST /tax-configurations`, `PATCH /tax-configurations/:id` — create body `{ name, rateBps, appliesTo?, inclusive?, branchId? }` (`rateBps` = percent × 100).
- `GET|POST /kitchen-stations`, `PATCH /stations/:id`
- `GET /staff`, `POST /staff` (`{ name, email, phone, password, role, branchId, designation?, status? }`), `PATCH /staff/:id` (`{ name?, phone?, designation?, status?, branchId?, password? }`)
- `GET /integrations`, `PUT /integrations/:provider` (`{ enabled, config }`; secrets masked, write-only)

### `/api/pos` (auth, `x-branch-id`)
- `POST /orders` (idempotent; body `idempotencyKey` **required**, 8–200 chars) → `201` with order incl. `id`, `totals`; `GET /orders`, `GET /orders/:id` (incl. `lines[]`, `totals`), `PATCH /orders/:id`
- `POST /orders/:id/items` (`{ menuItemId, quantity, ... }`, 201), `PATCH /orders/:id/items/:itemId` (qty/notes), `DELETE /orders/:id/items/:itemId`
- `POST /orders/:id/discount` (`{ discountAmount?, discountPercent?, reason? }`)
- `POST /orders/:id/split` → `201 { orderId, total, mode, splits[{ id, splitNo, amount, status }] }`; body `{ mode: 'equal', parts }` or `{ mode: 'custom', amounts: number[] }` whose sum must equal the order total
- `POST /orders/:id/payments` (idempotent; body `{ amount, method, idempotencyKey? }`, `method ∈ cash|card|upi|wallet|store_credit|other`; overpay → 400) → `201 { payment, order, ... }`
- `GET /orders/:id/payments`, `POST /orders/:id/refunds` (needs `refund.approve`; `{ paymentId, amount, reason? }`)
- `POST /drawer/open` (`{ openingFloat, note? }`), `POST /drawer/close` (`{ countedCash, note? }`), `GET /drawer/current`
- `POST /shifts/start` (`{ openingFloat }`), `POST /shifts/end` (`{ countedCash, note? }`)
- `GET /customers/search?phone=`

### `/api/invoices` (auth; list also accepts public share links)
- `GET /` — paginated list, requires `bill.generate` / `pos.access` / `order.view`. Filters: `q`, `from`, `to`, `all=true` (all branches for restaurant-wide roles), `page`, `limit`. Returns `{ items[{ ...invoice, orderNo, customerName, customerPhone, tableCode, serviceType, paymentStatus }], page, limit, total, summary{ total, tax } }`.
- `POST /orders/:id/generate` → creates/returns invoice for order.
- `GET /:id/pdf` (auth) — PDF stream.
- `GET /share/:token` (public) — invoice JSON for `/i/:token`.
- `GET /share/:token/pdf` (public) — public PDF stream.
- `POST /:id/send` — `{ channel?: 'whatsapp'|'email'|'sms'|'in_app', phone?, email? }`; sends invoice via notification adapters, returns delivery status.

### `/api/kitchen` (auth)
- `GET /orders?stationId=&status=` → plain array of cards `{ id, orderNo, status, priority, note, timestamps, elapsedMinutes, station, items[{ id, name, quantity, status, station, options, ... }] }`.
- `POST /orders/:id/accept` (only `new`; replay → 422), `PATCH /orders/:id/status` (`new|accepted|preparing|ready|served|completed|cancelled`; forward-only, invalid → 422 `Invalid status change X -> Y`).
- `PATCH /items/:id/status` (`new|preparing|ready|served|cancelled`); when all items are `ready` the order auto-advances to `ready`.
- `PATCH /items/:id/unavailable` (`{ unavailable, reason? }`), `POST /orders/:id/priority` (`{ priority }`), `PATCH /orders/:id/eta` (`{ minutes, note? }`)
- `GET /stations` (KDS view with active tickets), `POST /stations`, `GET /analytics` → `{ windowDays: 30, avgPrepMinutes, delayedOrders, completed, cancelled, stationPerformance[], dishPerformance[], peakHours[] }`

### `/api/waiter` (auth)
- `GET /tables` → `{ id, code, label, seats, section, status, active_orders, order_total, orders[{ id, orderNo, status, total }], guests[] }[]`
- `PATCH /tables/:id/status` (`{ status }`), `POST /tables/:id/transfer`, `POST /tables/merge`, `POST /tables/:id/split`
- `GET /orders`, `GET /requests`, `POST /requests/:id/accept`, `POST /requests/:id/resolve`, `POST /assistance` (`{ tableId, note? }`)
- `POST /attendance/check-in`, `POST /attendance/check-out`, `GET /sales`

### `/api/kiosk` (public)
- `GET /branches` — public list of approved restaurants/branches for kiosk outlet selection; pending/suspended restaurants are hidden.
- `GET /bootstrap?branchId=` — public branding/menu/outlets, includes `tables[{ id, code, label, seats, section }]`.
- `POST /orders` — public, idempotent via `Idempotency-Key` header or body `idempotencyKey` (idempotency store keyed with `restaurant_id = NULL`); `201`.
- `GET /orders/:id/receipt` — public receipt payload.

### `/api/admin` (auth; analytics accept `?branchId=all`)
- `GET /overview` → KPI summary (totals, deltas, top items, recent orders, alerts).
- `GET /analytics/sales?range=&from=&to=&group=` → `{ series, totals, ... }`
- `GET /analytics/categories`, `/analytics/items`, `/analytics/payments`, `/analytics/staff`, `/analytics/branches` → `{ ... }` (branches returns `{ branches[] }`)
- `GET /export?type=csv|excel|pdf&report=&from=&to=&branchId=` → file stream (CSV/XLSX/PDF)
- `GET /suspicious`, `PATCH /suspicious/:id/resolve`
- `GET /upsell-report` → `{ summary, ... }`; `GET /geo-report` → `{ summary, ... }`

### `/api/inventory` (auth)
- `GET|POST /ingredients`, `PATCH /ingredients/:id` — create body `{ name, unit?, category?, costPerUnit?, shelfLifeDays?, supplierId?, ... }`
- `GET|POST /suppliers`, `PATCH /suppliers/:id` — create body `{ name, phone?, email?, gstin?, address?: { line1?, line2?, city?, state?, pincode? } }` (`address` is an object)
- `GET /stock`, `PATCH /stock/:ingredientId` (`{ quantity?, minQuantity?, ... }`)
- `GET|POST /stock-movements` (`{ ingredientId, movementType, quantity, note?, branchId? }` → 201 updated stock row incl. `quantity`)
- `GET|POST /purchase-orders` (`{ supplierId, items[{ ingredientId, quantity, unitPrice }], expectedAt?, notes?, branchId? }`), `POST /purchase-orders/:id/receive`
- `GET|POST /recipes` (`{ menuItemId, ingredientId, quantity, wastePercent? }`), `DELETE /recipes/:id`
- `POST /wastage` (→ `{ ..., remainingStock }`), `POST /transfers` (`{ fromBranchId, toBranchId, ingredientId, quantity }`; executes immediately with `status: 'received'`; same branch → 400)
- `GET /forecast?days=` → `{ days, ingredients, summary }`

### `/api/crm` (auth)
- `GET /customers?q=&page=&limit=`, `POST /customers`, `GET /customers/:id`, `PATCH /customers/:id`
- `GET /customers/:id/orders`, `GET /customers/:id/card` (`memberCode` starts with `SR-`)
- `POST /customers/:id/loyalty` (`{ points, reason }`) → `201 { id, customerId, points, reason, loyaltyPoints, storeCredit, value }` (50 pts → `value: 500`, i.e. 10 paise/point)
- `POST /customers/:id/redeem` (`{ points }`) → `201 { customerId, pointsRedeemed, value, storeCredit, loyaltyPoints, rate }`; excessive redeem → 422
- `GET /segments` (derived from order/spend stats: `all`, `new`, `loyal`, `vip`, `at_risk`, …), `GET|POST /campaigns`, `POST /campaigns/:id/send` (→ `{ campaignId, status:'sent', targeted, sent, failed, skipped, channel }`; resend → 409)
- `POST /feedback`, `GET /feedback`

### `/api/reservations` (auth for management; public create/availability)
- `GET /availability?date=&time=&guests=` (public)
- `POST /public` (public booking request)
- `GET|POST /reservations`, `PATCH /reservations/:id`, `POST /reservations/:id/seat`, `POST /reservations/:id/cancel` (re-cancel → 422)
- `GET|POST /waitlist`, `PATCH /waitlist/:id`, `POST /waitlist/:id/notify`

### `/api/delivery` (auth + public tracking)
- `GET /deliveries`, `POST /deliveries` (accepts `orderId` **or** `lines`; returns `trackingToken` and `trackUrl: '/track/:token'`), `GET /deliveries/:id`
- `POST /deliveries/:id/assign`, `PATCH /deliveries/:id/status` (`pending → assigned|picked_up|cancelled`; `assigned → picked_up|on_the_way|cancelled`; `picked_up → on_the_way|delivered|cancelled`; `on_the_way → delivered|cancelled`; invalid jump → 422). `delivered` auto-completes the underlying order; `cancelled` auto-cancels it.
- `GET /partners`, `POST /partners`
- `GET /track/:token` (public) → `{ delivery, status, statusLabel, timeline[5 steps], etaMinutes, order, restaurant, branch }`

### `/api/notifications` (auth)
- `GET /?limit=`, `POST /:id/read`, `POST /read-all`
- `GET /preferences` (org/branch matrix), `PUT /preferences` (`{ preferences: [{ event, channel, enabled }] }`), `GET /preferences/mine`
- `POST /test` (`{ channel, title, body }`; requires `notification.manage` / `settings.manage` / `restaurant.manage`)
- `GET /deliveries`
- `notify()` records failed external channels (whatsapp/email/sms without config) as `status: 'failed'` plus a `notification_deliveries` row; `in_app`/`browser` succeed.

### `/api/geo` (auth + public verify)
- `GET /config`, `PUT /config` — body `{ latitude, longitude, radiusMeters: 100|200|300|500, graceMeters?, enabled?, requireForQr?, requireForKiosk?, riskThreshold? }`
- `POST /verify` (uses `x-qr-token`, no staff auth)
- `GET /report`, `GET /flagged?resolved=&kind=&page=&limit=` → `{ items[{ id, branchId, kind, subject, details, severity, resolved, createdAt }], page, limit }`
- `PATCH /flagged/:id/resolve` → `{ id, resolved: true }`

### `/api/ai` (auth; data-grounded rules engine, no external LLM keys required)
- `GET /config`, `PUT /config` (requires `ai.configure`) — stored in `integration_configs` provider `ai`; API key masked with `hasApiKey` flag.
- `POST /assistant` — body `{ question, branchId? }` (omit or `null` for all branches; `branchId: 'all'` → 400). Returns `{ answer, intent, sources, caveats, suggestedActions, generatedAt, handledBy: 'restroos-rules-engine' }`.
- `GET /forecast/sales?days=`, `GET /forecast/demand?days=`, `GET /menu-intelligence`, `GET /insights`

### `/api/platform` (super admin only — `authenticate, requirePlatform`; non-platform → 403)
- `GET /restaurants?page=&limit=&status=&q=` → items `{ id, status, ownerEmail, subscription, ... }`
- `PATCH /restaurants/:id/status` (`{ status, reason? }`) → `{ previousStatus, status, notificationsSent }`
- `GET|POST /plans`, `PATCH /plans/:id`
- `GET /subscriptions`, `PATCH /subscriptions/:id`
- `GET /users?page=&limit=`, `PATCH /users/:id/status` (self/non-active platform admin → 403; unknown user → 404; suspending revokes sessions)
- `GET /analytics` → snake_case `{ restaurants, users, commerce{ gmv_total, ... }, billing, plans[], topRestaurants[], restaurantGrowth[], tickets }`
- `GET /tickets?status=`, `PATCH /tickets/:id`
- `GET /announcements`, `POST /announcements` (returns delivery count in `delivered`), `GET /activity`

Registration (`POST /api/auth/register`) creates a restaurant with status `pending` and a `free_trial` trialing subscription. Only `approved` restaurants are exposed by the public kiosk endpoints. Restaurant status changes are recorded in platform activity as `platform.restaurant.status`.

Google sign-in (optional, requires `GOOGLE_CLIENT_ID` on the API):

- `GET /api/auth/providers` → `{ google: { enabled, clientId } }` (public; tells the web app whether Google is configured).
- `POST /api/auth/google` with `{ credential }` (Google Identity Services ID token) → same payload as `POST /api/auth/login` for an existing active user with the verified Google email. Errors: `503 GOOGLE_NOT_CONFIGURED`, `401 UNAUTHORIZED` (invalid token), `404 GOOGLE_ACCOUNT_NOT_FOUND`.
- `POST /api/auth/google/register` with `{ credential, restaurantName, slug, phone, gstin? }` → creates the owner account + restaurant without a password, returns `201` with `{ user, restaurantId, accessToken, refreshToken }` (same as `/register`). Errors: `409 GOOGLE_ACCOUNT_EXISTS`.

Table QR links: `GET /api/restaurant/tables/:id/qr` returns `{ token, url, dataUrl }`; `url` uses the request `Origin` when it is an allowed web origin, else `PUBLIC_WEB_URL` (never a localhost address).

### `/api/reports` (auth; single branch from `x-branch-id`, default first allowed branch)
- `GET /daily?from=&to=` → `{ from, to, days, totals }`
- `GET /payments?from=&to=`
- `GET /shifts?from=`, `GET /cashier-performance?from=`

## Response shape cheat-sheet

| Endpoint | Envelope data |
| --- | --- |
| `GET /api/auth/me` | `{ user, branches, activeBranchId, restaurantId }` |
| `GET /api/kitchen/orders` | `Card[]` (plain array) |
| `GET /api/invoices` | `{ items, page, limit, total, summary{ total, tax } }` |
| `GET /api/invoices/share/:token` | invoice JSON for public page |
| `GET /api/customer/table/:code?branch=` | `{ token, tableId, tableCode, branchId, restaurantName, branchName, branch, table, session, geo, locales }` (fresh signed QR token) |
| `GET /api/kiosk/branches` | approved outlets/branches |
| `GET /api/kiosk/bootstrap` | branding, menu, `tables[]` |
| `GET /api/delivery/track/:token` | `{ delivery, status, statusLabel, timeline, etaMinutes, order, restaurant, branch }` |
| `GET /api/reports/daily` | `{ from, to, days, totals }` |
| `GET /api/admin/overview` | KPIs + trends + alerts |
| `GET /api/ai/assistant` (POST) | `{ answer, intent, sources, caveats, suggestedActions, generatedAt, handledBy }` |
| `GET /api/platform/analytics` | `{ restaurants, users, commerce, billing, plans, topRestaurants, restaurantGrowth, tickets }` |
| `GET /api/geo/flagged` | `{ items, page, limit }` |
| `GET /api/waiter/tables` | `{ id, code, ..., active_orders, order_total, orders[], guests[] }[]` |
