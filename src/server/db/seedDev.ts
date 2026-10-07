// DEVELOPMENT / TEST DATA ONLY.
// These accounts have publicly known passwords. They are on the reserved ".test" domain, the seeder refuses
// to run when NODE_ENV=production, and env validation rejects SEED_DEV_DATA=true in production.
// Production admins are created with `npm run admin:create` (password supplied at the command line).
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { securityService } from '../auth/security.service';
import { isProduction } from '../config/env';
import { createDelivery } from '../modules/deliveries/delivery.service';
import { loadAuthUser } from '../auth/authContext';

export const DEV_PASSWORD = 'SwiftSend2026!';
export const DEV_ADMIN_PASSWORD = 'SwiftSendAdmin2026!';

const ADMINS = [
  ['ops@swiftsend.test', 'Emeka Nnamani', 'SUPER_ADMIN', '+2348033221100'],
  ['operations@swiftsend.test', 'Ngozi Operations', 'OPERATIONS_ADMIN', '+2348033221101'],
  ['dispatch@swiftsend.test', 'Dayo Dispatch', 'DISPATCH_ADMIN', '+2348033221102'],
  ['finance@swiftsend.test', 'Funmi Finance', 'FINANCE_ADMIN', '+2348033221103'],
  ['support@swiftsend.test', 'Sade Support', 'SUPPORT_ADMIN', '+2348033221104'],
  ['analytics@swiftsend.test', 'Ade Analytics', 'ANALYTICS_ADMIN', '+2348033221105'],
] as const;

const RIDERS = [
  ['tunde.adeyemi@swiftsend.test', 'Tunde Adeyemi', '+2348023418920', 'KJA-492-XA', 'TVS HLX 150 (Delivery Box)', 4.92, 842, 6.435, 3.428, true],
  ['emeka.okafor@swiftsend.test', 'Emeka Okafor', '+2348139042211', 'APP-184-ZB', 'Bajaj Boxer 150', 4.88, 620, 6.592, 3.351, true],
  ['babatunde.lawal@swiftsend.test', 'Babatunde Lawal', '+2347056117394', 'LSR-733-BD', 'Yamaha Crux 110', 4.95, 1104, 6.449, 3.481, true],
  ['chinedu.eze@swiftsend.test', 'Chinedu Eze', '+2348167723901', 'FKJ-601-YC', 'Honda Ace 125', 4.79, 410, 6.52, 3.384, true],
  ['new.rider@swiftsend.test', 'Pending Rider', '+2348100000001', 'NEW-001-AA', 'Unverified Bike', 5, 0, 6.5, 3.4, false],
] as const;

async function ensureUser(email: string, fullName: string, phone: string, role: any, password: string) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return existing;
  return prisma.user.create({
    data: { email, fullName, phoneNumber: phone, role, passwordHash: securityService.hashPassword(password), isEmailVerified: true, isPhoneVerified: true },
  });
}

async function fund(where: { userId: string } | { businessId: string }, amountNgn: number) {
  const existing = await prisma.wallet.findFirst({ where });
  if (existing) return existing;
  const amount = new Prisma.Decimal(amountNgn);
  const wallet = await prisma.wallet.create({ data: { ...where, balanceNgn: amount } });
  if (amountNgn > 0) {
    await prisma.transaction.create({
      data: {
        walletId: wallet.id, amountNgn: amount, netAmountNgn: amount, balanceBeforeNgn: 0, balanceAfterNgn: amount,
        type: 'WALLET_TOPUP', status: 'SUCCESS', gateway: 'PAYSTACK', reference: `SEED-${wallet.id}`, narration: 'Development seed funding', settledAt: new Date(),
      },
    });
  }
  return wallet;
}

async function ensureBusiness(owner: { id: string; email: string; phoneNumber: string }, name: string, balance: number) {
  let business = await prisma.business.findUnique({ where: { userId: owner.id } });
  if (!business) {
    business = await prisma.business.create({
      data: { userId: owner.id, businessName: name, contactEmail: owner.email, contactPhone: owner.phoneNumber, registeredAddress: 'Lagos, Nigeria', verificationStatus: 'APPROVED' },
    });
    await prisma.businessMember.create({ data: { businessId: business.id, userId: owner.id, role: 'OWNER' } });
  }
  await fund({ businessId: business.id }, balance);
  return business;
}

export async function seedDevData() {
  if (isProduction()) throw new Error('Refusing to seed development data in production.');

  for (const [email, name, role, phone] of ADMINS) await ensureUser(email, name, phone, role, DEV_ADMIN_PASSWORD);

  const merchant = await ensureUser('merchant@swiftsend.test', 'Folake Adeleke', '+2348091112233', 'BUSINESS_OWNER', DEV_PASSWORD);
  const business = await ensureBusiness(merchant, 'Aura Luxe Lagos', 250_000);
  const staff = await ensureUser('staff@swiftsend.test', 'Kemi Balogun', '+2348123334455', 'BUSINESS_STAFF', DEV_PASSWORD);
  await prisma.businessMember.upsert({
    where: { userId: staff.id }, update: {}, create: { businessId: business.id, userId: staff.id, role: 'STAFF' },
  });

  const merchant2 = await ensureUser('merchant2@swiftsend.test', 'Ibrahim Musa', '+2348055566677', 'BUSINESS_OWNER', DEV_PASSWORD);
  await ensureBusiness(merchant2, 'Sahel Gadgets', 100_000);

  const customer = await ensureUser('customer@swiftsend.test', 'Chioma Obi', '+2348077788899', 'CUSTOMER', DEV_PASSWORD);
  await fund({ userId: customer.id }, 50_000);
  const customer2 = await ensureUser('customer2@swiftsend.test', 'Tobi Alade', '+2348099900011', 'CUSTOMER', DEV_PASSWORD);
  await fund({ userId: customer2.id }, 50_000);

  for (const [email, name, phone, plate, vehicle, rating, trips, lat, lng, verified] of RIDERS) {
    const u = await ensureUser(email, name, phone, 'RIDER', DEV_PASSWORD);
    if (!(await prisma.rider.findUnique({ where: { userId: u.id } }))) {
      await prisma.rider.create({
        data: {
          userId: u.id, riderCode: `SWF-RD-${plate.replace(/\W/g, '').slice(0, 6)}`, driversLicenseNo: `DEV-LIC-${plate}`, plateNumber: plate,
          vehicleMakeModel: vehicle, rating, totalTrips: trips, completedTrips: trips, currentLatitude: lat, currentLongitude: lng,
          isVerified: verified, verificationStatus: verified ? 'APPROVED' : 'PENDING_SUBMISSION', status: verified ? 'AVAILABLE_ONLINE' : 'OFFLINE',
        },
      });
    }
    await fund({ userId: u.id }, 0);
  }

  // A couple of in-flight orders so dashboards are not empty (created through the real service, not raw rows).
  if ((await prisma.delivery.count({ where: { businessId: business.id } })) === 0) {
    const actor = (await loadAuthUser(merchant.id))!;
    const base = { pickupLandmark: 'Opposite Ebeano Supermarket', category: 'FASHION_APPAREL' as const, isFragile: true, isExpress: false };
    await createDelivery(actor, {
      ...base, pickupAddress: 'Block 12, Admiralty Way, Lekki Phase 1', pickupZoneHint: 'Lekki Phase 1', pickupLat: 6.4474, pickupLng: 3.4842,
      dropoffAddress: 'Plot 14, Adeola Odeku Street, Victoria Island', dropoffZoneHint: 'Victoria Island (VI)', dropoffLat: 6.4281, dropoffLng: 3.4219,
      dropoffReceiverName: 'Dr. Obinna Okoye', dropoffReceiverPhone: '+2348034456677', description: 'Designer Silk Kimono & Fragrance Set', weightKg: 1.8, isExpress: true, paymentMethod: 'WALLET',
    }, {});
    await createDelivery(actor, {
      ...base, category: 'ELECTRONICS', pickupAddress: '43 Commercial Avenue, Sabo, Yaba', pickupZoneHint: 'Yaba (Tech Hub / Sabo)', pickupLat: 6.5165, pickupLng: 3.3858,
      dropoffAddress: 'Ikeja City Mall (ICM), Alausa, Ikeja', dropoffZoneHint: 'Ikeja (GRA / Alausa / Allen)', dropoffLat: 6.5957, dropoffLng: 3.3486,
      dropoffReceiverName: 'Segun Ogundipe', dropoffReceiverPhone: '+2348057778899', description: 'MacBook Charger & USB-C Dock', weightKg: 2.4, paymentMethod: 'WALLET',
    }, {});
  }
  console.log('[seed] development data ready (see docs/PHASE1_SECURITY_REVIEW.md for accounts)');
}
