// Real vendor adapters over plain HTTPS (no SDKs). Implemented from each vendor's public API documentation and
// exercised in tests against local HTTP stand-ins; NOT externally verified until run with real credentials
// (see docs/PHASE3.md). Base URLs are overridable only so tests can point at a local stand-in.
import { CommsError } from '../types';
import type { EmailMessage, EmailProvider, PushMessage, PushProvider, PushResult, SendResult, SmsMessage, SmsProvider } from '../types';

const TIMEOUT_MS = 10_000;

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; json: any }> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e: any) { throw new CommsError(`provider unreachable: ${e?.message ?? e}`, true); }
  let json: any = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}
const fail = (vendor: string, status: number, json: any): never => {
  throw new CommsError(`${vendor} error ${status}: ${String(json?.message ?? json?.error ?? json?.name ?? '').slice(0, 200)}`, status >= 500 || status === 429, status);
};

/** Resend (https://resend.com/docs/api-reference/emails/send-email). Needs RESEND_API_KEY and EMAIL_FROM. */
export class ResendEmailProvider implements EmailProvider {
  readonly name = 'resend';
  async send(m: EmailMessage): Promise<SendResult> {
    const key = process.env.RESEND_API_KEY; const from = process.env.EMAIL_FROM;
    if (!key || !from) throw new CommsError('RESEND_API_KEY and EMAIL_FROM are required', false);
    const base = (process.env.RESEND_BASE_URL || 'https://api.resend.com').replace(/\/$/, '');
    const r = await post(`${base}/emails`, { authorization: `Bearer ${key}` }, { from, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) });
    if (r.status < 200 || r.status >= 300) fail('Resend', r.status, r.json);
    return { id: r.json?.id };
  }
}

/** Termii (https://developers.termii.com/messaging-api). Needs TERMII_API_KEY and TERMII_SENDER_ID. Numbers are E.164 without '+'. */
export class TermiiSmsProvider implements SmsProvider {
  readonly name = 'termii';
  async send(m: SmsMessage): Promise<SendResult> {
    const key = process.env.TERMII_API_KEY; const from = process.env.TERMII_SENDER_ID;
    if (!key || !from) throw new CommsError('TERMII_API_KEY and TERMII_SENDER_ID are required', false);
    const base = (process.env.TERMII_BASE_URL || 'https://api.ng.termii.com').replace(/\/$/, '');
    const r = await post(`${base}/api/sms/send`, {}, { to: m.to.replace(/^\+/, ''), from, sms: m.text, type: 'plain', channel: process.env.TERMII_CHANNEL || 'generic', api_key: key });
    if (r.status < 200 || r.status >= 300) fail('Termii', r.status, r.json);
    return { id: r.json?.message_id };
  }
}

/** Expo push service (https://docs.expo.dev/push-notifications/sending-notifications/). Optional EXPO_ACCESS_TOKEN. */
export class ExpoPushProvider implements PushProvider {
  readonly name = 'expo';
  async send(m: PushMessage): Promise<PushResult> {
    const base = (process.env.EXPO_PUSH_BASE_URL || 'https://exp.host').replace(/\/$/, '');
    const headers: Record<string, string> = process.env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {};
    const r = await post(`${base}/--/api/v2/push/send`, headers, { to: m.token, title: m.title, body: m.body, data: m.data ?? {}, sound: 'default', priority: 'high', channelId: 'default' });
    if (r.status < 200 || r.status >= 300) fail('Expo push', r.status, r.json);
    const t = Array.isArray(r.json?.data) ? r.json.data[0] : r.json?.data;
    if (t?.status === 'error') {
      if (t.details?.error === 'DeviceNotRegistered') return { invalidToken: true };
      throw new CommsError(`Expo push error: ${t.message ?? t.details?.error}`, t.details?.error === 'MessageRateExceeded');
    }
    return { id: t?.id };
  }
}
