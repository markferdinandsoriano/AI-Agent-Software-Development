import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export * from './generated/prisma/client.ts';

export interface PrismaClientOptions {
  /** Maximum pooled connections (default 10). */
  poolSize?: number;
}

export function createPrismaClient(connectionString: string, options: PrismaClientOptions = {}): PrismaClient {
  const poolConfig = {
    connectionString,
    max: options.poolSize ?? 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // The driver adapter sends timestamps without an offset, which PostgreSQL reads in the session time zone.
    // Pin it to UTC so client-written timestamptz values match the database clock (now()) on any server.
    options: '-c TimeZone=UTC',
  };
  return new PrismaClient({ adapter: new PrismaPg(poolConfig) });
}

export * from './notifications.ts';
