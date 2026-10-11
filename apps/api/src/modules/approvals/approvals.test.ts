import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { approvalListResponseSchema, approvalSchema, auditLogListResponseSchema, errorResponseSchema } from '@aico/shared';
import {
  authed,
  createAgentViaApi,
  createMemberSession,
  createTestApp,
  registerPlanningTeam,
  signUp,
  startProject,
  testPrisma,
  type TestSession,
} from '../../../test/helpers.ts';
import { FakeTransport } from '@aico/agent-runtime';
import { planningOnly } from '@aico/orchestration/testing';
import { runProjectWork } from '../../../test/orchestration.ts';
import { gatedProject } from '../../../test/phase5.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

/** A new organization (plan approval on by default) whose CEO has proposed a plan. */
async function proposedPlan() {
  const owner = await signUp(app);
  await registerPlanningTeam(app, owner);
  const project = await startProject(app, owner);
  await runProjectWork(project.id);
  const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: project.id } });
  return { owner, project, approvalId: approval.id };
}

const decide = (session: TestSession, id: string, decision: 'approve' | 'reject', payload?: unknown) =>
  app.inject({ method: 'POST', url: `/api/v1/approvals/${id}/${decision}`, headers: authed(session.cookie), ...(payload ? { payload } : {}) });

describe('GET /approvals', () => {
  it('lists pending first with the plan snapshot and the pending count', async () => {
    const { owner, project, approvalId } = await proposedPlan();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await app.inject({ method: 'GET', url: '/api/v1/approvals', headers: authed(viewer.cookie) });
    expect(response.statusCode).toBe(200);
    const page = approvalListResponseSchema.parse(response.json());
    expect(page.pendingCount).toBe(1);
    expect(page.items[0]).toMatchObject({
      id: approvalId,
      kind: 'project_plan',
      status: 'pending',
      project: { id: project.id, name: 'Todo app', status: 'active' },
      decidedBy: null,
      payload: {
        summary: expect.any(String),
        tasks: [
          { role: 'ENGINEERING_LEAD', runnable: true, dependsOn: ['requirements', 'backlog'] },
          { role: 'PRODUCT_MANAGER', runnable: true, dependsOn: ['requirements'] },
          { role: 'BUSINESS_ANALYST', runnable: true, dependsOn: [] },
        ],
      },
    });
    const badge = approvalListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/approvals?limit=1&status=pending', headers: authed(viewer.cookie) })).json(),
    );
    expect(badge).toMatchObject({ pendingCount: 1, items: [{ id: approvalId }] });
  });

  it('orders pending (oldest first) before decided (newest first) across pages', async () => {
    const owner = await signUp(app);
    await createAgentViaApi(app, owner, 'CEO');
    await createAgentViaApi(app, owner, 'BUSINESS_ANALYST');
    const ids: string[] = [];
    for (const name of ['A', 'B', 'C']) {
      const project = await startProject(app, owner, name);
      await runProjectWork(project.id);
      ids.push((await testPrisma.approval.findFirstOrThrow({ where: { subjectId: project.id } })).id);
    }
    await decide(owner, ids[0]!, 'approve');
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `?limit=1&cursor=${cursor}` : '?limit=1';
      const page = approvalListResponseSchema.parse((await app.inject({ method: 'GET', url: `/api/v1/approvals${query}`, headers: authed(owner.cookie) })).json());
      seen.push(...page.items.map((a) => a.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([ids[1], ids[2], ids[0]]);
  });
});

describe('POST /approvals/:id/approve and /reject', () => {
  it('approves once (idempotent), records the decider, queues the work (AC-7, AC-9)', async () => {
    const { owner, project, approvalId } = await proposedPlan();
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const response = await decide(admin, approvalId, 'approve');
    expect(response.statusCode, response.body).toBe(200);
    expect(approvalSchema.parse(response.json())).toMatchObject({
      status: 'approved',
      decidedBy: { id: admin.userId },
      decidedAt: expect.any(String),
      reason: null,
    });
    expect((await decide(admin, approvalId, 'approve')).statusCode).toBe(200);
    const approvedAudits = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'approval.approved' } });
    expect(approvedAudits).toHaveLength(1);
    expect(approvedAudits[0]!.metadata).toMatchObject({ projectId: project.id, projectName: 'Todo app' });
    const ba = await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    expect(ba.status).toBe('queued');

    const opposite = await decide(admin, approvalId, 'reject', { reason: 'Changed my mind' });
    expect(opposite.statusCode).toBe(409);
    expect(errorResponseSchema.parse(opposite.json()).error).toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED', details: { status: 'approved' } });

    await runProjectWork(project.id, new FakeTransport({ respond: planningOnly() }));
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
  });

  it('rejects with a reason, cancelling the plan and completing the project (AC-8)', async () => {
    const { owner, project, approvalId } = await proposedPlan();
    for (const payload of [{}, { reason: '   ' }, { reason: 'x'.repeat(1001) }]) {
      expect((await decide(owner, approvalId, 'reject', payload)).statusCode).toBe(400);
    }
    const response = await decide(owner, approvalId, 'reject', { reason: '  Too broad for a first release  ' });
    expect(response.statusCode).toBe(200);
    expect(approvalSchema.parse(response.json())).toMatchObject({ status: 'rejected', reason: 'Too broad for a first release' });
    expect(await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } })).toMatchObject({
      status: 'cancelled',
      blockedReason: 'plan_rejected',
    });
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');

    // The rejection text never reaches viewers: not through the audit log, nor on /approvals (S5-9, every kind).
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const listFor = async (session: TestSession) =>
      approvalListResponseSchema.parse((await app.inject({ method: 'GET', url: '/api/v1/approvals', headers: authed(session.cookie) })).json()).items.find((a) => a.id === approvalId)!;
    expect(await listFor(viewer)).toMatchObject({ status: 'rejected', reason: null });
    expect(await listFor(admin)).toMatchObject({ reason: 'Too broad for a first release' });
    expect(await listFor(owner)).toMatchObject({ reason: 'Too broad for a first release' });
    const audit = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(viewer.cookie) })).json(),
    );
    const entry = audit.items.find((e) => e.action === 'approval.rejected')!;
    expect(entry).toMatchObject({ targetType: 'approval', targetId: approvalId, metadata: { projectName: 'Todo app' } });
    expect(JSON.stringify(entry)).not.toContain('Too broad');
    const ownerAudit = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(owner.cookie) })).json(),
    );
    expect(JSON.stringify(ownerAudit.items.find((e) => e.action === 'approval.rejected'))).toContain('Too broad');
  });

  it('forbids viewers (403), hides other organizations’ approvals (404), refuses a cancelled approval (AC-10)', async () => {
    const { owner, project, approvalId } = await proposedPlan();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const stranger = await signUp(app);
    expect((await decide(viewer, approvalId, 'approve')).statusCode).toBe(403);
    expect((await decide(viewer, approvalId, 'reject', { reason: 'no' })).statusCode).toBe(403);
    expect((await decide(stranger, approvalId, 'approve')).statusCode).toBe(404);
    expect((await decide(stranger, approvalId, 'reject', { reason: 'no' })).statusCode).toBe(404);

    await app.inject({ method: 'POST', url: `/api/v1/projects/${project.id}/cancel`, headers: authed(owner.cookie) });
    const response = await decide(owner, approvalId, 'approve');
    expect(response.statusCode).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('APPROVAL_ALREADY_DECIDED');
  });
});

describe('quality_gate approvals (REQ-47, REQ-62, AC-37)', () => {
  it('lists the gate approval with its project, task, blocking defects and their current statuses', async () => {
    const { owner, project, apiTaskId, pullRequestId } = await gatedProject(app, { scenario: 'exhaust' });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const list = approvalListResponseSchema.parse((await app.inject({ method: 'GET', url: '/api/v1/approvals', headers: authed(viewer.cookie) })).json());
    const gate = list.items.find((a) => a.kind === 'quality_gate')!;
    expect(gate).toMatchObject({ status: 'pending', projectId: project.id, task: { id: apiTaskId }, payload: { pullRequest: { id: pullRequestId } } });
    if (gate.kind !== 'quality_gate') throw new Error('expected a quality_gate approval');
    expect(gate.payload.blockingDefects.length).toBeGreaterThan(0);
    expect(gate.currentDefectStatuses).toEqual(gate.payload.blockingDefects.map((d) => ({ defectId: d.defectId, status: 'open' })));
  });

  it('needs a reason to accept; admins decide once, audited with the reason hidden from viewers; reject after approve is 409', async () => {
    const { owner, apiTaskId } = await gatedProject(app, { scenario: 'exhaust' });
    const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: apiTaskId, kind: 'quality_gate' } });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const stranger = await signUp(app);
    const noReason = await decide(admin, approval.id, 'approve');
    expect(noReason.statusCode).toBe(400);
    expect(errorResponseSchema.parse(noReason.json()).error.code).toBe('VALIDATION_FAILED');
    expect((await decide(admin, approval.id, 'approve', { reason: '   ' })).statusCode).toBe(400);
    expect((await decide(viewer, approval.id, 'approve', { reason: 'Accepted risk' })).statusCode).toBe(403);
    expect((await decide(stranger, approval.id, 'approve', { reason: 'Accepted risk' })).statusCode).toBe(404);

    const approved = await decide(admin, approval.id, 'approve', { reason: 'Accepted risk for the demo' });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approvalSchema.parse(approved.json())).toMatchObject({ status: 'approved', reason: 'Accepted risk for the demo', decidedBy: { id: admin.userId } });
    const blocking = await testPrisma.defect.findMany({ where: { taskId: apiTaskId, blocking: true } });
    expect(blocking.every((d) => d.status === 'accepted' && d.resolvedById === admin.userId && d.resolutionReason === 'Accepted risk for the demo')).toBe(true);
    const audits = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'approval.approved', targetId: approval.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.metadata).toMatchObject({ kind: 'quality_gate', decisionReason: 'Accepted risk for the demo' });

    expect((await decide(admin, approval.id, 'approve', { reason: 'Again' })).statusCode).toBe(200);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'approval.approved', targetId: approval.id } })).toBe(1);
    const reject = await decide(admin, approval.id, 'reject', { reason: 'Changed my mind' });
    expect(reject.statusCode).toBe(409);
    expect(errorResponseSchema.parse(reject.json()).error.code).toBe('APPROVAL_ALREADY_DECIDED');

    const viewerLog = auditLogListResponseSchema.parse((await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(viewer.cookie) })).json());
    expect(JSON.stringify(viewerLog.items.find((e) => e.action === 'approval.approved'))).not.toContain('Accepted risk');
    // S5-9: the approval's reason and the accepted defects' resolution reason are hidden from viewers, shown to admins.
    const list = (session: TestSession) => app.inject({ method: 'GET', url: '/api/v1/approvals?status=approved', headers: authed(session.cookie) });
    const viewerList = approvalListResponseSchema.parse((await list(viewer)).json());
    expect(viewerList.items.find((a) => a.id === approval.id)).toMatchObject({ status: 'approved', reason: null });
    expect(JSON.stringify(viewerList)).not.toContain('Accepted risk');
    expect(approvalListResponseSchema.parse((await list(admin)).json()).items.find((a) => a.id === approval.id)).toMatchObject({ reason: 'Accepted risk for the demo' });
    const defect = await app.inject({ method: 'GET', url: `/api/v1/defects/${blocking[0]!.id}`, headers: authed(viewer.cookie) });
    expect(defect.json()).toMatchObject({ status: 'accepted', resolutionReason: null });
    const adminDefect = await app.inject({ method: 'GET', url: `/api/v1/defects/${blocking[0]!.id}`, headers: authed(admin.cookie) });
    expect(adminDefect.json()).toMatchObject({ resolutionReason: 'Accepted risk for the demo' });
  });

  it('rejecting closes the pull request and fails the task', async () => {
    const { owner, apiTaskId, pullRequestId } = await gatedProject(app, { scenario: 'exhaust' });
    const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: apiTaskId, kind: 'quality_gate' } });
    const rejected = await decide(owner, approval.id, 'reject', { reason: 'Not acceptable' });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(await testPrisma.pullRequest.findUniqueOrThrow({ where: { id: pullRequestId } })).toMatchObject({ status: 'closed', closedReason: 'gate_rejected' });
    expect(await testPrisma.task.findUniqueOrThrow({ where: { id: apiTaskId } })).toMatchObject({ status: 'failed' });
  });
});
