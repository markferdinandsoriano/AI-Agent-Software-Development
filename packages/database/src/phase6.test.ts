import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNotificationListener, createPrismaClient, ensureEnvironmentRow, type NotificationListener } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

/** Phase 6 schema (AC-1, AC-49): releases, environments, deployments, constraints, triggers, notifications, backfill. */
const prisma = createPrismaClient(TEST_DATABASE_URL);
let listener: NotificationListener;
const received: Record<string, unknown>[] = [];
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');

beforeAll(async () => {
  listener = createNotificationListener(TEST_DATABASE_URL, { minBackoffMs: 50, maxBackoffMs: 200 });
  listener.on('notification', (payload) => received.push(JSON.parse(payload) as Record<string, unknown>));
  const listening = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('LISTEN was not established within 15 s')), 15_000);
    listener.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await listener.start();
  await listening;
});
afterAll(async () => {
  await listener.close();
  await prisma.$disconnect();
});

async function waitFor<T>(read: () => T | undefined, timeoutMs = 15_000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const sha = (c: string) => c.repeat(40);
const image = `sha256:${'c'.repeat(64)}`;

async function graph() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
  const agentRow = await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: 'EL', role: 'ENGINEERING_LEAD' } });
  const version = await prisma.agentConfigVersion.create({
    data: { agentId: agentRow.id, organizationId: organization.id, version: 1, provider: 'anthropic', model: 'm', systemInstructions: 'x', capabilities: [], createdById: user.id },
  });
  const project = await prisma.project.create({ data: { organizationId: organization.id, name: 'P', brief: 'B', createdById: user.id } });
  const task = await prisma.task.create({ data: { organizationId: organization.id, projectId: project.id, title: 'Release the project', objective: 'o', assigneeRole: 'ENGINEERING_LEAD', kind: 'release' } });
  const run = await prisma.agentRun.create({
    data: {
      organizationId: organization.id,
      projectId: project.id,
      taskId: task.id,
      agentId: agentRow.id,
      agentConfigVersionId: version.id,
      attempt: 1,
      status: 'running',
      idempotencyKey: `task:${task.id}`,
      traceId: 't',
      model: 'm',
      transport: 'fake',
    },
  });
  const repository = await prisma.repository.create({ data: { organizationId: organization.id, projectId: project.id, provider: 'local', name: project.id, templateVersion: 3, status: 'ready' } });
  const release = (extra: Record<string, unknown> = {}) =>
    prisma.release.create({
      data: {
        organizationId: organization.id,
        projectId: project.id,
        repositoryId: repository.id,
        taskId: task.id,
        runId: run.id,
        version: '0.1.0',
        candidate: 1,
        tag: 'v0.1.0-rc.1',
        commitSha: sha('a'),
        policy: { v: 1 },
        changelog: { entries: [], totalCount: 0 },
        ...extra,
      },
    });
  return { organization, user, project, task, run, repository, release };
}

describe('Phase 6 schema (AC-1)', () => {
  it('allows one release task per project and keeps kind work by default', async () => {
    const g = await graph();
    await expect(
      prisma.task.create({ data: { organizationId: g.organization.id, projectId: g.project.id, title: 'Again', objective: 'o', assigneeRole: 'ENGINEERING_LEAD', kind: 'release' } }),
    ).rejects.toThrow();
    const work = await prisma.task.create({ data: { organizationId: g.organization.id, projectId: g.project.id, title: 'W', objective: 'o', assigneeRole: 'BACKEND' } });
    expect(work.kind).toBe('work');
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: g.organization.id } });
    expect(org.releasePolicy).toMatchObject({ v: 1, enabled: true, productionApproval: 'risk_accepted', maxFixRounds: 1 });
    expect(org.maxConcurrentRunsPerProject).toBe(2);
    expect(org.maxConcurrentRuns).toBeNull();
    await expect(prisma.organization.update({ where: { id: g.organization.id }, data: { maxConcurrentRunsPerProject: 9 } })).rejects.toThrow();
  });

  it('checks release values, uniqueness and terminal statuses', async () => {
    const g = await graph();
    const r1 = await g.release();
    await expect(g.release({ candidate: 1 })).rejects.toThrow(); // (projectId, version, candidate)
    await expect(g.release({ candidate: 2, tag: 'v0.1.0-rc.3' })).rejects.toThrow(); // tag must match
    await expect(g.release({ candidate: 2, tag: 'v0.1.0-rc.2', imageId: 'nope' })).rejects.toThrow();
    await expect(g.release({ candidate: 2, tag: 'v0.1.0-rc.2', status: 'released' })).rejects.toThrow(); // releasedAt and finalTag
    await prisma.release.update({ where: { id: r1.id }, data: { status: 'released', releasedAt: new Date(), finalTag: 'v0.1.0', imageId: image } });
    await expect(prisma.release.update({ where: { id: r1.id }, data: { status: 'superseded' } })).rejects.toThrow(/finished release/);
    // Retention may still record the image removal on a finished release.
    await prisma.release.update({ where: { id: r1.id }, data: { imageRemovedAt: new Date() } });
    const r2 = await g.release({ candidate: 2, tag: 'v0.1.0-rc.2' });
    await expect(prisma.release.update({ where: { id: r2.id }, data: { status: 'released', releasedAt: new Date(), finalTag: 'v0.1.0' } })).rejects.toThrow(); // released once
    await expect(prisma.release.delete({ where: { id: r2.id } })).rejects.toThrow();
  });

  it('Phase 7: keeps the provider a release waits for only while it waits for a usage window (REQ-47)', async () => {
    const g = await graph();
    const r = await g.release();
    const waiting = await prisma.release.update({ where: { id: r.id }, data: { phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' } });
    expect(waiting.waitingProvider).toBe('anthropic');
    const moved = await prisma.release.update({ where: { id: r.id }, data: { phase: 'reviewing' } });
    expect(moved.waitingProvider).toBeNull();
  });

  it('Phase 7 (CR-7): clears waitingProvider on every way out of waiting_for_usage_window, whichever code moves the release', async () => {
    const g = await graph();
    const r = await g.release();
    const wait = () => prisma.release.update({ where: { id: r.id }, data: { phase: 'waiting_for_usage_window', waitingProvider: 'openai' } });
    // Every other phase of the Release_values_check list (RELEASE_PHASES in @aico/shared), and no phase at all.
    const others = ['checks', 'packaging', 'deploying_staging', 'smoke', 'reviewing', 'fixing', 'awaiting_approval', 'waiting_for_window', 'waiting_for_capacity', 'deploying_production', 'finalizing', null] as const;
    for (const phase of others) {
      await wait();
      expect((await prisma.release.update({ where: { id: r.id }, data: { phase } })).waitingProvider).toBeNull();
    }
    // A bulk update (updateMany, raw SQL) and a status change that ends the phase.
    await wait();
    await prisma.release.updateMany({ where: { id: r.id }, data: { phase: 'reviewing' } });
    expect((await prisma.release.findUniqueOrThrow({ where: { id: r.id } })).waitingProvider).toBeNull();
    await wait();
    await prisma.$executeRaw`UPDATE "Release" SET status = 'cancelled', phase = NULL WHERE id = ${r.id}::uuid`;
    expect((await prisma.release.findUniqueOrThrow({ where: { id: r.id } })).waitingProvider).toBeNull();
    // An update that keeps the phase keeps the provider.
    const r2 = await g.release({ candidate: 2, tag: 'v0.1.0-rc.2' });
    await prisma.release.update({ where: { id: r2.id }, data: { phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' } });
    expect((await prisma.release.update({ where: { id: r2.id }, data: { fixRound: 1 } })).waitingProvider).toBe('anthropic');
    // An insert with a provider but another phase never keeps it.
    const r3 = await g.release({ candidate: 3, tag: 'v0.1.0-rc.3', phase: 'checks', waitingProvider: 'anthropic' });
    expect((await prisma.release.findUniqueOrThrow({ where: { id: r3.id } })).waitingProvider).toBeNull();
  });

  it('requires exactly one subject on check runs and the release trigger for releases', async () => {
    const g = await graph();
    const release = await g.release();
    const row = (extra: Record<string, unknown>) =>
      prisma.checkRun.create({
        data: {
          id: randomUUID(),
          organizationId: g.organization.id,
          projectId: g.project.id,
          runId: g.run.id,
          headSha: sha('a'),
          step: 'package',
          status: 'passed',
          trigger: 'release',
          durationMs: 1,
          logKey: `org/${g.organization.id}/project/${g.project.id}/check-log/${randomUUID()}.log`,
          logSha256: 'd'.repeat(64),
          logSizeBytes: 1,
          summary: 's',
          ...extra,
        },
      });
    await expect(row({})).rejects.toThrow(); // neither
    expect((await row({ releaseId: release.id })).step).toBe('package');
    await expect(row({ releaseId: release.id, trigger: 'initial' })).rejects.toThrow();
  });

  it('keeps environment ports unique, deployments single-running and single-pending, and terminal rows immutable', async () => {
    const g = await graph();
    const staging = await ensureEnvironmentRow(prisma, { organizationId: g.organization.id, projectId: g.project.id, name: 'staging' });
    expect(staging.created).toBe(true);
    expect((await ensureEnvironmentRow(prisma, { organizationId: g.organization.id, projectId: g.project.id, name: 'staging' })).id).toBe(staging.id);
    const production = await ensureEnvironmentRow(prisma, { organizationId: g.organization.id, projectId: g.project.id, name: 'production' });
    const env = await prisma.environment.findUniqueOrThrow({ where: { id: staging.id } });
    expect(env.networkName).toBe(`aico-env-${staging.id}`);
    expect(env).toMatchObject({ port: null, status: 'empty', health: 'unknown', desiredState: 'stopped' });
    const port = 20000 + Math.floor(Math.random() * 900);
    await prisma.environment.update({ where: { id: staging.id }, data: { port } });
    await expect(prisma.environment.update({ where: { id: production.id }, data: { port } })).rejects.toThrow();
    await expect(prisma.environment.update({ where: { id: production.id }, data: { port: 80 } })).rejects.toThrow();
    const release = await g.release({ imageId: image });
    const deployment = (status: string, extra: Record<string, unknown> = {}) =>
      prisma.deployment.create({
        data: { organizationId: g.organization.id, projectId: g.project.id, environmentId: staging.id, releaseId: release.id, action: 'deploy', trigger: 'release_pipeline', status: status as never, ...extra },
      });
    const running = await deployment('running');
    await expect(deployment('running')).rejects.toThrow();
    const approval = await prisma.approval.create({ data: { organizationId: g.organization.id, kind: 'production_release', subjectType: 'deployment', subjectId: randomUUID(), projectId: g.project.id, payload: {} } });
    await deployment('waiting');
    await expect(deployment('awaiting_approval', { approvalId: approval.id })).rejects.toThrow();
    await expect(deployment('queued', { action: 'stop' })).rejects.toThrow(); // stop has no release
    await expect(deployment('queued', { trigger: 'manual' })).rejects.toThrow(); // manual needs a requester
    await prisma.deployment.update({ where: { id: running.id }, data: { status: 'succeeded', finishedAt: new Date() } });
    await expect(prisma.deployment.update({ where: { id: running.id }, data: { phase: 'health' } })).rejects.toThrow(/finished deployment/);
    await expect(prisma.deployment.delete({ where: { id: running.id } })).rejects.toThrow();
  });

  it('rejects updates of release reviews and reports, and checks release defect rules', async () => {
    const g = await graph();
    const release = await g.release();
    const review = await prisma.releaseReview.create({
      data: { id: randomUUID(), organizationId: g.organization.id, projectId: g.project.id, releaseId: release.id, parentRunId: g.run.id, kind: 'qa_verification', candidate: 1, verdict: 'skipped', counts: {}, summary: '', skipReason: 'policy_off' },
    });
    await expect(prisma.releaseReview.update({ where: { id: review.id }, data: { summary: 'x' } })).rejects.toThrow();
    const report = await prisma.releaseReport.create({
      data: {
        id: randomUUID(),
        organizationId: g.organization.id,
        projectId: g.project.id,
        releaseId: release.id,
        version: 1,
        stage: 'final',
        documentKey: `org/${g.organization.id}/project/${g.project.id}/release-report/${randomUUID()}.json`,
        documentSha256: 'e'.repeat(64),
        documentSizeBytes: 10,
      },
    });
    await expect(prisma.releaseReport.delete({ where: { id: report.id } })).rejects.toThrow();
    const defect = (extra: Record<string, unknown>) =>
      prisma.defect.create({
        data: {
          organizationId: g.organization.id,
          projectId: g.project.id,
          repositoryId: g.repository.id,
          taskId: g.task.id,
          runId: g.run.id,
          source: 'smoke',
          severity: 'high',
          category: 'smoke',
          title: 'Smoke failed',
          description: '',
          recommendation: '',
          fingerprint: 'f'.repeat(64),
          blocking: true,
          remediable: true,
          ...extra,
        },
      });
    await expect(defect({})).rejects.toThrow(); // a release source needs its release
    expect((await defect({ releaseId: release.id })).source).toBe('smoke');
    await expect(defect({ releaseId: release.id, releaseReviewId: review.id })).rejects.toThrow(); // smoke has no review
    await expect(defect({ source: 'security_review', releaseId: release.id })).rejects.toThrow();
  });

  it('accepts the new run events and failure details', async () => {
    const g = await graph();
    await prisma.agentEvent.create({ data: { organizationId: g.organization.id, runId: g.run.id, traceId: 't', type: 'release.cut', payload: {} } });
    await prisma.agentRun.update({ where: { id: g.run.id }, data: { failureDetail: 'deploy_infrastructure' } });
    await expect(prisma.agentEvent.create({ data: { organizationId: g.organization.id, runId: g.run.id, traceId: 't', type: 'release.unknown', payload: {} } })).rejects.toThrow();
  });

  it('backfills Job.projectId from the task with the migration statement', async () => {
    const g = await graph();
    const job = await prisma.job.create({ data: { organizationId: g.organization.id, kind: 'run_task', payload: { taskId: g.task.id }, idempotencyKey: `t-${randomUUID()}` } });
    expect(job.projectId).toBeNull();
    const sql = readFileSync(path.join(migrationsDir, '20261011200100_phase6_delivery', 'migration.sql'), 'utf8');
    const backfill = /UPDATE "Job" j SET "projectId"[\s\S]*?;/.exec(sql)?.[0];
    expect(backfill).toBeDefined();
    await prisma.$executeRawUnsafe(backfill as string);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).projectId).toBe(g.project.id);
  });
});

describe('Phase 6 notifications (AC-49)', () => {
  it('notifies release, environment, deployment and release review changes with ids and statuses only', async () => {
    const g = await graph();
    const release = await g.release();
    const releaseEvent = await waitFor(() => received.find((e) => e.type === 'release.status' && e.releaseId === release.id));
    expect(releaseEvent).toMatchObject({ projectId: g.project.id, taskId: g.task.id, status: 'building' });
    await prisma.release.update({ where: { id: release.id }, data: { phase: 'packaging' } });
    expect(await waitFor(() => received.filter((e) => e.type === 'release.status' && e.releaseId === release.id)[1])).toBeDefined();
    const env = await ensureEnvironmentRow(prisma, { organizationId: g.organization.id, projectId: g.project.id, name: 'staging' });
    await prisma.environment.update({ where: { id: env.id }, data: { health: 'unhealthy' } });
    const envEvents = await waitFor(() => {
      const list = received.filter((e) => e.type === 'environment.status' && e.environmentId === env.id);
      return list.length >= 2 ? list : undefined;
    });
    expect(envEvents?.[1]).toMatchObject({ status: 'empty', projectId: g.project.id });
    const before = received.filter((e) => e.environmentId === env.id).length;
    await prisma.environment.update({ where: { id: env.id }, data: { healthCheckedAt: new Date(), consecutiveHealthFailures: 3 } });
    const deployment = await prisma.deployment.create({
      data: { organizationId: g.organization.id, projectId: g.project.id, environmentId: env.id, releaseId: release.id, action: 'deploy', trigger: 'reconcile', status: 'queued' },
    });
    const deploymentEvent = await waitFor(() => received.find((e) => e.type === 'deployment.status' && e.deploymentId === deployment.id));
    expect(deploymentEvent).toMatchObject({ environmentId: env.id, status: 'queued' });
    expect(Object.keys(deploymentEvent ?? {}).sort()).toEqual(['at', 'deploymentId', 'environmentId', 'organizationId', 'projectId', 'status', 'type', 'v']);
    // A health check without a change is not notified (only the deployment's own event).
    expect(received.filter((e) => e.type === 'environment.status' && e.environmentId === env.id)).toHaveLength(before);
    const review = await prisma.releaseReview.create({
      data: { id: randomUUID(), organizationId: g.organization.id, projectId: g.project.id, releaseId: release.id, parentRunId: g.run.id, kind: 'security_readiness', candidate: 1, verdict: 'skipped', counts: {}, summary: '', skipReason: 'policy_off' },
    });
    expect(await waitFor(() => received.find((e) => e.type === 'release_review.created' && e.reviewId === review.id))).toMatchObject({ releaseId: release.id, status: 'skipped' });
  });
});
