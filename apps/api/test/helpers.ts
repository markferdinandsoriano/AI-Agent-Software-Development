import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { createPrismaClient, type PrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, meResponseSchema, type MemberRole } from '@aico/shared';
import { buildApp } from '../src/app.ts';
import { type Env, loadEnv } from '../src/env.ts';
import { hashPassword } from '../src/modules/auth/password.ts';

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
  /** Capture structured log output. */
  logStream?: Writable;
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  options: TestAppOptions = {},
): Promise<FastifyInstance> {
  const app = await buildApp(
    {
      prisma: options.prisma ?? testPrisma,
      env: testEnv(overrides),
    },
    { logStream: options.logStream },
  );
  options.configure?.(app);
  await app.ready();
  return app;
}

export function uniqueEmail(label = 'user'): string {
  return `${label}-${randomUUID()}@example.com`;
}

export interface TestSession {
  cookie: string;
  userId: string;
  organizationId: string;
  email: string;
}

export function sessionCookie(response: LightMyRequestResponse): string {
  const cookie = response.cookies.find((c) => c.name === 'aico_session');
  if (!cookie) throw new Error(`No session cookie in response (${response.statusCode}): ${response.body}`);
  return `aico_session=${cookie.value}`;
}

export function authed(cookie: string): Record<string, string> {
  return { ...CLIENT_HEADERS, cookie };
}

export async function signUp(
  app: FastifyInstance,
  input: { name?: string; email?: string; organizationName?: string } = {},
): Promise<TestSession> {
  const email = input.email ?? uniqueEmail('owner');
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    headers: CLIENT_HEADERS,
    payload: {
      name: input.name ?? 'Test Owner',
      email,
      password: TEST_PASSWORD,
      organizationName: input.organizationName ?? 'Test Org',
    },
  });
  if (response.statusCode !== 201) throw new Error(`Signup failed (${response.statusCode}): ${response.body}`);
  const me = meResponseSchema.parse(response.json());
  if (!me.activeOrganization) throw new Error('Signup returned no active organization');
  return {
    cookie: sessionCookie(response),
    userId: me.user.id,
    organizationId: me.activeOrganization.organizationId,
    email: me.user.email,
  };
}

/** Creates a user directly in the database with a membership, then signs them in through the API. */
export async function createMemberSession(
  app: FastifyInstance,
  organizationId: string,
  role: MemberRole,
): Promise<TestSession> {
  const email = uniqueEmail(role.toLowerCase());
  const user = await testPrisma.user.create({
    data: { email, name: `Test ${role}`, passwordHash: await hashPassword(TEST_PASSWORD) },
  });
  await testPrisma.membership.create({ data: { organizationId, userId: user.id, role } });
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: CLIENT_HEADERS,
    payload: { email, password: TEST_PASSWORD },
  });
  if (response.statusCode !== 200) throw new Error(`Login failed (${response.statusCode}): ${response.body}`);
  return { cookie: sessionCookie(response), userId: user.id, organizationId, email };
}
