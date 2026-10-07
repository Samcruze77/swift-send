// React Hook for Real-Time Delivery Tracking via Socket.io, Redis & PostgreSQL
import { useState, useEffect, useRef, useCallback } from 'react';
import { io, Socket } from 'socket.io-client';
import { getTokens } from '../services/session';
import {
  TRACKING_EVENTS,
  TelemetryLocationPayload,
  EtaUpdatePayload,
  DeliveryStatusUpdatePayload,
  RiderOfflineAlertPayload,
} from '../server/realtime/tracking.events';

export type SocketConnectionState =
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'DISCONNECTED'
  | 'ERROR';

interface UseDeliveryTrackingOptions {
  deliveryId: string;
  initialLat?: number;
  initialLng?: number;
  initialStatus?: string;
  initialEtaMinutes?: number;
  autoConnect?: boolean;
}

export function useDeliveryTracking({
  deliveryId,
  initialLat = 6.4531,
  initialLng = 3.4244,
  initialStatus = 'IN_TRANSIT',
  initialEtaMinutes = 24,
  autoConnect = true,
}: UseDeliveryTrackingOptions) {
  const socketRef = useRef<Socket | null>(null);

  // States
  const [connectionState, setConnectionState] = useState<SocketConnectionState>('CONNECTING');
  const [currentLocation, setCurrentLocation] = useState<TelemetryLocationPayload>({
    deliveryId,
    riderId: 'rdr_01',
    lat: initialLat,
    lng: initialLng,
    speedKmh: 28,
    heading: 45,
    accuracyMeters: 4,
    batteryLevel: 92,
    timestamp: new Date().toISOString(),
    seq: 0,
  });
  const [etaMinutes, setEtaMinutes] = useState<number>(initialEtaMinutes);
  const [deliveryStatus, setDeliveryStatus] = useState<string>(initialStatus);
  const [isRiderOnline, setIsRiderOnline] = useState<boolean>(true);
  const [offlineAlert, setOfflineAlert] = useState<RiderOfflineAlertPayload | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<Array<{ lat: number; lng: number; timestamp: string }>>([
    { lat: initialLat, lng: initialLng, timestamp: new Date().toISOString() },
  ]);
  const [lastReceivedSeq, setLastReceivedSeq] = useState<number>(0);
  const [reconnectAttempts, setReconnectAttempts] = useState<number>(0);

  // Initialize Socket.io Connection
  useEffect(() => {
    if (!deliveryId || !autoConnect) return;

    // Connect to same origin or port 3000
    const socket = io(window.location.origin, {
      // The server rejects unauthenticated sockets and only admits deliveries this user may read.
      auth: (cb) => cb({ token: getTokens()?.accessToken }),
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 10000,
      transports: ['websocket', 'polling'],
    });

    socketRef.current = socket;

    socket.on('connect', () => {
      setConnectionState('CONNECTED');
      setOfflineAlert(null);

      // Subscribe to delivery room or request reconnect sync
      if (lastReceivedSeq > 0) {
        socket.emit(TRACKING_EVENTS.CLIENT.REQUEST_RECONNECT_SYNC, {
          deliveryId,
          lastReceivedSeq,
        });
      } else {
        socket.emit(TRACKING_EVENTS.CLIENT.SUBSCRIBE_DELIVERY, { deliveryId });
      }
    });

    socket.on('disconnect', (reason) => {
      setConnectionState('RECONNECTING');
      console.warn(`[Socket.io Hook] Disconnected: ${reason}`);
    });

    socket.on('connect_error', () => {
      setConnectionState('ERROR');
      setReconnectAttempts((prev) => prev + 1);
    });

    // 1. Initial Subscribe Ack
    socket.on(TRACKING_EVENTS.SERVER.SUBSCRIBE_SUCCESS, (data) => {
      if (data.latestTelemetry) {
        setCurrentLocation(data.latestTelemetry);
      }
      if (data.currentEtaMinutes) {
        setEtaMinutes(data.currentEtaMinutes);
      }
      if (data.isRiderOnline !== undefined) {
        setIsRiderOnline(data.isRiderOnline);
      }
      if (data.breadcrumbs && data.breadcrumbs.length > 0) {
        setBreadcrumbs(data.breadcrumbs.map((b: any) => ({
          lat: b.lat,
          lng: b.lng,
          timestamp: b.timestamp,
        })));
      }
    });

    // 2. Telemetry Updates
    socket.on(TRACKING_EVENTS.SERVER.LOCATION_BROADCAST, (payload: TelemetryLocationPayload) => {
      setCurrentLocation(payload);
      setIsRiderOnline(true);
      setOfflineAlert(null);
      if (payload.seq) setLastReceivedSeq(payload.seq);

      // Append to breadcrumbs
      setBreadcrumbs((prev) => [
        { lat: payload.lat, lng: payload.lng, timestamp: payload.timestamp },
        ...prev.slice(0, 49),
      ]);
    });

    // 3. ETA Updates
    socket.on(TRACKING_EVENTS.SERVER.ETA_UPDATED, (payload: EtaUpdatePayload) => {
      setEtaMinutes(payload.etaMinutes);
      if (payload.seq) setLastReceivedSeq(payload.seq);
    });

    // 4. Status Updates
    socket.on(TRACKING_EVENTS.SERVER.STATUS_UPDATED, (payload: DeliveryStatusUpdatePayload) => {
      setDeliveryStatus(payload.status);
      if (payload.seq) setLastReceivedSeq(payload.seq);
    });

    // 5. Offline Rider Alert
    socket.on(TRACKING_EVENTS.SERVER.RIDER_OFFLINE_ALERT, (payload: RiderOfflineAlertPayload) => {
      setIsRiderOnline(false);
      setOfflineAlert(payload);
    });

    // 6. Rider Online Restoration
    socket.on(TRACKING_EVENTS.SERVER.RIDER_STATUS_CHANGED, (data) => {
      if (data.status === 'ONLINE') {
        setIsRiderOnline(true);
        setOfflineAlert(null);
      }
    });

    // 7. Reconnection Sync Response
    socket.on(TRACKING_EVENTS.SERVER.RECONNECT_SYNC_RESPONSE, (data) => {
      if (data.currentLocation) {
        setCurrentLocation(data.currentLocation);
      }
      if (data.currentEtaMinutes) {
        setEtaMinutes(data.currentEtaMinutes);
      }
      if (data.currentStatus) {
        setDeliveryStatus(data.currentStatus);
      }
      if (data.missedBreadcrumbs && data.missedBreadcrumbs.length > 0) {
        const mapped = data.missedBreadcrumbs.map((b: any) => ({
          lat: b.lat,
          lng: b.lng,
          timestamp: b.timestamp,
        }));
        setBreadcrumbs((prev) => [...mapped, ...prev]);
      }
      setIsRiderOnline(data.isRiderOnline);
    });

    return () => {
      socket.emit(TRACKING_EVENTS.CLIENT.UNSUBSCRIBE_DELIVERY, { deliveryId });
      socket.disconnect();
    };
  }, [deliveryId, autoConnect]);

  // Methods for simulation & testing
  const sendLocationPing = useCallback((lat: number, lng: number, speedKmh: number = 30) => {
    if (socketRef.current?.connected) {
      socketRef.current.emit(TRACKING_EVENTS.CLIENT.RIDER_LOCATION_UPDATE, {
        deliveryId,
        riderId: currentLocation.riderId,
        lat,
        lng,
        speedKmh,
        heading: Math.floor(Math.random() * 360),
        accuracyMeters: 3,
        batteryLevel: Math.max(10, (currentLocation.batteryLevel || 90) - 1),
        timestamp: new Date().toISOString(),
      });
    }
  }, [deliveryId, currentLocation]);

  const sendHeartbeat = useCallback(() => {
    if (socketRef.current?.connected) {
      socketRef.current.emit(TRACKING_EVENTS.CLIENT.RIDER_HEARTBEAT, {
        riderId: currentLocation.riderId,
        batteryLevel: currentLocation.batteryLevel || 95,
      });
    }
  }, [currentLocation]);

  return {
    connectionState,
    currentLocation,
    etaMinutes,
    deliveryStatus,
    isRiderOnline,
    offlineAlert,
    breadcrumbs,
    reconnectAttempts,
    sendLocationPing,
    sendHeartbeat,
    reconnect: () => socketRef.current?.connect(),
  };
}
