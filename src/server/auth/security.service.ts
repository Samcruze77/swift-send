// SwiftSend Security Service - Cryptographic Password Hashing & RFC 7519 JWT Engine
import crypto from 'crypto';
import { JwtPayload, AuthTokens } from './auth.types';

export class SecurityService {
  // Resolved lazily: dotenv runs after ES-module imports are evaluated, so reading env in the
  // constructor would miss values from .env. No secrets are hard-coded; in production they are
  // mandatory, in development an ephemeral per-process secret is generated (sessions reset on restart).
  private devSecrets = new Map<string, string>();
  private secretFor(name: 'JWT_SECRET' | 'JWT_REFRESH_SECRET'): string {
    const fromEnv = process.env[name];
    if (fromEnv) return fromEnv;
    if (process.env.NODE_ENV === 'production') {
      throw new Error(`${name} must be set in production`);
    }
    if (!this.devSecrets.has(name)) this.devSecrets.set(name, crypto.randomBytes(48).toString('hex'));
    return this.devSecrets.get(name)!;
  }
  private get jwtSecret(): string { return this.secretFor('JWT_SECRET'); }
  private get jwtRefreshSecret(): string { return this.secretFor('JWT_REFRESH_SECRET'); }
  private readonly accessTokenTtlSeconds: number;
  private readonly refreshTokenTtlSeconds: number;

  constructor() {
    this.accessTokenTtlSeconds = 15 * 60; // 15 minutes
    this.refreshTokenTtlSeconds = 7 * 24 * 60 * 60; // 7 days
  }

  // =========================================================================
  // PASSWORD HASHING (OWASP Scrypt with Cryptographic Salt)
  // =========================================================================

  /**
   * Hashes a plaintext password using Scrypt with a random 16-byte salt.
   * Format returned: "<salt_hex>:<hash_hex>"
   */
  hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const derivedKey = crypto.scryptSync(password, salt, 64, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 32 * 1024 * 1024,
    });
    return `${salt}:${derivedKey.toString('hex')}`;
  }

  /**
   * Compares a candidate plaintext password with the stored salt:hash string
   * Uses timingSafeEqual to defeat side-channel timing attacks.
   */
  verifyPassword(candidatePassword: string, storedHash: string): boolean {
    try {
      const [salt, key] = storedHash.split(':');
      if (!salt || !key) return false;

      const keyBuffer = Buffer.from(key, 'hex');
      const derivedKey = crypto.scryptSync(candidatePassword, salt, 64, {
        N: 16384,
        r: 8,
        p: 1,
        maxmem: 32 * 1024 * 1024,
      });

      if (keyBuffer.length !== derivedKey.length) return false;
      return crypto.timingSafeEqual(keyBuffer, derivedKey);
    } catch {
      return false;
    }
  }

  // =========================================================================
  // SECURE RANDOM TOKEN GENERATION & HASHING
  // =========================================================================

  /**
   * Generates a cryptographically strong 64-character hex random token
   * for Email Verification or Password Reset.
   */
  generateRandomToken(byteLength: number = 32): string {
    return crypto.randomBytes(byteLength).toString('hex');
  }

  /**
   * Hashes a raw token using SHA-256 before database storage.
   * Prevents database leak from compromising unexpired active reset links.
   */
  hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  // =========================================================================
  // JSON WEB TOKEN (JWT) RFC 7519 COMPLIANT ENGINE
  // =========================================================================

  private base64UrlEncode(str: string): string {
    return Buffer.from(str)
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  }

  private base64UrlDecode(str: string): string {
    str = str.replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) {
      str += '=';
    }
    return Buffer.from(str, 'base64').toString('utf8');
  }

  /**
   * Signs a JWT using HMAC-SHA256
   */
  signJwt(payload: Record<string, any>, secret: string, ttlSeconds: number): string {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: 'HS256', typ: 'JWT' };
    const fullPayload = {
      ...payload,
      iat: now,
      exp: now + ttlSeconds,
    };

    const encodedHeader = this.base64UrlEncode(JSON.stringify(header));
    const encodedPayload = this.base64UrlEncode(JSON.stringify(fullPayload));
    const dataToSign = `${encodedHeader}.${encodedPayload}`;

    const signature = crypto
      .createHmac('sha256', secret)
      .update(dataToSign)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');

    return `${dataToSign}.${signature}`;
  }

  /**
   * Verifies and decodes a JWT token. Checks signature and expiration.
   */
  verifyJwt<T = any>(token: string, secret: string): { valid: boolean; payload?: T; error?: string } {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) {
        return { valid: false, error: 'Malformed token structure' };
      }

      const [encodedHeader, encodedPayload, signature] = parts;
      const dataToSign = `${encodedHeader}.${encodedPayload}`;

      // Recreate signature
      const expectedSignature = crypto
        .createHmac('sha256', secret)
        .update(dataToSign)
        .digest('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');

      const sigBuffer = Buffer.from(signature);
      const expectedBuffer = Buffer.from(expectedSignature);

      if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
        return { valid: false, error: 'Invalid token signature' };
      }

      // Parse payload
      const payload: T & { exp?: number; iat?: number } = JSON.parse(this.base64UrlDecode(encodedPayload));
      const now = Math.floor(Date.now() / 1000);

      if (payload.exp && payload.exp < now) {
        return { valid: false, error: 'Token has expired' };
      }

      return { valid: true, payload };
    } catch {
      return { valid: false, error: 'Failed to verify token' };
    }
  }

  /**
   * Generates both Access Token and Refresh Token for an authenticated user
   */
  generateAuthTokens(userPayload: Omit<JwtPayload, 'iat' | 'exp'>, tokenFamily?: string): AuthTokens & { tokenFamily: string } {
    const family = tokenFamily || crypto.randomUUID();
    
    // Access Token (15 minutes)
    const accessToken = this.signJwt(userPayload, this.jwtSecret, this.accessTokenTtlSeconds);

    // Refresh Token (7 days)
    const refreshToken = this.signJwt(
      { sub: userPayload.sub, family, type: 'refresh', jti: crypto.randomUUID() },
      this.jwtRefreshSecret,
      this.refreshTokenTtlSeconds
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: this.accessTokenTtlSeconds,
      tokenType: 'Bearer',
      tokenFamily: family,
    };
  }

  verifyAccessToken(token: string): { valid: boolean; payload?: JwtPayload; error?: string } {
    return this.verifyJwt<JwtPayload>(token, this.jwtSecret);
  }

  verifyRefreshToken(token: string): { valid: boolean; payload?: { sub: string; family: string; type: string }; error?: string } {
    return this.verifyJwt<{ sub: string; family: string; type: string }>(token, this.jwtRefreshSecret);
  }
}

export const securityService = new SecurityService();
