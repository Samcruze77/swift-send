// Append-only audit trail. Pass the transaction client so the audit row commits atomically with the change.
import type { Prisma } from '@prisma/client';
import type { Tx } from '../db/prisma';
import type { AuditMeta } from '../http/errors';

export interface AuditEntry {
  actorId?: string | null;
  entityName: string;
  entityId: string;
  action: string;
  oldValues?: unknown;
  newValues?: unknown;
  meta?: Partial<AuditMeta>;
  metadata?: unknown;
}

const json = (v: unknown) => (v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue));

export async function recordAudit(db: Tx, e: AuditEntry): Promise<void> {
  await db.auditLog.create({
    data: {
      actorId: e.actorId ?? null,
      entityName: e.entityName,
      entityId: e.entityId,
      action: e.action,
      oldValues: json(e.oldValues),
      newValues: json(e.newValues),
      ipAddress: e.meta?.ipAddress ?? null,
      userAgent: e.meta?.userAgent ?? null,
      requestId: e.meta?.requestId ?? null,
      metadata: json(e.metadata),
    },
  });
}
