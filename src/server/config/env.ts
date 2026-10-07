// Central, explicit environment handling. Development and production behave differently on purpose:
// production refuses to start without real secrets and never enables dev seeding or a non-production payment endpoint.

export const isProduction = (): boolean => process.env.NODE_ENV === 'production';

/** Where the payment provider sends the browser back to after checkout (also used for tracking links). */
export const publicAppUrl = (): string => (process.env.PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');

/** Dev/test only: surface verification and reset tokens in API responses (no email/SMS provider yet). */
export const exposeDevAuthTokens = (): boolean => !isProduction();

const DEV_OTP_SECRET = 'swiftsend-dev-only-otp-secret';
export function otpSecret(): string {
  const s = process.env.OTP_SECRET;
  if (s) return s;
  if (isProduction()) throw new Error('OTP_SECRET must be set in production');
  return DEV_OTP_SECRET; // stable in dev so OTPs survive restarts; unreachable in production
}

export function corsOrigins(): string[] | undefined {
  const raw = process.env.CORS_ORIGINS;
  return raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : undefined;
}

/** Throws with a readable list of problems. Called once at startup. */
export function validateEnv(): void {
  const problems: string[] = [];
  if (!process.env.DATABASE_URL) {
    problems.push('DATABASE_URL is required (see .env.example; run `npm run db:dev` locally)');
  }
  if (isProduction()) {
    for (const k of ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'OTP_SECRET', 'ENCRYPTION_KEY']) {
      const v = process.env[k];
      if (!v) problems.push(`${k} is required in production`);
      else if (v.length < 32) problems.push(`${k} must be at least 32 characters`);
    }
    if (process.env.JWT_SECRET && process.env.JWT_SECRET === process.env.JWT_REFRESH_SECRET) {
      problems.push('JWT_SECRET and JWT_REFRESH_SECRET must differ');
    }
    if (process.env.PAYSTACK_BASE_URL && process.env.PAYSTACK_BASE_URL.replace(/\/+$/, '') !== 'https://api.paystack.co') problems.push('PAYSTACK_BASE_URL must be unset (or the real Paystack API) in production');
    if (!process.env.PUBLIC_APP_URL) problems.push('PUBLIC_APP_URL is required in production (payment callback + tracking links)');
    if ((process.env.STORAGE_DRIVER || 'local') === 'local' && process.env.STORAGE_ALLOW_LOCAL !== 'true') problems.push('STORAGE_DRIVER must be s3 in production (local disk is lost on redeploy); set STORAGE_ALLOW_LOCAL=true only with a persistent volume');
    if ((process.env.EMAIL_PROVIDER || 'log') === 'log') problems.push('EMAIL_PROVIDER must be a real provider in production (e.g. resend); the log provider sends nothing');
    if ((process.env.SMS_PROVIDER || 'log') === 'log') problems.push('SMS_PROVIDER must be a real provider in production (e.g. termii); the log provider sends nothing');
    if ((process.env.PUSH_PROVIDER || 'log') === 'log') problems.push('PUSH_PROVIDER must be a real provider in production (e.g. expo); the log provider sends nothing');
    // the selected provider must actually be configured, otherwise the first email/SMS/upload would fail at runtime
    const need = (cond: boolean, keys: string[], why: string) => { if (cond) for (const k of keys) if (!process.env[k]) problems.push(`${k} is required in production (${why})`); };
    need(process.env.EMAIL_PROVIDER === 'resend', ['RESEND_API_KEY', 'EMAIL_FROM'], 'EMAIL_PROVIDER=resend');
    need(process.env.SMS_PROVIDER === 'termii', ['TERMII_API_KEY', 'TERMII_SENDER_ID'], 'SMS_PROVIDER=termii');
    need(process.env.STORAGE_DRIVER === 's3', ['S3_BUCKET', 'S3_REGION', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'], 'STORAGE_DRIVER=s3');
    // vendor base-URL overrides exist only so tests can point at local stand-ins; in production they would silently redirect
    // verification codes, reset links and push payloads to an arbitrary host
    for (const k of ['RESEND_BASE_URL', 'TERMII_BASE_URL', 'EXPO_PUSH_BASE_URL']) if (process.env[k]) problems.push(`${k} must be unset in production (test-only override)`);
    if (process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS === 'true') problems.push('ALLOW_PRIVATE_WEBHOOK_TARGETS must not be enabled in production');
    // Shopify: the app credentials come as a pair, and the test stand-in redirect must never be set in production
    if (!!process.env.SHOPIFY_API_KEY !== !!process.env.SHOPIFY_API_SECRET) problems.push('SHOPIFY_API_KEY and SHOPIFY_API_SECRET must be set together');
    if (process.env.SHOPIFY_TEST_BASE_URL) problems.push('SHOPIFY_TEST_BASE_URL must be unset in production (test-only override)');
    if (process.env.SEED_DEV_DATA === 'true') problems.push('SEED_DEV_DATA must not be enabled in production');
  }
  if (problems.length) throw new Error('Invalid environment configuration:\n - ' + problems.join('\n - '));
}
