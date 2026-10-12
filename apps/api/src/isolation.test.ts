import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentListResponseSchema,
  agentSchema,
  auditLogListResponseSchema,
  createInvitationResponseSchema,
  DEFAULT_QUALITY_POLICY,
  DEFAULT_RELEASE_POLICY,
  departmentListResponseSchema,
  mcpConnectionDetailSchema,
  memberListResponseSchema,
  overviewResponseSchema,
  projectDetailSchema,
  releaseReportSchema,
  repositoryListResponseSchema,
} from '@aico/shared';
import {
  authed,
  createAgentViaApi,
  createMemberSession,
  createTestApp,
  registerEngineeringTeam,
  registerPlanningTeam,
  setOrganization,
  signUp,
  startProject,
  testPrisma,
  uniqueEmail,
} from '../test/helpers.ts';
import { runEngineeringWork, runProjectWork } from '../test/orchestration.ts';
import { gatedProject } from '../test/phase5.ts';
import { deliveredProject, deliveryStack } from '../test/phase6.ts';
import { addBearerConnection, markConnected, markDiscovered, pendingState, seedBoard, seedItems, TEST_TOKEN } from '../test/integrations.ts';
import { FakeGitHub } from '../test/github.ts';
import { connectedOrganization, githubApp, project as githubProject } from '../test/github-fixtures.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const config = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  systemInstructions: 'x',
  capabilities: [],
  maxTokensPerRun: null,
};

describe('organization isolation', () => {
  it('never exposes or mutates another organization’s resources', async () => {
    const a = await signUp(app, { organizationName: 'A' });
    const b = await signUp(app, { organizationName: 'B' });

    const aDepartments = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items;
    const aDepartment = aDepartments[0]!;
    const aAgent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(a.cookie),
          payload: { name: 'A agent', role: 'QA', departmentId: aDepartment.id, config },
        })
      ).json(),
    );
    const aInviteeEmail = uniqueEmail('a-invitee');
    const aInvitation = createInvitationResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/invitations',
          headers: authed(a.cookie),
          payload: { email: aInviteeEmail, role: 'VIEWER' },
        })
      ).json(),
    ).invitation;
    const aMembership = await testPrisma.membership.findFirstOrThrow({ where: { organizationId: a.organizationId } });
    const aExecutive = aDepartments.find((d) => d.name === 'Executive Office')!;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(a.cookie),
          payload: { name: 'A CEO', role: 'CEO', departmentId: aExecutive.id, config },
        })
      ).statusCode,
    ).toBe(201);
    const aProject = projectDetailSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          headers: authed(a.cookie),
          payload: { name: 'A project', brief: 'Secret A brief' },
        })
      ).json(),
    );

    // Run A's project so it has runs, outputs and a pending plan approval (A's default requires approval).
    await createAgentViaApi(app, a, 'BUSINESS_ANALYST');
    await runProjectWork(aProject.id);
    const aRootTask = aProject.tasks[0]!;
    const aRun = await testPrisma.agentRun.findFirstOrThrow({ where: { projectId: aProject.id } });
    const aApproval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: aProject.id } });
    const aFailed = await testPrisma.task.findFirstOrThrow({ where: { projectId: aProject.id, assigneeRole: 'BUSINESS_ANALYST' } });
    await testPrisma.task.update({ where: { id: aFailed.id }, data: { status: 'failed', finishedAt: new Date() } });
    // A second project of A runs the whole planning chain (no approval), so A has artifacts and handoffs.
    await setOrganization(a.organizationId, { requirePlanApproval: false });
    await createAgentViaApi(app, a, 'PRODUCT_MANAGER');
    await createAgentViaApi(app, a, 'ENGINEERING_LEAD');
    const aPlanned = await startProject(app, a, 'A planned');
    await runProjectWork(aPlanned.id);
    const aArtifacts = await testPrisma.artifact.findMany({ where: { projectId: aPlanned.id } });
    // Requirements, backlog, technical plan, and (A has a QA agent) the test plan.
    expect(aArtifacts).toHaveLength(4);
    const aArtifact = aArtifacts[0]!;

    const headers = authed(b.cookie);
    const attempts = [
      { method: 'POST', url: `/api/v1/projects/${aProject.id}/pause` },
      { method: 'POST', url: `/api/v1/projects/${aProject.id}/resume` },
      { method: 'POST', url: `/api/v1/projects/${aProject.id}/cancel` },
      { method: 'GET', url: `/api/v1/projects/${aProject.id}/tasks/${aRootTask.id}/output` },
      { method: 'POST', url: `/api/v1/tasks/${aFailed.id}/retry` },
      { method: 'GET', url: `/api/v1/runs/${aRun.id}/events` },
      { method: 'POST', url: `/api/v1/approvals/${aApproval.id}/approve` },
      { method: 'POST', url: `/api/v1/approvals/${aApproval.id}/reject`, payload: { reason: 'No' } },
      { method: 'GET', url: `/api/v1/departments/${aDepartment.id}` },
      { method: 'PATCH', url: `/api/v1/departments/${aDepartment.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${aDepartment.id}` },
      { method: 'GET', url: `/api/v1/agents/${aAgent.id}` },
      { method: 'PATCH', url: `/api/v1/agents/${aAgent.id}`, payload: { enabled: false } },
      { method: 'DELETE', url: `/api/v1/agents/${aAgent.id}` },
      { method: 'GET', url: `/api/v1/agents/${aAgent.id}/config-versions` },
      { method: 'POST', url: `/api/v1/agents/${aAgent.id}/config-versions`, payload: config },
      { method: 'PATCH', url: `/api/v1/members/${aMembership.id}`, payload: { role: 'VIEWER' } },
      { method: 'DELETE', url: `/api/v1/members/${aMembership.id}` },
      { method: 'DELETE', url: `/api/v1/invitations/${aInvitation.id}` },
      { method: 'GET', url: `/api/v1/projects/${aProject.id}` },
      { method: 'GET', url: `/api/v1/projects/${aPlanned.id}/handoffs` },
      { method: 'GET', url: `/api/v1/artifacts/${aArtifact.id}` },
      { method: 'GET', url: `/api/v1/artifacts/${aArtifact.id}/markdown` },
    ] as const;
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    const listings = await Promise.all(
      [
        '/api/v1/departments',
        '/api/v1/agents',
        '/api/v1/members',
        '/api/v1/audit-logs',
        '/api/v1/invitations',
        '/api/v1/projects',
        '/api/v1/overview',
        '/api/v1/tasks',
        `/api/v1/tasks?projectId=${aProject.id}`,
        '/api/v1/runs',
        `/api/v1/runs?projectId=${aProject.id}&agentId=${aRun.agentId}`,
        '/api/v1/approvals',
        `/api/v1/approvals?cursor=${aApproval.id}`,
        '/api/v1/usage?range=30d',
        '/api/v1/usage/subscriptions',
        '/api/v1/organization/settings',
        '/api/v1/artifacts',
        '/api/v1/artifacts?allVersions=true',
        `/api/v1/artifacts?projectId=${aPlanned.id}`,
        `/api/v1/artifacts?cursor=${aArtifact.id}`,
        `/api/v1/tasks?projectId=${aPlanned.id}&assigneeRole=FRONTEND`,
      ].map(
        async (url) => (await app.inject({ method: 'GET', url, headers })).body,
      ),
    );
    const aIds = [
      aDepartment.id,
      aAgent.id,
      aMembership.id,
      aInvitation.id,
      a.userId,
      a.organizationId,
      aProject.id,
      aProject.tasks[0]!.id,
      aRun.id,
      aApproval.id,
      aFailed.id,
      aPlanned.id,
      ...aArtifacts.map((artifact) => artifact.id),
    ];
    for (const body of listings) {
      for (const id of [...aIds, aInviteeEmail, 'Secret A brief']) expect(body).not.toContain(id);
    }

    // Nothing in A changed.
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: aProject.id } })).status).toBe('active');
    expect((await testPrisma.approval.findUniqueOrThrow({ where: { id: aApproval.id } })).status).toBe('pending');
    expect((await testPrisma.task.findUniqueOrThrow({ where: { id: aFailed.id } })).status).toBe('failed');
    expect(departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items).toHaveLength(aDepartments.length);
    expect(agentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/agents', headers: authed(a.cookie) })).json(),
    ).items[0]).toMatchObject({ id: aAgent.id, enabled: true });
    expect(memberListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/members', headers: authed(a.cookie) })).json(),
    ).items[0]?.role).toBe('OWNER');
    const aAudit = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(a.cookie) })).json(),
    );
    expect(aAudit.items.every((entry) => entry.actor === null || entry.actor.id === a.userId)).toBe(true);
  });

  it('rejects cross-organization references inside request bodies and filters', async () => {
    const a = await signUp(app, { organizationName: 'A2' });
    const b = await signUp(app, { organizationName: 'B2' });
    const aDepartment = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items[0]!;
    const bDepartment = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(b.cookie) })).json(),
    ).items[0]!;
    const headers = authed(b.cookie);
    const bAgent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers,
          payload: { name: 'B agent', role: 'QA', departmentId: bDepartment.id, config },
        })
      ).json(),
    );

    const attempts = [
      { method: 'POST', url: '/api/v1/agents', payload: { name: 'X', role: 'QA', departmentId: aDepartment.id, config } },
      { method: 'PATCH', url: `/api/v1/agents/${bAgent.id}`, payload: { departmentId: aDepartment.id } },
      { method: 'POST', url: '/api/v1/departments', payload: { name: 'X', parentDepartmentId: aDepartment.id } },
      { method: 'POST', url: '/api/v1/auth/switch-organization', payload: { organizationId: a.organizationId } },
    ] as const;
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    const filtered = await app.inject({ method: 'GET', url: `/api/v1/agents?departmentId=${aDepartment.id}`, headers });
    expect(filtered.statusCode).toBe(200);
    expect(agentListResponseSchema.parse(filtered.json()).items).toEqual([]);

    // A cursor taken from A's audit log must not leak A's entries through B's endpoint.
    const aPage = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=1', headers: authed(a.cookie) })).json(),
    );
    const leakedBodies = (
      await Promise.all(
        [`/api/v1/audit-logs?cursor=${aPage.nextCursor}`, '/api/v1/audit-logs'].map(
          async (url) => (await app.inject({ method: 'GET', url, headers })).body,
        ),
      )
    ).filter((body) => body.includes(a.userId) || body.includes(a.organizationId) || body.includes(aPage.items[0]!.id));
    expect(leakedBodies).toEqual([]);
  });

  it('forbids every mutation for viewers', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const department = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(owner.cookie) })).json(),
    ).items[0]!;
    const membership = await testPrisma.membership.findFirstOrThrow({ where: { userId: viewer.userId } });
    const agent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(owner.cookie),
          payload: { name: 'Owner agent', role: 'QA', departmentId: department.id, config },
        })
      ).json(),
    );
    const invitation = createInvitationResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/invitations',
          headers: authed(owner.cookie),
          payload: { email: uniqueEmail(), role: 'VIEWER' },
        })
      ).json(),
    ).invitation;
    await createAgentViaApi(app, owner, 'CEO');
    await createAgentViaApi(app, owner, 'BUSINESS_ANALYST');
    const project = await startProject(app, owner);
    await runProjectWork(project.id);
    const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: project.id } });
    const baTask = await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    const headers = authed(viewer.cookie);
    const mutations = [
      { method: 'POST', url: `/api/v1/projects/${project.id}/pause` },
      { method: 'POST', url: `/api/v1/projects/${project.id}/resume` },
      { method: 'POST', url: `/api/v1/projects/${project.id}/cancel` },
      { method: 'POST', url: `/api/v1/tasks/${baTask.id}/retry` },
      { method: 'POST', url: `/api/v1/approvals/${approval.id}/approve` },
      { method: 'POST', url: `/api/v1/approvals/${approval.id}/reject`, payload: { reason: 'No' } },
      { method: 'PATCH', url: '/api/v1/organization/settings', payload: { requirePlanApproval: false } },
      { method: 'POST', url: '/api/v1/departments', payload: { name: 'X' } },
      { method: 'PATCH', url: `/api/v1/departments/${department.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${department.id}` },
      { method: 'POST', url: '/api/v1/agents', payload: { name: 'X', role: 'QA', departmentId: department.id, config } },
      { method: 'PATCH', url: `/api/v1/agents/${agent.id}`, payload: { enabled: false } },
      { method: 'DELETE', url: `/api/v1/agents/${agent.id}` },
      { method: 'POST', url: `/api/v1/agents/${agent.id}/config-versions`, payload: config },
      { method: 'DELETE', url: `/api/v1/invitations/${invitation.id}` },
      { method: 'GET', url: '/api/v1/invitations' },
      { method: 'PATCH', url: `/api/v1/members/${membership.id}`, payload: { role: 'ADMIN' } },
      { method: 'DELETE', url: `/api/v1/members/${membership.id}` },
      { method: 'POST', url: '/api/v1/invitations', payload: { email: uniqueEmail(), role: 'VIEWER' } },
      { method: 'POST', url: '/api/v1/projects', payload: { name: 'X', brief: 'Y' } },
    ] as const;
    for (const mutation of mutations) {
      const response = await app.inject({ ...mutation, headers });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('active');
    expect((await testPrisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('pending');
  });

  it('lets viewers read every Phase 3 resource (no new mutations exist)', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    for (const role of ['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD'] as const) await createAgentViaApi(app, owner, role);
    const project = await startProject(app, owner);
    await runProjectWork(project.id);
    const artifact = await testPrisma.artifact.findFirstOrThrow({ where: { projectId: project.id } });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    for (const url of [
      '/api/v1/artifacts',
      `/api/v1/artifacts?projectId=${project.id}&kind=requirements&allVersions=true`,
      `/api/v1/artifacts/${artifact.id}`,
      `/api/v1/artifacts/${artifact.id}/markdown`,
      `/api/v1/projects/${project.id}/handoffs`,
      `/api/v1/tasks?assigneeRole=QA`,
    ]) {
      expect((await app.inject({ method: 'GET', url, headers: authed(viewer.cookie) })).statusCode, url).toBe(200);
    }
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'] as const) {
      expect((await app.inject({ method, url: `/api/v1/artifacts/${artifact.id}`, headers: authed(owner.cookie) })).statusCode).toBe(404);
    }
  });

  it('forbids organization settings changes for admins (owner only)', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/organization/settings',
      headers: authed(admin.cookie),
      payload: { requirePlanApproval: false },
    });
    expect(response.statusCode).toBe(403);
  });

  it('keeps the subscription windows from Viewers (Phase 7, REQ-36): 403, while usage by model stays readable', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await app.inject({ method: 'GET', url: '/api/v1/usage/subscriptions', headers: authed(viewer.cookie) })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/v1/usage', headers: authed(viewer.cookie) })).statusCode).toBe(200);
  });
});

describe('Phase 4 isolation and read sweeps (REQ-27, AC-17)', () => {
  it('returns 404 for another organization’s repository, pull request and check run, leaks nothing in lists, and lets viewers read', async () => {
    const owner = await signUp(app, { organizationName: 'A4' });
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    await registerPlanningTeam(app, owner);
    await registerEngineeringTeam(app, owner);
    const project = await startProject(app, owner);
    await runEngineeringWork(project.id);
    const a = {
      owner,
      repository: await testPrisma.repository.findUniqueOrThrow({ where: { projectId: project.id } }),
      prs: await testPrisma.pullRequest.findMany({ where: { projectId: project.id }, orderBy: { number: 'asc' }, include: { checkRuns: { orderBy: { id: 'asc' } } } }),
    };
    const get = (session: { cookie: string }, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });
    const b = await signUp(app, { organizationName: 'B' });
    const check = a.prs[0]!.checkRuns[0]!;
    for (const url of [`/repositories/${a.repository.id}`, `/pull-requests/${a.prs[0]!.id}`, `/check-runs/${check.id}/log`]) {
      expect((await get(b, url)).statusCode, url).toBe(404);
    }
    const listing = await get(b, '/repositories');
    expect(repositoryListResponseSchema.parse(listing.json()).items).toEqual([]);
    expect((await get(b, `/repositories?cursor=${a.repository.id}`)).body).not.toContain(a.repository.id);
    const viewer = await createMemberSession(app, a.owner.organizationId, 'VIEWER');
    for (const url of ['/repositories', `/repositories/${a.repository.id}`, `/pull-requests/${a.prs[0]!.id}`, `/check-runs/${check.id}/log`]) {
      expect((await get(viewer, url)).statusCode, url).toBe(200);
    }
    // No mutation routes exist on the new resources.
    for (const method of ['POST', 'PATCH', 'PUT', 'DELETE'] as const) {
      for (const url of [`/repositories/${a.repository.id}`, `/pull-requests/${a.prs[0]!.id}`, `/check-runs/${check.id}/log`]) {
        expect((await app.inject({ method, url: `/api/v1${url}`, headers: authed(a.owner.cookie) })).statusCode, `${method} ${url}`).toBe(404);
      }
    }
  });
});

describe('Phase 5 isolation, role and read sweeps (REQ-57..REQ-62, AC-46..AC-48)', () => {
  it('returns 404 for another organization’s defects, reviews and gate approvals, 403 for viewer mutations, and lets viewers read', async () => {
    const { owner, project, apiTaskId, pullRequestId } = await gatedProject(app, { scenario: 'exhaust' });
    const defect = await testPrisma.defect.findFirstOrThrow({ where: { projectId: project.id } });
    const review = await testPrisma.pullRequestReview.findFirstOrThrow({ where: { pullRequestId } });
    const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: apiTaskId, kind: 'quality_gate' } });
    const b = await signUp(app, { organizationName: 'B5' });
    const foreign = [
      { method: 'GET', url: `/api/v1/defects/${defect.id}` },
      { method: 'POST', url: `/api/v1/defects/${defect.id}/resolution`, payload: { status: 'accepted', reason: 'x' } },
      { method: 'GET', url: `/api/v1/reviews/${review.id}` },
      { method: 'GET', url: `/api/v1/pull-requests/${pullRequestId}` },
      { method: 'POST', url: `/api/v1/approvals/${approval.id}/approve`, payload: { reason: 'x' } },
      { method: 'POST', url: `/api/v1/approvals/${approval.id}/reject`, payload: { reason: 'x' } },
      { method: 'POST', url: `/api/v1/tasks/${apiTaskId}/retry` },
    ] as const;
    for (const attempt of foreign) {
      const response = await app.inject({ ...attempt, headers: authed(b.cookie) });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }
    for (const url of ['/api/v1/defects', `/api/v1/defects?projectId=${project.id}`, `/api/v1/defects?pullRequestId=${pullRequestId}`, '/api/v1/approvals']) {
      const body = (await app.inject({ method: 'GET', url, headers: authed(b.cookie) })).body;
      expect(body, url).not.toContain(defect.id);
      expect(body, url).not.toContain(approval.id);
    }

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const mutations = [
      { method: 'POST', url: `/api/v1/defects/${defect.id}/resolution`, payload: { status: 'accepted', reason: 'x' } },
      { method: 'POST', url: `/api/v1/approvals/${approval.id}/approve`, payload: { reason: 'x' } },
      { method: 'POST', url: `/api/v1/approvals/${approval.id}/reject`, payload: { reason: 'x' } },
      { method: 'PATCH', url: '/api/v1/organization/settings', payload: { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, lint: false } } },
    ] as const;
    for (const mutation of mutations) {
      const response = await app.inject({ ...mutation, headers: authed(viewer.cookie) });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
    expect((await testPrisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('pending');
    for (const url of [
      '/api/v1/defects',
      `/api/v1/defects?projectId=${project.id}&status=open&severity=high`,
      `/api/v1/defects/${defect.id}`,
      `/api/v1/reviews/${review.id}`,
      `/api/v1/pull-requests/${pullRequestId}`,
      '/api/v1/organization/settings',
    ]) {
      expect((await app.inject({ method: 'GET', url, headers: authed(viewer.cookie) })).statusCode, url).toBe(200);
    }
    // No other mutation routes exist on the new resources.
    for (const method of ['PATCH', 'PUT', 'DELETE'] as const) {
      for (const url of [`/api/v1/defects/${defect.id}`, `/api/v1/reviews/${review.id}`]) {
        expect((await app.inject({ method, url, headers: authed(owner.cookie) })).statusCode, `${method} ${url}`).toBe(404);
      }
    }
  });
});

describe('Phase 6 isolation, role and read sweeps (REQ-112)', () => {
  it('returns 404 for another organization’s releases, environments, deployments and production approvals, 403 for viewer mutations, and lets viewers read', async () => {
    const deployQueue = `iso-deploy-${randomUUID()}`;
    const delivery = await createTestApp({ WORKER_DEPLOY_QUEUE: deployQueue });
    try {
      const stack = deliveryStack({ deployQueue });
      const { owner, project } = await deliveredProject(delivery, stack, { policy: { productionApproval: 'always' } });
      const release = await testPrisma.release.findFirstOrThrow({ where: { projectId: project.id } });
      const review = await testPrisma.releaseReview.findFirstOrThrow({ where: { releaseId: release.id } });
      const staging = await testPrisma.environment.findFirstOrThrow({ where: { projectId: project.id, name: 'staging' } });
      const deployment = await testPrisma.deployment.findFirstOrThrow({ where: { projectId: project.id } });
      const approval = await testPrisma.approval.findFirstOrThrow({ where: { projectId: project.id, kind: 'production_release' } });
      const check = await testPrisma.checkRun.findFirstOrThrow({ where: { releaseId: release.id } });
      const b = await signUp(delivery, { organizationName: 'B6' });
      const foreign = [
        { method: 'GET', url: `/api/v1/releases/${release.id}` },
        { method: 'GET', url: `/api/v1/releases/${release.id}/report` },
        { method: 'GET', url: `/api/v1/release-reviews/${review.id}` },
        { method: 'GET', url: `/api/v1/environments/${staging.id}` },
        { method: 'POST', url: `/api/v1/environments/${staging.id}/deployments`, payload: { action: 'start' } },
        { method: 'POST', url: `/api/v1/projects/${project.id}/environments/staging/deployments`, payload: { action: 'start' } },
        { method: 'POST', url: `/api/v1/projects/${project.id}/releases` },
        { method: 'GET', url: `/api/v1/deployments/${deployment.id}` },
        { method: 'GET', url: `/api/v1/deployments/${deployment.id}/log` },
        { method: 'POST', url: `/api/v1/deployments/${deployment.id}/cancel` },
        { method: 'POST', url: `/api/v1/approvals/${approval.id}/approve`, payload: { reason: 'x' } },
        { method: 'POST', url: `/api/v1/approvals/${approval.id}/reject`, payload: { reason: 'x' } },
        { method: 'GET', url: `/api/v1/check-runs/${check.id}/log` },
      ] as const;
      for (const attempt of foreign) {
        const response = await delivery.inject({ ...attempt, headers: authed(b.cookie) });
        expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
      }
      for (const url of ['/api/v1/releases', `/api/v1/releases?projectId=${project.id}`, '/api/v1/environments', `/api/v1/environments?projectId=${project.id}`, '/api/v1/approvals', `/api/v1/defects?releaseId=${release.id}`]) {
        const body = (await delivery.inject({ method: 'GET', url, headers: authed(b.cookie) })).body;
        expect(body, url).not.toContain(release.id);
        expect(body, url).not.toContain(staging.id);
        expect(body, url).not.toContain(approval.id);
      }
      const overview = overviewResponseSchema.parse((await delivery.inject({ method: 'GET', url: '/api/v1/overview', headers: authed(b.cookie) })).json());
      expect(overview.delivery).toEqual({ releasesInProduction: 0, environmentsUnhealthy: 0, productionApprovalsWaiting: 0 });

      const viewer = await createMemberSession(delivery, owner.organizationId, 'VIEWER');
      const mutations = [
        { method: 'POST', url: `/api/v1/environments/${staging.id}/deployments`, payload: { action: 'start' } },
        { method: 'POST', url: `/api/v1/projects/${project.id}/environments/staging/deployments`, payload: { action: 'start' } },
        { method: 'POST', url: `/api/v1/projects/${project.id}/releases` },
        { method: 'POST', url: `/api/v1/deployments/${deployment.id}/cancel` },
        { method: 'POST', url: `/api/v1/approvals/${approval.id}/approve`, payload: { reason: 'x' } },
        { method: 'POST', url: `/api/v1/approvals/${approval.id}/reject`, payload: { reason: 'x' } },
        { method: 'PATCH', url: '/api/v1/organization/settings', payload: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, enabled: false } } },
        { method: 'PATCH', url: '/api/v1/organization/settings', payload: { maxConcurrentRunsPerProject: 3 } },
      ] as const;
      for (const mutation of mutations) {
        const response = await delivery.inject({ ...mutation, headers: authed(viewer.cookie) });
        expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
      }
      const admin = await createMemberSession(delivery, owner.organizationId, 'ADMIN');
      const adminSettings = await delivery.inject({ method: 'PATCH', url: '/api/v1/organization/settings', headers: authed(admin.cookie), payload: { maxConcurrentRuns: 2 } });
      expect(adminSettings.statusCode).toBe(403);
      expect((await testPrisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('pending');
      for (const url of [
        '/api/v1/releases',
        `/api/v1/releases/${release.id}`,
        `/api/v1/releases/${release.id}/report?format=md`,
        `/api/v1/release-reviews/${review.id}`,
        '/api/v1/environments',
        `/api/v1/environments/${staging.id}`,
        `/api/v1/deployments/${deployment.id}`,
        `/api/v1/deployments/${deployment.id}/log`,
        `/api/v1/check-runs/${check.id}/log`,
        '/api/v1/approvals',
        '/api/v1/overview',
      ]) {
        expect((await delivery.inject({ method: 'GET', url, headers: authed(viewer.cookie) })).statusCode, url).toBe(200);
      }
      // Viewers never see decision reasons in the report (REQ-94).
      const report = releaseReportSchema.parse((await delivery.inject({ method: 'GET', url: `/api/v1/releases/${release.id}/report`, headers: authed(viewer.cookie) })).json());
      expect([...report.approvals, ...report.deployments, ...report.quality.acceptedRisks].every((item) => item.reason === null)).toBe(true);
      // No other mutation routes exist on the new resources.
      for (const method of ['PATCH', 'PUT', 'DELETE'] as const) {
        for (const url of [`/api/v1/releases/${release.id}`, `/api/v1/environments/${staging.id}`, `/api/v1/deployments/${deployment.id}`, `/api/v1/release-reviews/${review.id}`]) {
          expect((await delivery.inject({ method, url, headers: authed(owner.cookie) })).statusCode, `${method} ${url}`).toBe(404);
        }
      }
    } finally {
      await delivery.close();
    }
  });
});

describe('MCP connections and board import isolation, role and read sweeps (ADR 0019, C-17, AC-46)', () => {
  it('returns 404 for another organization’s connections, tools, boards, items and imports, 403 for viewer mutations, and lets viewers read', async () => {
    const owner = await signUp(app, { organizationName: 'A-MCP' });
    await createAgentViaApi(app, owner, 'CEO');
    const connection = await addBearerConnection(app, owner);
    await markConnected(owner.organizationId, connection.id);
    const tool = await testPrisma.mcpTool.findFirstOrThrow({ where: { connectionId: connection.id } });
    const board = await seedBoard(owner.organizationId, connection.id);
    const itemIds = await seedItems(owner.organizationId, board.id, [{}, { detailsFetchedAt: null }]);
    const imported = projectDetailSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/imports',
          headers: authed(owner.cookie),
          payload: { boardId: board.id, itemIds: [itemIds[0]], projectName: 'Imported', idempotencyKey: randomUUID() },
        })
      ).json(),
    );
    const oauth = mcpConnectionDetailSchema.parse(
      (await app.inject({ method: 'POST', url: '/api/v1/mcp-connections', headers: authed(owner.cookie), payload: { name: 'OAuth A', url: 'https://mcp.linear.app/mcp', authType: 'oauth' } })).json(),
    );
    const state = await pendingState(owner.organizationId, oauth.id);
    await markDiscovered(oauth.id, state);

    const b = await signUp(app, { organizationName: 'B-MCP' });
    await createAgentViaApi(app, b, 'CEO');
    const preview = { boardId: board.id, itemIds: [itemIds[0]] };
    const foreign = [
      { method: 'GET', url: `/api/v1/mcp-connections/${connection.id}` },
      { method: 'GET', url: `/api/v1/mcp-connections/${connection.id}/tools/${tool.id}` },
      { method: 'PATCH', url: `/api/v1/mcp-connections/${connection.id}`, payload: { name: 'Taken over' } },
      { method: 'PATCH', url: `/api/v1/mcp-connections/${connection.id}`, payload: { token: TEST_TOKEN } },
      { method: 'POST', url: `/api/v1/mcp-connections/${connection.id}/test` },
      { method: 'POST', url: `/api/v1/mcp-connections/${oauth.id}/reauthorize` },
      { method: 'DELETE', url: `/api/v1/mcp-connections/${connection.id}` },
      { method: 'GET', url: `/api/v1/external-boards?connectionId=${connection.id}` },
      { method: 'GET', url: `/api/v1/external-boards/${board.id}/items` },
      { method: 'POST', url: `/api/v1/external-boards/${board.id}/sync` },
      { method: 'POST', url: `/api/v1/external-boards/${board.id}/details`, payload: { itemIds: [itemIds[1]] } },
      { method: 'POST', url: '/api/v1/imports/preview', payload: preview },
      { method: 'POST', url: '/api/v1/imports', payload: { ...preview, projectName: 'Stolen', idempotencyKey: randomUUID() } },
      { method: 'GET', url: `/api/v1/projects/${imported.id}` },
    ] as const;
    for (const attempt of foreign) {
      const response = await app.inject({ ...attempt, headers: authed(b.cookie) });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }
    // A's sign-in state is useless to B's admin: the generic refusal, nothing queued.
    const callback = await app.inject({ method: 'POST', url: '/api/v1/mcp-connections/oauth/callback', headers: authed(b.cookie), payload: { state, code: 'c0de' } });
    expect(callback.statusCode).toBe(400);
    expect(await testPrisma.job.count({ where: { organizationId: b.organizationId } })).toBe(0);
    for (const url of ['/api/v1/mcp-connections', '/api/v1/tasks', '/api/v1/projects', '/api/v1/audit-logs']) {
      const body = (await app.inject({ method: 'GET', url, headers: authed(b.cookie) })).body;
      for (const id of [connection.id, oauth.id, board.id, imported.id, ...itemIds]) expect(body, url).not.toContain(id);
    }
    expect((await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: connection.id } })).name).toBe(connection.name);

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const mutations = [
      { method: 'POST', url: '/api/v1/mcp-connections', payload: { name: 'V', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN } },
      { method: 'PATCH', url: `/api/v1/mcp-connections/${connection.id}`, payload: { enabled: false } },
      { method: 'POST', url: `/api/v1/mcp-connections/${connection.id}/test` },
      { method: 'POST', url: `/api/v1/mcp-connections/${oauth.id}/reauthorize` },
      { method: 'DELETE', url: `/api/v1/mcp-connections/${connection.id}` },
      { method: 'POST', url: '/api/v1/mcp-connections/oauth/callback', payload: { state, code: 'c0de' } },
      { method: 'POST', url: `/api/v1/external-boards/${board.id}/sync` },
      { method: 'POST', url: `/api/v1/external-boards/${board.id}/details`, payload: { itemIds: [itemIds[1]] } },
      { method: 'POST', url: '/api/v1/imports/preview', payload: preview },
      { method: 'POST', url: '/api/v1/imports', payload: { ...preview, projectName: 'V', idempotencyKey: randomUUID() } },
    ] as const;
    for (const mutation of mutations) {
      const response = await app.inject({ ...mutation, headers: authed(viewer.cookie) });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
    for (const url of [
      '/api/v1/mcp-connections',
      `/api/v1/mcp-connections/${connection.id}`,
      `/api/v1/mcp-connections/${connection.id}/tools/${tool.id}`,
      `/api/v1/external-boards?connectionId=${connection.id}`,
      `/api/v1/external-boards/${board.id}/items`,
      `/api/v1/projects/${imported.id}`,
    ]) {
      const response = await app.inject({ method: 'GET', url, headers: authed(viewer.cookie) });
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).not.toContain(TEST_TOKEN);
      expect(response.body, url).not.toContain(state);
    }
    // No other mutation routes exist on the new resources.
    for (const [method, url] of [
      ['PUT', `/api/v1/mcp-connections/${connection.id}`],
      ['PATCH', `/api/v1/external-boards/${board.id}`],
      ['DELETE', `/api/v1/external-boards/${board.id}`],
      ['GET', `/api/v1/imports/${imported.id}`],
    ] as const) {
      expect((await app.inject({ method, url, headers: authed(owner.cookie) })).statusCode, `${method} ${url}`).toBe(404);
    }
  });
});

describe('GitHub connection isolation, role and read sweeps (ADR 0020, TS-9, AC-2, AC-19, AC-26)', () => {
  it('returns 404 for another organization’s repositories and projects before any GitHub call, 403 for viewer writes, and lets viewers read', async () => {
    const fake = new FakeGitHub();
    const gh = await githubApp(fake);
    try {
      const a = await connectedOrganization(gh, fake, 'iso-a');
      const repo = fake.repository(a.login, 'app', { branches: ['develop'] });
      const aProject = await githubProject(gh, a.owner);
      const linked = await gh.inject({
        method: 'POST',
        url: `/api/v1/projects/${aProject.id}/repository/link`,
        headers: authed(a.owner.cookie),
        payload: { githubRepositoryId: String(repo.id), targetBranch: { existing: 'develop' } },
      });
      expect(linked.statusCode).toBe(201);
      const repositoryId = (linked.json() as { id: string }).id;
      await testPrisma.repository.update({ where: { id: repositoryId }, data: { status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'not_npm' } });

      const b = await connectedOrganization(gh, fake, 'iso-b');
      const calls = fake.calls.length;
      const foreign = [
        { method: 'GET', url: `/api/v1/repositories/${repositoryId}/branches` },
        { method: 'POST', url: `/api/v1/repositories/${repositoryId}/branches`, payload: { name: 'x', from: { branch: 'main' } } },
        { method: 'PUT', url: `/api/v1/repositories/${repositoryId}/target-branch`, payload: { branch: 'main' } },
        { method: 'POST', url: `/api/v1/repositories/${repositoryId}/link/retry` },
        { method: 'POST', url: `/api/v1/projects/${aProject.id}/repository/link`, payload: { githubRepositoryId: String(repo.id), targetBranch: { existing: 'main' } } },
        { method: 'DELETE', url: `/api/v1/projects/${aProject.id}/repository/link` },
      ] as const;
      for (const attempt of foreign) {
        const response = await gh.inject({ ...attempt, headers: authed(b.owner.cookie) });
        expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
      }
      expect(fake.calls.length).toBe(calls);
      // B's own GitHub views never show A's connection or link.
      const bConnection = (await gh.inject({ method: 'GET', url: '/api/v1/github/connection', headers: authed(b.owner.cookie) })).json() as { ownerLogin: string };
      expect(bConnection.ownerLogin).toBe(b.login);
      for (const url of ['/api/v1/github/linkable-projects', '/api/v1/repositories']) {
        const body = (await gh.inject({ method: 'GET', url, headers: authed(b.owner.cookie) })).body;
        expect(body, url).not.toContain(aProject.id);
        expect(body, url).not.toContain(repositoryId);
        expect(body, url).not.toContain(a.login);
      }

      const viewer = await createMemberSession(gh, a.owner.organizationId, 'VIEWER');
      const writes = [
        { method: 'PUT', url: '/api/v1/github/connection', payload: { owner: 'acme', token: `github_pat_${'v'.repeat(30)}` } },
        { method: 'POST', url: '/api/v1/github/connection/verify' },
        { method: 'DELETE', url: '/api/v1/github/connection' },
        { method: 'POST', url: `/api/v1/repositories/${repositoryId}/branches`, payload: { name: 'x', from: { branch: 'main' } } },
        { method: 'PUT', url: `/api/v1/repositories/${repositoryId}/target-branch`, payload: { branch: 'main' } },
        { method: 'POST', url: `/api/v1/repositories/${repositoryId}/link/retry` },
        { method: 'POST', url: `/api/v1/projects/${aProject.id}/repository/link`, payload: { githubRepositoryId: String(repo.id), targetBranch: { existing: 'main' } } },
        { method: 'DELETE', url: `/api/v1/projects/${aProject.id}/repository/link` },
        // ADMIN-only reads.
        { method: 'GET', url: '/api/v1/github/repositories' },
        { method: 'GET', url: `/api/v1/github/repositories/${repo.id}/branches` },
        { method: 'GET', url: '/api/v1/github/linkable-projects' },
      ] as const;
      for (const mutation of writes) {
        const response = await gh.inject({ ...mutation, headers: authed(viewer.cookie) });
        expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
      }
      expect(await testPrisma.repository.count({ where: { id: repositoryId } })).toBe(1);
      expect(await testPrisma.gitHubConnection.count({ where: { organizationId: a.owner.organizationId } })).toBe(1);
      for (const url of ['/api/v1/github/connection', `/api/v1/repositories/${repositoryId}`, `/api/v1/repositories/${repositoryId}/branches`, '/api/v1/repositories']) {
        expect((await gh.inject({ method: 'GET', url, headers: authed(viewer.cookie) })).statusCode, url).toBe(200);
      }
    } finally {
      await gh.close();
    }
  });
});
