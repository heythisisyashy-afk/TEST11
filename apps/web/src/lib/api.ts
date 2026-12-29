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
  clear: () => {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
  },
  getBranch: () => localStorage.getItem(BRANCH_KEY) ?? undefined,
  setBranch: (id: string) => localStorage.setItem(BRANCH_KEY, id),
};

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  qrToken?: string;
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
    const response = await fetch(`${BASE}/api/auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: refresh }),
    });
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

  const response = await fetch(`${BASE}${path.startsWith('/') ? path : `/${path}`}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });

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
  const response = await fetch(`${BASE}${path.startsWith('/') ? path : `/${path}`}`, { headers });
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
  const response = await fetch(`${BASE}${path.startsWith('/') ? path : `/${path}`}`, { headers });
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
