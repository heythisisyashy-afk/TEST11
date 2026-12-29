# Setup & configuration

## 1. Prerequisites

- Node.js 20+ (Node 24 recommended), npm 10+.
- No database install is needed for development: PGlite runs PostgreSQL 17 in-process.
- For production, PostgreSQL 15+ (or the included `docker-compose.yml`).

## 2. Local development

```bash
cd restro-os
cp .env.example .env
npm install
npm install-scripts approve esbuild   # only when npm blocked the postinstall
npm run db:reset
npm run dev
```

- API: <http://localhost:4000/health>
- Web PWA: <http://localhost:5173>
- WebSocket: `ws://localhost:4000/ws`

`db:reset` is destructive and dev-only. It drops all RestroOS tables, re-applies migrations and loads the demo seed.

## 3. Environment variables

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` requires `JWT_SECRET`, enables helmet CSP and secure cookies. |
| `DATABASE_DRIVER` | `pglite` | Set to `pg` for a real PostgreSQL server. |
| `DATABASE_URL` | local docker URL | Used only with `pg`. |
| `PGLITE_DATA_DIR` | `./data/pglite` | Persistent embedded DB directory (gitignored). |
| `JWT_SECRET` | ephemeral in dev | Must be a long random string in production. |
| `WEB_ORIGIN` | `http://localhost:5173` | Comma-separated CORS allowlist of browser origins. |
| `PUBLIC_WEB_URL` | first non-localhost `WEB_ORIGIN` | Public site URL used for guest links (QR menu codes) when the request has no allowed `Origin` header. In the browser the QR link is built from the site the staff member is using. |
| `GOOGLE_CLIENT_ID` | *(blank)* | OAuth 2.0 Web client ID (`…apps.googleusercontent.com`) from Google Cloud Console. When set, the login and register pages show a working "Continue with Google" button. Leave blank to keep Google sign-in disabled. |
| `WHATSAPP_PROVIDER` | `dev` | `dev` logs messages; any other value uses integration config. |
| `PAYMENT_PROVIDER` | `dev` | `dev` settles instantly; never store raw card data. |
| `AI_PROVIDER` | `none` | The built-in engine is deterministic and explainable. |
| `STORAGE_DRIVER` | `local` | Uploads go to `UPLOAD_DIR`. |

Secrets can also be stored per restaurant in `integration_configs` (encrypted at rest by your secret manager in production). Never commit real tokens.

## 4. Production database

```bash
docker compose up -d postgres
DATABASE_DRIVER=pg DATABASE_URL=postgres://restro:<password>@host:5432/restro_os npm run db:migrate
```

Migrations are idempotent (`CREATE TABLE IF NOT EXISTS`, tracked in `schema_migrations`).

## 5. First restaurant

1. Register at `/register` or use the seeded `owner@spiceroute.dev` / `Owner@123`.
2. Create branches under **Branches**. Each branch has its own tables, menu, stock, tax config and staff.
3. Generate table QR codes under **Tables & QR**. Each QR encodes a signed 12-hour session token; print the downloaded image and place it on the table.
4. Configure menu, categories, variants, option groups, dietary/allergen labels and images in **Menu Manager**.
5. Enable geo-fencing only after saving verified coordinates per branch (Owner → Settings → Geo-fence). Keep `graceMeters` at 25+ to tolerate indoor GPS drift and use manager fallback for legitimate table QR orders.
6. Configure WhatsApp/payment providers in Settings or via `integration_configs`.

## 6. Role-based workspaces

| Role | Primary screen | What they can do |
| --- | --- | --- |
| Customer | `/m/:qrToken`, `/t/:tableCode`, `/o/:token`, `/i/:token`, `/track/:token` | Browse, customise, order, pay, track, request help, view invoice/delivery status |
| Kiosk | `/k/:branchId?` | Public self-ordering touchscreen flow; choose outlet when no branch is in the URL |
| Cashier | `/app/pos`, `/app/orders`, `/app/invoices` | Create orders, split, discounts, payments, invoices, drawer/shift |
| Captain / Waiter | `/app/waiter`, `/app/requests` | Tables, orders, requests, transfers, attendance |
| Chef | `/app/kds`, `/app/analytics` | Browser KDS, timers, dish statuses, stations, kitchen analytics |
| Manager | `/app/dashboard`, `/app/reports`, `/app/menu`, `/app/tables`, `/app/inventory`, `/app/crm`, `/app/reservations`, `/app/delivery`, `/app/staff` | Branch operations (assigned branches only) |
| Owner | all `/app/*` screens | Restaurant-wide access across every active branch, settings, notifications, AI, branches |
| Super admin | `/app/platform` | Approve restaurants, plans, subscriptions, tickets, announcements, platform users |

Switch branch from the top bar; the selected branch is sent as `x-branch-id` on every authenticated request. Branch-scoped roles (manager, cashier, waiter) only see their assigned branches; restaurant-wide roles (`branch_id = NULL`, e.g. owner) can access every active branch. Demo seed: owner → MAIN + HARB; manager/cashier/waiter → MAIN; chef → MAIN + HARB.

Demo accounts (seeded by `db:reset`):

| Role | Email | Password |
| --- | --- | --- |
| Owner | `owner@spiceroute.dev` | `Owner@123` |
| Manager | `manager@spiceroute.dev` | `Manager@123` |
| Cashier | `cashier@spiceroute.dev` | `Cashier@123` |
| Waiter | `waiter@spiceroute.dev` | `Waiter@123` |
| Chef | `chef@spiceroute.dev` | `Chef@123` |
| Super admin | `admin@restroos.dev` | `Admin@123` |

## 7. Installing the PWA

Build with `npm run build` and serve `apps/web/dist` over HTTPS. Open the site and use the browser's "Install app" action. See `/install` in the app for platform-specific steps. The service worker caches menu data and food images for offline browsing; orders always require a connection and are protected by idempotency keys.

## 8. Integrating providers

- **WhatsApp Business API**: set `WHATSAPP_API_URL`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`, or store `baseUrl`, `token`, `phoneNumberId` in `integration_configs(provider='whatsapp')`. Consent is checked before marketing messages.
- **Payments**: configure a payment webhook URL in `integration_configs(provider='payment')`. The adapter sends amount in minor units plus an idempotency key; no raw card data is sent or stored.
- **SMS/Email**: general webhook providers accept `{to, body, subject}` and honour optional bearer tokens.
- **AI**: the built-in engine works offline. Set `AI_PROVIDER` and `AI_API_KEY` only if you add an external LLM adapter; AI never mutates financial records without approval.
