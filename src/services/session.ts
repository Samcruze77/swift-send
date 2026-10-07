// Browser session handling: token storage, automatic bearer header, single-flight refresh.
// Tokens are kept in localStorage for the SPA. (Phase 6: native apps use secure storage; if the web portal
// needs stronger XSS resistance, move the refresh token to an HttpOnly cookie.)

const STORAGE_KEY = 'swiftsend_session_v1';

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn?: number;
}

type ExpiredListener = () => void;
const expiredListeners = new Set<ExpiredListener>();
let refreshing: Promise<Tokens | null> | null = null;

export function getTokens(): Tokens | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Tokens) : null;
  } catch {
    return null;
  }
}

export function saveTokens(tokens: Tokens): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresIn: tokens.expiresIn }));
  } catch { /* storage unavailable: session lasts for this page only */ }
}

export function clearSession(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

/** Subscribe to "session can no longer be refreshed" (user must sign in again). */
export function onSessionExpired(fn: ExpiredListener): () => void {
  expiredListeners.add(fn);
  return () => expiredListeners.delete(fn);
}

async function refreshTokens(): Promise<Tokens | null> {
  if (refreshing) return refreshing; // one refresh at a time: the refresh token is single-use
  const current = getTokens();
  if (!current?.refreshToken) return null;
  refreshing = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });
      if (!res.ok) return null;
      const json = await res.json();
      saveTokens(json.tokens);
      return json.tokens as Tokens;
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** fetch() with the bearer token attached; transparently refreshes once on 401. */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const send = (tokens: Tokens | null) => {
    const headers = new Headers(init.headers);
    if (tokens) headers.set('Authorization', `Bearer ${tokens.accessToken}`);
    return fetch(input, { ...init, headers });
  };

  let res = await send(getTokens());
  if (res.status === 401 && getTokens()) {
    const fresh = await refreshTokens();
    if (!fresh) {
      clearSession();
      expiredListeners.forEach((fn) => fn());
      return res;
    }
    res = await send(fresh);
  }
  return res;
}

export async function apiLogout(): Promise<void> {
  const tokens = getTokens();
  clearSession();
  if (tokens?.refreshToken) {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: tokens.refreshToken }),
      });
    } catch { /* best effort: the token also expires server-side */ }
  }
}

/** Returns the signed-in user if a stored session is still valid, else null. */
export async function restoreSession(): Promise<any | null> {
  if (!getTokens()) return null;
  try {
    const res = await authFetch('/api/auth/me');
    if (!res.ok) return null;
    return (await res.json()).user;
  } catch {
    return null;
  }
}
