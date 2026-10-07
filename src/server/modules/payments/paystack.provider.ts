// Paystack implementation of PaymentProvider (https://paystack.com/docs/api/).
// Endpoint, field names and signature scheme follow Paystack's public API documentation.
// PAYSTACK_BASE_URL exists so the integration can be exercised against the local sandbox
// (scripts/paystack-sandbox.mjs) when no sk_test_ key is available; it defaults to the real API.
import crypto from 'crypto';
import {
  InitializeInput, InitializeResult, NormalizedWebhookEvent, PaymentProvider, ProviderError, RefundInput, RefundResult,
  VerifyResult, registerProvider,
} from './provider';
import { verifyPaystackSignature } from '../../integrations/webhookSignature';

export const PAYSTACK_DEFAULT_BASE_URL = 'https://api.paystack.co';
const TIMEOUT_MS = 10_000;

const baseUrl = () => (process.env.PAYSTACK_BASE_URL || PAYSTACK_DEFAULT_BASE_URL).replace(/\/$/, '');
const secret = () => process.env.PAYSTACK_SECRET_KEY || '';

async function call<T = any>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(baseUrl() + path, {
      method,
      headers: { Authorization: `Bearer ${secret()}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e: any) {
    throw new ProviderError(`Paystack unreachable: ${e?.message ?? e}`, true);
  }
  let json: any = null;
  try { json = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok || json?.status === false) {
    // 4xx = our request is wrong (not retryable); 5xx / 429 = try again later
    throw new ProviderError(json?.message || `Paystack error (${res.status})`, res.status >= 500 || res.status === 429, res.status);
  }
  return json as T;
}

const mapStatus = (s: string | undefined): VerifyResult['status'] => {
  switch (s) {
    case 'success': return 'SUCCESS';
    case 'failed':
    case 'reversed': return 'FAILED';
    case 'abandoned': return 'ABANDONED';
    default: return 'PENDING'; // ongoing, pending, processing, queued
  }
};

export class PaystackProvider implements PaymentProvider {
  readonly name = 'PAYSTACK';

  isConfigured() { return !!secret(); }
  webhookConfigured() { return !!secret(); }

  async initialize(i: InitializeInput): Promise<InitializeResult> {
    const r = await call('POST', '/transaction/initialize', {
      email: i.email, amount: i.amountKobo, currency: i.currency, reference: i.reference,
      callback_url: i.callbackUrl, metadata: i.metadata,
    });
    if (!r.data?.authorization_url) throw new ProviderError('Paystack returned no authorization URL', false);
    return { authorizationUrl: r.data.authorization_url, accessCode: r.data.access_code, providerReference: r.data.reference ?? i.reference };
  }

  async verify(reference: string): Promise<VerifyResult> {
    const r = await call('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
    const d = r.data ?? {};
    return {
      status: mapStatus(d.status),
      reference: d.reference,
      amountKobo: Number(d.amount),
      currency: d.currency,
      providerTransactionId: d.id != null ? String(d.id) : undefined,
      channel: d.channel,
      paidAt: d.paid_at ? new Date(d.paid_at) : undefined,
      failureReason: d.status === 'success' ? undefined : d.gateway_response,
      raw: d,
    };
  }

  async refund(i: RefundInput): Promise<RefundResult> {
    const r = await call('POST', '/refund', { transaction: i.paymentReference, amount: i.amountKobo, merchant_note: `${i.reason} [${i.refundReference}]` });
    const d = r.data ?? {};
    const status = d.status === 'processed' ? 'SUCCESS' : d.status === 'failed' ? 'FAILED' : 'PENDING'; // pending | processing | needs-attention
    return { status, providerRefundId: d.id != null ? String(d.id) : undefined, failureReason: status === 'FAILED' ? d.status : undefined, raw: d };
  }

  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
    const sig = headers['x-paystack-signature'];
    return verifyPaystackSignature(secret(), rawBody, Array.isArray(sig) ? sig[0] : sig);
  }

  parseWebhook(body: any): NormalizedWebhookEvent {
    const d = body?.data ?? {};
    const raw = body;
    const idPart = d.id ?? d.reference ?? crypto.createHash('sha1').update(JSON.stringify(body)).digest('hex').slice(0, 12);
    switch (body?.event) {
      case 'charge.success':
        return {
          type: 'payment.succeeded', reference: d.reference, amountKobo: Number(d.amount), currency: d.currency,
          providerTransactionId: d.id != null ? String(d.id) : undefined, channel: d.channel,
          paidAt: d.paid_at ? new Date(d.paid_at) : undefined, eventKey: `charge.success:${d.reference}:${idPart}`, raw,
        };
      case 'charge.failed':
        return { type: 'payment.failed', reference: d.reference, failureReason: d.gateway_response ?? 'charge failed', eventKey: `charge.failed:${d.reference}:${idPart}`, raw };
      case 'refund.processed':
        return { type: 'refund.processed', reference: d.transaction_reference ?? d.transaction?.reference, providerRefundId: d.id != null ? String(d.id) : undefined, eventKey: `refund.processed:${idPart}`, raw };
      case 'refund.failed':
        return { type: 'refund.failed', reference: d.transaction_reference ?? d.transaction?.reference, providerRefundId: d.id != null ? String(d.id) : undefined, failureReason: 'refund failed', eventKey: `refund.failed:${idPart}`, raw };
      default:
        return { type: 'ignored', eventKey: `${body?.event ?? 'unknown'}:${idPart}`, raw };
    }
  }
}

registerProvider('PAYSTACK', () => new PaystackProvider());
