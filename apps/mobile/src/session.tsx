// Session context. The ApiClient (src/api.ts) is a singleton shared with background tasks.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ApiClient, AuthUser } from '@swiftsend/shared';
import { api, onSessionExpired, secureStore } from './api';
import { registerForPush, unregisterPush } from './push';
import { stopRiderTracking } from './location';

interface SessionValue {
  api: ApiClient;
  user: AuthUser | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export const SessionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try { setUser(await api.me()); } catch { setUser(null); }
  }, []);

  useEffect(() => onSessionExpired(() => { setUser(null); void stopRiderTracking(); }), []);

  useEffect(() => {
    (async () => {
      if (await secureStore.get()) await refreshUser();
      setLoading(false);
    })();
  }, [refreshUser]);

  // Register this device for push once we know who is signed in (no-op on simulators / without permission).
  useEffect(() => { if (user) void registerForPush(api); }, [user?.id]);

  const login = useCallback(async (email: string, password: string) => {
    const r = await api.login(email.trim(), password);
    setUser(r.user);
    return r.user;
  }, []);

  const logout = useCallback(async () => {
    await stopRiderTracking();
    await unregisterPush(api); // must run while the token is still valid
    await api.logout();
    setUser(null);
  }, []);

  const value = useMemo(() => ({ api, user, loading, login, logout, refreshUser }), [user, loading, login, logout, refreshUser]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useSession(): SessionValue {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}
