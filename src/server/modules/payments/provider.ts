// Payment-provider abstraction. The delivery and wallet code only ever talks to this interface, never to Paystack
// directly, so Flutterwave (or any other gateway) is a new class + a registry entry, with no change to the domain.
//
// Trust rule: a payment is only successful when the PROVIDER says so, via `verify()` (server-to-server call) or a
// signature-verified webhook. A "success" reported by the browser is never evidence of payment.

export type ProviderPaymentStatus = 'SUCCESS' | 'FAILED' | 'ABANDONED' | 'PENDING';

export interface InitializeInput {
  reference: string;
  amountKobo: number; // integer minor units
  currency: 'NGN';
  email: string;
  callbackUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface InitializeResult {
  authorizationUrl: string;
  accessCode?: string;
  providerReference: string;
}

export interface VerifyResult {
  status: ProviderPaymentStatus;
  reference: string;
  amountKobo: number;
  currency: string;
  providerTransactionId?: string;
  channel?: string;
  paidAt?: Date;
  failureReason?: string;
  raw: unknown;
}

export interface RefundInput {
  paymentReference: string;
  refundReference: string; // our idempotent reference (providers that support it should receive it)
  amountKobo: number;
  reason: string;
}

export interface RefundResult {
  status: 'PENDING' | 'SUCCESS' | 'FAILED';
  providerRefundId?: string;
  failureReason?: string;
  raw: unknown;
}

/** Provider-neutral webhook event after signature verification. */
export interface NormalizedWebhookEvent {
  type: 'payment.succeeded' | 'payment.failed' | 'refund.processed' | 'refund.failed' | 'ignored';
  /** Our payment reference (the one we sent in `initialize`). */
  reference?: string;
  amountKobo?: number;
  currency?: string;
  providerTransactionId?: string;
  providerRefundId?: string;
  channel?: string;
  paidAt?: Date;
  failureReason?: string;
  eventKey: string; // stable per provider event, used for de-duplication
  raw: unknown;
}

export class ProviderError extends Error {
  constructor(message: string, public retryable = true, public statusCode?: number) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface PaymentProvider {
  readonly name: string;
  /** Credentials present, i.e. payments can be initialised. */
  isConfigured(): boolean;
  /** A secret for webhook verification is present. */
  webhookConfigured(): boolean;
  initialize(input: InitializeInput): Promise<InitializeResult>;
  verify(reference: string): Promise<VerifyResult>;
  refund(input: RefundInput): Promise<RefundResult>;
  verifyWebhookSignature(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): boolean;
  parseWebhook(body: any): NormalizedWebhookEvent;
}

const registry = new Map<string, () => PaymentProvider>();

export function registerProvider(name: string, factory: () => PaymentProvider) {
  registry.set(name.toUpperCase(), factory);
}

export function getProvider(name: string): PaymentProvider | undefined {
  return registry.get(name.toUpperCase())?.();
}

export function listProviders(): string[] {
  return [...registry.keys()];
}
