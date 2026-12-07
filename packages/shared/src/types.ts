// API types shared by the web app and the mobile app. They describe what the SwiftSend server returns
// (see src/server/modules/**). Keep them additive: both apps depend on them.

export type Role =
  | 'SUPER_ADMIN' | 'OPERATIONS_ADMIN' | 'DISPATCH_ADMIN' | 'FINANCE_ADMIN' | 'SUPPORT_ADMIN' | 'ANALYTICS_ADMIN'
  | 'BUSINESS_OWNER' | 'BUSINESS_STAFF' | 'RIDER' | 'CUSTOMER';

export interface AuthUser {
  id: string;
  email: string;
  phoneNumber: string;
  fullName: string;
  role: Role;
  /** Permissions granted by the role. For routing/UI only: the server enforces access independently. */
  permissions: string[];
  isEmailVerified: boolean;
  /** Proven by SMS code; required to see packages addressed to this number. */
  isPhoneVerified?: boolean;
  avatarUrl?: string | null;
  businessId?: string;
  businessName?: string;
  riderId?: string;
  riderPlate?: string;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresIn?: number;
}

export type DeliveryStatus =
  | 'DRAFT' | 'QUOTED' | 'CONFIRMED' | 'PAYMENT_PENDING' | 'PAID' | 'SEARCHING_FOR_RIDER' | 'RIDER_ASSIGNED'
  | 'RIDER_ACCEPTED' | 'ARRIVED_AT_PICKUP' | 'PICKED_UP' | 'IN_TRANSIT' | 'ARRIVED_AT_DESTINATION' | 'DELIVERED'
  | 'CANCELLED' | 'FAILED' | 'RETURN_REQUIRED' | 'RETURNED' | 'DISPUTED';

export interface PricingDto {
  distanceKm: number;
  estimatedMinutes: number;
  baseFareNgn: number;
  distanceFareNgn: number;
  weightSurchargeNgn: number;
  bridgeTollSurchargeNgn: number;
  expressSurchargeNgn: number;
  surgeMultiplier: number;
  totalFareNgn: number;
  riderPayoutNgn: number;
  platformFeeNgn: number;
  crossesBridge: boolean;
}

export interface MilestoneDto { status: string; label: string; timestamp: string; completed: boolean; current: boolean }

export interface DeliveryDto {
  id: string;
  trackingNumber: string;
  createdAt: string;
  merchantId: string;
  merchantName: string;
  merchantPhone: string;
  pickupAddress: string; pickupZone: string; pickupLandmark: string; pickupLat: number; pickupLng: number;
  pickupSenderName: string; pickupSenderPhone: string;
  dropoffAddress: string; dropoffZone: string; dropoffLandmark: string; dropoffLat: number; dropoffLng: number;
  dropoffReceiverName: string; dropoffReceiverPhone: string;
  category: string; description: string; weightKg: number; isFragile: boolean; isExpress: boolean;
  pricing: PricingDto;
  riderId?: string; riderName?: string; riderPhone?: string; riderPlate?: string; riderRating?: number; riderAvatar?: string;
  riderCurrentLocation?: { lat: number; lng: number; speedKmh: number; batteryLevel: number; heading: number };
  /** Visible to the paying owner only; empty string for everyone else. */
  deliveryOtp: string;
  /** Legacy display status used by the original UI. Prefer canonicalStatus. */
  status: string;
  canonicalStatus: DeliveryStatus;
  allowedNextStatuses: DeliveryStatus[];
  paymentStatus: string;
  paymentState: string;
  paymentGateway: string;
  paymentReference: string;
  source: 'WEB' | 'MOBILE' | 'API';
  externalReference: string | null;
  failureReason: string | null;
  payment: { reference: string; status: string; authorizationUrl: string | null } | null;
  assignment: { id: string; status: 'OFFERED' | 'ACCEPTED'; expiresAt: string; attempt: number } | null;
  milestones: MilestoneDto[];
}

export interface DeliveryListResult { data: DeliveryDto[]; count: number; nextCursor: string | null }
export interface DeliveryFilters { status?: string; q?: string; from?: string; to?: string; limit?: number; cursor?: string }

export interface CreateDeliveryRequest {
  pickupAddress: string; pickupZone?: string; pickupLat: number; pickupLng: number; pickupLandmark?: string;
  pickupSenderName?: string; pickupSenderPhone?: string;
  dropoffAddress: string; dropoffZone?: string; dropoffLat: number; dropoffLng: number; dropoffLandmark?: string;
  dropoffReceiverName: string; dropoffReceiverPhone: string;
  description: string; weightKg: number; category?: string; isFragile?: boolean; isExpress?: boolean;
  paymentMethod?: 'WALLET' | 'PAYSTACK';
  quoteId?: string;
  branchId?: string;
}

export interface QuoteDto {
  quoteId: string;
  expiresAt: string;
  pricing: PricingDto;
  pickupZone: string;
  dropoffZone: string;
}

export interface PaymentDto {
  reference: string;
  provider: string;
  purpose: 'WALLET_TOPUP' | 'DELIVERY';
  status: 'INITIALIZED' | 'PENDING' | 'SUCCESS' | 'FAILED' | 'ABANDONED' | 'REFUNDED' | 'PARTIALLY_REFUNDED';
  amountNgn: number;
  currency: string;
  deliveryId: string | null;
  channel: string | null;
  authorizationUrl: string | null;
  failureReason: string | null;
  refundedNgn: number;
  createdAt: string;
  paidAt: string | null;
  refunds?: Array<{ reference: string; status: string; amountNgn: number; reason: string; createdAt: string; processedAt: string | null }>;
}

export interface CreateDeliveryResult { data: DeliveryDto; payment: PaymentDto | null; paymentError: string | null }

export interface TransactionDto { id: string; amountNgn: number; type: string; gateway: string; reference: string; status: string; narration: string; createdAt: string }
export interface WalletDto { id: string; balanceNgn: number; escrowLockedNgn: number; currency: 'NGN'; status: string; transactions: TransactionDto[] }

export interface TrackingDto {
  deliveryId: string;
  trackingNumber: string;
  status: DeliveryStatus;
  live: boolean;
  rider: { name: string; phone: string; plate: string; vehicle: string; rating: number } | null;
  location: { lat: number; lng: number; heading: number | null; speedKmh: number | null; updatedAt: string | null } | null;
  etaMinutes: number;
  pickup: { lat: number; lng: number; address: string };
  dropoff: { lat: number; lng: number; address: string };
  history: Array<{ status: string; label: string; at: string }>;
  /** The rider's recorded trail for this delivery while it is live (oldest first). */
  path?: Array<{ lat: number; lng: number; at: string }>;
}

/** A package someone else is sending TO the signed-in customer (matched on their verified phone number). */
export interface IncomingDelivery {
  id: string; trackingNumber: string; status: DeliveryStatus; createdAt: string;
  from: string; pickupZone: string | null; dropoffAddress: string; receiverName: string;
  /** The code to give the rider on arrival; present once the parcel is picked up. */
  deliveryOtp: string | null;
}
export interface IncomingDeliveryDetail extends IncomingDelivery {
  tracking: Omit<TrackingDto, 'rider'> & { rider: { name: string; plate: string; vehicle: string; phone: string } | null };
}

export interface ReceiptDto {
  receiptNumber: string; issuedAt: string; trackingNumber: string;
  billedTo: { type: string; name?: string };
  route: { pickup: string; dropoff: string; distanceKm: number };
  status: string; deliveredAt: string | null;
  charges: { baseFareNgn: number; distanceFareNgn: number; weightSurchargeNgn: number; bridgeTollNgn: number; expressSurchargeNgn: number; surgeMultiplier: number; totalNgn: number };
  payment: { method: string; status: string; reference: string | null; providerTransactionId: string | null; paidAt: string | null; refundedNgn: number };
}

export interface RatingDto { rating: number; comment?: string | null; tags?: string[]; createdAt: string }

export interface RiderEarnings {
  balanceNgn: number; lifetimeEarnedNgn: number; todayNgn: number; todayCount: number; weekNgn: number; weekCount: number; completedCount: number;
  recent: Array<{ id: string; amountNgn: number; at: string; deliveryId: string | null; trackingNumber: string | null; dropoff: string | null }>;
}

export interface RiderMe {
  id: string; riderCode: string; name: string; phone: string; status: string; isVerified: boolean; verificationStatus: string;
  plateNumber: string; vehicle: string; rating: number; totalTrips: number; completedTrips: number; acceptanceRate: number; earnings: RiderEarnings;
}

export interface RiderJobs { serverTime: string; riderStatus: string; offers: DeliveryDto[]; active: DeliveryDto[] }

export interface ProofDto { id: string; type: 'PICKUP_PHOTO' | 'DELIVERY_PHOTO' | 'SIGNATURE'; mimeType: string; sizeBytes: number; createdAt: string }

export interface BusinessProfile {
  id: string; businessName: string; businessType: string; contactEmail: string; contactPhone: string; supportPhone: string | null;
  websiteUrl: string | null; registeredAddress: string; city: string; state: string; rcNumber: string | null; verificationStatus: string;
  wallet?: { balanceNgn: number; escrowLockedNgn: number };
  counts?: { activeDeliveries: number; totalDeliveries: number; branches: number; staff: number };
}

export interface BranchDto {
  id: string; name: string; address: string; zoneName: string | null; landmark: string | null; latitude: number; longitude: number;
  contactName: string; contactPhone: string; notes: string | null; isDefault: boolean; isActive: boolean;
}

export interface ApiKeyDto { id: string; name: string; prefix: string; scopes: string[]; lastUsedAt: string | null; expiresAt: string | null; revokedAt: string | null; createdAt: string }
export interface WebhookEndpointDto { id: string; url: string; description: string | null; events: string[]; active: boolean; disabled_reason: string | null; consecutive_failures: number; last_success_at: string | null; created_at: string }
export interface WebhookEventDto {
  id: string; type: string; delivery_id: string | null; created_at: string; payload: unknown;
  deliveries: Array<{ id: string; endpoint_id: string; status: string; attempts: number; last_status_code: number | null; last_error: string | null; delivered_at: string | null; attempt_log: Array<{ attempt: number; status_code: number | null; duration_ms: number | null; error: string | null; at: string }> }>;
}

export interface DispatchBoard {
  searching: Array<{ id: string; trackingNumber: string; pickupZoneName: string | null; dropoffZoneName: string | null; searchStartedAt: string | null; dispatchAttempts: number }>;
  offered: Array<{ assignmentId: string; deliveryId: string; trackingNumber: string; riderId: string; riderName: string; expiresAt: string; attempt: number }>;
  riders: { online: number; busy: number; offline: number };
}

export interface AssignmentDto { id: string; attempt: number; riderId: string; riderName: string; status: string; strategy: string; score: number | null; offeredAt: string; expiresAt: string; respondedAt: string | null; endedAt: string | null; reason: string | null }

export interface FleetRider {
  id: string; name: string; phone: string; plateNumber: string; vehicleType: string; status: string; rating: number; totalTrips: number;
  acceptanceRate: number; isVerified: boolean; lat: number; lng: number; walletBalanceNgn: number; activeDeliveryId?: string;
}

export interface PublicTracking {
  trackingNumber: string; status: DeliveryStatus; pickupZone: string | null; dropoffZone: string | null; etaMinutes: number;
  rider: { firstName: string } | null; location: { lat: number; lng: number } | null;
  /** True when the rider's last position is too old to base an ETA on. */
  locationStale?: boolean;
  history: Array<{ status: string; label: string; at: string }>;
}

export interface ApiErrorShape { status: number; code: string; message: string; details?: unknown }

export interface SavedAddressDto {
  id: string; label: string; addressType: string; streetAddress: string; zoneName: string; landmark: string | null;
  latitude: number; longitude: number; contactPersonName: string; contactPersonPhone: string; deliveryNotes: string | null;
  isDefaultPickup: boolean; isDefaultDropoff: boolean; createdAt: string;
}
export type SavedAddressInput = Partial<Omit<SavedAddressDto, 'id' | 'createdAt' | 'zoneName'>> & { zoneName?: string };

export interface NotificationDto { id: string; title: string; message: string; type: string; isRead: boolean; createdAt: string; metadata: unknown }

export interface LocationPing { deliveryId?: string; lat: number; lng: number; speedKmh?: number; heading?: number; accuracyMeters?: number; batteryLevel?: number }
export interface LocationResultDto { success: boolean; accepted: boolean; reason?: 'throttled'; deliveryId: string | null; broadcast: boolean }

export interface ZoneDto { id: string; name: string; lat: number; lng: number }

// ------------------------------------------------------------------------------------------------ admin portal
export interface AdminSections { dashboard: boolean; deliveries: boolean; dispatch: boolean; riders: boolean; customers: boolean; businesses: boolean; payments: boolean; communications: boolean; audit: boolean; admins: boolean; integrations: boolean }
export interface AdminMe { id: string; email: string; fullName: string; role: string; permissions: string[]; sections: AdminSections }

export interface AdminOverview {
  generatedAt: string;
  deliveries?: { active: number; byStatus: Record<string, number>; pendingPayment: number; searching: number; returning: number; last24h: { delivered: number; failed: number; cancelled: number } };
  activity?: Array<{ at: string; deliveryId: string; trackingNumber: string; status: string; from: string | null; by: string | null; note: string | null }>;
  riders?: { online: number; onDelivery: number; offline: number; other: number; unreachable: number; awaitingVerification: number };
  payments?: { window: string; byStatus: Record<string, number>; confirmedNgn: number; refundedNgn: number; stalePending: number; refundIssues: number; disputedDeliveries: number };
  communications?: { window: string; byStatus: Record<string, number>; deadTotal: number; oldestQueuedDueAt: string | null };
}

export interface AdminDeliveryRow {
  id: string; trackingNumber: string; status: DeliveryStatus; paymentStatus: string; source: string; externalReference: string | null; createdAt: string;
  pickupZone: string | null; dropoffZone: string | null; isExpress: boolean;
  customer: { id: string; name: string } | null; business: { id: string; name: string } | null; rider: { id: string; code: string; name: string } | null;
}
export interface AdminFilters { q?: string; status?: string; paymentStatus?: string; source?: string; riderId?: string; businessId?: string; customerId?: string; from?: string; to?: string; limit?: number; cursor?: string }
export interface Paged<T> { data: T[]; nextCursor: string | null }

export interface AdminDeliveryDetail {
  delivery: DeliveryDto;
  owner: { type: 'CUSTOMER' | 'BUSINESS'; id: string; name: string; email: string; phone: string; accountActive?: boolean } | null;
  rider: { id: string; code: string; name: string; phone: string; plate: string; status: string; accountActive: boolean; lastSeenAt: string | null; lastLocationAt: string | null } | null;
  timestamps: Record<string, string | null>;
  history: Array<{ status: string; from: string | null; label: string; note: string | null; byRole: string | null; byName: string | null; at: string }>;
  failureReason: string | null; cancellationReason: string | null; dispatchAttempts: number;
  assignments: Array<{ id: string; attempt: number; riderName: string; riderCode: string; status: string; strategy: string; offeredAt: string; respondedAt: string | null; endedAt: string | null; reason: string | null }>;
  proofs: ProofDto[]; disputes: Array<{ id: string; reason: string; status: string; createdAt: string; resolvedAt: string | null }>;
  payments: Array<{ reference: string; provider: string; status: string; amountNgn: number; refundedNgn: number; channel: string | null; verifiedAt: string | null; paidAt: string | null; failureReason: string | null; refunds: Array<{ reference: string; status: string; amountNgn: number; reason: string; createdAt: string }> }> | null;
  paymentState: { paymentStatus: string; gateway: string };
  messages?: Array<{ id: string; channel: string; template: string; status: string; attempts: number; createdAt: string; sentAt: string | null; lastError: string | null }>;
  actions: { assign: boolean; resetOtp: boolean; changeStatus: DeliveryStatus[]; refund: boolean };
}

export interface AdminRiderRow {
  id: string; userId: string; code: string; name: string; email: string; phone: string; accountActive: boolean; status: string; verificationStatus: string; isVerified: boolean;
  vehicle: string; plate: string; rating: number; totalTrips: number; lastSeenAt: string | null; lastLocationAt: string | null; location: { lat: number; lng: number } | null;
  activeDelivery: { id: string; trackingNumber: string; status: string } | null;
}
export interface AdminRiderDetail {
  id: string; code: string; account: { userId: string; name: string; email: string; phone: string; active: boolean; lastLoginAt: string | null; createdAt: string };
  status: string; verificationStatus: string; isVerified: boolean; verifiedAt: string | null;
  vehicle: { type: string; model: string; plate: string; color: string | null; year: number | null };
  documents: { driversLicense: boolean; licenseExpiry: string | null; riderCard: boolean; insurance: boolean; insuranceExpiry: string | null };
  performance: { rating: number; totalTrips: number; completedTrips: number; cancelledTrips: number; acceptanceRate: number; onTimeRate: number };
  telemetry: { lastSeenAt: string | null; lastLocationAt: string | null; location: { lat: number; lng: number } | null; battery: number | null };
  walletBalanceNgn: number | null;
  recentDeliveries: Array<{ id: string; trackingNumber: string; status: string; createdAt: string; pickupZoneName: string | null; dropoffZoneName: string | null }>;
  recentOffers: Array<{ id: string; deliveryId: string; trackingNumber: string; status: string; offeredAt: string; respondedAt: string | null; reason: string | null }>;
}

export interface AdminCustomerRow { id: string; name: string; email: string; phone: string; active: boolean; emailVerified: boolean; createdAt: string; lastLoginAt: string | null; deliveryCount: number; walletBalanceNgn: number | null }
export interface AdminCustomerDetail { id: string; name: string; email: string; phone: string; active: boolean; emailVerified: boolean; createdAt: string; lastLoginAt: string | null; savedAddresses: number; wallet: { balanceNgn: number; escrowLockedNgn: number } | null; deliveries: Array<{ id: string; trackingNumber: string; status: string; paymentStatus: string; createdAt: string; dropoffZoneName: string | null }>; payments: Array<{ reference: string; purpose: string; status: string; amountNgn: number; refundedNgn: number; createdAt: string }> | null }
export interface AdminBusinessRow { id: string; name: string; type: string; email: string; phone: string; verificationStatus: string; owner: { id: string; name: string; email: string; active: boolean }; members: number; branches: number; deliveries: number; activeApiKeys: number; activeWebhooks: number; createdAt: string }
export interface AdminBusinessDetail {
  id: string; name: string; type: string; email: string; phone: string; city: string; rcNumber: string | null; verificationStatus: string; createdAt: string;
  owner: { id: string; fullName: string; email: string; isActive: boolean }; members: Array<{ userId: string; name: string; email: string; memberRole: string; role: string; active: boolean }>;
  branches: Array<{ id: string; name: string; isActive: boolean }>; apiKeys: ApiKeyDto[];
  webhooks: Array<{ id: string; host: string; active: boolean; consecutiveFailures: number; lastSuccessAt: string | null; disabledReason: string | null; events: string[] }>;
  wallet: { balanceNgn: number; escrowLockedNgn: number } | null;
  recentDeliveries: Array<{ id: string; trackingNumber: string; status: string; paymentStatus: string; source: string; createdAt: string }>;
}
export interface AdminAccount { id: string; fullName: string; email: string; phoneNumber: string; role: string; isActive: boolean; lastLoginAt: string | null; createdAt: string }

export interface PaymentReconRow { reference: string; provider: string; purpose: string; status: string; amountNgn: number; ageMinutes: number; failureReason: string | null; trackingNumber: string | null; deliveryStatus: string | null; pickedUp?: boolean }
export interface PaymentReconciliation {
  stalePending: PaymentReconRow[]; recentFailed: PaymentReconRow[];
  refundIssues: Array<{ reference: string; paymentReference: string; provider: string; status: string; amountNgn: number; reason: string; attempts: number; ageMinutes: number; failureReason: string | null }>;
  confirmedButUnrefundedOnCancelled: PaymentReconRow[]; disputedDeliveries: Array<{ id: string; trackingNumber: string; paymentStatus: string; updatedAt: string }>; openDisputes: number;
}
export interface PaymentSummary { windowDays: number; byStatus: Array<{ status: string; count: number; amountNgn: number; refundedNgn: number }>; byProvider: Array<{ provider: string; status: string; count: number }>; refunds: Array<{ status: string; count: number; amountNgn: number }>; note: string }
export interface AdminPaymentDetail extends PaymentDto { providerTransactionId: string | null; verifiedAt: string | null; initiatedAt: string; payer: { id: string; name: string; email: string }; delivery: { id: string; trackingNumber: string; status: string; paymentStatus: string } | null; webhookEvents: Array<{ eventKey: string; processedAt: string | null; createdAt: string }> }

export interface AdminMessageRow { id: string; channel: 'EMAIL' | 'SMS' | 'PUSH'; template: string; status: 'PENDING' | 'SENT' | 'FAILED' | 'DEAD' | 'SKIPPED'; attempts: number; recipient: string; userId: string | null; provider: string | null; nextAttemptAt: string; sentAt: string | null; createdAt: string; lastError: string | null; deliveryId: string | null; retryable: boolean }
export interface MessageSummary { window: string; byStatus: Record<string, number>; byChannel: Array<{ channel: string; status: string; count: number }>; oldestQueuedDueAt: string | null; deadTotal: number; providers: { email: string; sms: string; push: string }; pushDevices: Array<{ platform: string; active: boolean; count: number }> }

export interface AuditRow { id: string; actorId: string | null; actor: { id: string; fullName: string; email: string; role: string } | null; entityName: string; entityId: string; action: string; oldValues: unknown; newValues: unknown; ipAddress: string | null; requestId: string | null; createdAt: string }

// ---- Shopify integration (dashboard + admin). No credential of any kind is part of these shapes. ----
export interface ShopifyConnectionDto {
  id: string; businessId: string; shopDomain: string; status: 'ACTIVE' | 'REVOKED' | 'DISCONNECTED'; mode: 'SWIFTSEND_SHIPPING_ONLY' | 'ALL_PAID'; shippingMatch: string; syncEnabled: boolean;
  pickup: { address: string | null; lat: number | null; lng: number | null; zone: string | null; contactName: string | null; contactPhone: string | null };
  scopes: string[]; apiVersion: string; installedAt: string | null; lastWebhookAt: string | null; pausedUntil: string | null; disconnectedAt: string | null; disconnectReason: string | null;
  webhooks: { registered: string[]; missing: string[] }; hasCredentials: boolean;
  counts?: { receipts?: Record<string, number>; jobs?: Record<string, number> };
  business?: { id: string; businessName: string };
}
export interface ShopifyReceiptDto { id: string; topic: string; status: string; shopifyOrderId: string | null; deliveryId: string | null; attempts: number; error: string | null; summary: unknown; receivedAt: string; processedAt: string | null; canRetry: boolean }
export interface ShopifySyncJobDto { id: string; status: string; targetStatus: string; attempts: number; nextAttemptAt: string; error: string | null; createdAt?: string; doneAt?: string | null; order?: { id: string; name: string | null }; deliveryId?: string; canRetry?: boolean }
export interface ShopifyConnectionDetailDto extends ShopifyConnectionDto { receipts: ShopifyReceiptDto[]; failingSyncJobs: ShopifySyncJobDto[] }
export interface ShopifySettingsPatch { mode?: ShopifyConnectionDto['mode']; shippingMatch?: string; syncEnabled?: boolean; pickup?: { address?: string; lat?: number; lng?: number; zone?: string | null; contactName?: string; contactPhone?: string } }

// ---- WooCommerce integration (dashboard + admin). No key, secret or encrypted form of one is part of these shapes. ----
export interface WooConnectionDto {
  id: string; businessId: string; siteUrl: string; status: 'ACTIVE' | 'REVOKED' | 'DISCONNECTED'; mode: 'SWIFTSEND_SHIPPING_ONLY' | 'ALL_PAID'; shippingMatch: string; syncEnabled: boolean; completeOnDelivery: boolean; defaultWeightKg: number;
  pickup: { address: string | null; lat: number | null; lng: number | null; zone: string | null; contactName: string | null; contactPhone: string | null };
  installedAt: string | null; lastWebhookAt: string | null; lastVerifiedAt: string | null; pausedUntil: string | null; disconnectedAt: string | null; disconnectReason: string | null;
  webhooks: { registered: string[]; missing: string[] }; hasCredentials: boolean;
  counts?: { receipts?: Record<string, number>; jobs?: Record<string, number> };
  business?: { id: string; businessName: string };
}
export interface WooReceiptDto { id: string; topic: string; status: string; wooOrderId: string | null; deliveryId: string | null; attempts: number; error: string | null; summary: unknown; receivedAt: string; processedAt: string | null; canRetry: boolean }
export interface WooConnectionDetailDto extends WooConnectionDto { receipts: WooReceiptDto[]; failingSyncJobs: ShopifySyncJobDto[] }
export interface WooConnectInput { siteUrl: string; consumerKey: string; consumerSecret: string }
export interface WooSettingsPatch { mode?: WooConnectionDto['mode']; shippingMatch?: string; syncEnabled?: boolean; completeOnDelivery?: boolean; defaultWeightKg?: number; pickup?: { address?: string; lat?: number; lng?: number; zone?: string | null; contactName?: string; contactPhone?: string } }
