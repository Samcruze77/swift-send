// Resolves the authenticated principal from the database on every request, so role changes,
// deactivation and business/rider linkage take effect immediately (JWT claims are never trusted for authorization).
import { prisma } from '../db/prisma';
import { normalizeRole } from '../rbac/permissions';
import type { AuthenticatedUser } from './auth.types';

export async function loadAuthUser(userId: string): Promise<AuthenticatedUser | null> {
  const u = await prisma.user.findFirst({
    where: { id: userId, isActive: true, isDeleted: false },
    include: {
      rider: { select: { id: true } },
      businessMemberships: { select: { businessId: true }, take: 1 },
    },
  });
  if (!u) return null;
  const role = normalizeRole(u.role);
  if (!role) return null;
  return {
    id: u.id,
    email: u.email,
    role,
    fullName: u.fullName,
    isEmailVerified: u.isEmailVerified,
    businessId: u.businessMemberships[0]?.businessId,
    riderId: u.rider?.id,
  };
}
