import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export * from './generated/prisma/client.ts';

export function createPrismaClient(connectionString: string): PrismaClient {
  const poolConfig = {
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  };
  return new PrismaClient({ adapter: new PrismaPg(poolConfig) });
}
