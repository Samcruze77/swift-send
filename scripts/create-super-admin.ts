// `npm run admin:create` - creates THE Super Admin for a real (production) environment.
// No default password exists anywhere. Provide credentials via environment variables, e.g.:
//   ADMIN_EMAIL=you@company.com ADMIN_NAME="Your Name" ADMIN_PHONE=08012345678 ADMIN_PASSWORD='long-unique-pass' npm run admin:create
import dotenv from 'dotenv';
dotenv.config({ path: ['.env.local', '.env'] });

async function main() {
  const { prisma } = await import('../src/server/db/prisma');
  const { securityService } = await import('../src/server/auth/security.service');
  const { AuthValidator } = await import('../src/server/auth/auth.validation');
  const { recordAudit } = await import('../src/server/audit/auditService');

  const { ADMIN_EMAIL, ADMIN_NAME, ADMIN_PHONE, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_EMAIL || !ADMIN_NAME || !ADMIN_PHONE || !ADMIN_PASSWORD) {
    throw new Error('Set ADMIN_EMAIL, ADMIN_NAME, ADMIN_PHONE and ADMIN_PASSWORD.');
  }
  if (ADMIN_PASSWORD.length < 12) throw new Error('ADMIN_PASSWORD must be at least 12 characters.');
  const pw = AuthValidator.validatePasswordStrength(ADMIN_PASSWORD);
  if (!pw.strong) throw new Error(pw.message);
  const phone = AuthValidator.normalizeAndValidateNigerianPhone(ADMIN_PHONE);
  if (!phone.valid) throw new Error('ADMIN_PHONE is not a valid Nigerian number.');

  if (await prisma.user.findFirst({ where: { role: 'SUPER_ADMIN' } })) throw new Error('A Super Admin already exists.');

  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: {
        email: ADMIN_EMAIL.toLowerCase(), fullName: ADMIN_NAME, phoneNumber: phone.normalizedPhone!, role: 'SUPER_ADMIN',
        passwordHash: securityService.hashPassword(ADMIN_PASSWORD), isEmailVerified: true,
      },
    });
    await recordAudit(tx, { actorId: u.id, entityName: 'User', entityId: u.id, action: 'SUPER_ADMIN_BOOTSTRAPPED', newValues: { email: u.email } });
    return u;
  });
  console.log(`Super Admin created: ${user.email}`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
