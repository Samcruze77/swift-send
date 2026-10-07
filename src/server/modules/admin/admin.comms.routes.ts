// /api/admin  communications monitoring (OutboundMessage queue + PushDevice).
//   GET  /messages/summary     comms:view     status/channel counts, queue age, configured providers, push device counts
//   GET  /messages             comms:view     filterable list; recipients are MASKED, bodies/data are never returned
//   POST /messages/:id/retry   comms:manage   re-queue a FAILED/DEAD message (audited)
// What is deliberately not exposed: message bodies, template data, full emails/phone numbers, push tokens, provider keys.
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { maskRecipient, safeError } from './adminAccess';

export const adminCommsRouter = Router();

adminCommsRouter.get('/messages/summary', requirePermission('comms:view'), asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
  const day = new Date(Date.now() - 86_400_000);
  const [byStatus, byChannel, pending, dead, devices] = await Promise.all([
    prisma.outboundMessage.groupBy({ by: ['status'], where: { createdAt: { gte: day } }, _count: true }),
    prisma.outboundMessage.groupBy({ by: ['channel', 'status'], where: { createdAt: { gte: day } }, _count: true }),
    prisma.outboundMessage.findFirst({ where: { status: { in: ['PENDING', 'FAILED'] } }, orderBy: { nextAttemptAt: 'asc' }, select: { nextAttemptAt: true } }),
    prisma.outboundMessage.count({ where: { status: 'DEAD' } }),
    prisma.pushDevice.groupBy({ by: ['platform', 'isActive'], _count: true }),
  ]);
  res.json({
    success: true,
    data: {
      window: 'last 24 hours',
      byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
      byChannel: byChannel.map((r) => ({ channel: r.channel, status: r.status, count: r._count })),
      oldestQueuedDueAt: pending?.nextAttemptAt ?? null, deadTotal: dead,
      // provider NAMES only (never keys): shows whether the deployment is still on the dev "log" provider
      providers: { email: process.env.EMAIL_PROVIDER || 'log', sms: process.env.SMS_PROVIDER || 'log', push: process.env.PUSH_PROVIDER || 'log' },
      pushDevices: devices.map((d) => ({ platform: d.platform, active: d.isActive, count: d._count })),
    },
  });
}));

adminCommsRouter.get('/messages', requirePermission('comms:view'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const q = z.object({
    channel: z.enum(['EMAIL', 'SMS', 'PUSH']).optional(), status: z.enum(['PENDING', 'SENT', 'FAILED', 'DEAD', 'SKIPPED']).optional(),
    template: z.string().max(60).optional(), userId: z.string().max(64).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30), cursor: z.string().max(64).optional(),
  }).parse(req.query);
  const where: Prisma.OutboundMessageWhereInput = { ...(q.channel ? { channel: q.channel } : {}), ...(q.status ? { status: q.status } : {}), ...(q.template ? { template: q.template } : {}), ...(q.userId ? { userId: q.userId } : {}) };
  const rows = await prisma.outboundMessage.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: q.limit + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
  const p = rows.slice(0, q.limit);
  res.json({
    success: true,
    data: p.map((m) => ({
      id: m.id, channel: m.channel, template: m.template, status: m.status, attempts: m.attempts, recipient: maskRecipient(m.channel, m.recipient), userId: m.userId,
      provider: m.provider, nextAttemptAt: m.nextAttemptAt, sentAt: m.sentAt, createdAt: m.createdAt, lastError: safeError(m.lastError),
      deliveryId: typeof (m.data as any)?.deliveryId === 'string' ? (m.data as any).deliveryId : null,
      retryable: (m.status === 'FAILED' || m.status === 'DEAD') && !m.template.startsWith('auth.'),
    })),
    nextCursor: rows.length > q.limit ? p[p.length - 1].id : null,
  });
}));

adminCommsRouter.post('/messages/:id/retry', requirePermission('comms:manage'), asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const m = await prisma.outboundMessage.findUnique({ where: { id: req.params.id } });
  if (!m) throw notFound('Message');
  if (m.status !== 'FAILED' && m.status !== 'DEAD') throw new HttpError(409, 'NOT_RETRYABLE', 'Only failed or dead messages can be retried.');
  // verification codes / reset links are never stored, so they cannot be re-sent from here (the user requests a new one)
  if (m.template.startsWith('auth.')) throw new HttpError(409, 'NOT_RETRYABLE', 'Account-security messages cannot be re-sent; the user must request a new one.');
  await prisma.$transaction(async (tx) => {
    const c = await tx.outboundMessage.updateMany({ where: { id: m.id, status: m.status }, data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
    if (c.count !== 1) throw new HttpError(409, 'STATE_CHANGED', 'The message changed; reload and try again.');
    await recordAudit(tx, { actorId: req.user!.id, entityName: 'OutboundMessage', entityId: m.id, action: 'MESSAGE_RETRY_REQUESTED', oldValues: { status: m.status, attempts: m.attempts }, meta: auditMeta(req) });
  });
  res.json({ success: true });
}));
