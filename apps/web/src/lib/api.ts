import type { AuthUser } from '@restro/shared';

const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const ACCESS_KEY = 'restro_access_token';
const REFRESH_KEY = 'restro_refresh_token';
const BRANCH_KEY = 'restro_active_branch';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const tokens = {
  getAccess: () => localStorage.getItem(ACCESS_KEY),
  getRefresh: () => localStorage.getItem(REFRESH_KEY),
  set: (access: string, refresh?: string) => {
    localStorage.setItem(ACCESS_KEY, access);
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
  },
  // Clearing a session also clears the stored branch: branch IDs belong to one account/dataset,
  // and a leftover branch from a previous environment makes every authenticated request fail.
  clear: () => {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    localStorage.removeItem(BRANCH_KEY);
  },
  getBranch: () => localStorage.getItem(BRANCH_KEY) ?? undefined,
  setBranch: (id: string) => localStorage.setItem(BRANCH_KEY, id),
  clearBranch: () => localStorage.removeItem(BRANCH_KEY),
};

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  qrToken?: string;
}

const NETWORK_ERROR_MESSAGE =
  'Could not reach the server. It may still be waking up after being idle (free hosting sleeps when unused) — wait a few seconds and try again.';

/**
 * Fetch with wake-up resilience for the free-tier hosted API: when Render wakes a sleeping
 * instance, the first request(s) can hang or fail with a network error / 502 / 503 for ~30–50 s.
 * Safe requests (GET/HEAD) and auth endpoints are retried with backoff; other mutations are
 * never retried automatically (they carry idempotency keys or must not be replayed blindly).
 */
const WAKE_RETRY_DELAYS_MS = [1500, 4000, 9000, 18000];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithWakeRetry(path: string, init: RequestInit, method: string): Promise<Response> {
  const retryable = ['GET', 'HEAD'].includes(method) || path.startsWith('/api/auth/');
  let lastError: unknown;
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(path, init);
      const wakeStatus = [502, 503, 504].includes(response.status);
      if (wakeStatus && retryable && attempt < WAKE_RETRY_DELAYS_MS.length && !init.signal?.aborted) {
        await sleep(WAKE_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      const aborted = init.signal?.aborted;
      if (error instanceof TypeError && retryable && !aborted && attempt < WAKE_RETRY_DELAYS_MS.length) {
        await sleep(WAKE_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw error;
    }
  }
}

function toNetworkError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(0, 'NETWORK_ERROR', NETWORK_ERROR_MESSAGE);
}

// Fire-and-forget wake-up ping (production builds against an absolute API origin only), so a
// sleeping free-tier instance starts booting while the user is still typing their credentials.
if (import.meta.env.PROD && /^https?:\/\//.test(BASE)) {
  fetch(`${BASE}/health`, { keepalive: true }).catch(() => undefined);
}

async function decode<T>(response: Response): Promise<T> {
  const text = await response.text();
  let json: { success?: boolean; data?: T; error?: { code?: string; message?: string; details?: unknown } } = {};
  try { json = text ? JSON.parse(text) : {}; } catch { /* non-json response */ }
  if (!response.ok || json.success === false) {
    throw new ApiError(response.status, json.error?.code ?? 'REQUEST_FAILED', json.error?.message ?? `Request failed (${response.status})`, json.error?.details);
  }
  return json.data as T;
}

async function refreshAccess(): Promise<boolean> {
  const refresh = tokens.getRefresh();
  if (!refresh) return false;
  try {
    const response = await fetchWithWakeRetry(
      `${BASE}/api/auth/refresh`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: refresh }),
      },
      'POST',
    );
    const json = await decode<{ accessToken: string; refreshToken: string }>(response);
    tokens.set(json.accessToken, json.refreshToken);
    return true;
  } catch {
    tokens.clear();
    return false;
  }
}

export async function api<T = unknown>(path: string, options: ApiOptions = {}, retry = true): Promise<T> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.auth !== false) {
    const access = tokens.getAccess();
    if (access) headers.authorization = `Bearer ${access}`;
    const branch = tokens.getBranch();
    if (branch) headers['x-branch-id'] = branch;
  }
  if (options.qrToken) headers['x-qr-token'] = options.qrToken;

  const method = options.method ?? 'GET';
  let response: Response;
  try {
    response = await fetchWithWakeRetry(
      `${BASE}${path.startsWith('/') ? path : `/${path}`}`,
      {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      },
      method,
    );
  } catch (error) {
    throw toNetworkError(error);
  }

  if (response.status === 401 && retry && options.auth !== false) {
    if (await refreshAccess()) return api<T>(path, options, false);
  }
  return decode<T>(response);
}

export interface LoginResponse {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export async function loginRequest(email: string, password: string): Promise<LoginResponse> {
  const data = await api<LoginResponse>('/api/auth/login', { method: 'POST', auth: false, body: { email, password } });
  tokens.set(data.accessToken, data.refreshToken);
  return data;
}

export async function fetchMe(): Promise<{ user: AuthUser; branches: { id: string; code: string; name: string }[]; activeBranchId: string | null; restaurantId: string | null }> {
  return api('/api/auth/me');
}

/** Fetch a protected binary resource (PDF, CSV export) with auth headers and return it as a Blob. */
export async function fetchBlob(path: string): Promise<Blob> {
  const headers: Record<string, string> = {};
  const access = tokens.getAccess();
  if (access) headers.authorization = `Bearer ${access}`;
  const branch = tokens.getBranch();
  if (branch) headers['x-branch-id'] = branch;
  let response: Response;
  try {
    response = await fetchWithWakeRetry(`${BASE}${path.startsWith('/') ? path : `/${path}`}`, { headers }, 'GET');
  } catch (error) {
    throw toNetworkError(error);
  }
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const json = await response.json() as { error?: { message?: string } };
      if (json.error?.message) message = json.error.message;
    } catch { /* not json */ }
    throw new ApiError(response.status, 'REQUEST_FAILED', message);
  }
  return response.blob();
}

/** Open a protected PDF in a new tab (or download it). Uses a short-lived blob URL because auth is header-based. */
export async function openProtectedPdf(path: string, mode: 'open' | 'download' = 'open', filename?: string): Promise<void> {
  const blob = await fetchBlob(path);
  const url = URL.createObjectURL(blob);
  if (mode === 'download') {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename ?? 'document.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Save an authenticated file response (CSV/Excel/PDF export) with the filename from Content-Disposition when present. */
export async function downloadProtected(path: string, fallbackName: string): Promise<void> {
  const headers: Record<string, string> = {};
  const access = tokens.getAccess();
  if (access) headers.authorization = `Bearer ${access}`;
  const branch = tokens.getBranch();
  if (branch) headers['x-branch-id'] = branch;
  let response: Response;
  try {
    response = await fetchWithWakeRetry(`${BASE}${path.startsWith('/') ? path : `/${path}`}`, { headers }, 'GET');
  } catch (error) {
    throw toNetworkError(error);
  }
  if (!response.ok) throw new ApiError(response.status, 'REQUEST_FAILED', `Download failed (${response.status})`);
  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = match?.[1] ? decodeURIComponent(match[1]) : fallbackName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function wsUrl(token: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const base = (import.meta.env.VITE_WS_URL as string | undefined)?.replace(/\/$/, '');
  const origin = base ?? `${scheme}://${window.location.host}`;
  return `${origin}/ws?token=${encodeURIComponent(token)}`;
}
