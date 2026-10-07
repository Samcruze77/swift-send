import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { InvalidTransitionError } from '../domain/delivery/deliveryStateMachine';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
    this.name = 'HttpError';
  }
}

export const unauthorized = (msg = 'Authentication required.') => new HttpError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'You do not have permission to perform this action.') => new HttpError(403, 'FORBIDDEN', msg);
export const notFound = (what = 'Resource') => new HttpError(404, 'NOT_FOUND', `${what} not found.`);

export const asyncHandler =
  (fn: (req: any, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;
  if (err instanceof HttpError) {
    res.status(err.status).json({ success: false, error: err.code, message: err.message, details: err.details });
    return;
  }
  if (err instanceof ZodError) {
    const details = Object.fromEntries(err.issues.map(i => [i.path.join('.') || '_', i.message]));
    res.status(400).json({ success: false, error: 'VALIDATION_ERROR', message: 'Invalid request.', details });
    return;
  }
  if (err instanceof InvalidTransitionError) {
    const notPermitted = err.reason === 'ACTOR_NOT_ALLOWED';
    res.status(notPermitted ? 403 : 409).json({
      success: false,
      error: notPermitted ? 'TRANSITION_NOT_PERMITTED' : 'INVALID_STATE_TRANSITION',
      message: err.message,
      details: { from: err.from, to: err.to },
    });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ success: false, error: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, error: 'INVALID_JSON', message: 'Request body is not valid JSON.' });
    return;
  }
  console.error('[unhandled]', req.method, req.path, err);
  res.status(500).json({ success: false, error: 'INTERNAL_ERROR', message: 'Unexpected server error.' });
}

export function auditMeta(req: Request) {
  return {
    ipAddress: req.ip ?? null,
    userAgent: (req.headers['user-agent'] as string | undefined) ?? null,
    requestId: (req.headers['x-request-id'] as string | undefined) ?? null,
  };
}
export type AuditMeta = ReturnType<typeof auditMeta>;
