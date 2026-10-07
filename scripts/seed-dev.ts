// `npm run db:seed` - loads development accounts/data. Refuses in production.
import dotenv from 'dotenv';
dotenv.config({ path: ['.env.local', '.env'] });

async function main() {
  const { seedDevData } = await import('../src/server/db/seedDev');
  const { prisma } = await import('../src/server/db/prisma');
  await seedDevData();
  await prisma.$disconnect();
}
main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
