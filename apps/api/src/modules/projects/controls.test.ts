import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema, MAX_ACTIVE_PROJECTS_PER_ORGANIZATION, projectDetailSchema, taskOutputResponseSchema } from '@aico/shared';
import {
  authed,
  createMemberSession,
  createTestApp,
  registerPlanningTeam,
  setOrganization,
  signUp,
  startProject,
  testPrisma,
  type TestSession,
} from '../../../test/helpers.ts';
import { FakeTransport } from '@aico/agent-runtime';
import { planningOnly } from '@aico/orchestration/testing';
import { runProjectWork } from '../../../test/orchestration.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function company(options: { requirePlanApproval?: boolean } = {}) {
  const owner = await signUp(app);
  await setOrganization(owner.organizationId, { requirePlanApproval: options.requirePlanApproval ?? false });
  await registerPlanningTeam(app, owner);
  return owner;
}

const control = (session: TestSession, projectId: string, action: 'pause' | 'resume' | 'cancel') =>
  app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/${action}`, headers: authed(session.cookie) });

const audits = (organizationId: string, action: string) => testPrisma.auditLog.findMany({ where: { organizationId, action } });

describe('POST /projects/:id/pause, /resume, /cancel', () => {
  it('pauses and resumes with one audit row each, idempotently', async () => {
    const owner = await company();
    const project = await startProject(app, owner);

    const paused = await control(owner, project.id, 'pause');
    expect(paused.statusCode).toBe(200);
    expect(projectDetailSchema.parse(paused.json())).toMatchObject({
      status: 'paused',
      pausedAt: expect.any(String),
      pausedBy: { id: owner.userId, name: 'Test Owner' },
      pausedReason: 'owner',
    });
    expect((await control(owner, project.id, 'pause')).statusCode).toBe(200);
    const pauseAudits = await audits(owner.organizationId, 'project.paused');
    expect(pauseAudits).toHaveLength(1);
    expect(pauseAudits[0]).toMatchObject({ actorUserId: owner.userId, targetType: 'project', targetId: project.id });
    expect(pauseAudits[0]!.metadata).toMatchObject({ name: 'Todo app', from: 'active', to: 'paused' });

    const resumed = await control(owner, project.id, 'resume');
    expect(projectDetailSchema.parse(resumed.json())).toMatchObject({ status: 'active', pausedAt: null, pausedBy: null, pausedReason: null });
    expect((await control(owner, project.id, 'resume')).statusCode).toBe(200);
    const resumeAudits = await audits(owner.organizationId, 'project.resumed');
    expect(resumeAudits).toHaveLength(1);
    expect(resumeAudits[0]!.metadata).toMatchObject({ from: 'paused', to: 'active' });

    // The audit's `from` is the status found under the project lock (CR-7).
    await control(owner, project.id, 'pause');
    await control(owner, project.id, 'cancel');
    const cancelAudits = await audits(owner.organizationId, 'project.cancelled');
    expect(cancelAudits[0]!.metadata).toMatchObject({ from: 'paused', to: 'cancelled' });
  });

  it('cancels: nothing running → cancelled at once, with the canceller recorded', async () => {
    const owner = await company();
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const project = await startProject(app, owner);
    const response = await control(admin, project.id, 'cancel');
    expect(response.statusCode).toBe(200);
    const detail = projectDetailSchema.parse(response.json());
    expect(detail).toMatchObject({ status: 'cancelled', cancelledAt: expect.any(String), cancelledBy: { id: admin.userId } });
    expect(detail.tasks[0]!.status).toBe('cancelled');
    expect((await control(owner, project.id, 'cancel')).statusCode).toBe(200);
    expect(await audits(owner.organizationId, 'project.cancelled')).toHaveLength(1);
  });

  it('returns 409 CONFLICT with the reason for an invalid transition', async () => {
    const owner = await company();
    const project = await startProject(app, owner);
    await control(owner, project.id, 'cancel');
    for (const action of ['pause', 'resume'] as const) {
      const response = await control(owner, project.id, action);
      expect(response.statusCode).toBe(409);
      expect(errorResponseSchema.parse(response.json()).error).toMatchObject({
        code: 'CONFLICT',
        details: { reason: 'invalid_transition', status: 'cancelled' },
      });
    }
  });

  it('resumes whatever the spend, including a project the removed organization limit paused (Phase 7, REQ-9, AC-8)', async () => {
    const owner = await company();
    const project = await startProject(app, owner);
    await runProjectWork(project.id);
    const second = await startProject(app, owner, 'Second');
    await testPrisma.project.update({ where: { id: second.id }, data: { status: 'paused', pausedAt: new Date(), pausedReason: 'org_budget_exceeded' } });
    const response = await control(owner, second.id, 'resume');
    expect(response.statusCode, response.body).toBe(200);
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('active');
  });

  it('forbids viewers (403) and hides other organizations’ projects (404)', async () => {
    const owner = await company();
    const project = await startProject(app, owner);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const stranger = await signUp(app);
    for (const action of ['pause', 'resume', 'cancel'] as const) {
      expect((await control(viewer, project.id, action)).statusCode).toBe(403);
      expect((await control(stranger, project.id, action)).statusCode).toBe(404);
    }
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('active');
  });

  it('requires the client header (CSRF) on controls', async () => {
    const owner = await company();
    const project = await startProject(app, owner);
    const response = await app.inject({ method: 'POST', url: `/api/v1/projects/${project.id}/pause`, headers: { cookie: owner.cookie } });
    expect(response.statusCode).toBe(403);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('CSRF_REJECTED');
  });
});

describe('project cap', () => {
  it('counts paused projects, so pausing does not free a slot (AC-29)', async () => {
    const owner = await company();
    const projects = [];
    for (let i = 0; i < MAX_ACTIVE_PROJECTS_PER_ORGANIZATION; i++) projects.push(await startProject(app, owner, `P${i}`));
    await control(owner, projects[0]!.id, 'pause');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: authed(owner.cookie),
      payload: { name: 'One more', brief: 'x' },
    });
    expect(response.statusCode).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('TOO_MANY_ACTIVE_PROJECTS');
  });
});

describe('GET /projects/:id and task outputs', () => {
  it('no longer embeds outputs; serves each on demand (REQ-21)', async () => {
    const owner = await company();
    const project = await startProject(app, owner);
    await runProjectWork(project.id, new FakeTransport({ respond: planningOnly() }));
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const detail = projectDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(viewer.cookie) })).json(),
    );
    expect(detail.status).toBe('completed');
    for (const task of detail.tasks) expect(task).not.toHaveProperty('output');
    const root = detail.tasks[0]!;
    expect(root.hasOutput).toBe(true);
    expect(detail.tasks.every((t) => t.hasOutput === (t.status === 'succeeded'))).toBe(true);
    expect(detail.runs.every((run) => run.costUnknown === false)).toBe(true);
    expect(detail.pendingApprovalId).toBeNull();

    const output = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}/tasks/${root.id}/output`, headers: authed(viewer.cookie) });
    expect(output.statusCode).toBe(200);
    expect(taskOutputResponseSchema.parse(output.json())).toMatchObject({ taskId: root.id, outputSchemaId: 'ceo.delegation', output: { summary: expect.any(String) } });

    // A task without an accepted output (Phase 5: every planning task of this project succeeded, so add a pending one).
    const pm = await testPrisma.task.create({ data: { organizationId: owner.organizationId, projectId: project.id, title: 'Pending', objective: 'o', assigneeRole: 'QA' } });
    const none = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}/tasks/${pm.id}/output`, headers: authed(viewer.cookie) });
    expect(none.statusCode).toBe(404);

    const other = await startProject(app, owner, 'Other');
    const wrongProject = await app.inject({ method: 'GET', url: `/api/v1/projects/${other.id}/tasks/${root.id}/output`, headers: authed(owner.cookie) });
    expect(wrongProject.statusCode).toBe(404);
    const stranger = await signUp(app);
    const crossOrg = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}/tasks/${root.id}/output`, headers: authed(stranger.cookie) });
    expect(crossOrg.statusCode).toBe(404);
  });

  it('links the pending plan approval', async () => {
    const owner = await company({ requirePlanApproval: true });
    const project = await startProject(app, owner);
    await runProjectWork(project.id);
    const detail = projectDetailSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(owner.cookie) })).json(),
    );
    const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: project.id } });
    expect(detail.pendingApprovalId).toBe(approval.id);
    expect(detail.tasks.find((t) => t.assigneeRole === 'BUSINESS_ANALYST')?.status).toBe('awaiting_approval');
  });
});
