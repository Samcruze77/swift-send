// SwiftSend Authentication Types & Interfaces
import { Request } from 'express';

import type { Role } from '../rbac/permissions';
export type UserRole = Role;

export interface JwtPayload {
  sub: string;            // User ID
  email: string;
  role: UserRole;
  fullName: string;
  isEmailVerified: boolean;
  businessId?: string;
  riderId?: string;
  iat?: number;
  exp?: number;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;      // Seconds
  tokenType: 'Bearer';
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  role: UserRole;
  fullName: string;
  isEmailVerified: boolean;
  businessId?: string;
  riderId?: string;
  /** Set when the request was authenticated with a merchant API key (audit trail). */
  apiKeyId?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  token?: string;
}

// Request Data Transfer Objects (DTOs)
export interface SignupDto {
  email: string;
  phoneNumber: string;
  password: string;
  fullName: string;
  role?: UserRole | 'MERCHANT_USER';
  // Optional Merchant fields
  businessName?: string;
  businessAddress?: string;
  primaryZone?: string;
  rcNumber?: string;
  // Optional Rider fields
  plateNumber?: string;
  driversLicenseNo?: string;
  vehicleType?: string;
}

export interface LoginDto {
  email: string;
  password: string;
}

export interface RefreshTokenDto {
  refreshToken: string;
}

export interface ForgotPasswordDto {
  email: string;
}

export interface ResetPasswordDto {
  token: string;
  newPassword: string;
}

export interface VerifyEmailDto {
  token: string;
  email?: string; // required when verifying with the 6-digit code
}

export interface GoogleLoginDto {
  idToken?: string;        // Google ID Token (verified server-side); identity fields are never trusted from the client
  credential?: string;
}
