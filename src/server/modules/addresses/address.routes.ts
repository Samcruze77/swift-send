// /api/addresses  saved addresses (customer home/work/frequent drop-offs; business hubs and branches).
//   GET    /        list own addresses           delivery:create
//   POST   /        create                        delivery:create (business-owned: business:branches:manage)
//   GET    /:id     read one                      delivery:create
//   PUT    /:id     update (partial body allowed) same
//   DELETE /:id     soft delete                   same
// Ownership: an individual user owns their addresses; business members share their business's addresses and only the
// business owner (business:branches:manage) may change them. A row that is not in the caller's scope is a 404, never a 403.
import { Router, Response } from 'express';
import { z } from 'zod';
import type { Prisma, SavedAddress } from '@prisma/client';
import { authenticateToken } from '../../auth/auth.middleware';
import { AuthenticatedRequest } from '../../auth/auth.types';
import { hasPermission, requirePermission } from '../../rbac/permissions';
import { asyncHandler, auditMeta, forbidden, HttpError, notFound } from '../../http/errors';
import { prisma } from '../../db/prisma';
import { recordAudit } from '../../audit/auditService';
import { resolveZone } from '../deliveries/zones';

export const addressRouter = Router();
addressRouter.use(asyncHandler(authenticateToken), requirePermission('delivery:create'));

const MAX_ADDRESSES = 30;
const phone = z.string().trim().regex(/^\+?[0-9 ()-]{7,20}$/, 'Invalid phone number');

const baseSchema = z.object({
  label: z.string().trim().min(1).max(60),
  addressType: z.enum(['WAREHOUSE', 'STORE_BRANCH', 'OFFICE_HQ', 'RESIDENTIAL', 'CUSTOMER_DROPOFF', 'HUB_STATION']).optional(),
  streetAddress: z.string().trim().min(3).max(240),
  zoneName: z.string().trim().max(80).optional(),
  landmark: z.string().trim().max(160).nullable().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  contactPersonName: z.string().trim().min(1).max(100),
  contactPersonPhone: phone,
  deliveryNotes: z.string().trim().max(300).nullable().optional(),
  isDefaultPickup: z.boolean().optional(),
  isDefaultDropoff: z.boolean().optional(),
}).strict(); // unknown keys (ownerId, userId, businessId...) are rejected, never silently accepted
const createSchema = baseSchema;
const updateSchema = baseSchema.partial();

type Actor = NonNullable<AuthenticatedRequest['user']>;
const scopeOf = (a: Actor): { where: Prisma.SavedAddressWhereInput; owner: { businessId: string } | { userId: string }; business: boolean } =>
  a.businessId ? { where: { businessId: a.businessId }, owner: { businessId: a.businessId }, business: true } : { where: { userId: a.id }, owner: { userId: a.id }, business: false };

function requireWrite(a: Actor) {
  if (a.businessId && !hasPermission([a.role], 'business:branches:manage')) throw forbidden('Only the business owner can change saved addresses.');
}

const out = (r: SavedAddress) => ({
  id: r.id, label: r.label, addressType: r.addressType, streetAddress: r.streetAddress, zoneName: r.zoneName, landmark: r.landmark,
  latitude: r.latitude, longitude: r.longitude, contactPersonName: r.contactPersonName, contactPersonPhone: r.contactPersonPhone,
  deliveryNotes: r.deliveryNotes, isDefaultPickup: r.isDefaultPickup, isDefaultDropoff: r.isDefaultDropoff, createdAt: r.createdAt.toISOString(),
});

async function find(a: Actor, id: string) {
  const row = await prisma.savedAddress.findFirst({ where: { AND: [{ id, isDeleted: false }, scopeOf(a).where] } });
  if (!row) throw notFound('Address');
  return row;
}

addressRouter.get('/', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const rows = await prisma.savedAddress.findMany({ where: { AND: [{ isDeleted: false }, scopeOf(req.user!).where] }, orderBy: [{ isDefaultPickup: 'desc' }, { createdAt: 'desc' }] });
  res.json({ success: true, data: rows.map(out) });
}));

addressRouter.get('/:id', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  res.json({ success: true, data: out(await find(req.user!, req.params.id)) });
}));

addressRouter.post('/', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const a = req.user!; requireWrite(a);
  const b = createSchema.parse(req.body);
  const sc = scopeOf(a);
  const row = await prisma.$transaction(async (tx) => {
    if ((await tx.savedAddress.count({ where: { AND: [{ isDeleted: false }, sc.where] } })) >= MAX_ADDRESSES) throw new HttpError(409, 'ADDRESS_LIMIT', `At most ${MAX_ADDRESSES} saved addresses.`);
    const zone = resolveZone(b.zoneName, b.latitude, b.longitude);
    if (b.isDefaultPickup) await tx.savedAddress.updateMany({ where: sc.where, data: { isDefaultPickup: false } });
    if (b.isDefaultDropoff) await tx.savedAddress.updateMany({ where: sc.where, data: { isDefaultDropoff: false } });
    const r = await tx.savedAddress.create({
      data: { ...sc.owner, label: b.label, addressType: b.addressType ?? (sc.business ? 'WAREHOUSE' : 'RESIDENTIAL'), streetAddress: b.streetAddress, zoneName: zone.name, landmark: b.landmark ?? null,
        latitude: b.latitude, longitude: b.longitude, contactPersonName: b.contactPersonName, contactPersonPhone: b.contactPersonPhone, deliveryNotes: b.deliveryNotes ?? null,
        isDefaultPickup: !!b.isDefaultPickup, isDefaultDropoff: !!b.isDefaultDropoff, createdBy: a.id },
    });
    await recordAudit(tx, { actorId: a.id, entityName: 'SavedAddress', entityId: r.id, action: 'ADDRESS_CREATED', newValues: { label: r.label }, meta: auditMeta(req) });
    return r;
  });
  res.status(201).json({ success: true, data: out(row) });
}));

addressRouter.put('/:id', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const a = req.user!; requireWrite(a);
  const b = updateSchema.parse(req.body);
  const existing = await find(a, req.params.id);
  const sc = scopeOf(a);
  const row = await prisma.$transaction(async (tx) => {
    if (b.isDefaultPickup) await tx.savedAddress.updateMany({ where: { AND: [sc.where, { id: { not: existing.id } }] }, data: { isDefaultPickup: false } });
    if (b.isDefaultDropoff) await tx.savedAddress.updateMany({ where: { AND: [sc.where, { id: { not: existing.id } }] }, data: { isDefaultDropoff: false } });
    const lat = b.latitude ?? existing.latitude, lng = b.longitude ?? existing.longitude;
    const data: Prisma.SavedAddressUpdateInput = { ...b, updatedBy: a.id };
    if (b.zoneName !== undefined || b.latitude !== undefined || b.longitude !== undefined) data.zoneName = resolveZone(b.zoneName ?? existing.zoneName, lat, lng).name;
    const r = await tx.savedAddress.update({ where: { id: existing.id }, data });
    await recordAudit(tx, { actorId: a.id, entityName: 'SavedAddress', entityId: r.id, action: 'ADDRESS_UPDATED', newValues: { fields: Object.keys(b) }, meta: auditMeta(req) });
    return r;
  });
  res.json({ success: true, data: out(row) });
}));

addressRouter.delete('/:id', asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
  const a = req.user!; requireWrite(a);
  const existing = await find(a, req.params.id);
  await prisma.$transaction(async (tx) => {
    await tx.savedAddress.update({ where: { id: existing.id }, data: { isDeleted: true, deletedAt: new Date(), isDefaultPickup: false, isDefaultDropoff: false, updatedBy: a.id } });
    await recordAudit(tx, { actorId: a.id, entityName: 'SavedAddress', entityId: existing.id, action: 'ADDRESS_DELETED', meta: auditMeta(req) });
  });
  res.json({ success: true });
}));
