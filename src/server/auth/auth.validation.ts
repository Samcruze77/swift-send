// SwiftSend Authentication Validation & Sanitization Engine
import { SignupDto, LoginDto, ForgotPasswordDto, ResetPasswordDto, VerifyEmailDto, UserRole } from './auth.types';

export interface ValidationResult {
  isValid: boolean;
  errors: Record<string, string>;
}

export class AuthValidator {
  /**
   * Validates standard email address syntax
   */
  static isValidEmail(email: string): boolean {
    if (!email || typeof email !== 'string') return false;
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    return emailRegex.test(email.trim().toLowerCase());
  }

  /**
   * Validates Nigerian phone numbers (+234 or local 07/08/09 formats)
   */
  static normalizeAndValidateNigerianPhone(phone: string): { valid: boolean; normalizedPhone?: string } {
    if (!phone || typeof phone !== 'string') return { valid: false };
    const clean = phone.replace(/[\s\-()]/g, '');

    // Case 1: Standard international format +2348012345678 (14 chars)
    if (/^\+234[789][01]\d{8}$/.test(clean)) {
      return { valid: true, normalizedPhone: clean };
    }

    // Case 2: 2348012345678 without plus (13 chars)
    if (/^234[789][01]\d{8}$/.test(clean)) {
      return { valid: true, normalizedPhone: `+${clean}` };
    }

    // Case 3: Local Nigerian format 08012345678 (11 chars)
    if (/^0[789][01]\d{8}$/.test(clean)) {
      return { valid: true, normalizedPhone: `+234${clean.substring(1)}` };
    }

    return { valid: false };
  }

  /**
   * Enforces OWASP Password Complexity Standards:
   * - Minimum 8 characters
   * - Minimum 1 uppercase letter
   * - Minimum 1 lowercase letter
   * - Minimum 1 number
   * - Minimum 1 special character
   */
  static validatePasswordStrength(password: string): { strong: boolean; message?: string } {
    if (!password || password.length < 8) {
      return { strong: false, message: 'Password must be at least 8 characters long.' };
    }
    if (!/[A-Z]/.test(password)) {
      return { strong: false, message: 'Password must contain at least one uppercase letter (A-Z).' };
    }
    if (!/[a-z]/.test(password)) {
      return { strong: false, message: 'Password must contain at least one lowercase letter (a-z).' };
    }
    if (!/[0-9]/.test(password)) {
      return { strong: false, message: 'Password must contain at least one numeric digit (0-9).' };
    }
    if (!/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password)) {
      return { strong: false, message: 'Password must contain at least one special character.' };
    }
    return { strong: true };
  }

  /**
   * Validates user signup DTO
   */
  static validateSignup(dto: SignupDto): ValidationResult {
    const errors: Record<string, string> = {};

    if (!dto.fullName || dto.fullName.trim().length < 2) {
      errors.fullName = 'Full name is required (minimum 2 characters).';
    }

    if (!this.isValidEmail(dto.email)) {
      errors.email = 'Please provide a valid work or personal email address.';
    }

    const phoneCheck = this.normalizeAndValidateNigerianPhone(dto.phoneNumber);
    if (!phoneCheck.valid) {
      errors.phoneNumber = 'Please provide a valid Nigerian phone number (e.g. +234 802 341 8920 or 08023418920).';
    }

    const passwordCheck = this.validatePasswordStrength(dto.password);
    if (!passwordCheck.strong) {
      errors.password = passwordCheck.message || 'Password does not meet security requirements.';
    }

    // Privileged roles can never be self-assigned. MERCHANT_USER is the legacy name for BUSINESS_OWNER.
    const allowedRoles: string[] = ['CUSTOMER', 'BUSINESS_OWNER', 'MERCHANT_USER', 'RIDER'];
    if (dto.role && !allowedRoles.includes(dto.role as string)) {
      errors.role = 'Role must be one of: CUSTOMER, BUSINESS_OWNER, or RIDER.';
    }

    // Role-specific validations
    if (dto.role === 'RIDER') {
      if (!dto.plateNumber || dto.plateNumber.trim().length < 5) {
        errors.plateNumber = 'Valid Lagos motorcycle registration plate is required (e.g. KJA-492-XA).';
      }
      if (!dto.driversLicenseNo || dto.driversLicenseNo.trim().length < 5) {
        errors.driversLicenseNo = 'Valid FRSC drivers license number is required for dispatch riders.';
      }
    }

    if ((dto.role === 'BUSINESS_OWNER' || (dto.role as string) === 'MERCHANT_USER') && (!dto.businessName || dto.businessName.trim().length < 2)) {
      errors.businessName = 'Business or brand name is required.';
    }

    return {
      isValid: Object.keys(errors).length === 0,
      errors,
    };
  }

  /**
   * Validates login credentials DTO
   */
  static validateLogin(dto: LoginDto): ValidationResult {
    const errors: Record<string, string> = {};

    if (!this.isValidEmail(dto.email)) {
      errors.email = 'Please enter a valid email address.';
    }

    if (!dto.password || dto.password.length === 0) {
      errors.password = 'Password is required.';
    }

    return {
      isValid: Object.keys(errors).length === 0,
      errors,
    };
  }

  /**
   * Validates forgot password request
   */
  static validateForgotPassword(dto: ForgotPasswordDto): ValidationResult {
    const errors: Record<string, string> = {};
    if (!this.isValidEmail(dto.email)) {
      errors.email = 'Please enter a valid email address.';
    }
    return {
      isValid: Object.keys(errors).length === 0,
      errors,
    };
  }

  /**
   * Validates password reset token and new password
   */
  static validateResetPassword(dto: ResetPasswordDto): ValidationResult {
    const errors: Record<string, string> = {};

    if (!dto.token || dto.token.trim().length < 16) {
      errors.token = 'Valid password reset token is required.';
    }

    const passwordCheck = this.validatePasswordStrength(dto.newPassword);
    if (!passwordCheck.strong) {
      errors.newPassword = passwordCheck.message || 'Password does not meet security requirements.';
    }

    return {
      isValid: Object.keys(errors).length === 0,
      errors,
    };
  }

  /**
   * Validates email verification token
   */
  static validateVerifyEmail(dto: VerifyEmailDto): ValidationResult {
    const errors: Record<string, string> = {};
    if (!dto.token || dto.token.trim().length < 6) {
      errors.token = 'Valid verification token or OTP is required.';
    }
    return {
      isValid: Object.keys(errors).length === 0,
      errors,
    };
  }
}
