// In-process domain event bus. The delivery engine publishes AFTER its database transaction commits; realtime
// sockets subscribe today, and notification / adapter consumers can subscribe later. Durable consumers (merchant
// webhooks) do NOT rely on this bus: they read the transactional outbox table, which survives crashes.
// Replacing this emitter with Redis pub/sub later changes only this file.
import { EventEmitter } from 'events';
import type { DeliveryStatus } from './delivery/deliveryStateMachine';

export interface DeliveryStatusChanged {
  deliveryId: string;
  trackingNumber: string;
  from: DeliveryStatus | null;
  to: DeliveryStatus;
  riderId?: string | null;
  businessId?: string | null;
  customerId?: string | null;
  at: string;
}

export interface AssignmentOffered {
  deliveryId: string;
  trackingNumber: string;
  riderId: string;
  assignmentId: string;
  expiresAt: string;
}

import type { EtaUpdatePayload, TelemetryLocationPayload } from '../realtime/tracking.events';

export interface RiderLocationUpdated { payload: TelemetryLocationPayload; eta: EtaUpdatePayload }

type Events = {
  'rider.location': [RiderLocationUpdated];
  'delivery.status_changed': [DeliveryStatusChanged];
  'assignment.offered': [AssignmentOffered];
};

class DomainEvents extends EventEmitter {
  publish<K extends keyof Events>(name: K, ...args: Events[K]) { this.emit(name, ...args); }
  subscribe<K extends keyof Events>(name: K, fn: (...args: Events[K]) => void) { this.on(name, fn as any); }
}
export const domainEvents = new DomainEvents();

/** Callbacks collected during a transaction and run only after it commits. */
export type AfterCommit = Array<() => void>;
export const runAfterCommit = (after: AfterCommit) => {
  for (const fn of after) {
    try { fn(); } catch (e) { console.error('[after-commit]', e); }
  }
};
