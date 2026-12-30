import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

const okResponse = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('api wake-up retries (free-tier hosting)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('retries a GET that fails with a network error while the server wakes', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(okResponse({ ok: 1 }));

    const pending = api<{ ok: number }>('/api/things', { auth: false });
    await vi.advanceTimersByTimeAsync(1500);
    await vi.advanceTimersByTimeAsync(4000);
    await expect(pending).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a GET that returns 503 during wake-up', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('booting', { status: 503 }))
      .mockResolvedValueOnce(okResponse({ ok: 2 }));

    const pending = api<{ ok: number }>('/api/things', { auth: false });
    await vi.advanceTimersByTimeAsync(1500);
    await expect(pending).resolves.toEqual({ ok: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries sign-in (auth POST) after a network error', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(okResponse({ accessToken: 'a', refreshToken: 'r' }));

    const pending = api('/api/auth/login', { method: 'POST', auth: false, body: { email: 'a@b.c', password: 'x' } });
    await vi.advanceTimersByTimeAsync(1500);
    await expect(pending).resolves.toMatchObject({ accessToken: 'a' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never replays a non-auth mutation after a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const pending = api('/api/orders', { method: 'POST', auth: false, body: { total: 10 } });
    const assertion = expect(pending).rejects.toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
