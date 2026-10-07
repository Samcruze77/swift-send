// SwiftSend Observability & Prometheus Metrics Engine
import { Request, Response } from 'express';
import { redisCommand } from '../realtime/redisClient';
import { prisma } from '../db/prisma';

interface MetricStore {
  httpRequestsTotal: { [route: string]: number };
  httpErrorsTotal: { [route: string]: number };
  activeWebSocketConnections: number;
  riderLocationUpdatesTotal: number;
  deliveryStateTransitionsTotal: number;
  reconnectAttemptsTotal: number;
  offlineDetectionsTotal: number;
  uptimeSeconds: () => number;
}

const startTime = Date.now();

export const metricsStore: MetricStore = {
  httpRequestsTotal: {},
  httpErrorsTotal: {},
  activeWebSocketConnections: 0,
  riderLocationUpdatesTotal: 0,
  deliveryStateTransitionsTotal: 0,
  reconnectAttemptsTotal: 0,
  offlineDetectionsTotal: 0,
  uptimeSeconds: () => Math.floor((Date.now() - startTime) / 1000),
};

export function recordHttpRequest(path: string, statusCode: number) {
  const key = `${statusCode}_${path}`;
  metricsStore.httpRequestsTotal[key] = (metricsStore.httpRequestsTotal[key] || 0) + 1;
  if (statusCode >= 400) {
    metricsStore.httpErrorsTotal[key] = (metricsStore.httpErrorsTotal[key] || 0) + 1;
  }
}

/**
 * Public liveness/readiness: database reachability only. Redis is optional and never affects readiness.
 */
export async function getPublicHealth() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: 'UP' as const, timestamp: new Date().toISOString() };
  } catch {
    return { status: 'DOWN' as const, timestamp: new Date().toISOString() };
  }
}

/**
 * Detailed health (admin only): Postgres plus Redis when configured.
 */
export async function getDetailedHealthStatus() {
  const checks: {
    postgres: { status: 'healthy' | 'unhealthy'; latencyMs?: number; error?: string };
    redis: { status: 'healthy' | 'unhealthy' | 'not_configured'; latencyMs?: number; error?: string };
  } = { postgres: { status: 'unhealthy' }, redis: { status: 'not_configured' } };

  const pgStart = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.postgres = { status: 'healthy', latencyMs: Date.now() - pgStart };
  } catch (err: any) {
    checks.postgres = { status: 'unhealthy', error: err.message || 'Postgres ping failed' };
  }

  if (redisCommand) {
    const redisStart = Date.now();
    try {
      const pong = await redisCommand.ping();
      checks.redis = { status: pong === 'PONG' ? 'healthy' : 'unhealthy', latencyMs: Date.now() - redisStart };
    } catch (err: any) {
      checks.redis = { status: 'unhealthy', error: err.message || 'Redis ping failed' };
    }
  }

  const isHealthy = checks.postgres.status === 'healthy' && checks.redis.status !== 'unhealthy';

  return {
    status: isHealthy ? 'UP' : 'DOWN',
    timestamp: new Date().toISOString(),
    uptime: metricsStore.uptimeSeconds(),
    environment: process.env.NODE_ENV || 'development',
    service: 'swiftsend-api',
    memory: {
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
    },
    checks,
  };
}

/**
 * Exposes metrics in standard Prometheus text format
 */
export function renderPrometheusMetrics(): string {
  const lines: string[] = [];

  lines.push('# HELP swiftsend_uptime_seconds Total server uptime in seconds');
  lines.push('# TYPE swiftsend_uptime_seconds counter');
  lines.push(`swiftsend_uptime_seconds ${metricsStore.uptimeSeconds()}`);

  lines.push('# HELP swiftsend_active_websocket_connections Current active Socket.io connected clients');
  lines.push('# TYPE swiftsend_active_websocket_connections gauge');
  lines.push(`swiftsend_active_websocket_connections ${metricsStore.activeWebSocketConnections}`);

  lines.push('# HELP swiftsend_rider_location_updates_total Total rider GPS location telemetry broadcasts');
  lines.push('# TYPE swiftsend_rider_location_updates_total counter');
  lines.push(`swiftsend_rider_location_updates_total ${metricsStore.riderLocationUpdatesTotal}`);

  lines.push('# HELP swiftsend_delivery_state_transitions_total Total delivery status transitions (accepted, pickup, delivered)');
  lines.push('# TYPE swiftsend_delivery_state_transitions_total counter');
  lines.push(`swiftsend_delivery_state_transitions_total ${metricsStore.deliveryStateTransitionsTotal}`);

  lines.push('# HELP swiftsend_reconnect_attempts_total Total socket reconnection attempts handled');
  lines.push('# TYPE swiftsend_reconnect_attempts_total counter');
  lines.push(`swiftsend_reconnect_attempts_total ${metricsStore.reconnectAttemptsTotal}`);

  lines.push('# HELP swiftsend_offline_detections_total Total riders detected offline via Redis heartbeat expiry');
  lines.push('# TYPE swiftsend_offline_detections_total counter');
  lines.push(`swiftsend_offline_detections_total ${metricsStore.offlineDetectionsTotal}`);

  lines.push('# HELP swiftsend_nodejs_heap_used_bytes Node.js memory heap used');
  lines.push('# TYPE swiftsend_nodejs_heap_used_bytes gauge');
  lines.push(`swiftsend_nodejs_heap_used_bytes ${process.memoryUsage().heapUsed}`);

  return lines.join('\n') + '\n';
}
