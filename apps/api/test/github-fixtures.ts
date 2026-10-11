import type { FastifyInstance } from 'fastify';
import { authed, createAgentViaApi, createTestApp, signUp, startProject, testPrisma, type TestSession } from './helpers.ts';
import { type FakeGitHub, testToken } from './github.ts';

/** An app whose GitHub is `fake` (ADR 0018 tests). */
export function githubApp(fake: FakeGitHub, overrides: Record<string, string> = {}, options: { logStream?: NodeJS.WritableStream } = {}): Promise<FastifyInstance> {
  return createTestApp(overrides, { github: { fetch: fake.fetch }, ...(options.logStream ? { logStream: options.logStream as never } : {}) });
}

export const put = (app: FastifyInstance, session: { cookie: string }, url: string, payload: unknown) =>
  app.inject({ method: 'PUT', url: `/api/v1${url}`, headers: authed(session.cookie), payload: payload as object });
export const post = (app: FastifyInstance, session: { cookie: string }, url: string, payload?: unknown) =>
  app.inject({ method: 'POST', url: `/api/v1${url}`, headers: authed(session.cookie), ...(payload === undefined ? {} : { payload: payload as object }) });
export const get = (app: FastifyInstance, session: { cookie: string }, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });
export const del = (app: FastifyInstance, session: { cookie: string }, url: string) => app.inject({ method: 'DELETE', url: `/api/v1${url}`, headers: authed(session.cookie) });

let counter = 0;

/**
 * A signed-up organization connected to a fresh GitHub organization owner on `fake` (its own login and token, so tests
 * sharing one fake never collide).
 */
export async function connectedOrganization(app: FastifyInstance, fake: FakeGitHub, label = 'org'): Promise<{ owner: TestSession; login: string; token: string }> {
  counter += 1;
  const login = `acme-${label}-${process.pid}-${counter}`.slice(0, 39).replace(/-+$/, '');
  const token = testToken(`${login}-token`);
  fake.organization(login).user(`octo-${counter}`, token);
  const owner = await signUp(app, { organizationName: label });
  const response = await put(app, owner, '/github/connection', { owner: login, token });
  if (response.statusCode !== 200) throw new Error(`Connect failed (${response.statusCode}): ${response.body}`);
  return { owner, login, token };
}

/** An active project of the session's organization (a CEO agent is registered first when missing). */
export async function project(app: FastifyInstance, session: TestSession, name = 'Todo App!'): Promise<{ id: string }> {
  const ceo = await testPrisma.agent.findFirst({ where: { organizationId: session.organizationId, role: 'CEO' } });
  if (!ceo) await createAgentViaApi(app, session, 'CEO');
  return startProject(app, session, name);
}

/** Starts a coding run on the project (a BACKEND task with a running run), the point after which linking is refused. */
export async function startCoding(app: FastifyInstance, session: TestSession, projectId: string, status: 'running' | 'succeeded' = 'running'): Promise<{ taskId: string; runId: string }> {
  const existing = await testPrisma.agent.findFirst({ where: { organizationId: session.organizationId, role: 'BACKEND' } });
  const agentId = existing?.id ?? (await createAgentViaApi(app, session, 'BACKEND')).id;
  const agent = await testPrisma.agent.findUniqueOrThrow({ where: { id: agentId } });
  const task = await testPrisma.task.create({
    data: { organizationId: session.organizationId, projectId, title: 'Build the API', objective: 'o', assigneeRole: 'BACKEND', assigneeAgentId: agentId, status: status === 'running' ? 'running' : 'succeeded' },
  });
  const run = await testPrisma.agentRun.create({
    data: {
      organizationId: session.organizationId,
      projectId,
      taskId: task.id,
      agentId,
      agentConfigVersionId: agent.currentConfigVersionId!,
      attempt: 1,
      status,
      idempotencyKey: `task:${task.id}:1`,
      traceId: 't',
      model: 'claude-haiku-5-5',
      transport: 'fake',
    },
  });
  return { taskId: task.id, runId: run.id };
}
