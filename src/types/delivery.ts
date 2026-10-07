// SwiftSend Core Type Definitions - Lagos Logistics SaaS

export type UserRole =
  | 'CUSTOMER'
  | 'BUSINESS_OWNER'
  | 'BUSINESS_STAFF'
  | 'RIDER'
  | 'SUPER_ADMIN'
  | 'OPERATIONS_ADMIN'
  | 'DISPATCH_ADMIN'
  | 'FINANCE_ADMIN'
  | 'SUPPORT_ADMIN'
  | 'ANALYTICS_ADMIN'
  | 'MERCHANT'
  | 'MERCHANT_USER'
  | 'DISPATCH_CONTROLLER';

export type DeliveryStatus =
  | 'PENDING_ASSIGNMENT'
  | 'RIDER_ASSIGNED'
  | 'RIDER_ACCEPTED'
  | 'HEADING_TO_PICKUP'
  | 'PACKAGE_PICKED_UP'
  | 'IN_TRANSIT'
  | 'ARRIVED_AT_DESTINATION'
  | 'DELIVERED'
  | 'CANCELLED';

export type PackageCategory =
  | 'DOCUMENTS'
  | 'ELECTRONICS'
  | 'FOOD_PERISHABLE'
  | 'FASHION_APPAREL'
  | 'HEALTHCARE_PHARMA'
  | 'HEAVY_PARCEL'
  | 'GENERAL_MERCHANDISE';

export type PaymentStatus =
  | 'PENDING'
  | 'HELD_IN_ESCROW'
  | 'RELEASED_TO_RIDER'
  | 'REFUNDED'
  | 'FAILED';

export type PaymentGateway = 'PAYSTACK' | 'FLUTTERWAVE' | 'WALLET_NGN' | 'CASH_ON_DELIVERY';

export type RiderStatus = 'OFFLINE' | 'AVAILABLE_ONLINE' | 'ON_DELIVERY' | 'BREAK';

export interface LagosZone {
  id: string;
  name: string;
  region: 'MAINLAND' | 'ISLAND';
  lat: number;
  lng: number;
  popularLandmarks: string[];
}

export interface PricingBreakdown {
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

export interface DeliveryMilestoneItem {
  status: DeliveryStatus;
  label: string;
  timestamp: string;
  note?: string;
  completed: boolean;
  current: boolean;
}

export interface DeliveryRequestItem {
  id: string;
  trackingNumber: string;
  createdAt: string;
  merchantId: string;
  merchantName: string;
  merchantPhone: string;
  
  // Pickup
  pickupAddress: string;
  pickupZone: string;
  pickupLandmark: string;
  pickupLat: number;
  pickupLng: number;
  pickupSenderName: string;
  pickupSenderPhone: string;

  // Dropoff
  dropoffAddress: string;
  dropoffZone: string;
  dropoffLandmark: string;
  dropoffLat: number;
  dropoffLng: number;
  dropoffReceiverName: string;
  dropoffReceiverPhone: string;

  // Specs
  category: PackageCategory;
  description: string;
  weightKg: number;
  isFragile: boolean;
  isExpress: boolean;

  // Pricing
  pricing: PricingBreakdown;

  // Dispatch & Rider
  riderId?: string;
  riderName?: string;
  riderPhone?: string;
  riderPlate?: string;
  riderRating?: number;
  riderAvatar?: string;
  riderCurrentLocation?: {
    lat: number;
    lng: number;
    speedKmh: number;
    batteryLevel: number;
    heading: number;
  };

  // Verification & Security
  deliveryOtp: string; // 4-digit code e.g. "4921"
  status: DeliveryStatus;
  paymentStatus: PaymentStatus;
  paymentGateway: PaymentGateway;
  paymentReference: string;
  
  milestones: DeliveryMilestoneItem[];

  // Phase 2 server fields
  canonicalStatus?: import('../../packages/shared/src').DeliveryStatus;
  allowedNextStatuses?: string[];
  paymentState?: string;
  source?: string;
  failureReason?: string | null;
  payment?: { reference: string; status: string; authorizationUrl: string | null } | null;
  assignment?: { id: string; status: string; expiresAt: string; attempt: number } | null;

  // Aliases & convenience fields
  feeBreakdown?: any;
  distanceKm?: number;
  packageDescription?: string;
  recipientName?: string;
  timeline?: DeliveryMilestoneItem[];
}

export interface RiderProfileItem {
  id: string;
  name: string;
  phone: string;
  plateNumber: string;
  vehicleType: string;
  status: RiderStatus;
  rating: number;
  totalTrips: number;
  acceptanceRate: number;
  isVerified: boolean;
  currentZone: string;
  lat: number;
  lng: number;
  speedKmh: number;
  batteryLevel: number;
  avatarUrl: string;
  walletBalanceNgn: number;
  activeDeliveryId?: string;
}

export interface WalletState {
  balanceNgn: number;
  escrowLockedNgn: number;
  currency: 'NGN';
  transactions: WalletTransaction[];
}

export interface WalletTransaction {
  id: string;
  amountNgn: number;
  type: 'TOPUP' | 'DELIVERY_HOLD' | 'ESCROW_RELEASE' | 'COMMISSION_DEDUCTION' | 'PAYOUT';
  gateway: PaymentGateway;
  reference: string;
  status: 'SUCCESS' | 'PENDING' | 'FAILED';
  narration: string;
  createdAt: string;
}

export interface FleetStats {
  activeRidersCount: number;
  deliveriesToday: number;
  grossMerchandiseValueNgn: number;
  averageDeliveryMinutes: number;
  onTimeSlaRate: number; // percentage e.g. 98.2%
}
