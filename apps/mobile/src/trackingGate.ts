// Pure decision helpers (no React Native imports) so they can be unit-tested in Node.

/**
 * A definitive server refusal means "stop sharing location": the session is dead/forbidden (401/403) or the rider is no longer
 * online (409 RIDER_OFFLINE, e.g. went offline on another device, was suspended, or was set offline by dispatch).
 * Network errors and 5xx are transient and keep the task running.
 */
export function shouldStopTracking(e: unknown): boolean {
  const err = e as { status?: number; code?: string } | null;
  if (!err || typeof err.status !== 'number') return false;
  return err.status === 401 || err.status === 403 || (err.status === 409 && err.code === 'RIDER_OFFLINE');
}

/** Why push registration must be skipped, or null when it may proceed. Checked BEFORE asking the user for permission. */
export function pushBlockedReason(isDevice: boolean, projectId: unknown): string | null {
  if (!isDevice) return 'not a physical device';
  if (typeof projectId !== 'string' || !projectId) return 'no EAS projectId configured (extra.eas.projectId)';
  return null;
}
