// SwiftSend Structured JSON Production Logger with Correlation ID Tracking
import { Request, Response, NextFunction } from 'express';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface LogPayload {
  level: LogLevel;
  message: string;
  timestamp: string;
  requestId?: string;
  service: string;
  context?: Record<string, any>;
  error?: {
    name: string;
    message: string;
    stack?: string;
  };
}

class ProductionLogger {
  private serviceName = 'swiftsend-api';
  private minLevel: LogLevel = (process.env.LOG_LEVEL as LogLevel) || 'info';

  private levelValues: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
  };

  private shouldLog(level: LogLevel): boolean {
    return this.levelValues[level] >= this.levelValues[this.minLevel];
  }

  private redactSensitive(data: any): any {
    if (!data || typeof data !== 'object') return data;
    const sensitiveKeys = ['password', 'token', 'authorization', 'secret', 'deliveryOtp', 'apiKey'];
    const sanitized: Record<string, any> = Array.isArray(data) ? [] : {};

    for (const key of Object.keys(data)) {
      if (sensitiveKeys.some((k) => key.toLowerCase().includes(k.toLowerCase()))) {
        sanitized[key] = '[REDACTED]';
      } else if (typeof data[key] === 'object') {
        sanitized[key] = this.redactSensitive(data[key]);
      } else {
        sanitized[key] = data[key];
      }
    }
    return sanitized;
  }

  private output(payload: LogPayload) {
    const jsonString = JSON.stringify(payload);
    if (payload.level === 'error') {
      console.error(jsonString);
    } else if (payload.level === 'warn') {
      console.warn(jsonString);
    } else {
      console.log(jsonString);
    }
  }

  public info(message: string, context?: Record<string, any>, requestId?: string) {
    if (!this.shouldLog('info')) return;
    this.output({
      level: 'info',
      message,
      timestamp: new Date().toISOString(),
      requestId,
      service: this.serviceName,
      context: this.redactSensitive(context),
    });
  }

  public warn(message: string, context?: Record<string, any>, requestId?: string) {
    if (!this.shouldLog('warn')) return;
    this.output({
      level: 'warn',
      message,
      timestamp: new Date().toISOString(),
      requestId,
      service: this.serviceName,
      context: this.redactSensitive(context),
    });
  }

  public error(message: string, err?: Error | any, context?: Record<string, any>, requestId?: string) {
    if (!this.shouldLog('error')) return;
    this.output({
      level: 'error',
      message,
      timestamp: new Date().toISOString(),
      requestId,
      service: this.serviceName,
      context: this.redactSensitive(context),
      error: err
        ? {
            name: err.name || 'Error',
            message: err.message || String(err),
            stack: process.env.NODE_ENV === 'production' ? undefined : err.stack,
          }
        : undefined,
    });
  }
}

export const logger = new ProductionLogger();

/**
 * Express Middleware attaching x-request-id and timing log
 */
export function requestCorrelationMiddleware(req: Request, res: Response, next: NextFunction) {
  const requestId = (req.headers['x-request-id'] as string) || `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  (req as any).requestId = requestId;
  res.setHeader('x-request-id', requestId);

  const startHr = process.hrtime();

  res.on('finish', () => {
    const diff = process.hrtime(startHr);
    const durationMs = Math.round((diff[0] * 1e3 + diff[1] * 1e-6) * 100) / 100;

    // Skip noisy health probes from root logging
    if (req.path === '/health' || req.path === '/metrics') return;

    logger.info(`HTTP ${req.method} ${req.path} ${res.statusCode} (${durationMs}ms)`, {
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs,
      ip: req.ip || req.socket.remoteAddress,
      userAgent: req.headers['user-agent'],
    }, requestId);
  });

  next();
}
