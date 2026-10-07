// Flutterwave placeholder: proves a second provider fits the interface. Initialisation / verification / refunds are
// intentionally NOT implemented (they throw), so no payment can ever "succeed" through it. Webhook authenticity
// (verif-hash) is checked so the endpoint stays closed to forgeries.
import crypto from 'crypto';
import { InitializeResult, NormalizedWebhookEvent, PaymentProvider, ProviderError, RefundResult, VerifyResult, registerProvider } from './provider';

const hash = () => process.env.FLUTTERWAVE_SECRET_HASH || '';

export class FlutterwaveProvider implements PaymentProvider {
  readonly name = 'FLUTTERWAVE';
  isConfigured() { return false; } // checkout not implemented yet
  webhookConfigured() { return !!hash(); }
  async initialize(): Promise<InitializeResult> { throw new ProviderError('Flutterwave checkout is not available yet.', false); }
  async verify(): Promise<VerifyResult> { throw new ProviderError('Flutterwave verification is not available yet.', false); }
  async refund(): Promise<RefundResult> { throw new ProviderError('Flutterwave refunds are not available yet.', false); }
  verifyWebhookSignature(_raw: Buffer, headers: Record<string, string | string[] | undefined>): boolean {
    const given = Buffer.from(String(headers['verif-hash'] ?? ''));
    const want = Buffer.from(hash());
    return want.length > 0 && given.length === want.length && crypto.timingSafeEqual(given, want);
  }
  parseWebhook(body: any): NormalizedWebhookEvent {
    return { type: 'ignored', eventKey: `flutterwave:${body?.event ?? 'unknown'}:${body?.data?.id ?? ''}`, raw: body };
  }
}

registerProvider('FLUTTERWAVE', () => new FlutterwaveProvider());
