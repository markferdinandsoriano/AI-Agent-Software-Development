import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createPrismaClient, type PrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { buildApp } from '../src/app.ts';
import { type Env, loadEnv } from '../src/env.ts';

export const testPrisma = createPrismaClient(TEST_DATABASE_URL);
export const WEB_ORIGIN = 'http://localhost:3000';
export const TEST_PASSWORD = 'correct horse battery staple';
export const CLIENT_HEADERS = { [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE };

export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    WEB_ORIGIN,
    LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_MAX: '1000',
    ...overrides,
  });
}

export interface TestAppOptions {
  /** Replace the database client, e.g. with a fault-injecting stub. */
  prisma?: PrismaClient;
  /** Register extra (throwaway) routes before the app becomes ready. */
  configure?: (app: FastifyInstance) => void;
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  options: TestAppOptions = {},
): Promise<FastifyInstance> {
  const app = await buildApp({
    prisma: options.prisma ?? testPrisma,
    env: testEnv(overrides),
  });
  options.configure?.(app);
  await app.ready();
  return app;
}

export function uniqueEmail(label = 'user'): string {
  return `${label}-${randomUUID()}@example.com`;
}
