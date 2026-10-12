import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNotificationListener, createPrismaClient, type NotificationListener } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

/** Phase 5 schema (AC-1, AC-3, AC-50): nested runs, reviews, defects, audits, constraints, triggers and notifications. */
const prisma = createPrismaClient(TEST_DATABASE_URL);
let listener: NotificationListener;
const received: Record<string, unknown>[] = [];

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

async function graph() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
  const agent = async (role: 'BACKEND' | 'SECURITY' | 'QA') => {
    const row = await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: role, role } });
    const version = await prisma.agentConfigVersion.create({
      data: { agentId: row.id, organizationId: organization.id, version: 1, provider: 'anthropic', model: 'm', systemInstructions: 'x', capabilities: [], createdById: user.id },
    });
    return { id: row.id, versionId: version.id };
  };
  const be = await agent('BACKEND');
  const sec = await agent('SECURITY');
  const project = await prisma.project.create({ data: { organizationId: organization.id, name: 'P', brief: 'B', createdById: user.id } });
  const task = await prisma.task.create({
    data: { organizationId: organization.id, projectId: project.id, title: 'Secret title', objective: 'o', assigneeRole: 'BACKEND', outputSchemaId: 'engineer.code_change' },
  });
  const runData = (agentRef: { id: string; versionId: string }, extra: Record<string, unknown> = {}) => ({
    organizationId: organization.id,
    projectId: project.id,
    taskId: task.id,
    agentId: agentRef.id,
    agentConfigVersionId: agentRef.versionId,
    attempt: 1,
    status: 'running' as const,
    idempotencyKey: `task:${task.id}`,
    traceId: 'a'.repeat(32),
    model: 'm',
    transport: 'fake',
    ...extra,
  });
  const run = await prisma.agentRun.create({ data: runData(be) });
  const repository = await prisma.repository.create({
    data: { organizationId: organization.id, projectId: project.id, provider: 'local', name: project.id, templateVersion: 2 },
  });
  const pullRequest = await prisma.pullRequest.create({
    data: {
      organizationId: organization.id, projectId: project.id, repositoryId: repository.id, taskId: task.id, runId: run.id, attempt: 1,
      number: 1, branch: 'task/api-1', title: 'Secret title', headSha: sha('a'), baseSha: sha('b'), body: 'Secret body',
      codeChange: { summary: 's', approach: 'a', testsAdded: [], followUps: [] }, phase: 'reviewing', reviewedHeadSha: sha('a'),
      gatePolicy: { v: 1, lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 },
    },
  });
  return { organization, user, project, task, run, repository, pullRequest, be, sec, runData };
}

type Graph = Awaited<ReturnType<typeof graph>>;

function review(g: Graph, overrides: Record<string, unknown> = {}) {
  const id = randomUUID();
  return {
    id, organizationId: g.organization.id, projectId: g.project.id, pullRequestId: g.pullRequest.id, runId: null as string | null,
    parentRunId: g.run.id, kind: 'security' as const, round: 0, headSha: sha('a'), verdict: 'skipped' as const,
    counts: { critical: 0, high: 0, medium: 0, low: 0 }, summary: '', skipReason: 'docs_only' as const,
    ...overrides,
  };
}

function defect(g: Graph, overrides: Record<string, unknown> = {}) {
  return {
    organizationId: g.organization.id, projectId: g.project.id, repositoryId: g.repository.id, taskId: g.task.id, pullRequestId: g.pullRequest.id,
    runId: g.run.id, source: 'security_review' as const, severity: 'high' as const, category: 'injection', title: 'Secret finding',
    description: 'd', recommendation: 'r', fingerprint: randomUUID().replace(/-/g, '').repeat(2), blocking: true, remediable: true,
    ...overrides,
  };
}

describe('Phase 5 schema (AC-1)', () => {
  it('has the new defaults and accepts the new enum values', async () => {
    const g = await graph();
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: g.organization.id } });
    expect(org.qualityPolicy).toEqual({ v: 1, lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 });
    expect(g.pullRequest.remediationRounds).toBe(0);
    await expect(prisma.agentRun.update({ where: { id: g.run.id }, data: { status: 'needs_input', failureDetail: 'review_unavailable' } })).resolves.toBeDefined();
    await expect(prisma.agentRun.update({ where: { id: g.run.id }, data: { failureDetail: 'review_invalid' } })).resolves.toBeDefined();
    await expect(prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { phase: 'awaiting_decision' } })).resolves.toBeDefined();
    await expect(
      prisma.approval.create({ data: { organizationId: g.organization.id, kind: 'quality_gate', subjectType: 'task', subjectId: g.task.id, projectId: g.project.id, payload: {} } }),
    ).resolves.toBeDefined();
    await expect(prisma.agentEvent.create({ data: { organizationId: g.organization.id, runId: g.run.id, traceId: g.run.traceId, type: 'gate.decided' } })).resolves.toBeDefined();
    await expect(prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { remediationRounds: 4 } })).rejects.toThrow(/PullRequest_values_check/);
    await expect(prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { reviewedHeadSha: 'nope' } })).rejects.toThrow(/PullRequest_values_check/);
  });

  it('keeps one top-level run per attempt; review runs share (taskId, attempt) and are unique per (parent, purpose, round)', async () => {
    const g = await graph();
    await expect(prisma.agentRun.create({ data: g.runData(g.be) })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.agentRun.create({ data: g.runData(g.be, { attempt: 2, parentRunId: g.run.id }) })).rejects.toThrow(/AgentRun_phase5_check/);
    await expect(prisma.agentRun.create({ data: g.runData(g.sec, { purpose: 'security_review' }) })).rejects.toThrow(/AgentRun_phase5_check/);
    const nested = await prisma.agentRun.create({ data: g.runData(g.sec, { purpose: 'security_review', parentRunId: g.run.id }) });
    expect(nested).toMatchObject({ taskId: g.task.id, attempt: 1, round: 0 });
    await expect(prisma.agentRun.create({ data: g.runData(g.sec, { purpose: 'security_review', parentRunId: g.run.id }) })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.agentRun.create({ data: g.runData(g.sec, { purpose: 'security_review', parentRunId: g.run.id, round: 1 }) })).resolves.toBeDefined();
    await expect(prisma.agentRun.create({ data: g.runData(g.sec, { purpose: 'qa_review', parentRunId: g.run.id }) })).resolves.toBeDefined();
  });

  it('allows nullable timeouts only together and for check runs without a sandbox', async () => {
    const g = await graph();
    const id = randomUUID();
    const base = {
      id, organizationId: g.organization.id, projectId: g.project.id, pullRequestId: g.pullRequest.id, runId: g.run.id, headSha: sha('a'),
      step: 'secrets' as const, status: 'passed' as const, trigger: 'remediation', durationMs: 1, exitCode: null,
      logKey: `org/${g.organization.id}/project/${g.project.id}/check-log/${id}.log`, logSha256: 'c'.repeat(64), logSizeBytes: 3, summary: 'ok',
    };
    await expect(prisma.checkRun.create({ data: { ...base, timeoutSeconds: 300 } })).rejects.toThrow(/CheckRun_step_limit_check/);
    await expect(prisma.checkRun.create({ data: base })).resolves.toBeDefined();
    const skipped = randomUUID();
    await expect(
      prisma.checkRun.create({ data: { ...base, id: skipped, logKey: `org/${g.organization.id}/project/${g.project.id}/check-log/${skipped}.log`, step: 'lint', status: 'skipped', trigger: 'resumed' } }),
    ).resolves.toBeDefined();
  });
});

describe('reviews, defects and audits (AC-3)', () => {
  it('keeps reviews append-only; skipped rows have no run and no document; errors no document', async () => {
    const g = await graph();
    const reviewRun = await prisma.agentRun.create({ data: g.runData(g.sec, { purpose: 'security_review', parentRunId: g.run.id }) });
    const skipped = await prisma.pullRequestReview.create({ data: review(g) });
    await expect(prisma.pullRequestReview.update({ where: { id: skipped.id }, data: { summary: 'x' } })).rejects.toThrow(/append-only/);
    await expect(prisma.pullRequestReview.delete({ where: { id: skipped.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE "PullRequestReview" CASCADE')).rejects.toThrow(/append-only/);
    await expect(prisma.pullRequestReview.create({ data: review(g, { runId: reviewRun.id }) })).rejects.toThrow(/PullRequestReview_values_check/);
    await expect(prisma.pullRequestReview.create({ data: review(g, { verdict: 'error', skipReason: null, runId: reviewRun.id }) })).resolves.toBeDefined();
    const id = randomUUID();
    const documented = { verdict: 'passed', skipReason: null, runId: reviewRun.id, documentSha256: 'd'.repeat(64), documentSizeBytes: 10 };
    await expect(prisma.pullRequestReview.create({ data: review(g, { ...documented, id, documentKey: `org/${g.organization.id}/project/${g.project.id}/artifact/${id}.json` }) })).rejects.toThrow(
      /PullRequestReview_values_check/,
    );
    await expect(prisma.pullRequestReview.create({ data: review(g, { ...documented, id, documentKey: `org/${g.organization.id}/project/${g.project.id}/review/${id}.json` }) })).resolves.toBeDefined();
    await expect(prisma.pullRequestReview.create({ data: review(g, { verdict: 'passed', skipReason: null, runId: reviewRun.id }) })).rejects.toThrow(/PullRequestReview_values_check/);
  });

  it('keeps audit results append-only and well-formed', async () => {
    const g = await graph();
    const id = randomUUID();
    const row = {
      id, organizationId: g.organization.id, repositoryId: g.repository.id, lockfileSha256: 'e'.repeat(64), status: 'passed' as const,
      advisories: [], counts: {}, logKey: `org/${g.organization.id}/project/${g.project.id}/audit/${id}.json`, logSha256: 'f'.repeat(64), logSizeBytes: 2,
    };
    const created = await prisma.dependencyAudit.create({ data: row });
    await expect(prisma.dependencyAudit.update({ where: { id: created.id }, data: { status: 'failed' } })).rejects.toThrow(/append-only/);
    await expect(prisma.dependencyAudit.delete({ where: { id: created.id } })).rejects.toThrow(/append-only/);
    const other = randomUUID();
    await expect(
      prisma.dependencyAudit.create({ data: { ...row, id: other, logKey: `org/${g.organization.id}/project/${g.project.id}/audit/${other}.json`, advisories: Array.from({ length: 201 }, () => ({})) } }),
    ).rejects.toThrow(/DependencyAudit_values_check/);
  });

  it('validates defects, keeps resolved ones terminal, and audit defects unique per repository and fingerprint', async () => {
    const g = await graph();
    await expect(prisma.defect.create({ data: defect(g, { cwe: 'cwe-1' }) })).rejects.toThrow(/Defect_values_check/);
    await expect(prisma.defect.create({ data: defect(g, { fingerprint: 'x' }) })).rejects.toThrow(/Defect_values_check/);
    await expect(prisma.defect.create({ data: defect(g, { line: 0 }) })).rejects.toThrow(/Defect_values_check/);
    await expect(prisma.defect.create({ data: defect(g, { title: 'x'.repeat(201) }) })).rejects.toThrow(/Defect_values_check/);
    await expect(prisma.defect.create({ data: defect(g, { source: 'audit' }) })).rejects.toThrow(/Defect_values_check/);
    await expect(prisma.defect.create({ data: defect(g, { status: 'fixed' }) })).rejects.toThrow(/Defect_values_check/);
    const open = await prisma.defect.create({ data: defect(g) });
    await prisma.defect.update({ where: { id: open.id }, data: { status: 'accepted', resolvedAt: new Date(), resolvedById: g.user.id, resolutionReason: 'ok' } });
    await expect(prisma.defect.update({ where: { id: open.id }, data: { status: 'open', resolvedAt: null } })).rejects.toThrow(/cannot change status/);
    await expect(prisma.defect.update({ where: { id: open.id }, data: { status: 'fixed' } })).rejects.toThrow(/cannot change status/);
    await expect(prisma.defect.delete({ where: { id: open.id } })).rejects.toThrow(/append-only/);
    const audit = defect(g, { source: 'audit', remediable: false, fingerprint: 'a'.repeat(64) });
    await prisma.defect.create({ data: audit });
    await expect(prisma.defect.create({ data: { ...audit, pullRequestId: null } })).rejects.toMatchObject({ code: 'P2002' });
    // The same fingerprint from another source is not an audit duplicate.
    await expect(prisma.defect.create({ data: defect(g, { fingerprint: 'a'.repeat(64) }) })).resolves.toBeDefined();
  });

  it('a pull request closed without merging makes its open non-audit defects obsolete', async () => {
    const g = await graph();
    const reviewDefect = await prisma.defect.create({ data: defect(g) });
    const secret = await prisma.defect.create({ data: defect(g, { source: 'secrets', severity: 'low', blocking: false, ruleId: 'credential_assignment', preview: '(24 chars)' }) });
    const audit = await prisma.defect.create({ data: defect(g, { source: 'audit', remediable: false }) });
    const accepted = await prisma.defect.create({ data: defect(g) });
    await prisma.defect.update({ where: { id: accepted.id }, data: { status: 'accepted', resolvedAt: new Date() } });
    await prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { status: 'closed', closedReason: 'gate_rejected', closedAt: new Date(), phase: null } });
    const statuses = await prisma.defect.findMany({ where: { id: { in: [reviewDefect.id, secret.id, audit.id, accepted.id] } }, select: { id: true, status: true, resolvedAt: true } });
    const by = new Map(statuses.map((s) => [s.id, s]));
    expect(by.get(reviewDefect.id)).toMatchObject({ status: 'obsolete', resolvedAt: expect.any(Date) });
    expect(by.get(secret.id)?.status).toBe('obsolete');
    expect(by.get(audit.id)).toMatchObject({ status: 'open', resolvedAt: null });
    expect(by.get(accepted.id)?.status).toBe('accepted');
  });

  it('backfills nothing new: approvals of every kind carry their project', async () => {
    const g = await graph();
    // projectId is NOT NULL with a foreign key.
    await expect(
      prisma.$executeRawUnsafe(`INSERT INTO "Approval" (id, "organizationId", kind, "subjectType", "subjectId", payload, "updatedAt") VALUES (gen_random_uuid(), '${g.organization.id}', 'project_plan', 'project', '${g.project.id}', '{}', now())`),
    ).rejects.toThrow(/projectId/);
  });
});

describe('Phase 5 notifications (AC-50)', () => {
  it('notifies defect.status on insert and status change and review.created on insert, with ids and status only', async () => {
    const g = await graph();
    const forProject = () => received.filter((event) => event.projectId === g.project.id);
    const created = await prisma.defect.create({ data: defect(g) });
    const first = await waitFor(() => forProject().find((e) => e.type === 'defect.status'));
    expect(first).toEqual({
      v: 1, organizationId: g.organization.id, type: 'defect.status', projectId: g.project.id, pullRequestId: g.pullRequest.id, taskId: g.task.id,
      defectId: created.id, status: 'open', at: expect.any(String),
    });
    await prisma.defect.update({ where: { id: created.id }, data: { status: 'fixed', resolvedAt: new Date() } });
    expect(await waitFor(() => forProject().find((e) => e.type === 'defect.status' && e.status === 'fixed'))).toMatchObject({ defectId: created.id });
    const row = review(g);
    await prisma.pullRequestReview.create({ data: row });
    expect(await waitFor(() => forProject().find((e) => e.type === 'review.created'))).toEqual({
      v: 1, organizationId: g.organization.id, type: 'review.created', projectId: g.project.id, pullRequestId: g.pullRequest.id, taskId: g.task.id,
      reviewId: row.id, status: 'skipped', at: expect.any(String),
    });
    const approval = await prisma.approval.create({
      data: { organizationId: g.organization.id, kind: 'quality_gate', subjectType: 'task', subjectId: g.task.id, projectId: g.project.id, payload: {} },
    });
    expect(await waitFor(() => forProject().find((e) => e.type === 'approval.status'))).toMatchObject({ approvalId: approval.id, taskId: g.task.id, status: 'pending' });
    expect(JSON.stringify(received)).not.toMatch(/Secret (title|body|finding)/);
  });
});

describe('Phase 5 review fixes (S5-3, S5-6, P-9)', () => {
  it('an audit fingerprint is unique among open, accepted and won’t-fix defects; a fixed or obsolete one may reappear as a new open defect', async () => {
    const g = await graph();
    const fingerprint = randomUUID().replace(/-/g, '').repeat(2);
    const audit = (extra: Record<string, unknown> = {}) => defect(g, { source: 'audit', remediable: false, fingerprint, ...extra });
    const first = await prisma.defect.create({ data: audit() });
    await expect(prisma.defect.create({ data: audit() })).rejects.toMatchObject({ code: 'P2002' });
    await prisma.defect.update({ where: { id: first.id }, data: { status: 'fixed', resolvedAt: new Date() } });
    const second = await prisma.defect.create({ data: audit() });
    await prisma.defect.update({ where: { id: second.id }, data: { status: 'accepted', resolvedAt: new Date(), resolutionReason: 'ok' } });
    // An accepted one suppresses: no open duplicate may exist next to it.
    await expect(prisma.defect.create({ data: audit() })).rejects.toMatchObject({ code: 'P2002' });
    const fingerprint2 = randomUUID().replace(/-/g, '').repeat(2);
    const wontFix = await prisma.defect.create({ data: defect(g, { source: 'audit', remediable: false, fingerprint: fingerprint2 }) });
    await prisma.defect.update({ where: { id: wontFix.id }, data: { status: 'wont_fix', resolvedAt: new Date(), resolutionReason: 'no' } });
    await expect(prisma.defect.create({ data: defect(g, { source: 'audit', remediable: false, fingerprint: fingerprint2 }) })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('every repository gets its own random 64-hex secret fingerprint salt', async () => {
    const a = await graph();
    const b = await graph();
    const salts = await prisma.repository.findMany({ where: { id: { in: [a.repository.id, b.repository.id] } }, select: { secretSalt: true } });
    expect(salts.map((r) => r.secretSalt)).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(salts[0]!.secretSalt).not.toBe(salts[1]!.secretSalt);
    await expect(prisma.repository.update({ where: { id: a.repository.id }, data: { secretSalt: 'short' } })).rejects.toThrow(/Repository_secret_salt_check/);
  });

  it('notifies defect.status once per statement and (pull request, status), with defectId only when one row changed', async () => {
    const g = await graph();
    const other = await prisma.pullRequest.create({
      data: {
        organizationId: g.organization.id, projectId: g.project.id, repositoryId: g.repository.id, taskId: g.task.id, runId: g.run.id, attempt: 2,
        number: 2, branch: 'task/api-2', title: 't', headSha: sha('c'), baseSha: sha('b'), body: '', codeChange: { summary: 's', approach: 'a', testsAdded: [], followUps: [] },
      },
    });
    const events = () => received.filter((event) => event.projectId === g.project.id && event.type === 'defect.status');
    await prisma.defect.createMany({ data: [defect(g), defect(g), defect(g), defect(g, { pullRequestId: other.id })] });
    await waitFor(() => (events().length >= 2 ? true : undefined));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const inserted = events();
    expect(inserted).toHaveLength(2);
    expect(inserted.find((e) => e.pullRequestId === g.pullRequest.id)).toEqual({
      v: 1, organizationId: g.organization.id, type: 'defect.status', projectId: g.project.id, pullRequestId: g.pullRequest.id, taskId: g.task.id, status: 'open', at: expect.any(String),
    });
    const single = inserted.find((e) => e.pullRequestId === other.id);
    const otherDefect = await prisma.defect.findFirstOrThrow({ where: { pullRequestId: other.id } });
    expect(single).toMatchObject({ defectId: otherDefect.id, status: 'open' });
    received.length = 0;
    // Two rows to fixed in one statement: one event without defectId; an update that changes no status: none.
    const two = await prisma.defect.findMany({ where: { pullRequestId: g.pullRequest.id }, take: 2, select: { id: true } });
    await prisma.defect.updateMany({ where: { id: { in: two.map((d) => d.id) } }, data: { status: 'fixed', resolvedAt: new Date() } });
    await prisma.defect.updateMany({ where: { pullRequestId: g.pullRequest.id, status: 'open' }, data: { title: 'renamed' } });
    await waitFor(() => (events().length >= 1 ? true : undefined));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(events()).toEqual([expect.objectContaining({ pullRequestId: g.pullRequest.id, status: 'fixed' })]);
    expect(events()[0]).not.toHaveProperty('defectId');
  });
});
