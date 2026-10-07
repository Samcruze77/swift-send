// Provider selection by environment (EMAIL_PROVIDER / SMS_PROVIDER / PUSH_PROVIDER). Adding a vendor = implement the
// interface in types.ts and add one line to the table below. Tests inject providers with set*Provider().
import type { EmailProvider, PushProvider, SmsProvider } from './types';
import { LogEmailProvider, LogPushProvider, LogSmsProvider } from './providers/log';
import { ExpoPushProvider, ResendEmailProvider, TermiiSmsProvider } from './providers/http';

const emailProviders: Record<string, () => EmailProvider> = { log: () => new LogEmailProvider(), resend: () => new ResendEmailProvider() };
const smsProviders: Record<string, () => SmsProvider> = { log: () => new LogSmsProvider(), termii: () => new TermiiSmsProvider() };
const pushProviders: Record<string, () => PushProvider> = { log: () => new LogPushProvider(), expo: () => new ExpoPushProvider() };

export const knownProviders = () => ({ email: Object.keys(emailProviders), sms: Object.keys(smsProviders), push: Object.keys(pushProviders) });

let email: EmailProvider | null = null;
let sms: SmsProvider | null = null;
let push: PushProvider | null = null;

function pick<T>(table: Record<string, () => T>, envName: string): T {
  const name = (process.env[envName] || 'log').toLowerCase();
  const f = table[name];
  if (!f) throw new Error(`${envName}=${name} is not a known provider (${Object.keys(table).join(', ')})`);
  return f();
}

export const getEmailProvider = (): EmailProvider => (email ??= pick(emailProviders, 'EMAIL_PROVIDER'));
export const getSmsProvider = (): SmsProvider => (sms ??= pick(smsProviders, 'SMS_PROVIDER'));
export const getPushProvider = (): PushProvider => (push ??= pick(pushProviders, 'PUSH_PROVIDER'));
export const setEmailProvider = (p: EmailProvider | null) => { email = p; };
export const setSmsProvider = (p: SmsProvider | null) => { sms = p; };
export const setPushProvider = (p: PushProvider | null) => { push = p; };
