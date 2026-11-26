// Platform-neutral SwiftSend API client, used by the web app and the mobile app.
//
// Session handling has two modes:
//   * pass `fetchImpl`  -> the caller already authenticates requests (the web app's authFetch owns tokens + refresh)
//   * pass `tokens`     -> this client attaches the bearer token and refreshes it once on 401 (the mobile app,
//                          with a secure-storage backed TokenStore). Refresh is single-flight because refresh tokens
//                          are single-use on the server.
import type { IncomingDelivery, IncomingDeliveryDetail,
  ApiKeyDto, AssignmentDto, AuthUser, BranchDto, BusinessProfile, CreateDeliveryRequest, CreateDeliveryResult, DeliveryDto,
  DeliveryFilters, DeliveryListResult, DispatchBoard, FleetRider, PaymentDto, ProofDto, PublicTracking, QuoteDto, RatingDto,
  LocationPing, LocationResultDto, NotificationDto, SavedAddressDto, SavedAddressInput, ZoneDto,
  AdminAccount, AdminBusinessDetail, AdminBusinessRow, AdminCustomerDetail, AdminCustomerRow, AdminDeliveryDetail, AdminDeliveryRow, AdminFilters, AdminMe,
  AdminMessageRow, AdminOverview, AdminPaymentDetail, AdminRiderDetail, AdminRiderRow, AuditRow, MessageSummary, Paged, PaymentReconciliation, PaymentSummary,
  ReceiptDto, RiderEarnings, RiderJobs, RiderMe, Tokens, TrackingDto, TransactionDto, WalletDto, WebhookEndpointDto, WebhookEventDto, ShopifyConnectionDto, ShopifyConnectionDetailDto, WooConnectionDto, WooConnectionDetailDto, WooConnectInput, WooReceiptDto, WooSettingsPatch, ShopifyReceiptDto, ShopifySyncJobDto, ShopifySettingsPatch,
} from './types';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface TokenStore {
  get(): Tokens | null | Promise<Tokens | null>;
  set(t: Tokens): void | Promise<void>;
  clear(): void | Promise<void>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  baseUrl: string;
  tokens?: TokenStore;
  fetchImpl?: FetchLike;
  onSessionExpired?: () => void;
  newKey?: () => string;
}

const defaultKey = () =>
  (globalThis as any).crypto?.randomUUID?.() ?? `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

type Query = Record<string, string | number | boolean | undefined | null>;
const qs = (q?: Query) => {
  const p = Object.entries(q ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return p.length ? `?${p.join('&')}` : '';
};

export class ApiClient {
  private refreshing: Promise<Tokens | null> | null = null;
  constructor(private opts: ApiClientOptions) {}

  // ---------------------------------------------------------------- transport
  private async send(path: string, init: RequestInit, token: string | null): Promise<Response> {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    const f = this.opts.fetchImpl ?? (globalThis.fetch as FetchLike);
    return f(this.opts.baseUrl + path, { ...init, headers });
  }

  /**
   * Returns a usable token set after a 401 on `usedAccessToken`.
   * Single-flight: the in-progress promise is recorded synchronously, before any await, so concurrent 401s (several
   * polls expiring together) share ONE refresh. A refresh token is single-use, so a second parallel refresh is
   * rejected by the server (409) and used to sign the user out (found on the Android emulator).
   * A 401 that arrives after another request already rotated the tokens just retries with the stored ones.
   */
  private refreshTokens(usedAccessToken?: string | null): Promise<Tokens | null> {
    const store = this.opts.tokens;
    if (!store) return Promise.resolve(null);
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      try {
        const current = await store.get();
        if (!current?.refreshToken) return null;
        if (usedAccessToken && current.accessToken && current.accessToken !== usedAccessToken) return current; // already refreshed
        const res = await this.send('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: current.refreshToken }) }, null);
        if (!res.ok) return null;
        const json = await res.json();
        await store.set(json.tokens);
        return json.tokens as Tokens;
      } catch { return null; } finally { this.refreshing = null; }
    })();
    return this.refreshing;
  }

  async request<T = any>(method: string, path: string, o: { body?: unknown; query?: Query; headers?: Record<string, string>; idempotent?: boolean } = {}): Promise<T> {
    const headers: Record<string, string> = { ...(o.headers ?? {}) };
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (o.idempotent) headers['Idempotency-Key'] = (this.opts.newKey ?? defaultKey)();
    const init: RequestInit = { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) };
    const url = path + qs(o.query);

    const store = this.opts.tokens;
    let tokens = store ? await store.get() : null;
    let res = await this.send(url, init, tokens?.accessToken ?? null);
    if (res.status === 401 && store && tokens) {
      const fresh = await this.refreshTokens(tokens.accessToken);
      if (!fresh) { await store.clear(); this.opts.onSessionExpired?.(); } else res = await this.send(url, init, fresh.accessToken);
    }
    let json: any = null;
    try { json = await res.json(); } catch { /* empty / non-JSON */ }
    if (!res.ok) throw new ApiError(res.status, json?.error ?? 'REQUEST_FAILED', json?.message ?? `Request failed (${res.status}).`, json?.details);
    return json as T;
  }

  /** Authenticated binary download (e.g. proof photos). */
  async blob(path: string): Promise<Blob> {
    const store = this.opts.tokens;
    const tokens = store ? await store.get() : null;
    let res = await this.send(path, { method: 'GET' }, tokens?.accessToken ?? null);
    if (res.status === 401 && store && tokens) { const f = await this.refreshTokens(tokens.accessToken); if (f) res = await this.send(path, { method: 'GET' }, f.accessToken); }
    if (!res.ok) throw new ApiError(res.status, 'REQUEST_FAILED', `Download failed (${res.status}).`);
    return res.blob();
  }

  // ---------------------------------------------------------------- auth
  async login(email: string, password: string): Promise<{ user: AuthUser; tokens: Tokens }> {
    const r = await this.request<{ user: AuthUser; tokens: Tokens }>('POST', '/api/auth/login', { body: { email, password } });
    await this.opts.tokens?.set(r.tokens);
    return r;
  }
  async signup(body: Record<string, unknown>): Promise<{ user: AuthUser; tokens: Tokens }> {
    const r = await this.request<{ user: AuthUser; tokens: Tokens }>('POST', '/api/auth/signup', { body });
    await this.opts.tokens?.set(r.tokens);
    return r;
  }
  async me(): Promise<AuthUser> { return (await this.request<{ user: AuthUser }>('GET', '/api/auth/me')).user; }
  async logout(): Promise<void> {
    const t = await this.opts.tokens?.get();
    await this.opts.tokens?.clear();
    if (t?.refreshToken) await this.request('POST', '/api/auth/logout', { body: { refreshToken: t.refreshToken } }).catch(() => {});
  }

  // ---------------------------------------------------------------- deliveries
  async listDeliveries(f: DeliveryFilters = {}): Promise<DeliveryListResult> { return this.request('GET', '/api/deliveries', { query: f as Query }); }
  async getDelivery(id: string): Promise<DeliveryDto> { return (await this.request<{ data: DeliveryDto }>('GET', `/api/deliveries/${id}`)).data; }
  async quote(body: Record<string, unknown>): Promise<QuoteDto> { return (await this.request<{ data: QuoteDto }>('POST', '/api/quotes', { body })).data; }
  /** One idempotency key per call: a retried request can never create (or charge) twice. */
  async createDelivery(body: CreateDeliveryRequest): Promise<CreateDeliveryResult> { return this.request('POST', '/api/deliveries', { body, idempotent: true }); }
  async payDelivery(id: string, method: 'WALLET' | 'PAYSTACK'): Promise<{ data: DeliveryDto; payment: PaymentDto | null }> { return this.request('POST', `/api/deliveries/${id}/pay`, { body: { method } }); }
  async setStatus(id: string, nextStatus: string, reason?: string): Promise<DeliveryDto> { return (await this.request<{ data: DeliveryDto }>('POST', `/api/deliveries/${id}/status`, { body: { nextStatus, reason } })).data; }
  async cancelDelivery(id: string, reason?: string): Promise<DeliveryDto> { return this.setStatus(id, 'CANCELLED', reason); }
  async acceptJob(id: string): Promise<DeliveryDto> { return (await this.request<{ data: DeliveryDto }>('POST', `/api/deliveries/${id}/accept`, { body: {} })).data; }
  async rejectJob(id: string, reason?: string): Promise<DeliveryDto> { return (await this.request<{ data: DeliveryDto }>('POST', `/api/deliveries/${id}/reject`, { body: { reason } })).data; }
  async verifyOtp(id: string, otp: string): Promise<DeliveryDto> { return (await this.request<{ data: DeliveryDto }>('POST', `/api/deliveries/${id}/verify-otp`, { body: { otp } })).data; }
  async uploadProof(id: string, body: { type: ProofDto['type']; dataUrl: string; lat?: number; lng?: number }): Promise<{ id: string }> { return (await this.request<{ data: { id: string } }>('POST', `/api/deliveries/${id}/proof`, { body })).data; }
  async listProofs(id: string): Promise<ProofDto[]> { return (await this.request<{ data: ProofDto[] }>('GET', `/api/deliveries/${id}/proofs`)).data; }
  proofBlob(id: string, proofId: string): Promise<Blob> { return this.blob(`/api/deliveries/${id}/proofs/${proofId}/file`); }
  async rate(id: string, rating: number, comment?: string, tags?: string[]): Promise<RatingDto> { return (await this.request<{ data: RatingDto }>('POST', `/api/deliveries/${id}/rating`, { body: { rating, comment, tags } })).data; }
  async getRating(id: string): Promise<RatingDto | null> { return (await this.request<{ data: RatingDto | null }>('GET', `/api/deliveries/${id}/rating`)).data; }
  async receipt(id: string): Promise<ReceiptDto> { return (await this.request<{ data: ReceiptDto }>('GET', `/api/deliveries/${id}/receipt`)).data; }
  async tracking(id: string): Promise<TrackingDto> { return (await this.request<{ data: TrackingDto }>('GET', `/api/deliveries/${id}/tracking`)).data; }
  async assignments(id: string): Promise<AssignmentDto[]> { return (await this.request<{ data: AssignmentDto[] }>('GET', `/api/deliveries/${id}/assignments`)).data; }
  async assign(id: string, riderId?: string): Promise<DeliveryDto> { return (await this.request<{ data: DeliveryDto }>('POST', `/api/deliveries/${id}/assign`, { body: { riderId } })).data; }

  // ---------------------------------------------------------------- money
  async wallet(): Promise<WalletDto | null> {
    try { return (await this.request<{ data: WalletDto }>('GET', '/api/wallet')).data; } catch (e) { if (e instanceof ApiError && e.status === 403) return null; throw e; }
  }
  async walletTransactions(q: { limit?: number; cursor?: string } = {}): Promise<{ data: TransactionDto[]; nextCursor: string | null }> { return this.request('GET', '/api/wallet/transactions', { query: q }); }
  /** Starts a provider checkout. Nothing is credited until the provider confirms; send the user to payment.authorizationUrl. */
  async topup(amountNgn: number, gateway: 'PAYSTACK' | 'FLUTTERWAVE' = 'PAYSTACK'): Promise<{ data: WalletDto; payment: PaymentDto }> { return this.request('POST', '/api/wallet/topup', { body: { amountNgn, gateway }, idempotent: true }); }
  async payments(q: { limit?: number; cursor?: string; purpose?: string } = {}): Promise<{ data: PaymentDto[]; nextCursor: string | null }> { return this.request('GET', '/api/payments', { query: q }); }
  /** Asks the server to confirm with the provider. The result of this call, not the browser redirect, is the truth. */
  async verifyPayment(reference: string): Promise<{ outcome: string; data: PaymentDto }> { return this.request('POST', `/api/payments/${encodeURIComponent(reference)}/verify`, { body: {} }); }

  // ---------------------------------------------------------------- rider
  async riderMe(): Promise<RiderMe> { return (await this.request<{ data: RiderMe }>('GET', '/api/rider/me')).data; }
  async riderJobs(): Promise<RiderJobs> { return this.request('GET', '/api/rider/jobs'); }
  async riderEarnings(): Promise<RiderEarnings> { return (await this.request<{ data: RiderEarnings }>('GET', '/api/rider/earnings')).data; }
  async setAvailability(status: 'AVAILABLE_ONLINE' | 'OFFLINE'): Promise<{ status: string; releasedJob?: boolean }> { return (await this.request<{ data: any }>('PATCH', '/api/riders/me/availability', { body: { status } })).data; }
  async heartbeat(): Promise<void> { await this.request('POST', '/api/rider/heartbeat', { body: {} }); }
  async fleet(): Promise<FleetRider[]> { return (await this.request<{ data: FleetRider[] }>('GET', '/api/riders')).data; }

  /** Background/foreground GPS ping. Same rules as the socket path (server-side shared location service). */
  async sendLocation(p: LocationPing): Promise<LocationResultDto> { return this.request('POST', '/api/rider/location', { body: p }); }

  // ---------------------------------------------------------------- saved addresses
  async addresses(): Promise<SavedAddressDto[]> { return (await this.request<{ data: SavedAddressDto[] }>('GET', '/api/addresses')).data; }
  async createAddress(b: SavedAddressInput): Promise<SavedAddressDto> { return (await this.request<{ data: SavedAddressDto }>('POST', '/api/addresses', { body: b })).data; }
  async updateAddress(id: string, b: SavedAddressInput): Promise<SavedAddressDto> { return (await this.request<{ data: SavedAddressDto }>('PUT', `/api/addresses/${id}`, { body: b })).data; }
  async deleteAddress(id: string): Promise<void> { await this.request('DELETE', `/api/addresses/${id}`); }
  async zones(): Promise<ZoneDto[]> { return (await this.request<{ zones: ZoneDto[] }>('GET', '/api/pricing/zones')).zones; }

  // ---------------------------------------------------------------- push devices + in-app notifications
  async registerDevice(token: string, platform: 'android' | 'ios' | 'web', appVersion?: string): Promise<void> { await this.request('POST', '/api/devices', { body: { token, platform, appVersion } }); }
  async unregisterDevice(token: string): Promise<void> { await this.request('DELETE', `/api/devices/${encodeURIComponent(token)}`).catch(() => {}); }
  async notifications(q: { limit?: number; cursor?: string } = {}): Promise<{ data: NotificationDto[]; unread: number; nextCursor: string | null }> { return this.request('GET', '/api/notifications', { query: q }); }
  async markNotificationRead(id: string): Promise<void> { await this.request('POST', `/api/notifications/${id}/read`, { body: {} }); }
  async markAllNotificationsRead(): Promise<void> { await this.request('POST', '/api/notifications/read-all', { body: {} }); }

  // ---------------------------------------------------------------- business
  async business(): Promise<BusinessProfile> { return (await this.request<{ data: BusinessProfile }>('GET', '/api/business')).data; }
  async updateBusiness(patch: Partial<BusinessProfile>): Promise<BusinessProfile> { return (await this.request<{ data: BusinessProfile }>('PATCH', '/api/business', { body: patch })).data; }
  async branches(): Promise<BranchDto[]> { return (await this.request<{ data: BranchDto[] }>('GET', '/api/business/branches')).data; }
  async createBranch(b: Omit<BranchDto, 'id' | 'isActive' | 'isDefault' | 'zoneName' | 'landmark' | 'notes'> & Partial<BranchDto>): Promise<BranchDto> { return (await this.request<{ data: BranchDto }>('POST', '/api/business/branches', { body: b })).data; }
  async updateBranch(id: string, b: Partial<BranchDto>): Promise<BranchDto> { return (await this.request<{ data: BranchDto }>('PATCH', `/api/business/branches/${id}`, { body: b })).data; }
  async deleteBranch(id: string): Promise<void> { await this.request('DELETE', `/api/business/branches/${id}`); }
  async staff(): Promise<Array<{ id: string; email: string; fullName: string; phoneNumber: string; isActive: boolean; memberRole: string }>> { return (await this.request<{ data: any[] }>('GET', '/api/business/staff')).data; }
  async createStaff(b: { email: string; phoneNumber: string; fullName: string; password: string }): Promise<void> { await this.request('POST', '/api/business/staff', { body: b }); }
  async removeStaff(userId: string): Promise<void> { await this.request('DELETE', `/api/business/staff/${userId}`); }
  async businessReport(q: { from?: string; to?: string } = {}): Promise<{ totalDeliveries: number; byStatus: Record<string, number>; totalSpendNgn: number; averageDeliveryMinutes: number }> { return (await this.request<{ data: any }>('GET', '/api/business/reports/summary', { query: q })).data; }

  // ---------------------------------------------------------------- developer tools (business owner)
  async apiKeys(): Promise<{ data: ApiKeyDto[]; availableScopes: string[] }> { return this.request('GET', '/api/business/api-keys'); }
  async createApiKey(name: string, scopes?: string[]): Promise<{ data: ApiKeyDto; key: string }> { return this.request('POST', '/api/business/api-keys', { body: { name, scopes } }); }
  async revokeApiKey(id: string): Promise<void> { await this.request('DELETE', `/api/business/api-keys/${id}`); }
  async webhooks(): Promise<{ data: WebhookEndpointDto[]; availableEvents: string[] }> { return this.request('GET', '/api/business/webhooks'); }
  async createWebhook(url: string, events?: string[], description?: string): Promise<{ data: WebhookEndpointDto; secret: string }> { return this.request('POST', '/api/business/webhooks', { body: { url, events, description } }); }
  async updateWebhook(id: string, patch: { url?: string; events?: string[]; active?: boolean; description?: string | null }): Promise<WebhookEndpointDto> { return (await this.request<{ data: WebhookEndpointDto }>('PATCH', `/api/business/webhooks/${id}`, { body: patch })).data; }
  async deleteWebhook(id: string): Promise<void> { await this.request('DELETE', `/api/business/webhooks/${id}`); }
  async rotateWebhookSecret(id: string): Promise<string> { return (await this.request<{ secret: string }>('POST', `/api/business/webhooks/${id}/rotate-secret`, { body: {} })).secret; }
  async testWebhook(id: string): Promise<void> { await this.request('POST', `/api/business/webhooks/${id}/test`, { body: {} }); }
  async webhookEvents(q: { limit?: number; cursor?: string; type?: string; deliveryId?: string } = {}): Promise<{ data: WebhookEventDto[]; nextCursor: string | null }> { return this.request('GET', '/api/business/webhook-events', { query: q }); }
  async replayWebhookEvent(id: string): Promise<number> { return (await this.request<{ queued: number }>('POST', `/api/business/webhook-events/${id}/replay`, { body: {} })).queued; }

  // ---------------------------------------------------------------- operations (admin)
  async dispatchBoard(): Promise<DispatchBoard> { return (await this.request<{ data: DispatchBoard }>('GET', '/api/admin/dispatch')).data; }
  async adminPayments(q: { limit?: number; status?: string } = {}): Promise<PaymentDto[]> { return (await this.request<{ data: PaymentDto[] }>('GET', '/api/admin/payments', { query: q })).data; }
  async refundPayment(reference: string, reason: string, amountNgn?: number): Promise<void> { await this.request('POST', `/api/admin/payments/${encodeURIComponent(reference)}/refund`, { body: { reason, amountNgn } }); }
  async analytics(): Promise<any | null> {
    try { return (await this.request<{ data: any }>('GET', '/api/analytics')).data; } catch (e) { if (e instanceof ApiError && e.status === 403) return null; throw e; }
  }

  // ---------------------------------------------------------------- admin portal (server enforces every permission; the UI only hides)
  async adminMe(): Promise<AdminMe> { return (await this.request<{ data: AdminMe }>('GET', '/api/admin/me')).data; }
  async adminOverview(): Promise<AdminOverview> { return (await this.request<{ data: AdminOverview }>('GET', '/api/admin/overview')).data; }
  adminDeliveries(f: AdminFilters = {}): Promise<Paged<AdminDeliveryRow>> { return this.request('GET', '/api/admin/deliveries', { query: f as Query }); }
  async adminDelivery(id: string): Promise<AdminDeliveryDetail> { return (await this.request<{ data: AdminDeliveryDetail }>('GET', `/api/admin/deliveries/${id}`)).data; }
  async resetOtp(id: string): Promise<void> { await this.request('POST', `/api/deliveries/${id}/otp/reset`, { body: {} }); }
  adminRiders(f: { q?: string; status?: string; verification?: string; limit?: number; cursor?: string } = {}): Promise<Paged<AdminRiderRow>> { return this.request('GET', '/api/admin/riders', { query: f as Query }); }
  async adminRider(id: string): Promise<AdminRiderDetail> { return (await this.request<{ data: AdminRiderDetail }>('GET', `/api/admin/riders/${id}`)).data; }
  async forceRiderOffline(id: string, reason: string): Promise<void> { await this.request('POST', `/api/admin/riders/${id}/force-offline`, { body: { reason } }); }
  async setRiderVerification(id: string, status: 'APPROVED' | 'REJECTED' | 'SUSPENDED'): Promise<void> { await this.request('PATCH', `/api/admin/riders/${id}/verification`, { body: { status } }); }
  async setUserActive(userId: string, isActive: boolean): Promise<void> { await this.request('PATCH', `/api/admin/users/${userId}/status`, { body: { isActive } }); }
  adminCustomers(f: { q?: string; active?: string; limit?: number; cursor?: string } = {}): Promise<Paged<AdminCustomerRow>> { return this.request('GET', '/api/admin/customers', { query: f as Query }); }
  async adminCustomer(id: string): Promise<AdminCustomerDetail> { return (await this.request<{ data: AdminCustomerDetail }>('GET', `/api/admin/customers/${id}`)).data; }
  adminBusinesses(f: { q?: string; limit?: number; cursor?: string } = {}): Promise<Paged<AdminBusinessRow>> { return this.request('GET', '/api/admin/businesses', { query: f as Query }); }
  async adminBusiness(id: string): Promise<AdminBusinessDetail> { return (await this.request<{ data: AdminBusinessDetail }>('GET', `/api/admin/businesses/${id}`)).data; }
  async adminRevokeApiKey(businessId: string, keyId: string): Promise<void> { await this.request('POST', `/api/admin/businesses/${businessId}/api-keys/${keyId}/revoke`, { body: {} }); }
  async adminAdmins(): Promise<AdminAccount[]> { return (await this.request<{ data: AdminAccount[] }>('GET', '/api/admin/admins')).data; }
  async adminCreateAdmin(b: { email: string; phoneNumber: string; fullName: string; password: string; role: string }): Promise<AdminAccount> { return (await this.request<{ data: AdminAccount }>('POST', '/api/admin/admins', { body: b })).data; }
  async adminSetRole(id: string, role: string): Promise<void> { await this.request('PATCH', `/api/admin/admins/${id}/role`, { body: { role } }); }
  async adminPaymentSummary(days = 7): Promise<PaymentSummary> { return (await this.request<{ data: PaymentSummary }>('GET', '/api/admin/payments/summary', { query: { days } })).data; }
  async adminReconciliation(): Promise<PaymentReconciliation> { return (await this.request<{ data: PaymentReconciliation }>('GET', '/api/admin/payments/reconciliation')).data; }
  async adminPayment(ref: string): Promise<AdminPaymentDetail> { return (await this.request<{ data: AdminPaymentDetail }>('GET', `/api/admin/payments/${encodeURIComponent(ref)}`)).data; }
  async adminVerifyPayment(ref: string): Promise<{ outcome: string; data: PaymentDto }> { return this.request('POST', `/api/admin/payments/${encodeURIComponent(ref)}/verify`, { body: {} }); }
  // ---- Shopify (dashboard) ----
  async shopifyConnections(): Promise<{ enabled: boolean; connections: ShopifyConnectionDto[] }> { return (await this.request<{ data: { enabled: boolean; connections: ShopifyConnectionDto[] } }>('GET', '/api/business/integrations/shopify')).data; }
  async shopifyConnect(shop: string): Promise<{ authorizationUrl: string }> { return (await this.request<{ data: { authorizationUrl: string } }>('POST', '/api/business/integrations/shopify/connect', { body: { shop } })).data; }
  async shopifyUpdate(id: string, patch: ShopifySettingsPatch): Promise<ShopifyConnectionDto> { return (await this.request<{ data: ShopifyConnectionDto }>('PATCH', `/api/business/integrations/shopify/${id}`, { body: patch })).data; }
  async shopifyDisconnect(id: string, reason?: string): Promise<ShopifyConnectionDto> { return (await this.request<{ data: ShopifyConnectionDto }>('POST', `/api/business/integrations/shopify/${id}/disconnect`, { body: { reason } })).data; }
  async shopifyOrders(id: string, q: { status?: string; limit?: number; cursor?: string } = {}): Promise<{ data: ShopifyReceiptDto[]; nextCursor: string | null }> { return this.request('GET', `/api/business/integrations/shopify/${id}/orders`, { query: q }); }
  async shopifyRetryOrder(id: string, receiptId: string): Promise<void> { await this.request('POST', `/api/business/integrations/shopify/${id}/orders/${receiptId}/retry`, { body: {} }); }
  async shopifySyncJobs(id: string, q: { status?: string; limit?: number; cursor?: string } = {}): Promise<{ data: ShopifySyncJobDto[]; nextCursor: string | null }> { return this.request('GET', `/api/business/integrations/shopify/${id}/sync-jobs`, { query: q }); }
  async shopifyRetrySyncJob(id: string, jobId: string): Promise<void> { await this.request('POST', `/api/business/integrations/shopify/${id}/sync-jobs/${jobId}/retry`, { body: {} }); }
  // ---- Shopify (admin) ----
  async adminShopifyConnections(q: { status?: string; q?: string; cursor?: string; limit?: number } = {}): Promise<{ enabled: boolean; data: ShopifyConnectionDto[]; nextCursor: string | null }> { return this.request('GET', '/api/admin/integrations/shopify', { query: q }); }
  async adminShopifyConnection(id: string): Promise<ShopifyConnectionDetailDto> { return (await this.request<{ data: ShopifyConnectionDetailDto }>('GET', `/api/admin/integrations/shopify/${id}`)).data; }
  async adminShopifyDisconnect(id: string, reason: string): Promise<void> { await this.request('POST', `/api/admin/integrations/shopify/${id}/disconnect`, { body: { reason } }); }
  async adminShopifyRetryReceipt(id: string): Promise<void> { await this.request('POST', `/api/admin/integrations/shopify/receipts/${id}/retry`, { body: {} }); }
  async adminShopifyRetrySyncJob(id: string): Promise<void> { await this.request('POST', `/api/admin/integrations/shopify/sync-jobs/${id}/retry`, { body: {} }); }
  // ---- WooCommerce (dashboard) ----
  async wooConnections(): Promise<{ connections: WooConnectionDto[] }> { return (await this.request<{ data: { connections: WooConnectionDto[] } }>('GET', '/api/business/integrations/woocommerce')).data; }
  async wooConnect(input: WooConnectInput): Promise<{ connection: WooConnectionDto; webhookError: string | null; reinstall: boolean }> { return (await this.request<{ data: { connection: WooConnectionDto; webhookError: string | null; reinstall: boolean } }>('POST', '/api/business/integrations/woocommerce/connect', { body: input })).data; }
  async wooUpdate(id: string, patch: WooSettingsPatch): Promise<WooConnectionDto> { return (await this.request<{ data: WooConnectionDto }>('PATCH', `/api/business/integrations/woocommerce/${id}`, { body: patch })).data; }
  async wooVerify(id: string): Promise<{ connection: WooConnectionDto; webhooksReactivated: string[]; webhooksRecreated: string[] }> { return (await this.request<{ data: { connection: WooConnectionDto; webhooksReactivated: string[]; webhooksRecreated: string[] } }>('POST', `/api/business/integrations/woocommerce/${id}/verify`, { body: {} })).data; }
  async wooDisconnect(id: string, reason?: string): Promise<WooConnectionDto> { return (await this.request<{ data: WooConnectionDto }>('POST', `/api/business/integrations/woocommerce/${id}/disconnect`, { body: { reason } })).data; }
  async wooOrders(id: string, q: { status?: string; limit?: number; cursor?: string } = {}): Promise<{ data: WooReceiptDto[]; nextCursor: string | null }> { return this.request('GET', `/api/business/integrations/woocommerce/${id}/orders`, { query: q }); }
  async wooRetryOrder(id: string, receiptId: string): Promise<void> { await this.request('POST', `/api/business/integrations/woocommerce/${id}/orders/${receiptId}/retry`, { body: {} }); }
  // ---- WooCommerce (admin) ----
  async adminWooConnections(q: { status?: string; q?: string; cursor?: string; limit?: number } = {}): Promise<{ data: WooConnectionDto[]; nextCursor: string | null }> { return this.request('GET', '/api/admin/integrations/woocommerce', { query: q }); }
  async adminWooConnection(id: string): Promise<WooConnectionDetailDto> { return (await this.request<{ data: WooConnectionDetailDto }>('GET', `/api/admin/integrations/woocommerce/${id}`)).data; }
  async adminWooDisconnect(id: string, reason: string): Promise<void> { await this.request('POST', `/api/admin/integrations/woocommerce/${id}/disconnect`, { body: { reason } }); }
  async adminWooRetryReceipt(id: string): Promise<void> { await this.request('POST', `/api/admin/integrations/woocommerce/receipts/${id}/retry`, { body: {} }); }
  async adminWooRetrySyncJob(id: string): Promise<void> { await this.request('POST', `/api/admin/integrations/woocommerce/sync-jobs/${id}/retry`, { body: {} }); }
  async adminMessageSummary(): Promise<MessageSummary> { return (await this.request<{ data: MessageSummary }>('GET', '/api/admin/messages/summary')).data; }
  adminMessages(f: { channel?: string; status?: string; template?: string; limit?: number; cursor?: string } = {}): Promise<Paged<AdminMessageRow>> { return this.request('GET', '/api/admin/messages', { query: f as Query }); }
  async adminRetryMessage(id: string): Promise<void> { await this.request('POST', `/api/admin/messages/${id}/retry`, { body: {} }); }
  adminAuditLogs(f: { q?: string; action?: string; entityName?: string; actorId?: string; from?: string; to?: string; limit?: number; cursor?: string } = {}): Promise<{ data: AuditRow[]; nextCursor: string | null }> { return this.request('GET', '/api/admin/audit-logs', { query: f as Query }); }

  // ---------------------------------------------------------------- public (no auth)
  // ---- receiving packages (phone-verified customers) ----
  async sendPhoneCode(): Promise<{ message: string; alreadyVerified?: boolean; verificationPreview?: { otpCode: string } }> { return this.request('POST', '/api/auth/phone/send-code', { body: {} }); }
  async verifyPhone(code: string): Promise<{ message: string }> { return this.request('POST', '/api/auth/phone/verify', { body: { code } }); }
  async incoming(): Promise<IncomingDelivery[]> { return (await this.request<{ data: IncomingDelivery[] }>('GET', '/api/deliveries/incoming')).data; }
  async incomingDelivery(id: string): Promise<IncomingDeliveryDetail> { return (await this.request<{ data: IncomingDeliveryDetail }>('GET', `/api/deliveries/incoming/${encodeURIComponent(id)}`)).data; }
  async publicTracking(code: string): Promise<PublicTracking> { return (await this.request<{ data: PublicTracking }>('GET', `/api/track/${encodeURIComponent(code)}`)).data; }
}
