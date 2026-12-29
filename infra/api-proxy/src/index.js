/**
 * RestroOS API proxy (Cloudflare Worker).
 *
 * Stable public entry point for the RestroOS API, which runs on the development machine behind an
 * ephemeral tunnel. The tunnel URL is stored in the API_ORIGIN variable and updated by
 * scripts/tunnel-agent.mjs whenever the tunnel reconnects, so the frontend can keep using this
 * fixed origin (https://restroos-api.<account>.workers.dev) without being rebuilt or redeployed.
 *
 * Handles regular HTTP requests (streaming bodies in both directions) and relays WebSocket
 * upgrades (the realtime kitchen/dashboard/order channels).
 */

const ALLOWED_ORIGIN = /^https:\/\/([a-z0-9-]+\.)?restro-os\.pages\.dev$/i;
const LOCAL_ORIGIN = /^http:\/\/localhost:\d+$/;

export default {
  async fetch(request, env) {
    const origin = String(env.API_ORIGIN || '').replace(/\/+$/, '');
    const inbound = new URL(request.url);

    if (inbound.pathname === '/proxy-health') {
      return new Response(JSON.stringify({ status: 'ok', service: 'restroos-api-proxy', origin: origin || null }), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    if (!origin) {
      return json({ success: false, error: { code: 'PROXY_NOT_CONFIGURED', message: 'The API origin is not configured yet.' } }, 503, request);
    }

    let target;
    try {
      target = new URL(inbound.pathname + inbound.search, origin + '/');
    } catch {
      return json({ success: false, error: { code: 'PROXY_BAD_ORIGIN', message: 'The API origin is not a valid URL.' } }, 503, request);
    }

    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.set('x-forwarded-host', inbound.host);
    headers.set('x-forwarded-proto', 'https');

    if ((request.headers.get('Upgrade') || '').toLowerCase() === 'websocket') {
      return proxyWebSocket(request, target, headers);
    }

    const init = { method: request.method, headers, redirect: 'manual' };
    if (request.method !== 'GET' && request.method !== 'HEAD') init.body = request.body;

    let upstream;
    try {
      upstream = await fetch(target.toString(), init);
    } catch {
      return json({ success: false, error: { code: 'API_OFFLINE', message: 'The RestroOS API is temporarily offline. Please try again in a few seconds.' } }, 503, request);
    }

    // Synthetic "tunnel is down" pages from the tunnel provider (502/503/504/530 or an HTML warning
    // page) carry no CORS headers and cannot be read by the browser; turn them into a JSON error.
    const upstreamType = (upstream.headers.get('content-type') || '').toLowerCase();
    const isHtml = upstreamType.includes('text/html');
    if (isHtml) {
      await upstream.body?.cancel().catch(() => {});
      return offline(request);
    }
    if (isTunnelDownStatus(upstream.status)) {
      const body = await upstream.text().catch(() => '');
      if (!upstream.headers.get('access-control-allow-origin') || !looksLikeJson(body)) return offline(request);
      return new Response(body, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
    }

    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: upstream.headers });
  },
};

function offline(request) {
  return json({ success: false, error: { code: 'API_OFFLINE', message: 'The RestroOS API is temporarily offline. Please try again in a few seconds.' } }, 503, request);
}

function isTunnelDownStatus(status) {
  return status === 502 || status === 503 || status === 504 || status === 530;
}

function looksLikeJson(text) {
  const trimmed = text.trimStart();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

function corsOriginFor(request) {
  const requestOrigin = request.headers.get('Origin') || '';
  if (ALLOWED_ORIGIN.test(requestOrigin) || LOCAL_ORIGIN.test(requestOrigin)) return requestOrigin;
  return null;
}

function json(body, status, request) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  if (request) {
    const allow = corsOriginFor(request);
    if (allow) {
      headers['access-control-allow-origin'] = allow;
      headers['access-control-allow-credentials'] = 'true';
      headers['vary'] = 'Origin';
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
}

async function proxyWebSocket(request, target, headers) {
  let upstream;
  try {
    upstream = await fetch(target.toString(), { method: 'GET', headers });
  } catch {
    return new Response('The RestroOS API is temporarily offline.', { status: 503, headers: { 'cache-control': 'no-store' } });
  }

  const upstreamSocket = upstream.webSocket;
  if (upstream.status !== 101 || !upstreamSocket) {
    return new Response(upstream.body, { status: upstream.status, headers: upstream.headers });
  }

  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  upstreamSocket.accept();

  const safeClose = (socket, code, reason) => {
    try { socket.close(code, reason); } catch { /* already closed */ }
  };
  upstreamSocket.addEventListener('message', (event) => {
    try { server.send(event.data); } catch { safeClose(upstreamSocket, 1011, 'client unreachable'); }
  });
  server.addEventListener('message', (event) => {
    try { upstreamSocket.send(event.data); } catch { safeClose(server, 1011, 'upstream unreachable'); }
  });
  upstreamSocket.addEventListener('close', (event) => safeClose(server, event.code, event.reason));
  server.addEventListener('close', (event) => safeClose(upstreamSocket, event.code, event.reason));
  upstreamSocket.addEventListener('error', () => safeClose(server, 1011, 'upstream error'));
  server.addEventListener('error', () => safeClose(upstreamSocket, 1011, 'client error'));

  return new Response(null, { status: 101, webSocket: client });
}
