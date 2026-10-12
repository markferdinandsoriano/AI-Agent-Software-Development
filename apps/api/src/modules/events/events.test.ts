import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createNotificationListener, type NotificationListener } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { errorResponseSchema, liveEventSchema } from '@aico/shared';
import {
  authed,
  createAgentViaApi,
  createMemberSession,
  createTestApp,
  login,
  signUp,
  startProject,
  testPrisma,
  type TestSession,
} from '../../../test/helpers.ts';
import { EventHub, type LiveEventSource } from './hub.ts';

interface Frame {
  event?: string;
  id?: string;
  data?: string;
  comment?: string;
  retry?: string;
}

/** A minimal SSE client over fetch: collects frames and lets a test wait for one. */
async function openStream(baseUrl: string, cookie: string | null, path = '/api/v1/events/stream') {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}${path}`, { headers: cookie ? { cookie } : {}, signal: controller.signal });
  const frames: Frame[] = [];
  let ended = false;
  let buffer = '';
  const reading = (async () => {
    if (!response.body || response.status !== 200) return;
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let index: number;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const frame: Frame = {};
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) frame.comment = line.slice(1).trim();
            else {
              const [field, ...rest] = line.split(':');
              (frame as Record<string, string>)[field!] = rest.join(':').trimStart();
            }
          }
          frames.push(frame);
        }
      }
    } catch {
      // aborted
    } finally {
      ended = true;
    }
  })();
  return {
    response,
    frames,
    get ended() {
      return ended;
    },
    async waitFor(predicate: (frame: Frame) => boolean, timeoutMs = 3_000): Promise<Frame | undefined> {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = frames.find(predicate);
        if (found || Date.now() > deadline) return found;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    async waitForEnd(timeoutMs = 3_000): Promise<boolean> {
      const deadline = Date.now() + timeoutMs;
      while (!ended && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      return ended;
    },
    async close() {
      controller.abort();
      await reading;
    },
  };
}
type Stream = Awaited<ReturnType<typeof openStream>>;

class FakeSource extends EventEmitter implements LiveEventSource {
  connected = true;
}

const streams: Stream[] = [];
afterEach(async () => {
  await Promise.all(streams.splice(0).map((s) => s.close()));
});

async function startApp(options: {
  source?: LiveEventSource;
  perSession?: number;
  perUser?: number;
  perOrganization?: number;
  perProcess?: number;
  revalidateMs?: number;
}) {
  let hub: EventHub | undefined;
  const app = await createTestApp(
    {},
    {
      events: (prisma) => {
        hub = new EventHub({
          source: options.source ?? listener,
          prisma,
          heartbeatMs: 100,
          revalidateMs: options.revalidateMs ?? 60_000,
          perSession: options.perSession ?? 10,
          perUser: options.perUser ?? 20,
          perOrganization: options.perOrganization ?? 100,
          perProcess: options.perProcess ?? 200,
        });
        return hub;
      },
    },
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const open = async (session: Pick<TestSession, 'cookie'> | null, path?: string) => {
    const stream = await openStream(baseUrl, session?.cookie ?? null, path);
    streams.push(stream);
    return stream;
  };
  return { app, hub: hub!, baseUrl, open };
}

let listener: NotificationListener;
let shared: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => {
  listener = createNotificationListener(TEST_DATABASE_URL);
  await listener.start();
  shared = await startApp({});
});
afterAll(async () => {
  await shared.app.close();
  await listener.close();
});

const isEvent = (type: string, match: Record<string, unknown> = {}) => (frame: Frame) =>
  frame.event === type && frame.data !== undefined && Object.entries(match).every(([k, v]) => (JSON.parse(frame.data!) as Record<string, unknown>)[k] === v);

describe('GET /events/stream', () => {
  it('requires a session (401 JSON, not a stream)', async () => {
    const stream = await shared.open(null);
    expect(stream.response.status).toBe(401);
    expect(errorResponseSchema.parse(await stream.response.json()).error.code).toBe('UNAUTHENTICATED');
  });

  it('streams committed changes of the session’s organization only, as id/event/data frames (AC-18, AC-19)', async () => {
    const a = await signUp(shared.app, { organizationName: 'A' });
    const b = await signUp(shared.app, { organizationName: 'B' });
    await createAgentViaApi(shared.app, a, 'CEO');
    await createAgentViaApi(shared.app, b, 'CEO');
    const aProject = await startProject(shared.app, a);
    const bProject = await startProject(shared.app, b);

    // The organization comes from the session; a query parameter cannot pick another one.
    const aStream = await shared.open(a, `/api/v1/events/stream?organizationId=${b.organizationId}`);
    const bStream = await shared.open(b);
    expect(aStream.response.status).toBe(200);
    expect(aStream.response.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(aStream.response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(aStream.response.headers.get('x-accel-buffering')).toBe('no');
    expect(await aStream.waitFor((f) => f.retry === '3000')).toBeDefined();

    const started = Date.now();
    const paused = await shared.app.inject({ method: 'POST', url: `/api/v1/projects/${aProject.id}/pause`, headers: authed(a.cookie) });
    expect(paused.statusCode).toBe(200);
    const frame = await aStream.waitFor(isEvent('project.status', { projectId: aProject.id, status: 'paused' }));
    expect(frame).toBeDefined();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(frame!.id).toMatch(/^\d+$/);
    expect(liveEventSchema.parse(JSON.parse(frame!.data!))).toMatchObject({ organizationId: a.organizationId, type: 'project.status' });

    await shared.app.inject({ method: 'POST', url: `/api/v1/projects/${bProject.id}/pause`, headers: authed(b.cookie) });
    expect(await bStream.waitFor(isEvent('project.status', { projectId: bProject.id }))).toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const aData = aStream.frames.map((f) => f.data ?? '').join('');
    expect(aData).not.toContain(b.organizationId);
    expect(aData).not.toContain(bProject.id);
    expect(bStream.frames.map((f) => f.data ?? '').join('')).not.toContain(aProject.id);
    expect(aData).not.toContain('Build a todo app');
  });

  it('sends a comment frame every heartbeat interval', async () => {
    const owner = await signUp(shared.app);
    const stream = await shared.open(owner);
    expect(await stream.waitFor((f) => f.comment === 'keepalive', 1_000)).toBeDefined();
  });

  it('caps streams per session (429) and frees a slot when one closes (AC-19)', async () => {
    const limited = await startApp({ perSession: 2, perProcess: 3 });
    try {
      const owner = await signUp(limited.app);
      const first = await limited.open(owner);
      await limited.open(owner);
      const third = await limited.open(owner);
      expect(third.response.status).toBe(429);
      expect(errorResponseSchema.parse(await third.response.json()).error).toMatchObject({
        code: 'RATE_LIMITED',
        details: { reason: 'stream_limit', cap: 'session', limit: 2 },
      });

      const other = await signUp(limited.app);
      expect((await limited.open(other)).response.status).toBe(200);
      // Process-wide cap (3) reached.
      const overProcess = await limited.open(await signUp(limited.app));
      expect(overProcess.response.status).toBe(429);
      expect(((await overProcess.response.json()) as { error: { details: unknown } }).error.details).toMatchObject({ cap: 'process', limit: 3 });

      await first.close();
      // The server sees the socket close asynchronously: poll against a deadline.
      const deadline = Date.now() + 3_000;
      while (limited.hub.size !== 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      expect(limited.hub.size).toBe(2);
      expect((await limited.open(owner)).response.status).toBe(200);
    } finally {
      await Promise.all(streams.splice(0).map((s) => s.close()));
      await limited.app.close();
    }
  });

  it('caps streams per user across sessions and per organization (sec M2)', async () => {
    const capped = await startApp({ perSession: 10, perUser: 2, perOrganization: 3 });
    try {
      const owner = await signUp(capped.app);
      const secondSession = await login(capped.app, owner.email);
      expect(secondSession.cookie).not.toBe(owner.cookie);
      expect((await capped.open(owner)).response.status).toBe(200);
      expect((await capped.open(secondSession)).response.status).toBe(200);
      const overUser = await capped.open(secondSession);
      expect(overUser.response.status).toBe(429);
      expect(errorResponseSchema.parse(await overUser.response.json()).error).toMatchObject({
        code: 'RATE_LIMITED',
        details: { reason: 'stream_limit', cap: 'user', limit: 2 },
      });

      const colleague = await createMemberSession(capped.app, owner.organizationId, 'VIEWER');
      expect((await capped.open(colleague)).response.status).toBe(200);
      const overOrganization = await capped.open(await createMemberSession(capped.app, owner.organizationId, 'ADMIN'));
      expect(overOrganization.response.status).toBe(429);
      expect(errorResponseSchema.parse(await overOrganization.response.json()).error.details).toMatchObject({ cap: 'organization', limit: 3 });
      // Another organization is unaffected.
      expect((await capped.open(await signUp(capped.app))).response.status).toBe(200);
    } finally {
      await Promise.all(streams.splice(0).map((s) => s.close()));
      await capped.app.close();
    }
  });

  it('closes the stream when the session is revoked, the membership removed or the organization switched (AC-20)', async () => {
    const quick = await startApp({ revalidateMs: 100 });
    try {
      const owner = await signUp(quick.app);
      const revoked = await quick.open(owner);
      const member = await createMemberSession(quick.app, owner.organizationId, 'ADMIN');
      const removed = await quick.open(member);
      const switcher = await createMemberSession(quick.app, owner.organizationId, 'VIEWER');
      const switched = await quick.open(switcher);
      await revoked.waitFor((f) => f.retry !== undefined);
      await removed.waitFor((f) => f.retry !== undefined);
      await switched.waitFor((f) => f.retry !== undefined);
      // The streams never slide the session (read-only revalidation).
      const before = await testPrisma.session.findFirstOrThrow({ where: { userId: member.userId } });

      await testPrisma.session.updateMany({ where: { userId: owner.userId }, data: { revokedAt: new Date() } });
      await testPrisma.membership.deleteMany({ where: { userId: member.userId } });
      const otherOrg = await testPrisma.organization.create({ data: { name: 'Other', slug: `other-${switcher.userId}` } });
      await testPrisma.membership.create({ data: { organizationId: otherOrg.id, userId: switcher.userId, role: 'OWNER' } });
      await testPrisma.session.updateMany({ where: { userId: switcher.userId }, data: { activeOrganizationId: otherOrg.id } });

      expect(await revoked.waitFor(isEvent('close', { reason: 'session_ended' }), 2_000)).toBeDefined();
      expect(await removed.waitFor(isEvent('close', { reason: 'membership_removed' }), 2_000)).toBeDefined();
      expect(await switched.waitFor(isEvent('close', { reason: 'organization_switched' }), 2_000)).toBeDefined();
      expect(await revoked.waitForEnd()).toBe(true);
      expect(await removed.waitForEnd()).toBe(true);
      const after = await testPrisma.session.findFirstOrThrow({ where: { id: before.id } });
      expect(after.lastUsedAt).toEqual(before.lastUsedAt);
      expect(after.expiresAt).toEqual(before.expiresAt);
    } finally {
      await Promise.all(streams.splice(0).map((s) => s.close()));
      await quick.app.close();
    }
  });

  it('sends resync after the LISTEN connection recovers, and 503 while it is down (AC-21)', async () => {
    const source = new FakeSource();
    const flaky = await startApp({ source });
    try {
      const owner = await signUp(flaky.app);
      const stream = await flaky.open(owner);
      await stream.waitFor((f) => f.retry !== undefined);
      source.connected = false;
      source.emit('disconnect', new Error('gone'));
      // Pages refetch as soon as the connection is lost, not only once it is back (sec suggestion).
      expect(await stream.waitFor((f) => f.event === 'resync')).toBeDefined();
      const resyncsBefore = stream.frames.filter((f) => f.event === 'resync').length;
      const refused = await flaky.open(owner);
      expect(refused.response.status).toBe(503);
      expect(errorResponseSchema.parse(await refused.response.json()).error.code).toBe('SERVICE_UNAVAILABLE');
      source.connected = true;
      source.emit('connect', { reconnect: true });
      await stream.waitFor((f) => f.event === 'resync' && stream.frames.filter((x) => x.event === 'resync').length > resyncsBefore);
      expect(stream.frames.filter((f) => f.event === 'resync').length).toBe(resyncsBefore + 1);
      // A malformed or foreign payload is dropped, a valid one delivered.
      source.emit('notification', 'not json');
      source.emit('notification', JSON.stringify({ v: 1, organizationId: owner.organizationId, type: 'task.output', at: new Date().toISOString() }));
      source.emit(
        'notification',
        JSON.stringify({ v: 1, organizationId: owner.organizationId, type: 'agent.status', agentId: owner.userId, status: 'suspended', at: new Date().toISOString() }),
      );
      expect(await stream.waitFor((f) => f.event === 'agent.status')).toBeDefined();
      expect(stream.frames.some((f) => f.event === 'task.output')).toBe(false);
    } finally {
      await Promise.all(streams.splice(0).map((s) => s.close()));
      await flaky.app.close();
    }
  });

  it('ends every stream on app.close(), well inside the shutdown budget (AC-21)', async () => {
    const closing = await startApp({});
    const owner = await signUp(closing.app);
    const open = [];
    for (let i = 0; i < 5; i++) open.push(await closing.open(owner));
    await Promise.all(open.map((s) => s.waitFor((f) => f.retry !== undefined)));
    const started = Date.now();
    await closing.app.close();
    expect(Date.now() - started).toBeLessThan(2_000);
    for (const stream of open) {
      expect(await stream.waitForEnd()).toBe(true);
      expect(stream.frames.some(isEvent('close', { reason: 'server_shutdown' }))).toBe(true);
    }
  });
});
