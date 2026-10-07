// Socket.io real-time layer for SwiftSend.
//
// Security model
//   * the handshake must carry a valid access token (auth: { token }); the principal is loaded from the DB
//   * rooms are joined only after an authorisation check against the same ownership scope the REST API uses:
//       delivery:<id>    explicit subscribe; allowed iff the user can read that delivery (customer/business/rider/admin)
//       rider:<riderId>  automatic for the rider themself; receives job offers + status of their jobs
//       business:<id>    automatic for business members; receives status events for the business's deliveries
//       user:<id>        automatic; receives status events for the user's own deliveries
//       ops              automatic for admins with delivery:read:any; receives status events platform-wide
//   * rider GPS: only the rider holding the delivery can publish, only while the job is live (accepted .. arrived),
//     riderId comes from the session, and it is fanned out ONLY to delivery:<id> subscribers
//   * a rider's latest position is returned to a subscriber only while the delivery is live
//   * delivery status is NOT writable over sockets: REST changes it and the server broadcasts it
//   * CORS is an explicit allow-list (CORS_ORIGINS), never '*'
// Fan-out goes through the in-process domain event bus (domain/events.ts); Redis can replace it (plus
// socket.io-redis-adapter) later without touching the delivery domain.
import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import { TRACKING_EVENTS, TelemetryLocationPayload, EtaUpdatePayload } from './tracking.events';
import { redisStrategy } from './redisClient';
import { LIVE_STATUSES, submitRiderLocation } from './locationService';
import { nextSeq } from './seq';
import { HttpError } from '../http/errors';
import { calculateHaversineDistanceKm } from '../../services/pricingEngine';
import { securityService } from '../auth/security.service';
import { loadAuthUser } from '../auth/authContext';
import type { AuthenticatedUser } from '../auth/auth.types';
import { prisma } from '../db/prisma';
import { deliveryScope } from '../modules/deliveries/access';
import { domainEvents } from '../domain/events';
import { corsOrigins } from '../config/env';
import { hasPermission } from '../rbac/permissions';

export { LIVE_STATUSES };

interface SocketData { user: AuthenticatedUser; lastSeenWrite?: number }

export class TrackingSocketServer {
  private io: Server;

  constructor(httpServer: HttpServer) {
    const origins = corsOrigins();
    this.io = new Server(httpServer, {
      cors: origins ? { origin: origins, methods: ['GET', 'POST'], credentials: true } : undefined, // same-origin only when unset
      pingInterval: 10000,
      pingTimeout: 5000,
    });
    this.io.use(async (socket, next) => {
      try {
        const token = socket.handshake.auth?.token;
        const r = typeof token === 'string' ? securityService.verifyAccessToken(token) : null;
        const user = r?.valid && r.payload ? await loadAuthUser(r.payload.sub) : null;
        if (!user) return next(new Error('UNAUTHORIZED'));
        (socket.data as SocketData).user = user;
        next();
      } catch {
        next(new Error('UNAUTHORIZED'));
      }
    });
    this.registerSocketHandlers();

    // Status changes made through the REST API fan out to everyone entitled to hear about that delivery.
    domainEvents.subscribe('delivery.status_changed', (e) => {
      const rooms = [`delivery:${e.deliveryId}`, 'ops'];
      if (e.businessId) rooms.push(`business:${e.businessId}`);
      if (e.customerId) rooms.push(`user:${e.customerId}`);
      if (e.riderId) rooms.push(`rider:${e.riderId}`);
      this.io.to(rooms).emit(TRACKING_EVENTS.SERVER.STATUS_UPDATED, {
        deliveryId: e.deliveryId, trackingNumber: e.trackingNumber, riderId: e.riderId, from: e.from, status: e.to,
        milestoneLabel: e.to, updatedAt: e.at, seq: this.nextSeq(e.deliveryId),
      });
    });

    // Location pings accepted by the shared service (from the socket OR the REST endpoint) fan out to delivery subscribers.
    domainEvents.subscribe('rider.location', ({ payload, eta }) => {
      this.io.to(`delivery:${payload.deliveryId}`).emit(TRACKING_EVENTS.SERVER.ETA_UPDATED, eta);
      this.io.to(`delivery:${payload.deliveryId}`).emit(TRACKING_EVENTS.SERVER.LOCATION_BROADCAST, payload);
    });

    // Job offers are pushed to the offered rider only.
    domainEvents.subscribe('assignment.offered', (o) => {
      this.io.to(`rider:${o.riderId}`).emit('job:offer', { deliveryId: o.deliveryId, trackingNumber: o.trackingNumber, assignmentId: o.assignmentId, expiresAt: o.expiresAt });
    });
  }

  private nextSeq(deliveryId: string) { return nextSeq(deliveryId); }

  private async readable(user: AuthenticatedUser, deliveryId: string) {
    if (typeof deliveryId !== 'string') return null;
    return prisma.delivery.findFirst({
      where: { AND: [{ id: deliveryId }, deliveryScope(user)] },
      select: { id: true, riderId: true, status: true, dropoffLatitude: true, dropoffLongitude: true },
    });
  }

  private deny(socket: Socket, message = 'Not allowed.') {
    socket.emit(TRACKING_EVENTS.SERVER.ERROR, { message });
  }

  private autoJoin(socket: Socket, u: AuthenticatedUser) {
    socket.join(`user:${u.id}`);
    if (u.role === 'RIDER' && u.riderId) socket.join(`rider:${u.riderId}`);
    if (u.businessId) socket.join(`business:${u.businessId}`);
    if (hasPermission([u.role], 'delivery:read:any')) socket.join('ops');
  }

  /** Latest rider position + presence, only while the delivery is live. */
  private async liveSnapshot(d: { id: string; riderId: string | null; status: string }) {
    const live = !!d.riderId && LIVE_STATUSES.includes(d.status);
    if (!live) return { latestTelemetry: null, breadcrumbs: [], isOnline: false };
    const [latestTelemetry, breadcrumbs, isOnline] = await Promise.all([
      redisStrategy.getLatestTelemetry(d.riderId!),
      redisStrategy.getBreadcrumbs(d.id, 25),
      redisStrategy.isRiderOnline(d.riderId!),
    ]);
    return { latestTelemetry, breadcrumbs, isOnline };
  }

  private registerSocketHandlers() {
    this.io.on('connection', (socket: Socket) => {
      const data = socket.data as SocketData;
      this.autoJoin(socket, data.user);

      socket.on(TRACKING_EVENTS.CLIENT.SUBSCRIBE_DELIVERY, async (msg: { deliveryId: string }) => {
        const d = await this.readable(data.user, msg?.deliveryId);
        if (!d) return this.deny(socket, 'Delivery not found.');
        await socket.join(`delivery:${d.id}`);
        const snap = await this.liveSnapshot(d);
        socket.emit(TRACKING_EVENTS.SERVER.SUBSCRIBE_SUCCESS, {
          deliveryId: d.id, room: `delivery:${d.id}`, status: d.status, isRiderOnline: snap.isOnline,
          latestTelemetry: snap.latestTelemetry, breadcrumbs: snap.breadcrumbs, serverTimestamp: new Date().toISOString(),
        });
      });

      socket.on(TRACKING_EVENTS.CLIENT.UNSUBSCRIBE_DELIVERY, async (msg: { deliveryId: string }) => {
        if (typeof msg?.deliveryId === 'string') await socket.leave(`delivery:${msg.deliveryId}`);
      });

      socket.on(TRACKING_EVENTS.CLIENT.RIDER_HEARTBEAT, async (msg: { batteryLevel?: number }) => {
        const riderId = data.user.riderId;
        if (data.user.role !== 'RIDER' || !riderId) return this.deny(socket);
        await redisStrategy.recordHeartbeat(riderId, Number(msg?.batteryLevel ?? 100));
        const now = Date.now();
        if (!data.lastSeenWrite || now - data.lastSeenWrite > 10_000) { // presence in the DB drives unreachable-rider detection
          data.lastSeenWrite = now;
          prisma.rider.update({ where: { id: riderId }, data: { lastSeenAt: new Date() } }).catch(() => {});
        }
      });

      socket.on(TRACKING_EVENTS.CLIENT.RIDER_LOCATION_UPDATE, async (p: TelemetryLocationPayload) => {
        // All rules live in the shared location service (also used by POST /api/rider/location).
        try { await submitRiderLocation(data.user, p); }
        catch (err) {
          if (err instanceof HttpError) return this.deny(socket, err.message);
          console.error('[Socket.io] location update failed', err);
          this.deny(socket, 'Could not process location update.');
        }
      });

      socket.on(TRACKING_EVENTS.CLIENT.REQUEST_RECONNECT_SYNC, async (msg: { deliveryId: string; lastReceivedSeq?: number }) => {
        const d = await this.readable(data.user, msg?.deliveryId);
        if (!d) return this.deny(socket, 'Delivery not found.');
        const snap = await this.liveSnapshot(d);
        socket.emit(TRACKING_EVENTS.SERVER.RECONNECT_SYNC_RESPONSE, {
          deliveryId: d.id, currentStatus: d.status, currentLocation: snap.latestTelemetry,
          missedBreadcrumbs: snap.breadcrumbs.filter((b) => (b.seq || 0) > (msg.lastReceivedSeq ?? 0)), isRiderOnline: snap.isOnline, serverTime: new Date().toISOString(),
        });
      });
    });
  }

  public getIoInstance(): Server {
    return this.io;
  }

  public close(): Promise<void> {
    return new Promise((resolve) => this.io.close(() => resolve()));
  }
}
