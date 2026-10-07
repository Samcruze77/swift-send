// SwiftSend Real-Time Delivery Tracking System - Event Dictionary & Protocol Specs

export const TRACKING_EVENTS = {
  // Client -> Server (Upstream)
  CLIENT: {
    SUBSCRIBE_DELIVERY: 'delivery:subscribe',
    UNSUBSCRIBE_DELIVERY: 'delivery:unsubscribe',
    RIDER_HEARTBEAT: 'rider:heartbeat',
    RIDER_LOCATION_UPDATE: 'rider:location:update',
    UPDATE_DELIVERY_STATUS: 'delivery:status:update',
    REQUEST_RECONNECT_SYNC: 'delivery:reconnect:sync',
  },

  // Server -> Client (Downstream Broadcasts)
  SERVER: {
    LOCATION_BROADCAST: 'delivery:location',
    ETA_UPDATED: 'delivery:eta',
    STATUS_UPDATED: 'delivery:status',
    RIDER_STATUS_CHANGED: 'rider:status',
    RIDER_OFFLINE_ALERT: 'rider:offline',
    RECONNECT_SYNC_RESPONSE: 'delivery:reconnect:ack',
    SUBSCRIBE_SUCCESS: 'delivery:subscribe:ack',
    ERROR: 'error:realtime',
  },
} as const;

export interface TelemetryLocationPayload {
  deliveryId: string;
  riderId: string;
  lat: number;
  lng: number;
  speedKmh: number;
  heading: number;
  accuracyMeters: number;
  batteryLevel?: number;
  timestamp: string;
  seq?: number;
}

export interface EtaUpdatePayload {
  deliveryId: string;
  riderId: string;
  etaMinutes: number;
  distanceRemainingKm: number;
  trafficDelayMinutes?: number;
  updatedAt: string;
  seq: number;
}

export interface DeliveryStatusUpdatePayload {
  deliveryId: string;
  riderId: string;
  status: string;
  milestoneLabel: string;
  updatedAt: string;
  note?: string;
  seq: number;
}

export interface RiderOfflineAlertPayload {
  deliveryId: string;
  riderId: string;
  riderName: string;
  lastKnownLocation: {
    lat: number;
    lng: number;
    updatedAt: string;
  };
  durationOfflineSeconds: number;
  message: string;
}

export interface ReconnectSyncRequest {
  deliveryId: string;
  lastReceivedSeq?: number;
  lastTimestamp?: string;
}

export interface ReconnectSyncResponse {
  deliveryId: string;
  currentStatus: string;
  currentEtaMinutes: number;
  currentLocation: TelemetryLocationPayload;
  missedBreadcrumbs: TelemetryLocationPayload[];
  isRiderOnline: boolean;
  serverTime: string;
}
