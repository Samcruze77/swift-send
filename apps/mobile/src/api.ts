// One ApiClient for the whole app, usable from React screens AND from headless background tasks (GPS) where no
// component tree exists. Tokens live in the OS secure store (Keychain / Android Keystore-backed), never in plain storage.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { ApiClient } from '@swiftsend/shared';
import type { Tokens, TokenStore } from '@swiftsend/shared';
import { API_URL } from './config';

const KEY = 'swiftsend.tokens.v1';

export const secureStore: TokenStore = {
  async get() {
    try {
      const raw = Platform.OS === 'web' ? globalThis.localStorage?.getItem(KEY) : await SecureStore.getItemAsync(KEY);
      return raw ? (JSON.parse(raw) as Tokens) : null;
    } catch { return null; }
  },
  async set(t) {
    const raw = JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken });
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(KEY, raw); else await SecureStore.setItemAsync(KEY, raw);
  },
  async clear() {
    if (Platform.OS === 'web') globalThis.localStorage?.removeItem(KEY); else await SecureStore.deleteItemAsync(KEY).catch(() => {});
  },
};

const expiredListeners = new Set<() => void>();
export const onSessionExpired = (fn: () => void) => { expiredListeners.add(fn); return () => { expiredListeners.delete(fn); }; };

export const api = new ApiClient({ baseUrl: API_URL, tokens: secureStore, onSessionExpired: () => expiredListeners.forEach((f) => f()) });
