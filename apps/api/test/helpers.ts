import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FilesystemArtifactStore, readOnlyArtifactStore } from '@aico/artifact-store';
import type { Writable } from 'node:stream';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { testCredentialEnv } from '@aico/credentials/testing';
import { createPrismaClient, type PrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, meResponseSchema, type MemberRole, type QualityPolicyDto } from '@aico/shared';
import { TEST_CREDENTIAL_KEY_BASE64 } from '@aico/git-provider/testing';
import { buildApp } from '../src/app.ts';
import type { GitHubAccessOptions } from '../src/lib/github.ts';
import { noGitHub } from './github.ts';
import type { EventHub } from '../src/modules/events/hub.ts';
import { type Env, loadEnv } from '../src/env.ts';
import { hashPassword } from '../src/modules/auth/password.ts';

export const testPrisma = createPrismaClient(TEST_DATABASE_URL);
/** One store per test process, shared by the app under test and the test orchestrator (A-8: same root). */
export const testArtifactStore = new FilesystemArtifactStore({
  root: path.join(mkdtempSync(path.join(tmpdir(), 'aico-api-artifacts-')), 'artifacts-test'),
});
export const WEB_ORIGIN = 'http://localhost:4000';
export const TEST_PASSWORD = 'correct horse battery staple';
export const CLIENT_HEADERS = { [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE };

export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    WEB_ORIGIN,
    LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_MAX: '1000',
    // C-14: the fixed public test key; pass INTEGRATION_CREDENTIALS_KEY: '' to run without one.
    ...testCredentialEnv(),
    // ADR 0020: the fixed test key (overridable with '' to test a missing key). S4: refused in production, so a
    // production-mode test app gets none unless it passes its own.
    ...(overrides.NODE_ENV === 'production' ? {} : { GIT_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY_BASE64 }),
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
  /** Live updates hub (SSE tests); built with the app's database client. */
  events?: (prisma: PrismaClient) => EventHub;
  /** ADR 0020: a fake GitHub at the fetch layer. Without it any GitHub call throws (never the network). */
  github?: GitHubAccessOptions;
}

export async function createTestApp(
  overrides: Record<string, string> = {},
  options: TestAppOptions = {},
): Promise<FastifyInstance> {
  const prisma = options.prisma ?? testPrisma;
  const app = await buildApp(
    {
      prisma,
      env: testEnv(overrides),
      // As in server.ts: the app only ever gets the reader.
      artifactStore: readOnlyArtifactStore(testArtifactStore),
      ...(options.events ? { events: options.events(prisma) } : {}),
      github: { fetch: noGitHub, ...options.github },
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

/** Signs an existing user in again: a second, independent session. */
export async function login(app: FastifyInstance, email: string): Promise<{ cookie: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: CLIENT_HEADERS,
    payload: { email, password: TEST_PASSWORD },
  });
  if (response.statusCode !== 200) throw new Error(`Login failed (${response.statusCode}): ${response.body}`);
  return { cookie: sessionCookie(response) };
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

const agentConfig = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  systemInstructions: 'Do the work.',
  capabilities: [],
  maxTokensPerRun: null,
};

/** Creates an agent through the API in the default department for its role. */
export async function createAgentViaApi(
  app: FastifyInstance,
  session: TestSession,
  role: 'CEO' | 'BUSINESS_ANALYST' | 'PRODUCT_MANAGER' | 'ENGINEERING_LEAD' | 'UI_UX' | 'FRONTEND' | 'BACKEND' | 'SECURITY' | 'QA',
  overrides: { name?: string; maxTokensPerRun?: number | null; provider?: 'anthropic' | 'openai'; model?: string } = {},
): Promise<{ id: string; departmentId: string }> {
  const departments = (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(session.cookie) })).json() as {
    items: { id: string; name: string }[];
  };
  const departmentName = {
    CEO: 'Executive Office',
    BUSINESS_ANALYST: 'Business Analysis',
    PRODUCT_MANAGER: 'Product Management',
    ENGINEERING_LEAD: 'Engineering',
    UI_UX: 'UI/UX',
    FRONTEND: 'Frontend Development',
    BACKEND: 'Backend Development',
    SECURITY: 'Security Engineering',
    QA: 'Quality Assurance',
  }[role];
  const department = departments.items.find((d) => d.name === departmentName) ?? departments.items[0]!;
  const { name, ...config } = overrides;
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/agents',
    headers: authed(session.cookie),
    payload: { name: name ?? role, role, departmentId: department.id, config: { ...agentConfig, ...config } },
  });
  if (response.statusCode !== 201) throw new Error(`Agent creation failed (${response.statusCode}): ${response.body}`);
  return response.json() as { id: string; departmentId: string };
}

/** The Phase 3 planning team: CEO, Business Analyst, Product Manager and Engineering Lead (C-9). */
export async function registerPlanningTeam(app: FastifyInstance, session: TestSession): Promise<void> {
  for (const role of ['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD'] as const) await createAgentViaApi(app, session, role);
}

/**
 * The engineering team: UI/UX, frontend and backend agents, and from Phase 5 the security and QA agents (QA writes the
 * test plan every coding task depends on; both review every pull request).
 */
export async function registerEngineeringTeam(app: FastifyInstance, session: TestSession): Promise<void> {
  for (const role of ['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const) await createAgentViaApi(app, session, role);
}

/** Sets organization settings directly (tests that predate or bypass PATCH /organization/settings). */
export async function setOrganization(
  organizationId: string,
  data: { requirePlanApproval?: boolean; qualityPolicy?: QualityPolicyDto },
): Promise<void> {
  await testPrisma.organization.update({ where: { id: organizationId }, data });
}

/** POST /projects as the session; returns the project id and its root task id. */
export async function startProject(app: FastifyInstance, session: TestSession, name = 'Todo app'): Promise<{ id: string; rootTaskId: string }> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: authed(session.cookie),
    payload: { name, brief: 'Build a todo app.' },
  });
  if (response.statusCode !== 201) throw new Error(`Project creation failed (${response.statusCode}): ${response.body}`);
  const project = response.json() as { id: string; tasks: { id: string }[] };
  return { id: project.id, rootTaskId: project.tasks[0]!.id };
}
