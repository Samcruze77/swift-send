// Idempotent execution of a mutating request. Same (scope, key, payload) replays the stored response;
// the same key with a different payload is rejected. Only successful responses are stored.
import crypto from 'crypto';
import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { HttpError } from '../http/errors';

export const IDEMPOTENCY_HEADER = 'idempotency-key';

export const hashRequest = (req: Pick<Request, 'method' | 'originalUrl' | 'body'>): string =>
  crypto
    .createHash('sha256')
    .update(`${req.method}\n${req.originalUrl.split('?')[0]}\n${JSON.stringify(req.body ?? {})}`)
    .digest('hex');

export function readIdempotencyKey(req: Request, required = false): string | undefined {
  const key = req.headers[IDEMPOTENCY_HEADER] as string | undefined;
  if (!key) {
    if (required) throw new HttpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required.');
    return undefined;
  }
  if (key.length < 8 || key.length > 128) {
    throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-128 characters.');
  }
  return key;
}

export interface IdempotentResult { status: number; body: unknown; replayed: boolean }

export async function runIdempotent(
  scope: string,
  key: string | undefined,
  requestHash: string,
  handler: () => Promise<{ status: number; body: unknown }>,
): Promise<IdempotentResult> {
  if (!key) return { ...(await handler()), replayed: false };

  try {
    await prisma.idempotencyKey.create({ data: { scope, key, requestHash } });
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
    const existing = await prisma.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
    if (!existing) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'Please retry.');
    if (existing.requestHash !== requestHash) {
      throw new HttpError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request.');
    }
    if (existing.responseStatus == null) {
      throw new HttpError(409, 'IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed.');
    }
    return { status: existing.responseStatus, body: existing.responseBody, replayed: true };
  }

  try {
    const result = await handler();
    await prisma.idempotencyKey.update({
      where: { scope_key: { scope, key } },
      data: { responseStatus: result.status, responseBody: result.body as Prisma.InputJsonValue },
    });
    return { ...result, replayed: false };
  } catch (err) {
    // Failed attempts are not cached: the client may fix the request and retry with the same key.
    await prisma.idempotencyKey.delete({ where: { scope_key: { scope, key } } }).catch(() => {});
    throw err;
  }
}
