# Deployment

## Production architecture

```
Internet → HTTPS reverse proxy (Caddy/Nginx)
             ├─ /            → static PWA (apps/web/dist)
             ├─ /api         → RestroOS API (Node, port 4000)
             └─ /ws          → WebSocket upgrade to API
API → PostgreSQL 15+ (DATABASE_DRIVER=pg)
API → object storage (logos, food images, PDF invoices)
API → WhatsApp / payment / SMS / email providers via adapters
```

## Steps

1. **Provision PostgreSQL** and create a database/user. Run migrations:
   ```bash
   DATABASE_DRIVER=pg DATABASE_URL=postgres://user:pass@host:5432/restro_os npm run db:migrate
   ```
   Do **not** run `db:seed` in production. Create the first restaurant through `/register` and approve it from the super-admin panel.

2. **Set environment** (see `.env.example`): `NODE_ENV=production`, strong `JWT_SECRET`, `WEB_ORIGIN=https://your-domain`, `DATABASE_DRIVER=pg`, `DATABASE_URL`, provider credentials, `STORAGE_DRIVER` and upload/object storage settings.

3. **Build**:
   ```bash
   npm ci
   npm install-scripts approve esbuild
   npm run build
   ```
   The API runs from TypeScript via `tsx` (`npm start --workspace @restro/api`); the web PWA is served from `apps/web/dist`.

4. **Run** behind a process manager (systemd/PM2/Docker):
   ```bash
   NODE_ENV=production npm start --workspace @restro/api
   ```
   Serve `apps/web/dist` with long-lived cache headers for hashed assets and `index.html` with `no-cache`. Configure the reverse proxy to forward the `Upgrade` header for `/ws`.

5. **HTTPS is mandatory** for camera QR scanning, geolocation, service workers and browser notifications.

6. **Backups**: schedule `pg_dump` at least daily and test restores. Invoices and payments should also be archived to object storage. PGlite data lives in `PGLITE_DATA_DIR` for dev only.

7. **Monitoring**: watch `/health`, API error rates, websocket reconnect rates, failed notification deliveries, suspicious activities and low-stock alerts. Audit logs are in `audit_logs`.

8. **Scaling**: the API is stateless except for websockets. For multiple API instances, add Redis Pub/Sub behind `RealtimeHub.publish` so kitchen/customer events fan out across processes. PostgreSQL remains the source of truth; idempotency keys prevent duplicate orders/payments.

## Cloudflare Pages (frontend PWA)

The React PWA is a static SPA and can be hosted on Cloudflare Pages. The Express API (with PostgreSQL/PGlite and WebSockets) is **not** a static site and needs a Node host; see the two options below.

### Deploy the web app

```bash
npx wrangler login
npx wrangler pages project create restro-os --production-branch main --force   # first time only
export CLOUDFLARE_ACCOUNT_ID=<your-account-id>                                 # when you have multiple accounts
npm run deploy:web
```

`npm run deploy:web` builds `apps/web` and uploads `apps/web/dist` (which contains `_redirects` for SPA fallback and `_headers` for asset caching). The default URL is `https://restro-os.pages.dev`; attach a custom domain in the Cloudflare dashboard if needed. Wrangler 4.177+ delegates `pages` commands to a newer Cloudflare Workers flow and may fail when run from a workspace root; `--force` on the one-time project creation uses the classic Pages flow directly (as the CLI itself recommends) and is not needed afterwards. If you deploy with a different account, pass `CLOUDFLARE_ACCOUNT_ID` or `--project-name` accordingly.

> **Current status:** <https://restro-os.pages.dev> is live and points at the hosted production API on Render (`https://restroos-api-yvvl.onrender.com` — Docker web service `restroos-api` + managed PostgreSQL `restroos-db`, provisioned from `render.yaml`). Google sign-in is enabled and production builds hide the development demo quick-fill and never seed demo accounts. The Render free plan sleeps after ~15 minutes of inactivity, so the first request after a quiet period can take 30–60 s; the web app now sends a wake-up ping on load and retries safe requests (GETs + auth) with backoff during cold starts, and `.github/workflows/keepalive.yml` pings `/health` every 10 minutes to keep the service warm (a paid always-on plan removes cold starts entirely). The older Worker + PC tunnel bridge (`scripts/tunnel-agent.mjs`, `infra/api-proxy`, "Temporary live demo from this machine" below) is retired for the live site and only serves the local development dataset; `share-live.ps1` detects a hosted `VITE_API_URL` in `apps/web/.env.production` and refuses to overwrite it, and the Windows startup shortcut for the bridge has been removed — shutting down the development PC no longer affects the live site.

### Connect the API

Pick one:

1. **API on a Node host + Pages frontend (fastest)**: deploy `apps/api` (or the whole repo) to Render/Railway/Fly/VPS with PostgreSQL 15+ and WebSockets, then rebuild the web app with the API origin baked in and restart deployments:
   ```bash
   VITE_API_URL=https://api.your-domain.example VITE_WS_URL=wss://api.your-domain.example npm run deploy:web
   ```
   On the API set `WEB_ORIGIN=https://restro-os.pages.dev` (comma-separated list is supported for preview URLs), `NODE_ENV=production`, a strong `JWT_SECRET`, `DATABASE_DRIVER=pg`, `DATABASE_URL` and provider credentials. CORS must allow the Pages origin; WebSockets connect directly to the API host.
2. **Same-origin proxy**: keep the frontend on Pages and add a Pages `_redirects` rule such as `/api/* https://api.your-domain.example/api/:splat 200` (reverse proxy). WebSockets still need `VITE_WS_URL` pointing at the API host.

A Cloudflare Worker-only deployment is not a drop-in target: Express + `ws` + PGlite filesystem persistence do not run unchanged on Workers. It would require porting the API to Workers (external Postgres via Hyperdrive/`pg`, Durable Objects for realtime, R2 for uploads), which is a separate project.

### Going to production (real hosting)

The tunnel setup below is a demo bridge that depends on the development PC. For real restaurants, host the API on an always-on Node service with managed PostgreSQL and point the Pages frontend at it. The repository ships everything needed:

| File | Purpose |
| --- | --- |
| `render.yaml` | Render Blueprint: managed PostgreSQL + Docker web service, wired `DATABASE_URL`, generated `JWT_SECRET`, health check `/health`. |
| `Dockerfile` / `.dockerignore` | Portable production image for Render, Railway, Fly.io or any VPS. Runs as non-root, includes a `/health` healthcheck. |
| `.env.production.example` | Production environment template with every variable explained. |
| `npm run create-admin` | Creates or resets a platform super-admin on an empty production database (no demo seed needed). |

**Built-in production guards** (`apps/api/src/config.ts`): when `NODE_ENV=production` the API refuses to boot if `JWT_SECRET` is missing, shorter than 32 characters or still a placeholder, or if `DATABASE_DRIVER` is not `pg` (override only for a single-instance demo with a persistent volume: `ALLOW_PGLITE_IN_PRODUCTION=true`). It logs warnings when `PAYMENT_PROVIDER`/`WHATSAPP_PROVIDER`/`SMS_PROVIDER`/`EMAIL_PROVIDER` are still `dev` (those adapters only log messages and mark payments paid without moving money) or when the web/public origin is localhost.

#### Option A — Render Blueprint (fastest)

1. Push the repository to GitHub (create a **private** repo; `.env` is gitignored).
2. In Render: **New + → Blueprint**, select the repo. Render provisions `restroos-db` (PostgreSQL) and `restroos-api` (Docker, `NODE_ENV=production`, `DATABASE_DRIVER=pg`, `DATABASE_URL` from the database, generated `JWT_SECRET`, `WEB_ORIGIN`/`PUBLIC_WEB_URL=https://restro-os.pages.dev`).
3. When prompted, set `GOOGLE_CLIENT_ID` (optional) and any real provider credentials. Use a paid plan + backups for anything beyond a pilot — Render's free web service sleeps after inactivity and the free PostgreSQL instance is time-limited.
4. The API runs migrations automatically on boot (`server.ts` → `runMigrations()`). Check `https://<service>.onrender.com/health` returns `{"status":"ok","service":"restro-api",...}`.

#### Option B — Docker on any VPS / Railway / Fly.io

```bash
docker build -t restroos-api .
cp .env.production.example .env        # fill DATABASE_URL, JWT_SECRET, WEB_ORIGIN, PUBLIC_WEB_URL
docker run -d --name restroos-api --env-file .env -p 4000:4000 -v restroos-data:/app/apps/api/data restroos-api
```

Put the container behind an HTTPS reverse proxy (Caddy/Nginx) that forwards WebSocket upgrades to port 4000, and use that `https://` hostname as `VITE_API_URL`/`VITE_WS_URL` (Step 2 below). Uploads (`UPLOAD_DIR`) are stored on the mounted volume — only local-disk storage is implemented today, so keep a persistent volume (or mount a bucket).

#### Step 2 — Database bootstrap (no demo data)

- **Never set `RUN_SEED=true` in production.** The seed creates the demo restaurant *and* published demo accounts (`owner@spiceroute.dev / Owner@123`, super-admin `admin@restroos.dev / Admin@123`, …).
- First restaurant owner: use **Create a restaurant account** at `/register` (email + password, or Google once configured). Registration creates the restaurant with status `pending`; approve it with the platform admin.
- Platform super-admin on an empty database:
  ```bash
  npm run create-admin -- --email you@example.com --password 'a-long-unique-passphrase' --name 'Your Name'
  # inside Docker:
  docker exec -it restroos-api npm run create-admin --workspace @restro/api -- --email you@example.com --password 'a-long-unique-passphrase' --name 'Your Name'
  ```
  Passwords must be at least 12 characters; the command creates the user or resets an existing one (promoting it to platform admin and revoking its sessions). It never prints the password.
- Enable automated backups on the PostgreSQL instance and rehearse a restore before going live.

#### Step 3 — Point the Pages frontend at the hosted API

```bash
VITE_API_URL=https://api.your-domain.example VITE_WS_URL=wss://api.your-domain.example npm run deploy:web
```

(or edit `apps/web/.env.production` and run `npm run deploy:web`). Then stop using the tunnel bridge on this machine:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -Stop
powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -UninstallStartup
```

The Cloudflare Worker proxy (`infra/api-proxy`) and `scripts/tunnel-agent.mjs` are no longer needed once the API has its own public HTTPS host.

#### Go-live checklist

- [ ] Hosted API answers `GET /health` and `wss://…/ws` handshakes over HTTPS; Pages built with the hosted `VITE_API_URL` / `VITE_WS_URL`.
- [ ] `WEB_ORIGIN` contains every frontend origin (including custom domains) and `PUBLIC_WEB_URL` is the customer-facing site — scan a table QR on a real phone.
- [ ] Fresh production database, no `RUN_SEED`, no published demo passwords; platform admin created with `create-admin`.
- [ ] `JWT_SECRET` and provider credentials live only in the host's secret settings; rotate anything that was ever shared insecurely.
- [ ] Google OAuth consent screen published (or test users added) and `GOOGLE_CLIENT_ID` set on the API.
- [ ] Real payment/WhatsApp/SMS/email providers configured; billing and GST invoice details verified for your market.
- [ ] Automated database backups + restore test, uptime check on `/health`, log/error monitoring, and a load test with the expected dinner-rush devices.
- [ ] Privacy policy, terms and data-handling/legal requirements in place; repository under git with CI running `npm run typecheck` and `npm test`.

#### Paid upgrade, backups and housekeeping (Render)

The free Render web service sleeps when idle and its free PostgreSQL expires after the free window. Before real restaurant data matters:

1. **Add a payment method**: Render dashboard → account menu → **Billing** → add card.
2. **Upgrade the API service**: open `restroos-api` → **Settings** → instance type/plan → **Starter** (always-on, no cold starts) → save. Wait for the deploy to go live.
3. **Upgrade the database**: open `restroos-db` → **Settings** → plan → **Starter** (paid PostgreSQL does not expire and includes automated daily backups with point-in-time restore — confirm restore points appear under the database's **Backups** section, and test a restore on a fork before relying on it).
4. **Do not click “Manual sync” on the blueprint yet**: `render.yaml` still says `plan: free`, and a sync applies the file. Update the two `plan:` values in `render.yaml` to `starter` first (one-line commit), then syncing is safe and also applies the WhatsApp/AI credential prompts.
5. **Bootstrap the platform admin** (Shell is available on paid instances): open `restroos-api` → **Shell** and run
   `npm run create-admin -- --email you@example.com --password 'a-long-passphrase-12+-chars' --name 'Your Name'`.
   Never paste this password into chat/tickets — run it only in the shell.
6. **Remove verification workspaces** created during deployment testing (dry-run first, then confirm), also from the Shell:
   `npm run cleanup-test` then `npm run cleanup-test -- --confirm`.
7. **Publish the Google consent screen** (Google Cloud Console → OAuth consent screen → Publish app) so any Google account can sign in, not just test users. Also reset the OAuth client secret if it was ever shared outside the console — this app never needs the secret.
8. **Providers**: WhatsApp works by setting `WHATSAPP_PROVIDER` to a non-`dev` value plus `WHATSAPP_API_URL` / `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_ID` (Meta Cloud API) in the service env. Payments have a native Razorpay adapter: set `PAYMENT_PROVIDER=razorpay` with `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` (Dashboard → Settings → API Keys; test keys `rzp_test_…` until KYC activation, then `rzp_live_…`; enter the secret only in host env settings, never in git/chat). The POS then creates a Razorpay order server-side, opens Checkout.js, and records the payment only after HMAC signature verification plus a server-side payment lookup (captured status + amount). Cash/manual methods are unaffected, and online methods cannot be marked paid without Razorpay verification. A Razorpay `acc_…` linked-account ID (Route) is *not* needed for basic checkout. Webhook reconciliation (recording payments if the browser closes mid-checkout) is a follow-up; until then, reconcile any such payment in the Razorpay dashboard and record it manually with its payment reference. Email/SMS still call per-restaurant webhook URLs configured in the database (Settings → Integrations). Uploads stay on the container disk (`STORAGE_DRIVER=local`) until an object-storage driver (R2/S3) is implemented; treat menu photos as temporary until then.

### Temporary live demo from this machine (stable Worker proxy + tunnel agent)

When no Node host is available yet, the live PWA talks to a **fixed Cloudflare Worker URL** instead of an ephemeral tunnel URL:

```
phone / desktop browser -> https://restroos-api.heythisisyashy.workers.dev   (infra/api-proxy, stable)
                        -> public HTTPS tunnel (random URL, recreated automatically)
                        -> RestroOS API + WebSockets on localhost:4000 (this machine)
```

Because the Worker URL never changes, the deployed frontend never has to be rebuilt when the tunnel reconnects.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1                 # start / repair everything
powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -InstallStartup # also auto-start at Windows logon
powershell -ExecutionPolicy Bypass -File scripts\share-live.ps1 -Stop           # stop the agent, tunnel and API
```

What it does:

1. Starts the background agent `scripts/tunnel-agent.mjs` (logs: `tools\agent.log`, state: `tools\agent-state.json`).
2. The agent restarts `npm run start --workspace @restro/api` if the API stops responding, keeps a tunnel alive (**Cloudflare quick tunnel** when available, otherwise **Serveo SSH tunnel** `ssh -R 80:localhost:4000 serveo.net`), and on every reconnect redeploys the Worker (`wrangler deploy --config infra/api-proxy/wrangler.toml --var API_ORIGIN:<tunnel>`) so the fixed URL points at the new tunnel. A kill-test recovers in ~15–30 s.
3. `share-live.ps1` waits until `https://restroos-api.heythisisyashy.workers.dev/health` answers with the real API health payload.
4. It writes the Worker URL to `apps/web/.env.production` (`VITE_API_URL` / `VITE_WS_URL`) and runs `npm run deploy:web` only when that file changed (normally once).

Worker (`infra/api-proxy/src/index.js`): proxies all HTTP methods/bodies plus WebSocket upgrades (realtime channels), passes the browser's `Origin` through so API CORS applies, and converts tunnel-provider error pages (502/503/504/530 or HTML warning pages) into a CORS-friendly `503 { error: { code: 'API_OFFLINE' } }` JSON response. `GET /proxy-health` reports the tunnel origin currently configured on the Worker.

CORS: `WEB_ORIGIN` accepts a comma-separated list; `.env` uses `WEB_ORIGIN=http://localhost:5173,https://restro-os.pages.dev`, and `https://<hash>.restro-os.pages.dev` preview origins are always allowed (`apps/api/src/app.ts`).

Guest QR menu links: `GET /api/restaurant/tables/:id/qr` builds the menu URL from the `Origin` of the request when it is an allowed web origin (so generating or printing QR codes from `https://restro-os.pages.dev` gives `https://restro-os.pages.dev/m/<token>`), otherwise from `PUBLIC_WEB_URL` (falling back to the first non-localhost `WEB_ORIGIN` entry). A `localhost` value is never handed to guests. The table's friendly link on `/app/tables` uses `/t/<table code>?branch=<branch code>`, which resolves to the table's live QR token through `GET /api/customer/table/:code` — the same customer menu page.

Google sign-in (optional): the login page ("Continue with Google") and register page ("Sign up with Google") use Google Identity Services with the official Google button and the API verifies the returned ID token (`apps/api/src/core/google.ts`: RS256 signature against Google's JWKS, issuer, audience, expiry and verified email) before issuing normal RestroOS session tokens. To enable it:

1. In [Google Cloud Console](https://console.cloud.google.com/apis/credentials) create (or pick) a project, configure the OAuth consent screen (External; add test users while the app is in "Testing"), then **Create credentials → OAuth client ID → Web application**.
2. Under **Authorized JavaScript origins** add `https://restro-os.pages.dev` (and `http://localhost:5173` for local development). No redirect URI is needed for the popup flow.
3. Put the client ID (`…apps.googleusercontent.com`) in the root `.env` as `GOOGLE_CLIENT_ID=…` and restart the API (`scripts\share-live.ps1 -Stop` then `scripts\share-live.ps1`). The web frontend reads it at runtime from `GET /api/auth/providers`, so no Pages rebuild is needed.
4. On the login page, any existing active RestroOS user whose email matches the Google account is signed in (`POST /api/auth/google`). On the register page, choosing a Google account then submitting the form creates the owner account and restaurant with no password (`POST /api/auth/google/register`).

While `GOOGLE_CLIENT_ID` is blank the button stays visible but explains that Google sign-in is not switched on; it never fakes a login.

Troubleshooting: the client **secret** is not used by this flow and does not need to be stored anywhere. If clicking the Google button opens a popup saying **"Access blocked: Authorization Error — no registered origin" (Error 401: invalid_client)**, the site's origin is missing from the OAuth client: add `https://restro-os.pages.dev` under **Authorized JavaScript origins** of that exact client ID, save, wait a few minutes and retry in a fresh tab. The button itself may look fine before this is fixed because Google renders it client-side without checking the origin. If the popup shows "Error 403: access_denied" / "app has not completed the Google verification process", add your Google account under **OAuth consent screen → Test users** or publish the consent screen.

Caveats of this approach:

- It is a demo bridge, not permanent hosting: the API, database and tunnel live on this machine. If the machine sleeps/shuts down or loses internet, the live site returns "API temporarily offline" until it is back and the agent reconnects. With `-InstallStartup` the agent starts automatically at Windows logon (shortcut in the Startup folder).
- The Worker belongs to Cloudflare account `5873b6561365e785324dc90d3c08cf24` (`restroos-api.heythisisyashy.workers.dev`); redeploy it with `CLOUDFLARE_ACCOUNT_ID` set to that account (the agent does this for you) or change `RESTRO_WORKER_URL` / `infra/api-proxy/wrangler.toml`.
- Serveo's free tier shows an HTML warning page only for direct browser navigation to the tunnel URL itself; API calls and WebSockets from the app pass through untouched (and the Worker turns any HTML page into an `API_OFFLINE` JSON error anyway).
- Data lives in the local PGlite database on this machine (`apps/api/data/pglite`), and the API runs with the development `.env` (`NODE_ENV=development`). Use a real Node host + PostgreSQL + `NODE_ENV=production` for anything beyond a demo. To switch to permanent hosting, set `VITE_API_URL` / `VITE_WS_URL` to the hosted API (or point `API_ORIGIN` at it) and stop the agent.

### Local verification of the Pages build

```bash
npm run build --workspace @restro/web
npm run preview --workspace @restro/web     # serves dist at http://localhost:4173
```

## Docker notes

`docker-compose.yml` provides PostgreSQL for local or co-located deployments. Add API/web services with your own Dockerfile if desired; the monorepo uses npm workspaces, so copy the whole repo and run `npm ci` in the image.

## Rollback

Migrations are forward-only by design. For rollback, restore the last known good `pg_dump` or create a compensating migration in `apps/api/src/db/migrations/` (never edit an applied migration).
