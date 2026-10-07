// SwiftSend API client. Every call is authenticated and all state lives on the server (PostgreSQL).
// The original prototype silently fell back to browser localStorage "demo" data when the API failed;
// that fallback is removed because it let the UI show and mutate data the server never authorized.
import { DeliveryRequestItem, RiderProfileItem, WalletState, FleetStats, PricingBreakdown } from '../types/delivery';
import { calculateDeliveryFare } from './pricingEngine';
import { authFetch } from './session';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const res = await authFetch(path, { ...init, headers });
  let json: any = null;
  try { json = await res.json(); } catch { /* empty or non-JSON body */ }
  if (!res.ok) {
    throw new ApiError(res.status, json?.error ?? 'REQUEST_FAILED', json?.message ?? `Request failed (${res.status}).`, json?.details);
  }
  return json as T;
}

class ApiService {
  // Local, display-only estimate. The server recomputes the price when the delivery is created.
  async calculatePricing(params: {
    pickupZoneId: string;
    dropoffZoneId: string;
    weightKg: number;
    isExpress: boolean;
  }): Promise<PricingBreakdown> {
    return calculateDeliveryFare(params);
  }

  async getDeliveries(): Promise<DeliveryRequestItem[]> {
    return (await request('/api/deliveries')).data;
  }

  async createDelivery(payload: Partial<DeliveryRequestItem> & Record<string, unknown>): Promise<{ delivery: DeliveryRequestItem; payment: { reference: string; authorizationUrl: string | null } | null }> {
    // One key per submit: if the network drops and the call is retried, the order is not duplicated or double-charged.
    const key = (crypto as Crypto).randomUUID();
    const json = await request('/api/deliveries', { method: 'POST', body: JSON.stringify(payload), headers: { 'Idempotency-Key': key } });
    return { delivery: json.data, payment: json.payment ?? null };
  }

  async verifyOtp(deliveryId: string, otp: string): Promise<{ success: boolean; message?: string }> {
    try {
      const json = await request(`/api/deliveries/${deliveryId}/verify-otp`, { method: 'POST', body: JSON.stringify({ otp }) });
      return { success: true, message: json.message };
    } catch (e) {
      if (e instanceof ApiError) return { success: false, message: e.message };
      throw e;
    }
  }

  async updateDeliveryStatus(deliveryId: string, nextStatus: string, reason?: string): Promise<DeliveryRequestItem> {
    return (await request(`/api/deliveries/${deliveryId}/status`, { method: 'POST', body: JSON.stringify({ nextStatus, reason }) })).data;
  }

  async getRiders(): Promise<RiderProfileItem[]> {
    return (await request('/api/riders')).data;
  }

  async getWallet(): Promise<WalletState | null> {
    try {
      return (await request('/api/wallet')).data;
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) return null; // role has no wallet
      throw e;
    }
  }

  /** Starts a top-up. In production the browser is sent to the payment provider; funds arrive via signed webhook. */
  async topupWallet(amountNgn: number, gateway: 'PAYSTACK' | 'FLUTTERWAVE'): Promise<{ wallet: WalletState; authorizationUrl?: string }> {
    const key = (crypto as Crypto).randomUUID();
    const json = await request('/api/wallet/topup', { method: 'POST', body: JSON.stringify({ amountNgn, gateway }), headers: { 'Idempotency-Key': key } });
    return { wallet: json.data, authorizationUrl: json.payment?.authorizationUrl };
  }

  async getAnalytics(): Promise<FleetStats | null> {
    try {
      return (await request('/api/analytics')).data;
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) return null;
      throw e;
    }
  }
}

export const apiService = new ApiService();
