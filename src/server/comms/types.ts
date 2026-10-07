// Communication provider interfaces. The domain and notification code depend on these only; a vendor is a class plus a
// registry entry (see registry.ts). Nothing here knows about deliveries.

export class CommsError extends Error {
  constructor(message: string, public retryable: boolean, public status?: number) {
    super(message);
    this.name = 'CommsError';
  }
}

export interface SendResult { id?: string }

export interface EmailMessage { to: string; subject: string; text: string; html?: string }
export interface EmailProvider {
  readonly name: string;
  send(m: EmailMessage): Promise<SendResult>;
}

export interface SmsMessage { to: string; text: string }
export interface SmsProvider {
  readonly name: string;
  send(m: SmsMessage): Promise<SendResult>;
}

export interface PushMessage { token: string; title: string; body: string; data?: Record<string, unknown> }
export interface PushResult extends SendResult {
  /** The push service says this device token is no longer valid; the caller deactivates it. */
  invalidToken?: boolean;
}
export interface PushProvider {
  readonly name: string;
  send(m: PushMessage): Promise<PushResult>;
}
