import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AuthUser, Permission, Role } from '@restro/shared';
import { ApiError, api, fetchMe, loginRequest, tokens } from './api';

interface Me {
  user: AuthUser;
  branches: { id: string; code: string; name: string }[];
  activeBranchId: string | null;
  restaurantId: string | null;
}

interface AuthContextValue {
  user: AuthUser | null;
  me: Me | null;
  ready: boolean;
  branches: Me['branches'];
  activeBranchId: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
  setBranch: (id: string) => void;
  hasPerm: (...perms: Permission[]) => boolean;
  hasRole: (...roles: Role[]) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);

  const refresh = useCallback(async () => {
    if (!tokens.getAccess()) { setMe(null); setReady(true); return; }
    try {
      let data;
      try {
        data = await fetchMe();
      } catch (error) {
        // A stale branch ID in localStorage (previous dataset/environment) makes the API reject
        // every authenticated request with 403. Drop it and retry once so the session bootstrap
        // can repair the stored branch instead of wiping an otherwise valid login.
        if (!(error instanceof ApiError) || error.status !== 403) throw error;
        tokens.clearBranch();
        data = await fetchMe();
      }
      setMe(data);
      if (data.activeBranchId) tokens.setBranch(data.activeBranchId);
    } catch {
      tokens.clear();
      setMe(null);
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const login = useCallback(async (email: string, password: string) => {
    await loginRequest(email, password);
    await refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    tokens.clear();
    setMe(null);
  }, []);

  const setBranch = useCallback((id: string) => {
    tokens.setBranch(id);
    setMe((current) => current ? { ...current, activeBranchId: id } : current);
    window.dispatchEvent(new CustomEvent('restro:branch-change', { detail: id }));
  }, []);

  const value = useMemo<AuthContextValue>(() => ({
    user: me?.user ?? null,
    me,
    ready,
    branches: me?.branches ?? [],
    activeBranchId: me?.activeBranchId ?? tokens.getBranch() ?? null,
    login,
    logout,
    refresh,
    setBranch,
    hasPerm: (...perms) => {
      const user = me?.user;
      if (!user) return false;
      if (user.permissions.includes('platform.admin')) return true;
      return perms.some((p) => user.permissions.includes(p));
    },
    hasRole: (...roles) => Boolean(me?.user && roles.some((r) => me.user!.roles.includes(r))),
  }), [me, ready, login, logout, refresh, setBranch]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
