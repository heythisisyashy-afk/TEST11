#!/usr/bin/env node
/**
 * RestroOS tunnel agent.
 *
 * Keeps the live Cloudflare Pages frontend (https://restro-os.pages.dev) working while the API runs on
 * this machine:
 *   - restarts the local API on port 4000 if it stops responding,
 *   - keeps a public HTTPS tunnel alive (Cloudflare quick tunnel when available, Serveo SSH otherwise),
 *   - points the stable Cloudflare Worker proxy (infra/api-proxy) at the current tunnel URL whenever
 *     the tunnel reconnects, so the deployed frontend never has to be rebuilt.
 *
 * Start/stop it with scripts\share-live.ps1 (add -Stop to stop everything). Logs: tools\agent.log.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = join(ROOT, 'tools');
const LOG_FILE = join(TOOLS, 'agent.log');
const STATE_FILE = join(TOOLS, 'agent-state.json');
const CLOUDFLARED = join(TOOLS, 'cloudflared.exe');
const KNOWN_HOSTS = join(TOOLS, 'known_hosts');
const WRANGLER_BIN = join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const WRANGLER_CONFIG = join(ROOT, 'infra', 'api-proxy', 'wrangler.toml');

const API_PORT = Number(process.env.RESTRO_API_PORT || 4000);
const API_LOCAL = `http://127.0.0.1:${API_PORT}`;
const WORKER = (process.env.RESTRO_WORKER_URL || 'https://restroos-api.heythisisyashy.workers.dev').replace(/\/+$/, '');
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '5873b6561365e785324dc90d3c08cf24';

const LOOP_MS = 10_000;
const PROBE_TIMEOUT_MS = 8_000;
const CF_BACKOFF_MS = 15 * 60_000; // skip Cloudflare quick tunnels for a while after a failure / 429

mkdirSync(TOOLS, { recursive: true });

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  try {
    if (existsSync(LOG_FILE) && statSync(LOG_FILE).size > 2_000_000) renameSync(LOG_FILE, `${LOG_FILE}.1`);
    appendFileSync(LOG_FILE, `${line}\n`);
  } catch { /* logging must never crash the agent */ }
  console.log(line);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}
function saveState(patch) {
  const next = { ...readState(), ...patch };
  try { writeFileSync(STATE_FILE, JSON.stringify(next, null, 2)); } catch { /* ignore */ }
  return next;
}

/* --------------------------------- single instance -------------------------------- */
const existing = readState();
if (existing.pid && existing.pid !== process.pid) {
  let alive = false;
  try { process.kill(existing.pid, 0); alive = true; } catch { alive = false; }
  if (alive) {
    log(`another tunnel agent is already running (pid ${existing.pid}); exiting`);
    process.exit(0);
  }
}

/* ------------------------------------ helpers ------------------------------------- */
function killTree(proc) {
  if (!proc) return;
  try { proc.kill(); } catch { /* ignore */ }
  if (proc.pid) {
    try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true }); } catch { /* ignore */ }
  }
}

function findSsh() {
  const bundled = join(process.env.WINDIR || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  return existsSync(bundled) ? bundled : 'ssh.exe';
}

function cleanupStaleTunnels() {
  try { spawnSync('taskkill', ['/IM', 'cloudflared.exe', '/F'], { stdio: 'ignore', timeout: 10_000, windowsHide: true }); } catch { /* ignore */ }
  try {
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'ssh.exe' -and $_.CommandLine -match 'serveo\\.net' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    ], { stdio: 'ignore', timeout: 20_000, windowsHide: true });
  } catch { /* ignore */ }
}

/** Ask the RestroOS API /health through a base URL. Returns true only for the real API JSON. */
async function probeApi(baseUrl, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const response = await fetch(`${baseUrl}/health`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return false;
    const text = await response.text();
    if (!text.trimStart().startsWith('{')) return false;
    const data = JSON.parse(text);
    return Boolean(data && data.status === 'ok' && data.service === 'restro-api');
  } catch {
    return false;
  }
}

/** Origin currently configured on the Cloudflare Worker proxy ("" when unset, null when unreachable). */
async function workerOrigin() {
  try {
    const response = await fetch(`${WORKER}/proxy-health`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) return null;
    const data = await response.json().catch(() => null);
    if (!data || data.status !== 'ok') return null;
    return String(data.origin || '');
  } catch {
    return null;
  }
}

/* -------------------------------------- API --------------------------------------- */
let apiStartAttempt = 0;

async function ensureApi() {
  if (await probeApi(API_LOCAL, 4_000)) { apiStartAttempt = 0; return true; }
  const now = Date.now();
  if (!apiStartAttempt) {
    apiStartAttempt = now;
    log('local API is not responding; starting it...');
    try {
      const out = openSync(join(TOOLS, 'api.out.log'), 'a');
      const err = openSync(join(TOOLS, 'api.err.log'), 'a');
      const child = spawn('cmd.exe', ['/c', 'npm run start --workspace @restro/api'], {
        cwd: ROOT,
        detached: true,
        stdio: ['ignore', out, err],
        windowsHide: true,
        env: { ...process.env, WEB_ORIGIN: process.env.WEB_ORIGIN || 'http://localhost:5173,https://restro-os.pages.dev' },
      });
      child.unref();
      closeSync(out);
      closeSync(err);
    } catch (error) {
      log(`could not start the API: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else if (now - apiStartAttempt > 60_000) {
    log('local API still not healthy after 60s; will try starting it again');
    apiStartAttempt = 0;
  }
  return false;
}

/* ------------------------------------ tunnels ------------------------------------- */
/** Cloudflare quick tunnel: returns { kind, url, proc } or { error }. */
async function startCloudflare() {
  if (!existsSync(CLOUDFLARED)) return { error: 'cloudflared-missing' };
  const proc = spawn(CLOUDFLARED, ['tunnel', '--url', API_LOCAL, '--no-autoupdate'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = '';
  const onData = (chunk) => { output = (output + chunk.toString()).slice(-20_000); };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  let url = null;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await sleep(500);
    if (/quick tunnel provisioning failed/i.test(output)) { killTree(proc); return { error: 'rate-limited' }; }
    if (/Registered tunnel connection/.test(output)) {
      const match = output.match(/https:\/\/[a-z0-9.-]+\.trycloudflare\.com/);
      if (match) { url = match[0]; break; }
    }
    if (proc.exitCode !== null) break;
  }
  if (!url) { killTree(proc); return { error: 'no-url' }; }

  // Cloudflare sometimes assigns hostnames that never receive a public DNS record; skip those fast.
  const host = url.replace(/^https:\/\//, '');
  let resolvable = false;
  for (let attempt = 0; attempt < 4 && !resolvable; attempt++) {
    try {
      const dns = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(host)}&type=A`, {
        headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5_000),
      }).then((r) => r.json());
      if (dns && dns.Status === 0 && Array.isArray(dns.Answer) && dns.Answer.length > 0) resolvable = true;
    } catch { /* retry */ }
    if (!resolvable) await sleep(1_500);
  }
  if (!resolvable) { killTree(proc); return { error: 'dns' }; }

  for (let attempt = 0; attempt < 8; attempt++) {
    if (await probeApi(url, 5_000)) return { kind: 'cloudflare', url, proc };
    await sleep(1_500);
  }
  killTree(proc);
  return { error: 'unreachable' };
}

/** Serveo SSH tunnel: returns { kind, url, proc } or null. */
async function startServeo() {
  // Anonymous Serveo tunnels work without offering a key (Serveo rejects unregistered keys offered
  // explicitly with -i), so connect exactly like a plain `ssh -R 80:localhost:4000 serveo.net`.
  const args = [
    '-o', 'StrictHostKeyChecking=no',
    '-o', `UserKnownHostsFile=${KNOWN_HOSTS}`,
    '-o', 'ConnectTimeout=15',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'TCPKeepAlive=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-R', `80:localhost:${API_PORT}`, 'serveo.net',
  ];

  const proc = spawn(findSsh(), args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  const onData = (chunk) => { output = (output + chunk.toString()).slice(-20_000); };
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  let url = null;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await sleep(400);
    const clean = output.replace(/\x1b\[[0-9;]*m/g, '');
    const match = clean.match(/https:\/\/[a-z0-9.-]+\.serveousercontent\.com/);
    if (match) { url = match[0]; break; }
    if (proc.exitCode !== null) break;
  }
  if (!url) { killTree(proc); return null; }

  for (let attempt = 0; attempt < 10; attempt++) {
    if (await probeApi(url, 6_000)) return { kind: 'serveo', url, proc };
    await sleep(1_500);
  }
  killTree(proc);
  return null;
}

/* --------------------------------- worker sync ------------------------------------ */
let lastSyncAttempt = 0;
let workerSyncedUrl = '';

async function syncWorker(url) {
  const current = await workerOrigin();
  if (current === url && await probeApi(WORKER)) {
    workerSyncedUrl = url;
    saveState({ workerSyncedUrl: url, workerSyncedAt: new Date().toISOString() });
    log(`worker proxy is live: ${WORKER} -> ${url}`);
    return true;
  }
  if (Date.now() - lastSyncAttempt < 12_000) return false;
  lastSyncAttempt = Date.now();

  log(`pointing worker proxy ${WORKER} at ${url}`);
  const result = spawnSync(process.execPath, [WRANGLER_BIN, 'deploy', '--config', WRANGLER_CONFIG, '--var', `API_ORIGIN:${url}`], {
    cwd: ROOT,
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID, CI: 'true', WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' },
    encoding: 'utf8',
    timeout: 180_000,
    windowsHide: true,
  });
  if (result.status !== 0) {
    const tail = `${result.stdout || ''}\n${result.stderr || ''}`.trim().split(/\r?\n/).slice(-3).join(' | ');
    log(`worker deploy failed (exit ${result.status}): ${tail.slice(0, 400)}`);
    return false;
  }
  // Cloudflare can serve the previous Worker version from some edges for up to ~a minute after a deploy.
  // Wait for the first deploy to converge instead of redeploying in a loop (redeploys reset that window).
  for (let attempt = 0; attempt < 32; attempt++) {
    if ((await workerOrigin()) === url && await probeApi(WORKER)) {
      workerSyncedUrl = url;
      saveState({ workerSyncedUrl: url, workerSyncedAt: new Date().toISOString() });
      log(`worker proxy is live: ${WORKER} -> ${url}`);
      return true;
    }
    await sleep(1_500);
  }
  log('worker deployed, but the new origin is not confirmed yet; will re-check on the next loop');
  return false;
}

/* ------------------------------------ main loop ----------------------------------- */
let tunnel = null;
let cfSkipUntil = Number(existing.cfSkipUntil || 0);
let stopping = false;

function adoptTunnel(candidate) {
  tunnel = candidate;
  log(`tunnel is up (${candidate.kind}): ${candidate.url}`);
  saveState({ tunnelUrl: candidate.url, tunnelKind: candidate.kind, tunnelSince: new Date().toISOString() });
  candidate.proc.on('exit', (code) => {
    log(`tunnel process (${candidate.kind}) exited with code ${code}`);
    if (tunnel === candidate) tunnel = null;
  });
}

async function reconnect() {
  if (tunnel) killTree(tunnel.proc);
  tunnel = null;
  for (let attempt = 1; attempt <= 4 && !stopping; attempt++) {
    if (Date.now() >= cfSkipUntil) {
      const cf = await startCloudflare();
      if (cf && cf.url) { adoptTunnel(cf); return true; }
      cfSkipUntil = Date.now() + CF_BACKOFF_MS;
      saveState({ cfSkipUntil });
      log(`cloudflare quick tunnel unavailable (${cf ? cf.error : 'unknown'}); skipping it for 15 minutes`);
    }
    const serveo = await startServeo();
    if (serveo) { adoptTunnel(serveo); return true; }
    log(`tunnel attempt ${attempt} failed; retrying...`);
    await sleep(2_000);
  }
  return false;
}

async function loop() {
  let ticks = 0;
  let tunnelFailures = 0;
  while (!stopping) {
    try {
      const apiOk = await ensureApi();
      if (apiOk) {
        if (!tunnel) {
          tunnelFailures = 0;
          await reconnect();
        } else {
          // A free tunnel can miss a single probe (brief 502, interstitial page, network blip). Reconnecting
          // forces a new random tunnel URL and a Worker redeploy (~1 minute of downtime), so only replace
          // the tunnel after three failed rounds, with an immediate second chance in each round.
          let healthy = await probeApi(tunnel.url);
          if (!healthy) {
            await sleep(3_000);
            healthy = await probeApi(tunnel.url);
          }
          if (healthy) {
            tunnelFailures = 0;
          } else {
            tunnelFailures += 1;
            if (tunnelFailures >= 3) {
              log(`tunnel did not answer ${tunnelFailures} health checks in a row; reconnecting`);
              tunnelFailures = 0;
              await reconnect();
            } else {
              log(`tunnel health check failed (${tunnelFailures}/3); retrying before reconnecting`);
            }
          }
        }

        if (tunnel) {
          if (workerSyncedUrl !== tunnel.url) {
            await syncWorker(tunnel.url);
          } else if (ticks % 6 === 0) {
            // Safety net: confirm the worker still points at this tunnel and serves API responses.
            const origin = await workerOrigin();
            if (origin !== tunnel.url) {
              log(`worker points at ${origin === null ? 'an unreachable origin' : origin || '(nothing)'} instead of ${tunnel.url}; resyncing`);
              workerSyncedUrl = '';
              await syncWorker(tunnel.url);
            } else if (!(await probeApi(WORKER))) {
              log('worker health check failed although the origin matches; will re-check on the next loop');
            }
          }
        }
      }
    } catch (error) {
      log(`loop error: ${error instanceof Error ? error.message : String(error)}`);
    }
    ticks += 1;
    if (!stopping) await sleep(LOOP_MS);
  }
}

function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  log(`stopping (${reason})`);
  if (tunnel) killTree(tunnel.proc);
  saveState({ pid: 0, stoppedAt: new Date().toISOString() });
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

log('tunnel agent starting');
cleanupStaleTunnels();
saveState({ pid: process.pid, startedAt: new Date().toISOString() });
void loop();
