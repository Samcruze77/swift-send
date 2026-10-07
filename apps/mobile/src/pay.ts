// Checkout in the system browser. The browser/redirect result is NEVER treated as proof of payment: after it closes we ask
// OUR server to verify with the payment provider (POST /api/payments/:ref/verify) and show what the server says.
import * as WebBrowser from 'expo-web-browser';
import type { ApiClient } from '@swiftsend/shared';

export type PayOutcome = { settled: boolean; status: string };

export async function checkoutAndVerify(api: ApiClient, authorizationUrl: string, reference: string): Promise<PayOutcome> {
  await WebBrowser.openBrowserAsync(authorizationUrl);
  const r = await api.verifyPayment(reference);
  return { settled: r.data.status === 'SUCCESS' || r.data.status === 'PARTIALLY_REFUNDED', status: r.data.status };
}
