import { PrismaClient } from '@prisma/client';

// One client per process. DATABASE_URL is read by Prisma from the environment.
export const prisma = new PrismaClient({ log: ['error'] });

/** Either the root client or an interactive-transaction client. */
export type Tx = Omit<PrismaClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>;
