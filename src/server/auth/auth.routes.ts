// SwiftSend Authentication Express Router
//   Public (by design): signup, login, refresh, logout, forgot/reset-password, verify-email, google
//   Authenticated:      GET /me, POST /resend-verification, POST /phone/send-code, POST /phone/verify
//   Permission-gated:   /admin-only (dispatch:manage), /rider-only (rider:self)
import { Router, Response } from 'express';
import { AuthController } from './auth.controller';
import { authenticateToken, authRateLimiter } from './auth.middleware';
import { AuthenticatedRequest } from './auth.types';
import { asyncHandler } from '../http/errors';
import { requirePermission } from '../rbac/permissions';

export const authRouter = Router();

// Credential and code checks count only failed attempts, so successful sign-ins never lock anyone out.
// Sending codes, signup and refresh count every request.
const FAILURES = { failuresOnly: true };

authRouter.post('/signup', authRateLimiter(15, 10), asyncHandler(AuthController.signup));
authRouter.post('/login', authRateLimiter(15, 10, FAILURES), asyncHandler(AuthController.login));
authRouter.post('/refresh', authRateLimiter(15, 60), asyncHandler(AuthController.refresh));
authRouter.post('/logout', asyncHandler(AuthController.logout));
authRouter.post('/forgot-password', authRateLimiter(15, 5), asyncHandler(AuthController.forgotPassword));
authRouter.post('/reset-password', authRateLimiter(15, 10, FAILURES), asyncHandler(AuthController.resetPassword));
authRouter.post('/verify-email', authRateLimiter(15, 20, FAILURES), asyncHandler(AuthController.verifyEmail));
authRouter.post('/google', authRateLimiter(15, 20, FAILURES), asyncHandler(AuthController.googleLogin));

authRouter.post('/resend-verification', asyncHandler(authenticateToken), authRateLimiter(15, 3), asyncHandler(AuthController.resendVerification));
authRouter.get('/me', asyncHandler(authenticateToken), asyncHandler(AuthController.me));
authRouter.post('/phone/send-code', asyncHandler(authenticateToken), authRateLimiter(15, 3), asyncHandler(AuthController.sendPhoneCode));
authRouter.post('/phone/verify', asyncHandler(authenticateToken), authRateLimiter(15, 10, FAILURES), asyncHandler(AuthController.verifyPhone));

// Permission-gated probes used by the in-app session inspector.
authRouter.get(
  '/admin-only',
  asyncHandler(authenticateToken),
  requirePermission('dispatch:manage'),
  (req: AuthenticatedRequest, res: Response) => {
    res.json({ success: true, message: 'Welcome to SwiftSend Dispatch Control Tower.', user: req.user });
  }
);

authRouter.get(
  '/rider-only',
  asyncHandler(authenticateToken),
  requirePermission('rider:self'),
  (req: AuthenticatedRequest, res: Response) => {
    res.json({ success: true, message: 'Rider dispatch route active. GPS ping streaming enabled.', user: req.user });
  }
);
