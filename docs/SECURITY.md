# Security & reliability controls

## Authentication and authorisation

- Passwords are hashed with bcrypt (cost 12). Access tokens expire in 15 minutes; refresh tokens are hashed with SHA-256 in `sessions`, rotated on use and revocable on logout.
- RBAC is enforced with `authenticate` + `requirePerm`/`requirePlatform`. Permissions come from `role_permissions` plus the shared role matrix.
- Customer QR sessions are signed 12-hour JWTs tied to a restaurant, branch, table and guest id; the server validates the corresponding `qr_sessions` row before serving menu or accepting orders.
- Delivery and order-tracking links use scoped signed tokens.

## Tenant isolation

Every business table carries `restaurant_id` (and usually `branch_id`). Queries derive these from `req.ctx`, never from user-supplied JSON. Restaurant owners cannot select another tenant; platform-admin endpoints are separate and explicitly guarded.

## Financial integrity

- Money is integer minor units; all totals, taxes, discounts and rounding are recalculated server-side in `core/orders.ts`/`core/money.ts`.
- Order and payment routes require `Idempotency-Key`; `idempotency_keys` uses a unique expression index so concurrent retries return the original response.
- Duplicate order heuristics, refund approval workflow (`refund.approve`), cash draweropening/closing and audit logs protect the payment lifecycle.
- Raw card details are never accepted or stored; gateway adapters receive amounts and references only.

## Geo-fencing privacy

- Location is requested only when a branch has geofencing enabled for the current order type.
- Distance is computed server-side with haversine; the browser never decides eligibility.
- GPS is a risk signal, not proof of presence: QR session validity, session age, repeat-attempt patterns and manager fallback are combined. Indoor drift is tolerated via configurable `graceMeters`, and legitimate table QR orders can be approved by a manager.
- Only verification outcomes (result, distance, risk score) are retained in `location_verifications`; no continuous tracking is performed.

## Input and transport protection

- Helmet security headers, CORS allowlist, compression and JSON size limits.
- Express rate limiting on `/api`; stricter limits on auth and flagged geo attempts.
- Zod validates every request body; `parseId` rejects malformed UUIDs; SQL uses parameterised queries.
- TLS is required in production for camera, geolocation, service workers and secure cookies.

## Notifications and consent

Marketing campaigns and WhatsApp order updates require customer consent flags in `customers.consent`. Delivery status is tracked per channel in `notification_deliveries`, including provider errors.

## Audit, monitoring and backup

- `audit_logs` records actor, action, entity, before/after, IP and user agent.
- `suspicious_activities` records fake-location patterns, unavailable-item events and duplicate attempts.
- Health endpoint: `/health`. Monitor failed deliveries, websocket reconnects, rate-limit hits and low-stock alerts.
- Schedule encrypted PostgreSQL backups and periodic restore drills.

## Secrets

All credentials come from environment variables or per-restaurant `integration_configs`. No API keys, passwords or tokens are hardcoded. In production, use a secret manager and rotate JWT/payment/WhatsApp credentials regularly.
