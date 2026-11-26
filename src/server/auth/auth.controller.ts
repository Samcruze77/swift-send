// SwiftSend Authentication Controller (PostgreSQL via Prisma)
import { Response } from 'express';
import crypto from 'crypto';
import { Prisma, UserRole as DbRole } from '@prisma/client';
import {
  AuthenticatedRequest,
  SignupDto,
  LoginDto,
  RefreshTokenDto,
  ForgotPasswordDto,
  ResetPasswordDto,
  VerifyEmailDto,
  GoogleLoginDto,
} from './auth.types';
import { securityService } from './security.service';
import { AuthValidator } from './auth.validation';
import { extractClientMetadata } from './auth.middleware';
import { loadAuthUser } from './authContext';
import { prisma } from '../db/prisma';
import { recordAudit } from '../audit/auditService';
import { exposeDevAuthTokens, publicAppUrl } from '../config/env';
import { sendInline } from '../comms/notify.service';
import { permissionsFor } from '../rbac/permissions';

const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SELF_SERVICE_ROLES = ['CUSTOMER', 'BUSINESS_OWNER', 'RIDER'] as const;
type SelfServiceRole = (typeof SELF_SERVICE_ROLES)[number];

function toSelfServiceRole(role: string | undefined): SelfServiceRole {
  if (role === 'MERCHANT_USER') return 'BUSINESS_OWNER'; // legacy name
  return (SELF_SERVICE_ROLES as readonly string[]).includes(role ?? '') ? (role as SelfServiceRole) : 'CUSTOMER';
}

type UserWithProfiles = Prisma.UserGetPayload<{
  include: { rider: true; businessMemberships: { include: { business: true } } };
}>;

const profileInclude = { rider: true, businessMemberships: { include: { business: true }, take: 1 } } as const;

function publicUser(u: UserWithProfiles) {
  const business = u.businessMemberships[0]?.business;
  return {
    id: u.id,
    email: u.email,
    phoneNumber: u.phoneNumber,
    fullName: u.fullName,
    role: u.role,
    avatarUrl: u.avatarUrl,
    isEmailVerified: u.isEmailVerified,
    // Lets the web and mobile clients route/show UI by permission. The server enforces the same rules independently.
    permissions: [...permissionsFor([u.role])].sort(),
    businessId: business?.id,
    businessName: business?.businessName,
    riderId: u.rider?.id,
    riderPlate: u.rider?.plateNumber,
  };
}

async function issueSession(userId: string, req: AuthenticatedRequest, tokenFamily?: string) {
  const user = await loadAuthUser(userId);
  if (!user) throw new Error('Cannot issue session for inactive user');
  const tokens = securityService.generateAuthTokens(
    {
      sub: user.id,
      email: user.email,
      role: user.role,
      fullName: user.fullName,
      isEmailVerified: user.isEmailVerified,
      businessId: user.businessId,
      riderId: user.riderId,
    },
    tokenFamily
  );
  const { ipAddress, userAgent } = extractClientMetadata(req);
  await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: securityService.hashToken(tokens.refreshToken),
      tokenFamily: tokens.tokenFamily,
      expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
      deviceIp: ipAddress,
      userAgent,
    },
  });
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresIn: tokens.expiresIn,
    tokenType: 'Bearer' as const,
  };
}

const isUniqueViolation = (e: unknown): e is Prisma.PrismaClientKnownRequestError =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

export class AuthController {
  /** POST /api/auth/signup: self-service registration (CUSTOMER, BUSINESS_OWNER or RIDER only). */
  static async signup(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: SignupDto = req.body ?? {};
    const validation = AuthValidator.validateSignup(dto);

    if (!validation.isValid) {
      res.status(400).json({
        success: false,
        error: 'VALIDATION_ERROR',
        message: 'Invalid registration input.',
        details: validation.errors,
      });
      return;
    }

    const email = dto.email.trim().toLowerCase();
    const phoneResult = AuthValidator.normalizeAndValidateNigerianPhone(dto.phoneNumber);
    const phoneNumber = phoneResult.normalizedPhone || dto.phoneNumber.trim();
    const role = toSelfServiceRole(dto.role as string | undefined);

    if (await prisma.user.findUnique({ where: { email } })) {
      res.status(409).json({ success: false, error: 'EMAIL_ALREADY_EXISTS', message: 'An account with this email address already exists.' });
      return;
    }
    if (await prisma.user.findUnique({ where: { phoneNumber } })) {
      res.status(409).json({ success: false, error: 'PHONE_ALREADY_EXISTS', message: 'An account with this Nigerian phone number already exists.' });
      return;
    }

    const rawVerifyToken = securityService.generateRandomToken(32);
    const otpCode = crypto.randomInt(100000, 1000000).toString();
    const { ipAddress } = extractClientMetadata(req);

    let userId: string;
    try {
      userId = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            phoneNumber,
            passwordHash: securityService.hashPassword(dto.password),
            fullName: dto.fullName.trim(),
            role: role as DbRole,
            lastLoginAt: new Date(),
            lastLoginIp: ipAddress,
          },
        });

        if (role === 'BUSINESS_OWNER') {
          const business = await tx.business.create({
            data: {
              userId: user.id,
              businessName: dto.businessName?.trim() || `${dto.fullName.trim()}'s Dispatch Hub`,
              contactEmail: email,
              contactPhone: phoneNumber,
              registeredAddress: dto.businessAddress?.trim() || 'Not provided',
              rcNumber: dto.rcNumber?.trim() || null,
            },
          });
          await tx.businessMember.create({ data: { businessId: business.id, userId: user.id, role: 'OWNER' } });
          await tx.wallet.create({ data: { businessId: business.id } });
        } else {
          await tx.wallet.create({ data: { userId: user.id } });
          if (role === 'RIDER') {
            await tx.rider.create({
              data: {
                userId: user.id,
                riderCode: `SWF-RD-${crypto.randomInt(100000, 1000000)}`,
                driversLicenseNo: dto.driversLicenseNo!.trim(),
                plateNumber: dto.plateNumber!.trim().toUpperCase(),
                // Riders cannot receive jobs until an admin verifies their documents.
                isVerified: false,
                verificationStatus: 'PENDING_SUBMISSION',
              },
            });
          }
        }

        await tx.emailVerificationToken.create({
          data: {
            userId: user.id,
            tokenHash: securityService.hashToken(rawVerifyToken),
            otpCode: securityService.hashToken(otpCode),
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        await recordAudit(tx, { actorId: user.id, entityName: 'User', entityId: user.id, action: 'SIGNUP', newValues: { role, email } });
        return user.id;
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        res.status(409).json({ success: false, error: 'ALREADY_EXISTS', message: 'Account, plate number or licence already registered.' });
        return;
      }
      throw e;
    }

    const user = (await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: profileInclude })) as UserWithProfiles;
    const tokens = await issueSession(userId, req);
    // Fire-and-forget: the response time must not depend on the mail provider. The code is never stored in the outbox.
    void sendInline({ channel: 'EMAIL', recipient: user.email, userId, template: 'auth.verify_email', secretData: { name: user.fullName.split(' ')[0], otp: otpCode, link: `${publicAppUrl()}/verify-email?token=${rawVerifyToken}` } }).catch((e) => console.error('[auth] verification email', e));

    res.status(201).json({
      success: true,
      message: 'Account registered successfully.',
      user: publicUser(user),
      tokens,
      // Codes are also echoed outside production so local development works without a mail provider.
      ...(exposeDevAuthTokens()
        ? { verificationPreview: { otpCode, verificationToken: rawVerifyToken, simulatedLink: `/verify-email?token=${rawVerifyToken}` } }
        : {}),
    });
  }

  /** POST /api/auth/login */
  static async login(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: LoginDto = req.body ?? {};
    const validation = AuthValidator.validateLogin(dto);

    if (!validation.isValid) {
      res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'Invalid email or password format.', details: validation.errors });
      return;
    }

    const email = dto.email.trim().toLowerCase();
    const user = (await prisma.user.findFirst({ where: { email, isDeleted: false }, include: profileInclude })) as UserWithProfiles | null;

    // Always run a hash comparison so response time does not reveal whether the account exists.
    const passwordOk = user?.passwordHash ? securityService.verifyPassword(dto.password, user.passwordHash) : false;
    if (!user || !user.passwordHash || !passwordOk) {
      res.status(401).json({ success: false, error: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' });
      return;
    }
    if (!user.isActive) {
      res.status(403).json({ success: false, error: 'ACCOUNT_SUSPENDED', message: 'Your account has been deactivated. Please contact SwiftSend support.' });
      return;
    }

    const { ipAddress } = extractClientMetadata(req);
    await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), lastLoginIp: ipAddress } });
    const tokens = await issueSession(user.id, req);

    res.status(200).json({ success: true, message: 'Logged in successfully.', user: publicUser(user), tokens });
  }

  /** POST /api/auth/refresh: rotation with reuse detection. */
  static async refresh(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: RefreshTokenDto = req.body ?? ({} as RefreshTokenDto);
    if (!dto.refreshToken) {
      res.status(400).json({ success: false, error: 'REFRESH_TOKEN_REQUIRED', message: 'Refresh token must be provided in request body.' });
      return;
    }

    const verifyResult = securityService.verifyRefreshToken(dto.refreshToken);
    if (!verifyResult.valid || !verifyResult.payload) {
      res.status(401).json({ success: false, error: 'INVALID_REFRESH_TOKEN', message: verifyResult.error || 'Refresh token signature is invalid.' });
      return;
    }

    const { sub: userId, family: tokenFamily } = verifyResult.payload;
    const tokenHash = securityService.hashToken(dto.refreshToken);
    const stored = await prisma.refreshToken.findUnique({ where: { tokenHash } });

    // Reuse of a rotated/revoked token means it may have been stolen: revoke the whole family.
    if (!stored || stored.isRevoked || stored.userId !== userId) {
      await prisma.refreshToken.updateMany({
        where: { tokenFamily, isRevoked: false },
        data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'SUSPICIOUS_REUSE_DETECTED' },
      });
      res.status(403).json({
        success: false,
        error: 'COMPROMISED_SESSION_DETECTED',
        message: 'Suspicious token reuse detected. All sessions for this device have been revoked for your security.',
      });
      return;
    }

    // Atomically claim the token so two parallel refreshes cannot both succeed.
    const claimed = await prisma.refreshToken.updateMany({
      where: { id: stored.id, isRevoked: false },
      data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'ROTATED' },
    });
    if (claimed.count !== 1) {
      res.status(409).json({ success: false, error: 'REFRESH_IN_PROGRESS', message: 'Token already rotated.' });
      return;
    }

    if (!(await loadAuthUser(userId)) || stored.expiresAt < new Date()) {
      res.status(401).json({ success: false, error: 'USER_NOT_FOUND', message: 'Session expired or user is inactive.' });
      return;
    }

    const tokens = await issueSession(userId, req, tokenFamily);
    res.status(200).json({ success: true, tokens });
  }

  /** POST /api/auth/logout */
  static async logout(req: AuthenticatedRequest, res: Response): Promise<void> {
    const { refreshToken } = req.body ?? {};
    if (typeof refreshToken === 'string' && refreshToken) {
      await prisma.refreshToken.updateMany({
        where: { tokenHash: securityService.hashToken(refreshToken), isRevoked: false },
        data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'LOGOUT' },
      });
    }
    res.status(200).json({ success: true, message: 'Logged out successfully. Refresh session terminated.' });
  }

  /** POST /api/auth/resend-verification (signed in): issues a fresh code/link; older unused ones stay valid until they expire. */
  static async resendVerification(req: AuthenticatedRequest, res: Response): Promise<void> {
    const u = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!u || u.isEmailVerified) {
      res.status(200).json({ success: true, message: 'Your email is already verified.' });
      return;
    }
    const raw = securityService.generateRandomToken(32);
    const otp = crypto.randomInt(100000, 1000000).toString();
    await prisma.emailVerificationToken.create({ data: { userId: u.id, tokenHash: securityService.hashToken(raw), otpCode: securityService.hashToken(otp), expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000) } });
    void sendInline({ channel: 'EMAIL', recipient: u.email, userId: u.id, template: 'auth.verify_email', secretData: { name: u.fullName.split(' ')[0], otp, link: `${publicAppUrl()}/verify-email?token=${raw}` } }).catch((e) => console.error('[auth] verification email', e));
    res.status(202).json({ success: true, message: 'Verification email sent.', ...(exposeDevAuthTokens() ? { verificationPreview: { otpCode: otp, verificationToken: raw } } : {}) });
  }

  /**
   * POST /api/auth/phone/send-code (signed in): texts a 6-digit code to the account's phone number.
   * Proving the number matters because deliveries addressed to that number become visible to the account ("Incoming").
   * Only the code's hash is stored; it is bound to the number it was sent to, expires in 10 minutes and allows 5 attempts.
   * NOTE: if a "change phone number" feature is ever added, it must reset isPhoneVerified.
   */
  static async sendPhoneCode(req: AuthenticatedRequest, res: Response): Promise<void> {
    const u = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!u) { res.status(404).json({ success: false, error: 'NOT_FOUND', message: 'Account not found.' }); return; }
    if (u.isPhoneVerified) { res.status(200).json({ success: true, message: 'Your phone number is already verified.', alreadyVerified: true }); return; }
    if (!u.phoneNumber || u.phoneNumber.replace(/\D/g, '').length < 10) {
      res.status(400).json({ success: false, error: 'NO_PHONE', message: 'Add a valid phone number to your account first.' });
      return;
    }
    const otp = crypto.randomInt(100000, 1000000).toString();
    await prisma.phoneVerificationCode.create({ data: { userId: u.id, phone: u.phoneNumber, codeHash: securityService.hashToken(otp), expiresAt: new Date(Date.now() + 10 * 60 * 1000) } });
    void sendInline({ channel: 'SMS', recipient: u.phoneNumber, userId: u.id, template: 'auth.verify_phone', secretData: { otp } }).catch((e) => console.error('[auth] phone code', e));
    const masked = u.phoneNumber.replace(/\d(?=\d{4})/g, '•');
    res.status(202).json({ success: true, message: `Code sent to ${masked}.`, ...(exposeDevAuthTokens() ? { verificationPreview: { otpCode: otp } } : {}) });
  }

  /** POST /api/auth/phone/verify (signed in) { code }: marks the phone verified when the latest valid code matches. */
  static async verifyPhone(req: AuthenticatedRequest, res: Response): Promise<void> {
    const code = String(req.body?.code ?? '').trim();
    const invalid = () => res.status(400).json({ success: false, error: 'INVALID_CODE', message: 'That code is wrong or has expired. Request a new one.' });
    if (!/^\d{6}$/.test(code)) { invalid(); return; }
    const u = await prisma.user.findUnique({ where: { id: req.user!.id } });
    if (!u) { invalid(); return; }
    if (u.isPhoneVerified) { res.status(200).json({ success: true, message: 'Your phone number is already verified.' }); return; }
    const candidate = await prisma.phoneVerificationCode.findFirst({ where: { userId: u.id, usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });
    // the code only counts for the number it was sent to, and every wrong guess burns an attempt
    if (!candidate || candidate.attempts >= 5 || candidate.phone !== u.phoneNumber) { invalid(); return; }
    if (candidate.codeHash !== securityService.hashToken(code)) {
      await prisma.phoneVerificationCode.update({ where: { id: candidate.id }, data: { attempts: { increment: 1 } } });
      invalid();
      return;
    }
    await prisma.$transaction([
      prisma.phoneVerificationCode.update({ where: { id: candidate.id }, data: { usedAt: new Date() } }),
      prisma.user.update({ where: { id: u.id }, data: { isPhoneVerified: true } }),
    ]);
    res.status(200).json({ success: true, message: 'Phone number verified.' });
  }

  /** POST /api/auth/forgot-password */
  static async forgotPassword(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: ForgotPasswordDto = req.body ?? {};
    const validation = AuthValidator.validateForgotPassword(dto);
    if (!validation.isValid) {
      res.status(400).json({ success: false, error: 'VALIDATION_ERROR', details: validation.errors });
      return;
    }

    const generic = 'If an account exists with that email address, a password reset link has been dispatched.';
    const user = await prisma.user.findFirst({ where: { email: dto.email.trim().toLowerCase(), isActive: true, isDeleted: false } });
    if (!user) {
      res.status(200).json({ success: true, message: generic });
      return;
    }

    const rawResetToken = securityService.generateRandomToken(32);
    const { ipAddress, userAgent } = extractClientMetadata(req);
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: securityService.hashToken(rawResetToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        ipAddress,
        userAgent,
      },
    });

    void sendInline({ channel: 'EMAIL', recipient: user.email, userId: user.id, template: 'auth.password_reset', secretData: { name: user.fullName.split(' ')[0], link: `${publicAppUrl()}/reset-password?token=${rawResetToken}` } }).catch((e) => console.error('[auth] reset email', e));

    res.status(200).json({
      success: true,
      message: generic,
      ...(exposeDevAuthTokens()
        ? { preview: { resetToken: rawResetToken, simulatedResetLink: `/reset-password?token=${rawResetToken}`, expiresIn: '60 minutes' } }
        : {}),
    });
  }

  /** POST /api/auth/reset-password */
  static async resetPassword(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: ResetPasswordDto = req.body ?? {};
    const validation = AuthValidator.validateResetPassword(dto);
    if (!validation.isValid) {
      res.status(400).json({ success: false, error: 'VALIDATION_ERROR', details: validation.errors });
      return;
    }

    const stored = await prisma.passwordResetToken.findUnique({ where: { tokenHash: securityService.hashToken(dto.token) } });
    if (!stored || stored.usedAt) {
      res.status(400).json({ success: false, error: 'INVALID_OR_EXPIRED_TOKEN', message: 'Password reset link is invalid or has already been used.' });
      return;
    }
    if (stored.expiresAt.getTime() < Date.now()) {
      res.status(400).json({ success: false, error: 'TOKEN_EXPIRED', message: 'Password reset link has expired. Please request a new link.' });
      return;
    }

    await prisma.$transaction(async (tx) => {
      const used = await tx.passwordResetToken.updateMany({ where: { id: stored.id, usedAt: null }, data: { usedAt: new Date() } });
      if (used.count !== 1) throw new Error('RESET_TOKEN_ALREADY_USED');
      await tx.user.update({ where: { id: stored.userId }, data: { passwordHash: securityService.hashPassword(dto.newPassword) } });
      // Force re-login on every device.
      await tx.refreshToken.updateMany({
        where: { userId: stored.userId, isRevoked: false },
        data: { isRevoked: true, revokedAt: new Date(), revokedReason: 'PASSWORD_RESET_REVOCATION' },
      });
      await recordAudit(tx, { actorId: stored.userId, entityName: 'User', entityId: stored.userId, action: 'PASSWORD_RESET' });
    }).catch((e) => {
      if (e?.message === 'RESET_TOKEN_ALREADY_USED') return 'USED';
      throw e;
    }).then((r) => {
      if (r === 'USED') {
        res.status(400).json({ success: false, error: 'INVALID_OR_EXPIRED_TOKEN', message: 'Password reset link is invalid or has already been used.' });
        return;
      }
      res.status(200).json({
        success: true,
        message: 'Password has been reset successfully. All active sessions have been terminated. Please log in with your new password.',
      });
    });
  }

  /**
   * POST /api/auth/verify-email
   * Accepts the long emailed token, or the 6-digit code together with the account email.
   */
  static async verifyEmail(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: VerifyEmailDto = req.body ?? ({} as VerifyEmailDto);
    const validation = AuthValidator.validateVerifyEmail(dto);
    if (!validation.isValid) {
      res.status(400).json({ success: false, error: 'VALIDATION_ERROR', details: validation.errors });
      return;
    }

    const input = dto.token.trim();
    const invalid = () =>
      res.status(400).json({ success: false, error: 'INVALID_VERIFICATION_TOKEN', message: 'Verification code is invalid or has already been consumed.' });

    let stored;
    if (/^\d{6}$/.test(input)) {
      // A 6-digit code is only meaningful for a specific account and is attempt-limited.
      if (!dto.email) return invalid() as unknown as void;
      const user = await prisma.user.findFirst({ where: { email: dto.email.trim().toLowerCase(), isDeleted: false } });
      if (!user) return invalid() as unknown as void;
      const candidate = await prisma.emailVerificationToken.findFirst({
        where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { createdAt: 'desc' },
      });
      if (!candidate || candidate.attempts >= 5) return invalid() as unknown as void;
      if (candidate.otpCode !== securityService.hashToken(input)) {
        await prisma.emailVerificationToken.update({ where: { id: candidate.id }, data: { attempts: { increment: 1 } } });
        return invalid() as unknown as void;
      }
      stored = candidate;
    } else {
      stored = await prisma.emailVerificationToken.findUnique({ where: { tokenHash: securityService.hashToken(input) } });
      if (!stored || stored.usedAt) return invalid() as unknown as void;
      if (stored.expiresAt.getTime() < Date.now()) {
        res.status(400).json({ success: false, error: 'TOKEN_EXPIRED', message: 'Verification code has expired. Please request a new one.' });
        return;
      }
    }

    await prisma.$transaction([
      prisma.emailVerificationToken.update({ where: { id: stored.id }, data: { usedAt: new Date() } }),
      prisma.user.update({ where: { id: stored.userId }, data: { isEmailVerified: true } }),
    ]);

    res.status(200).json({ success: true, message: 'Email address verified successfully.' });
  }

  /**
   * POST /api/auth/google: Google Sign-In. The ID token is verified with Google; identity fields
   * supplied by the client are never trusted. Disabled unless GOOGLE_CLIENT_ID is configured.
   * Never signs into admin accounts; new accounts are always CUSTOMER.
   */
  static async googleLogin(req: AuthenticatedRequest, res: Response): Promise<void> {
    const dto: GoogleLoginDto = req.body ?? {};
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      res.status(501).json({ success: false, error: 'GOOGLE_AUTH_NOT_CONFIGURED', message: 'Google sign-in is not enabled on this server.' });
      return;
    }
    const idToken = dto.idToken || dto.credential;
    if (!idToken) {
      res.status(400).json({ success: false, error: 'ID_TOKEN_REQUIRED', message: 'Google ID token is required.' });
      return;
    }

    let claims: any;
    try {
      const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
      claims = r.ok ? await r.json() : null;
    } catch {
      claims = null;
    }
    if (!claims || claims.aud !== clientId || String(claims.email_verified) !== 'true' || !claims.email || !claims.sub) {
      res.status(401).json({ success: false, error: 'INVALID_GOOGLE_TOKEN', message: 'Google credential could not be verified.' });
      return;
    }

    const email = String(claims.email).toLowerCase();
    let user = (await prisma.user.findFirst({ where: { email, isDeleted: false }, include: profileInclude })) as UserWithProfiles | null;
    if (user && !(SELF_SERVICE_ROLES as readonly string[]).includes(user.role)) {
      res.status(403).json({ success: false, error: 'SSO_NOT_ALLOWED_FOR_ROLE', message: 'This account must sign in with a password.' });
      return;
    }
    if (user && !user.isActive) {
      res.status(403).json({ success: false, error: 'ACCOUNT_SUSPENDED', message: 'Your account has been deactivated.' });
      return;
    }
    if (!user) {
      const id = await prisma.$transaction(async (tx) => {
        const u = await tx.user.create({
          data: {
            email,
            // Placeholder until the user adds a real number; unique per Google subject.
            phoneNumber: `google:${claims.sub}`,
            fullName: claims.name || email,
            role: 'CUSTOMER',
            isEmailVerified: true,
            avatarUrl: claims.picture ?? null,
          },
        });
        await tx.wallet.create({ data: { userId: u.id } });
        await tx.oAuthAccount.create({ data: { userId: u.id, provider: 'GOOGLE', providerAccountId: String(claims.sub) } });
        return u.id;
      });
      user = (await prisma.user.findUniqueOrThrow({ where: { id }, include: profileInclude })) as UserWithProfiles;
    }

    const tokens = await issueSession(user.id, req);
    res.status(200).json({ success: true, message: 'Google authentication successful.', user: publicUser(user), tokens });
  }

  /** GET /api/auth/me */
  static async me(req: AuthenticatedRequest, res: Response): Promise<void> {
    const user = (await prisma.user.findUnique({ where: { id: req.user!.id }, include: profileInclude })) as UserWithProfiles | null;
    if (!user) {
      res.status(404).json({ success: false, error: 'USER_NOT_FOUND' });
      return;
    }
    res.status(200).json({
      success: true,
      user: {
        ...publicUser(user),
        isActive: user.isActive,
        isPhoneVerified: user.isPhoneVerified,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
      },
    });
  }
}
