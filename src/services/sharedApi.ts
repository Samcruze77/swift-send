// The shared API client (packages/shared) wired to the web session. authFetch owns the bearer token and the
// single-use refresh logic, so every part of the web app (old apiService + new pages) shares one session.
import { ApiClient } from '../../packages/shared/src';
import { authFetch } from './session';

export const api = new ApiClient({ baseUrl: '', fetchImpl: authFetch });
export { ApiError } from '../../packages/shared/src';
export const errText = (e: unknown, fallback = 'Something went wrong.') => (e instanceof Error ? e.message : fallback);
