// SwiftSend Authentication & RBAC Middleware Layer
import { Response, NextFunction } from 'express';
import { AuthenticatedRequest, UserRole } from './auth.types';
import { securityService } from './security.service';
import { loadAuthUser } from './authContext';
import { normalizeRole } from '../rbac/permissions';

// In-memory sliding window limiter for authentication endpoints (per process).
// Phase 2+: move to Redis/DB when running more than one instance.
interface RateLimitRecord {
  attempts: number;
  firstAttemptAt: number;
  lockedUntil?: number;
}

const rateLimitStore = new Map<string, RateLimitRecord>();

/** Test hook: clears limiter state. */
export function resetRateLimits(): void {
  rateLimitStore.clear();
}

/**
 * Authentication middleware: verifies the Bearer token signature/expiry, then loads the
 * principal (role, business, rider linkage) from the database and sets req.user.
 */
export async function authenticateToken(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    res.status(401).json({
      success: false,
      error: 'UNAUTHORIZED',
      message: 'Access denied. Missing Authorization header.',
    });
    return;
  }

  const parts = authHeader.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    res.status(401).json({
      success: false,
      error: 'INVALID_TOKEN_FORMAT',
      message: 'Authorization header must follow "Bearer <token>" format.',
    });
    return;
  }

  const token = parts[1];
  const result = securityService.verifyAccessToken(token);

  if (!result.valid || !result.payload) {
    const isExpired = result.error === 'Token has expired';
    res.status(401).json({
      success: false,
      error: isExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
      message: result.error || 'Authentication token is invalid.',
      requiresRefresh: isExpired,
    });
    return;
  }

  try {
    const user = await loadAuthUser(result.payload.sub);
    if (!user) {
      res.status(401).json({ success: false, error: 'INVALID_TOKEN', message: 'Account is inactive or no longer exists.' });
      return;
    }
    req.user = user;
    req.token = token;
    next();
  } catch (err) {
    next(err);
  }
}

/** Resolves the principal when a valid token is present but never rejects (for mixed-visibility routes). */
export async function optionalAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers['authorization'];
  const [scheme, token] = header ? header.split(' ') : [];
  if (scheme === 'Bearer' && token) {
    const r = securityService.verifyAccessToken(token);
    if (r.valid && r.payload) req.user = (await loadAuthUser(r.payload.sub)) ?? undefined;
  }
  next();
}

/**
 * Coarse role guard (kept for compatibility). Prefer requirePermission/requireAnyPermission
 * from rbac/permissions for new routes.
 */
export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'UNAUTHORIZED',
        message: 'Authentication required prior to permission verification.',
      });
      return;
    }

    const role = normalizeRole(req.user.role);
    if (!role || !allowedRoles.includes(role)) {
      res.status(403).json({
        success: false,
        error: 'FORBIDDEN',
        message: `Access denied. Role "${req.user.role}" does not have required permissions for this action.`,
        requiredRoles: allowedRoles,
      });
      return;
    }

    next();
  };
}

/** Enforces email verification on sensitive operational routes. */
export function requireVerifiedEmail(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'UNAUTHORIZED' });
    return;
  }

  if (!req.user.isEmailVerified) {
    res.status(403).json({
      success: false,
      error: 'EMAIL_VERIFICATION_REQUIRED',
      message: 'Please verify your email address to perform this action.',
    });
    return;
  }

  next();
}

export interface AuthRateLimiterOptions {
  /**
   * true: only failed requests count (credential / code checks such as login, verify).
   * Each request is counted on arrival, so concurrent guesses are still limited, and the
   * attempt is given back once the response turns out to be a success (status < 400).
   * false (default): every request counts (send-code, signup, public lookups).
   */
  failuresOnly?: boolean;
}

/**
 * Brute-force protection: max `maxAttempts` counted requests per route and client IP within the window.
 * Uses req.ip, so set TRUST_PROXY correctly behind a load balancer.
 */
export function authRateLimiter(windowMinutes = 15, maxAttempts = 5, options: AuthRateLimiterOptions = {}) {
  const windowMs = windowMinutes * 60 * 1000;
  const failuresOnly = options.failuresOnly === true;
  const what = failuresOnly ? 'failed attempts' : 'requests';

  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const clientIp = `${req.path}|${req.ip || req.socket.remoteAddress || 'unknown-ip'}`;
    const now = Date.now();
    let record = rateLimitStore.get(clientIp);

    if (record) {
      if (record.lockedUntil && record.lockedUntil > now) {
        const remainingMinutes = Math.ceil((record.lockedUntil - now) / 60000);
        res.status(429).json({
          success: false,
          error: 'TOO_MANY_REQUESTS',
          message: `Too many ${what}. Temporary security lockout active for ${remainingMinutes} more minute(s).`,
        });
        return;
      }

      if (now - record.firstAttemptAt > windowMs) {
        record = { attempts: 1, firstAttemptAt: now };
        rateLimitStore.set(clientIp, record);
      } else {
        record.attempts += 1;
        if (record.attempts > maxAttempts) {
          record.lockedUntil = now + windowMs;
          res.status(429).json({
            success: false,
            error: 'TOO_MANY_REQUESTS',
            message: `Too many ${what}. You have been locked out for ${windowMinutes} minutes.`,
          });
          return;
        }
      }
    } else {
      record = { attempts: 1, firstAttemptAt: now };
      rateLimitStore.set(clientIp, record);
    }

    if (failuresOnly) {
      const counted = record;
      res.once('finish', () => {
        // Refund only into the same window this request was counted in.
        if (res.statusCode < 400 && rateLimitStore.get(clientIp) === counted && counted.attempts > 0) {
          counted.attempts -= 1;
        }
      });
    }

    next();
  };
}

/** Audit client metadata (IP, user agent). Uses Express's proxy-aware req.ip, not raw X-Forwarded-For. */
export function extractClientMetadata(req: AuthenticatedRequest): {
  ipAddress: string;
  userAgent: string;
} {
  return {
    ipAddress: req.ip || req.socket.remoteAddress || '127.0.0.1',
    userAgent: (req.headers['user-agent'] as string) || 'Unknown Browser',
  };
}
