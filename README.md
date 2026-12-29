# RestroOS

A complete restaurant management ecosystem: customer QR ordering, POS & billing, kiosk, captain app, browser-based KDS, owner dashboard, inventory, CRM, reservations, delivery, AI insights, multi-branch and super-admin controls.

## Quick start (Windows / macOS / Linux)

```bash
cd restro-os
cp .env.example .env
npm install
npm install-scripts approve esbuild   # only if npm blocked esbuild's postinstall
npm run db:reset                      # embedded PostgreSQL (PGlite) + demo seed
npm run dev                           # API :4000 and PWA :5173
```

Open <http://localhost:5173>.

### Demo logins (development seed only)

| Role | Email | Password |
| --- | --- | --- |
| Owner | `owner@spiceroute.dev` | `Owner@123` |
| Manager | `manager@spiceroute.dev` | `Manager@123` |
| Cashier | `cashier@spiceroute.dev` | `Cashier@123` |
| Captain | `waiter@spiceroute.dev` | `Waiter@123` |
| Chef | `chef@spiceroute.dev` | `Chef@123` |
| Super admin | `admin@restroos.dev` | `Admin@123` |

The seed creates **Spice Route** with two branches, 20 tables, a full menu, recipes, stock and a sample loyalty customer. Never run `npm run db:seed` against production.

### Live site extras

- **Customer QR menus:** on `/app/tables` the QR code, "Direct menu link" and printed cards encode the public site URL (`https://restro-os.pages.dev/m/<token>` when generated from the live site) — guests scan with their phone camera and the menu opens straight away. Configure `PUBLIC_WEB_URL` for links generated outside a browser.
- **Continue with Google:** login and register pages show a Google sign-in option. It is enabled by pasting a Google OAuth Web client ID into `GOOGLE_CLIENT_ID` in `.env` (authorized JS origin `https://restro-os.pages.dev`); see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) → "Google sign-in (optional)". Until then the button explains that it is not configured yet.

## Architecture

```
restro-os/
├─ apps/api/                 Express 4 + TypeScript REST API + WebSocket
│  ├─ src/db/migrations/     PostgreSQL migrations (also run on PGlite)
│  ├─ src/core/              auth, RBAC, tenancy, money, orders, payments,
│  │                         notifications, realtime, idempotency, audit
│  └─ src/modules/           one router per product module
├─ apps/web/                 React 18 + Vite + Tailwind PWA
│  └─ src/features/          customer, kiosk, POS, kitchen, waiter, admin, …
├─ packages/shared/          domain types, permissions, money & geo helpers
└─ docs/                     architecture, API contracts, setup, testing, deployment
```

- **Local dev/test:** PGlite (PostgreSQL compiled to WASM) — no Docker required.
- **Production:** set `DATABASE_DRIVER=pg` and `DATABASE_URL`; the same migrations and queries run against PostgreSQL 15+.
- **Real-time:** `ws` server at `/ws` with channel-scoped authorization.
- **Tenant isolation:** every scoped query is filtered by `restaurant_id` and `branch_id` derived from the authenticated session or signed QR token — never from request bodies.
- **Money:** stored and transmitted as integer minor units; tax/discount/rounding are always recalculated server-side.
- **Integrations:** WhatsApp, SMS, email, payments and AI use adapter interfaces. Missing credentials degrade to logged local adapters; no keys are hardcoded.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start API + web with hot reload |
| `npm run dev:api` / `npm run dev:web` | Start one side |
| `npm run db:migrate` | Apply pending migrations |
| `npm run db:seed` | Add demo data (safe to re-run) |
| `npm run db:reset` | Drop, migrate and seed (dev only) |
| `npm run create-admin -- --email … --password … --name …` | Create or reset a platform super-admin on a production database (min 12-char password, revokes its sessions) |
| `npm run typecheck` | TypeScript check for API + web |
| `npm test` | Unit and API integration tests |
| `npm run build` | Typecheck API + production build of the web PWA |
| `npm run deploy:web` | Build the web PWA and deploy it to Cloudflare Pages (`restro-os`) |
| `powershell -File scripts\share-live.ps1` | Keep the live Pages site (phone + desktop) signed in by running the API, tunnel agent and stable Worker proxy (`infra/api-proxy`) from this machine; `-InstallStartup` auto-starts at logon, `-Stop` stops everything; see `docs/DEPLOYMENT.md` |
| `render.yaml` / `Dockerfile` | Production hosting: Render Blueprint (managed PostgreSQL + API web service) or Docker image for any VPS; see `docs/DEPLOYMENT.md` → "Going to production" and `.env.production.example` |

## Product phases

1. **Phase 1** — auth, restaurant setup, menu, QR ordering, POS, billing, KDS.
2. **Phase 2** — waiter app, kiosk, tables, reservations, waitlist.
3. **Phase 3** — inventory, CRM, loyalty, reporting.
4. **Phase 4** — multi-branch, AI, subscriptions, super admin.
5. **Addendum** — geo-fencing/anti-fake shield, browser KDS, AI upselling, notification engine, advanced security.

See [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md) for every endpoint and [docs/SETUP.md](docs/SETUP.md) for configuration.
