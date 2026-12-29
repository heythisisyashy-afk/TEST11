# Testing

## Automated

```bash
npm run typecheck        # API + web TypeScript
npm test                 # API integration suites + web unit tests (Vitest)
```

Current coverage: 6 API test files / 36 tests (`auth`, `core`, `flows`, `modules`, `platform`, `extras`) and 1 web test file / 4 tests (`src/lib/format.test.ts` for money, status labels, date/time and class-name helpers). `extras.test.ts` also verifies malformed JSON bodies return `400 VALIDATION` instead of `500`.

Core tests cover:

- Money conversion, GST/discount/rounding and haversine distance (`core.test.ts`).
- Auth: login, refresh rotation, RBAC permission matrix, QR token signing/verification (`auth.test.ts`).
- End-to-end order lifecycle: create → accept → prepare → dish ready → served → completed; invalid status transitions and unknown menu items (`flows.test.ts`).
- Table state transitions and status-history validation.
- CRM & loyalty (`adjust`, `redeem`, member cards, segments, campaigns), reservations/availability/public booking/seat/cancel, waitlist, delivery partner + full delivery lifecycle and public tracking, inventory stock/movements/wastage/transfer/forecast, reports and admin analytics, AI config/assistant/forecasts/menu intelligence/insights (`modules.test.ts`).
- Super admin platform console: registration → approval → suspension → kiosk visibility → activity; plans/subscriptions; platform users/session revocation; tickets; announcements (`platform.test.ts`).
- POS billing lifecycle (order → add line → discount → split → pay → refund, drawer open/close, shift start/end), restaurant admin CRUD (categories, coupons, tables, tax config, staff, kitchen stations), waiter floor operations (table status, order transfer between tables, multi-table merge, bill split, assistance, attendance), inventory procurement + recipes, kitchen analytics, geofence config/flags and notification preferences (`extras.test.ts`).

API integration tests use Supertest against the real Express app and PGlite database (one shared database per run, sequential files). They assert authentication, RBAC, tenant isolation, branch scoping, idempotent order creation and QR session validation. Run `npm run db:reset --workspace @restro/api` before the suite if you want a pristine demo database; the suites tolerate accumulated state and clean up temporary rows where possible.

### Manual / scripted smoke checks

The live dev stack (API :4000, web :5173) was also exercised with a full smoke pass covering every GET endpoint (auth, restaurant, POS, kitchen, waiter, invoices, reports, admin analytics/exports, AI, inventory, CRM, reservations, delivery, notifications, geo, platform, public/QR/kiosk) plus the write flows above. Re-run `npm run db:reset --workspace @restro/api` afterwards to restore the pristine demo dataset.

## Manual QA: customer workflow

1. Open `/app/tables`, generate a QR code for Table T01, and scan it with a phone (or open the printed URL).
2. Confirm restaurant logo/name and table badge appear.
3. Turn on geofencing in Settings, reload the QR page, and verify:
   - Inside radius → "Location Verified – You Can Order".
   - Outside radius → outside-zone message + contact/retry.
   - Manager fallback still allows a legitimate QR table order.
4. Filter by veg/Jain, switch language to हिन्दी or मराठी, use voice search if supported.
5. Add a dish, customise spice/add-ons, open recommendations, accept one explicitly, apply `WELCOME10`, choose pay-at-counter.
6. Confirm the order appears instantly in `/app/kds` (open a second browser/device).
7. Use "Need Water / Cutlery / Assistance?" and see the request appear in `/app/requests`.
8. Track live status from the customer page and receive in-app notifications.

## Manual QA: POS & billing

1. Log in as cashier, open `/app/pos`, create a dine-in order for T02, add items, apply discount, select cash, pay partially, then settle the balance.
2. Generate a GST invoice, download PDF, copy the share link, and trigger WhatsApp send (dev adapter logs the message).
3. Split the bill by item and amount; confirm separate payment rows.
4. Attempt a second order submission with the same `Idempotency-Key` — the original response must be returned, not a duplicate order.
5. Request a refund as cashier (blocked), then as owner (approved) and verify audit/refund records.
6. Open/close a cash drawer and check that shift totals match payments.

## Manual QA: kitchen

1. Open `/app/kds` on a laptop and an old Android phone; both should receive the same orders.
2. Accept an order, verify the timer starts, mark one dish ready, confirm the order stays partially complete, then mark all dishes ready and confirm the order auto-advances to READY.
3. Toggle sound alerts, fullscreen mode and station filters; simulate a network drop and confirm websocket reconnect.
4. Check delayed-order highlighting and analytics.

## Manual QA: owner

1. Open `/app/dashboard` and compare KPIs with POS orders.
2. Export sales as CSV, Excel and PDF with a custom date range.
3. Check geo verification report, upsell report, suspicious activity and low-stock alerts.
4. Approve a newly registered restaurant from `/app/platform` as `admin@restroos.dev` / `Admin@123`.

## API smoke test

```bash
curl -s http://localhost:4000/health
curl -s -X POST http://localhost:4000/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"owner@spiceroute.dev","password":"Owner@123"}'
```

Use the returned `data.accessToken` as `Authorization: Bearer …` and include `x-branch-id` for branch-scoped calls. Mutating order/payment endpoints require `Idempotency-Key`.
