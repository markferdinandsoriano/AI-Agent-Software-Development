import { randomUUID } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Prisma, PrismaClient } from '@aico/database';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approvalListResponseSchema,
  createReleaseResponseSchema,
  DEFAULT_RELEASE_POLICY,
  deploymentSchema,
  environmentDetailSchema,
  environmentListResponseSchema,
  organizationSettingsSchema,
  overviewResponseSchema,
  projectDetailSchema,
  releaseDetailSchema,
  releaseListResponseSchema,
  releaseReportSchema,
  releaseReviewDetailSchema,
  taskListResponseSchema,
  defectListResponseSchema,
  environmentUrl,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, testArtifactStore, testPrisma, type TestSession } from '../../../test/helpers.ts';
import { deliveredProject, deliveryStack, type DeliveryStack } from '../../../test/phase6.ts';
import { renderReleaseReportMarkdown } from './report-markdown.ts';

/** Phase 6 API (REQ-14, REQ-19, REQ-72–REQ-78, REQ-94, REQ-102–REQ-112) against PostgreSQL with the fake deployment driver. */

const deployQueue = `api-deploy-${randomUUID()}`;
let app: FastifyInstance;
let stack: DeliveryStack;
beforeAll(async () => {
  app = await createTestApp({ WORKER_DEPLOY_QUEUE: deployQueue, WORKER_MAX_RUNNING_ENVIRONMENTS: '50' });
  stack = deliveryStack({ deployQueue });
});
afterAll(() => app.close());

const get = (session: TestSession, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });
const post = (session: TestSession, url: string, payload?: unknown) =>
  app.inject({ method: 'POST', url: `/api/v1${url}`, headers: authed(session.cookie), ...(payload === undefined ? {} : { payload: payload as object }) });

async function released() {
  const { owner, project } = await deliveredProject(app, stack);
  const release = await testPrisma.release.findFirstOrThrow({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' } });
  expect(release.status).toBe('released');
  const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
  const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
  return { owner, viewer, admin, project, release };
}

describe('GET /releases, /releases/:id and the report (REQ-94, REQ-102, REQ-103)', () => {
  it('lists, details and downloads a released candidate for every member; another organization sees nothing', async () => {
    const { owner, viewer, project, release } = await released();
    const list = releaseListResponseSchema.parse((await get(viewer, '/releases')).json());
    expect(list.items.map((r) => r.id)).toEqual([release.id]);
    expect(list.items[0]).toMatchObject({ version: '0.1.0', candidate: 1, tag: 'v0.1.0-rc.1', finalTag: 'v0.1.0', status: 'released', inProduction: true, onStaging: true, imageAvailable: true, commitShort: release.commitSha.slice(0, 7) });
    expect(releaseListResponseSchema.parse((await get(viewer, `/releases?projectId=${project.id}&status=released`)).json()).items).toHaveLength(1);
    expect(releaseListResponseSchema.parse((await get(viewer, `/releases?status=building`)).json()).items).toHaveLength(0);
    expect((await get(viewer, '/releases?limit=101')).statusCode).toBe(400);

    const detail = releaseDetailSchema.parse((await get(viewer, `/releases/${release.id}`)).json());
    expect(detail.checkRuns.map((c) => c.step)).toEqual(['install', 'build', 'lint', 'test', 'audit', 'package', 'smoke']);
    expect(detail.verification).toEqual({ health: 'passed', probes: 'passed', smoke: 'passed', securityReview: 'passed', qaVerification: 'passed' });
    expect(detail.reviews.map((r) => r.kind).sort()).toEqual(['qa_verification', 'security_readiness']);
    expect(detail.deployments.map((d) => [d.environmentName, d.action, d.status])).toEqual([
      ['staging', 'deploy', 'succeeded'],
      ['production', 'deploy', 'succeeded'],
    ]);
    expect(detail.reports.map((r) => r.stage)).toEqual(['final']);
    expect(detail.image).toMatchObject({ hasManifest: true, removedAt: null });
    expect(detail.changelog.entries.map((e) => e.taskKey)).toEqual(['api']);
    expect(detail.cost.reviewUsd).toBe('0.020000');
    expect(detail.policy).toMatchObject({ productionApproval: 'risk_accepted', blockSeverity: 'high' });

    const json = await get(viewer, `/releases/${release.id}/report`);
    expect(json.statusCode).toBe(200);
    expect(json.headers['content-type']).toMatch(/^application\/json/);
    expect(json.headers['content-disposition']).toBe('attachment; filename="todo-app-v0.1.0-rc1-report-1.json"');
    expect(json.headers['x-content-type-options']).toBe('nosniff');
    expect(json.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    const report = releaseReportSchema.parse(json.json());
    expect(report.header).toMatchObject({ status: 'released', finalTag: 'v0.1.0' });
    const md = await get(owner, `/releases/${release.id}/report?format=md&version=1`);
    expect(md.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(md.headers['content-disposition']).toBe('attachment; filename="todo-app-v0.1.0-rc1-report-1.md"');
    expect(md.body).toMatch(/^# Release report: Todo app v0\.1\.0/);
    expect(md.body).not.toContain('earlier commits');
    expect(md.body).toContain('- Release: 0.1.0 candidate 1 (v0.1.0-rc.1)');
    // A cut that read only the newest commits says how many earlier ones it left out (in the detail and the report).
    expect(renderReleaseReportMarkdown({ ...report, changelog: { ...report.changelog, omittedEarlierCommits: 12 } }, { hideReasons: true })).toContain('And 12 earlier commits, not read (a release reads the newest 2000).');
    await testPrisma.release.update({ where: { id: release.id }, data: { changelog: { ...detail.changelog, omittedEarlierCommits: 12 } } });
    expect(releaseDetailSchema.parse((await get(viewer, `/releases/${release.id}`)).json()).changelog.omittedEarlierCommits).toBe(12);
    await testPrisma.release.update({ where: { id: release.id }, data: { changelog: detail.changelog } });
    expect((await get(owner, `/releases/${release.id}/report?version=7`)).statusCode).toBe(404);
    expect((await get(owner, `/releases/${release.id}/report?format=html`)).statusCode).toBe(400);

    // Another organization: 404 by id, empty list, empty filter.
    const other = await createOtherOrg();
    expect((await get(other, `/releases/${release.id}`)).statusCode).toBe(404);
    expect((await get(other, `/releases/${release.id}/report`)).statusCode).toBe(404);
    expect(releaseListResponseSchema.parse((await get(other, `/releases?projectId=${project.id}`)).json()).items).toEqual([]);
  });

  it('redacts decision and deployment reasons for a Viewer: "(hidden)" in Markdown, null in JSON; Admin and Owner see them (REQ-94)', async () => {
    const { owner, admin, viewer, project, release } = await released();
    const row = await testPrisma.releaseReport.findFirstOrThrow({ where: { releaseId: release.id }, orderBy: { version: 'desc' } });
    const stored = releaseReportSchema.parse((await get(owner, `/releases/${release.id}/report`)).json());
    // The stored document, with a reason on every accepted risk, approval and deployment (and at least one of each).
    const at = new Date().toISOString();
    const document = releaseReportSchema.parse({
      ...stored,
      reportVersion: row.version + 1,
      quality: {
        ...stored.quality,
        acceptedRisks: [
          ...stored.quality.acceptedRisks.map((r) => ({ ...r, reason: 'Risk reason secret' })),
          { defectId: randomUUID(), title: 'Weak header', severity: 'high', source: 'release_security_review', status: 'accepted', resolvedBy: null, resolvedAt: at, reason: 'Risk reason secret' },
        ],
      },
      approvals: [...stored.approvals.map((a) => ({ ...a, reason: 'Approval reason secret' })), { kind: 'production_release', status: 'approved', decidedBy: null, decidedAt: at, reason: 'Approval reason secret' }],
      deployments: [
        ...stored.deployments.map((d) => ({ ...d, reason: 'Deployment reason secret' })),
        { environment: 'production', action: 'deploy', trigger: 'manual', status: 'succeeded', durationMs: 10, createdAt: at, reason: 'Deployment reason secret' },
      ],
    });
    // Reports are append-only: the document goes in as the next version, which the route serves by default.
    const reportId = randomUUID();
    const key = `org/${owner.organizationId}/project/${project.id}/release-report/${reportId}.json`;
    const put = await testArtifactStore.put(key, Buffer.from(JSON.stringify(document), 'utf8'));
    await testPrisma.releaseReport.create({
      data: { id: reportId, organizationId: owner.organizationId, projectId: project.id, releaseId: release.id, version: row.version + 1, stage: row.stage, documentKey: key, documentSha256: put.sha256, documentSizeBytes: put.size },
    });
    const reasons = (report: typeof document) => [...report.quality.acceptedRisks.map((r) => r.reason), ...report.approvals.map((a) => a.reason), ...report.deployments.map((d) => d.reason)];

    const viewerJson = await get(viewer, `/releases/${release.id}/report?format=json`);
    expect(viewerJson.statusCode).toBe(200);
    const redacted = releaseReportSchema.parse(viewerJson.json());
    expect(reasons(redacted).length).toBe(reasons(document).length);
    expect(reasons(redacted).every((r) => r === null)).toBe(true);
    expect(viewerJson.body).not.toContain('reason secret');
    // Everything else is the stored document.
    expect({ ...redacted, quality: { ...redacted.quality, acceptedRisks: [] }, approvals: [], deployments: [] }).toEqual({ ...document, quality: { ...document.quality, acceptedRisks: [] }, approvals: [], deployments: [] });
    const viewerMd = await get(viewer, `/releases/${release.id}/report?format=md`);
    expect(viewerMd.statusCode).toBe(200);
    expect(viewerMd.body).not.toContain('reason secret');
    expect(viewerMd.body.match(/\(hidden\)/g)).toHaveLength(reasons(document).length);

    for (const member of [admin, owner]) {
      const json = releaseReportSchema.parse((await get(member, `/releases/${release.id}/report?format=json`)).json());
      expect(json).toEqual(document);
      const md = await get(member, `/releases/${release.id}/report?format=md`);
      expect(md.statusCode).toBe(200);
      expect(md.body).not.toContain('(hidden)');
      expect(md.body.match(/Risk reason secret/g)).toHaveLength(document.quality.acceptedRisks.length);
      expect(md.body.match(/Approval reason secret/g)).toHaveLength(document.approvals.length);
      expect(md.body.match(/Deployment reason secret/g)).toHaveLength(document.deployments.length);
    }
  });

  it('serves review documents, verifies stored bytes, and names release check logs (REQ-104, REQ-109)', async () => {
    const { viewer, release } = await released();
    const review = await testPrisma.releaseReview.findFirstOrThrow({ where: { releaseId: release.id, kind: 'qa_verification' } });
    const detail = releaseReviewDetailSchema.parse((await get(viewer, `/release-reviews/${review.id}`)).json());
    expect(detail).toMatchObject({ kind: 'qa_verification', verdict: 'passed', release: { id: release.id, tag: 'v0.1.0-rc.1' }, document: { kind: 'qa_verification' } });
    const check = await testPrisma.checkRun.findFirstOrThrow({ where: { releaseId: release.id, step: 'test' } });
    const log = await get(viewer, `/check-runs/${check.id}/log`);
    expect(log.statusCode).toBe(200);
    expect(log.headers['content-disposition']).toBe(`attachment; filename="release-0.1.0-rc1-test-${check.id.slice(0, 8)}.log"`);
    const deployment = await testPrisma.deployment.findFirstOrThrow({ where: { releaseId: release.id, logKey: { not: null } } });
    const deploymentLog = await get(viewer, `/deployments/${deployment.id}/log`);
    expect(deploymentLog.statusCode).toBe(200);
    expect(deploymentLog.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(deploymentLog.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    // Tampered objects are refused (sha256), never shown.
    const reportRow = await testPrisma.releaseReport.findFirstOrThrow({ where: { releaseId: release.id } });
    for (const key of [review.documentKey!, reportRow.documentKey, deployment.logKey!]) {
      const file = path.join(testArtifactStore.root, key);
      chmodSync(file, 0o600);
      writeFileSync(file, '<script>alert(1)</script>');
    }
    for (const url of [`/release-reviews/${review.id}`, `/releases/${release.id}/report`, `/deployments/${deployment.id}/log`]) {
      const response = await get(viewer, url);
      expect(response.statusCode, url).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'ARTIFACT_UNAVAILABLE' } });
      expect(response.body).not.toContain('script');
    }
  });
});

let otherOrgSession: TestSession | null = null;
async function createOtherOrg(): Promise<TestSession> {
  if (otherOrgSession) return otherOrgSession;
  const { signUp } = await import('../../../test/helpers.ts');
  otherOrgSession = await signUp(app, { organizationName: 'Other org' });
  return otherOrgSession;
}

describe('environments and manual deployments (REQ-72–REQ-78, REQ-105, REQ-106)', () => {
  it('lists environments with capacity and URLs, and starts and stops staging through the API and the lane', async () => {
    const { owner, viewer, admin, project, release } = await released();
    const list = environmentListResponseSchema.parse((await get(viewer, `/environments?projectId=${project.id}`)).json());
    expect(list.items.map((e) => [e.name, e.status, e.desiredState])).toEqual([
      ['staging', 'stopped', 'stopped'],
      ['production', 'running', 'running'],
    ]);
    const staging = list.items.find((e) => e.name === 'staging')!;
    const production = list.items.find((e) => e.name === 'production')!;
    // S6-2: the environment's own *.localhost hostname on its port (the edge refuses any other Host).
    expect(production.url).toBe(environmentUrl(project.id, 'production', production.port!));
    expect(production.url).toMatch(/^http:\/\/[0-9a-f]{32}-production\.localhost:209[0-9]{2}$/);
    expect(production.currentRelease).toMatchObject({ id: release.id, tag: 'v0.1.0-rc.1', imageRemoved: false });
    expect(staging.lastDeployment).toMatchObject({ action: 'stop', trigger: 'release_pipeline', status: 'succeeded' });
    // S6-10: availability and this organization's own count and quota (default 3); no host-wide count.
    expect(list.capacity).toEqual({ available: true, organizationRunning: 1, organizationMax: 3 });
    expect(JSON.stringify(list.capacity)).not.toMatch(/"running"|"max"/);
    expect(list.freeze).toEqual({ active: false, reason: null });

    // Viewers may not operate; another organization gets 404; a staging start by an admin is accepted (202).
    expect((await post(viewer, `/environments/${staging.id}/deployments`, { action: 'start' })).statusCode).toBe(403);
    expect((await post(await createOtherOrg(), `/environments/${staging.id}/deployments`, { action: 'start' })).statusCode).toBe(404);
    expect((await post(admin, `/environments/${staging.id}/deployments`, { action: 'start', releaseId: release.id })).statusCode).toBe(400);
    const started = await post(admin, `/environments/${staging.id}/deployments`, { action: 'start' });
    expect(started.statusCode, started.body).toBe(202);
    const deployment = deploymentSchema.parse(started.json());
    expect(deployment).toMatchObject({ action: 'start', trigger: 'manual', status: 'queued', requestedBy: { id: admin.userId } });
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { targetId: deployment.id, action: 'deployment.requested' } });
    expect(audit).toMatchObject({ actorUserId: admin.userId, targetType: 'deployment' });
    expect(audit.metadata).toMatchObject({ action: 'start', environment: 'staging', trigger: 'manual', status: 'queued' });
    const busy = await post(admin, `/environments/${staging.id}/deployments`, { action: 'stop' });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ error: { code: 'DEPLOYMENT_IN_PROGRESS', details: { reason: 'in_progress' } } });
    expect(await stack.lane.drain()).toBe(1);
    const detail = environmentDetailSchema.parse((await get(viewer, `/environments/${staging.id}`)).json());
    expect(detail).toMatchObject({ status: 'running', desiredState: 'running', approverRole: 'ADMIN' });
    expect(detail.deployments[0]).toMatchObject({ id: deployment.id, status: 'succeeded', hasLog: true });
    const again = await post(owner, `/environments/${staging.id}/deployments`, { action: 'start' });
    expect(again.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'already_running' } } });

    // By name (A-41): stop staging, then a manual staging deploy of the release.
    const stopped = await post(admin, `/projects/${project.id}/environments/staging/deployments`, { action: 'stop', reason: 'Saving memory' });
    expect(stopped.statusCode).toBe(202);
    await stack.lane.drain();
    const viewerView = deploymentSchema.parse((await get(viewer, `/deployments/${deploymentSchema.parse(stopped.json()).id}`)).json());
    expect(viewerView).toMatchObject({ status: 'succeeded', reason: null });
    expect(deploymentSchema.parse((await get(admin, `/deployments/${viewerView.id}`)).json()).reason).toBe('Saving memory');
    expect((await post(admin, `/projects/${project.id}/environments/qa/deployments`, { action: 'stop' })).statusCode).toBe(400);
    expect((await post(await createOtherOrg(), `/projects/${project.id}/environments/staging/deployments`, { action: 'stop' })).statusCode).toBe(404);
  });

  it('checks production deploys: reason, approver role, approval with a deployment subject, cancel', async () => {
    const { owner, admin, viewer, project, release } = await released();
    const production = (await testPrisma.environment.findFirstOrThrow({ where: { projectId: project.id, name: 'production' } })).id;
    const noReason = await post(admin, `/environments/${production}/deployments`, { action: 'deploy', releaseId: release.id });
    expect(noReason.statusCode).toBe(400);
    expect(noReason.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    const current = await post(admin, `/environments/${production}/deployments`, { action: 'deploy', releaseId: release.id, reason: 'Again' });
    expect(current.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'already_current' } } });
    const rollback = await post(admin, `/environments/${production}/deployments`, { action: 'rollback' });
    expect(rollback.json()).toMatchObject({ error: { code: 'RELEASE_NOT_DEPLOYABLE', details: { reason: 'no_previous_release' } } });

    // Stop production, then ask for a deploy under `always`: an approval with a deployment subject.
    await post(admin, `/environments/${production}/deployments`, { action: 'stop' });
    await stack.lane.drain();
    await testPrisma.organization.update({ where: { id: owner.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, productionApproval: 'always', approverRole: 'OWNER' } } });
    const refused = await post(admin, `/environments/${production}/deployments`, { action: 'deploy', releaseId: release.id, reason: 'Back up' });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'APPROVER_ROLE_REQUIRED' } });
    const asked = await post(owner, `/environments/${production}/deployments`, { action: 'deploy', releaseId: release.id, reason: 'Back up' });
    expect(asked.statusCode, asked.body).toBe(202);
    const pending = deploymentSchema.parse(asked.json());
    expect(pending).toMatchObject({ status: 'awaiting_approval', approvalId: expect.any(String) });
    const approvals = approvalListResponseSchema.parse((await get(admin, '/approvals?status=pending')).json());
    const approval = approvals.items.find((a) => a.id === pending.approvalId)!;
    expect(approval).toMatchObject({ kind: 'production_release', subjectType: 'deployment', deployment: { id: pending.id, environmentName: 'production' }, decisionBlockedReason: 'approver_role' });
    if (approval.kind !== 'production_release') throw new Error('unreachable');
    expect(approval.payload).toMatchObject({ trigger: 'manual', askedBecause: 'always', requestedBy: { id: owner.userId }, repositoryProvider: 'local', deploymentId: pending.id });
    expect((await post(admin, `/approvals/${approval.id}/approve`, {})).statusCode).toBe(403);
    expect((await post(viewer, `/approvals/${approval.id}/approve`, {})).statusCode).toBe(403);
    // A second deploy request waits behind the first; cancel works once and repeats as a no-op.
    const second = await post(owner, `/environments/${production}/deployments`, { action: 'deploy', releaseId: release.id, reason: 'Twice' });
    expect(second.json()).toMatchObject({ error: { code: 'DEPLOYMENT_IN_PROGRESS', details: { reason: 'pending_request' } } });
    expect((await post(viewer, `/deployments/${pending.id}/cancel`)).statusCode).toBe(403);
    const cancelled = await post(admin, `/deployments/${pending.id}/cancel`);
    expect(cancelled.statusCode).toBe(200);
    expect(deploymentSchema.parse(cancelled.json()).status).toBe('cancelled');
    expect((await post(admin, `/deployments/${pending.id}/cancel`)).statusCode).toBe(200);
    expect(await testPrisma.auditLog.count({ where: { targetId: pending.id, action: 'deployment.cancelled' } })).toBe(1);
    expect((await testPrisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('cancelled');
    // Ask again and approve as the owner: the deploy is queued on the API's deploy queue and the lane runs it.
    const third = deploymentSchema.parse((await post(owner, `/environments/${production}/deployments`, { action: 'deploy', releaseId: release.id, reason: 'Third' })).json());
    const approved = await post(owner, `/approvals/${third.approvalId}/approve`, {});
    expect(approved.statusCode, approved.body).toBe(200);
    expect(await testPrisma.job.count({ where: { queue: deployQueue, status: 'queued' } })).toBeGreaterThan(0);
    await stack.lane.drain();
    expect(deploymentSchema.parse((await get(owner, `/deployments/${third.id}`)).json()).status).toBe('succeeded');
    const finished = await post(admin, `/deployments/${third.id}/cancel`);
    expect(finished.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'deployment_finished' } } });
  });

  it('refuses a start beyond the host capacity (AC-45)', async () => {
    const small = await createTestApp({ WORKER_DEPLOY_QUEUE: deployQueue, WORKER_MAX_RUNNING_ENVIRONMENTS: '1' });
    try {
      const { admin, viewer, project } = await released();
      const staging = (await testPrisma.environment.findFirstOrThrow({ where: { projectId: project.id, name: 'staging' } })).id;
      const response = await small.inject({ method: 'POST', url: `/api/v1/environments/${staging}/deployments`, headers: authed(admin.cookie), payload: { action: 'start' } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'ENVIRONMENT_CAPACITY', details: { reason: 'capacity', limit: 'host', max: 1 } } });
      // The per-organization quota defaults to the host's limit when that is lower (S6-3); the list says no room.
      const list = environmentListResponseSchema.parse((await small.inject({ method: 'GET', url: `/api/v1/environments?projectId=${project.id}`, headers: authed(viewer.cookie) })).json());
      expect(list.capacity).toEqual({ available: false, organizationRunning: 1, organizationMax: 1 });
    } finally {
      await small.close();
    }
  });

  it("refuses a start beyond the organization's environment quota, naming that limit (S6-3)", async () => {
    const quota = await createTestApp({ WORKER_DEPLOY_QUEUE: deployQueue, WORKER_MAX_RUNNING_ENVIRONMENTS: '50', WORKER_MAX_ENVIRONMENTS_PER_ORG: '1' });
    try {
      const { admin, viewer, project } = await released();
      const staging = (await testPrisma.environment.findFirstOrThrow({ where: { projectId: project.id, name: 'staging' } })).id;
      const response = await quota.inject({ method: 'POST', url: `/api/v1/environments/${staging}/deployments`, headers: authed(admin.cookie), payload: { action: 'start' } });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ error: { code: 'ENVIRONMENT_CAPACITY', details: { reason: 'capacity', limit: 'organization', max: 1 } } });
      const list = environmentListResponseSchema.parse((await quota.inject({ method: 'GET', url: `/api/v1/environments`, headers: authed(viewer.cookie) })).json());
      expect(list.capacity).toEqual({ available: false, organizationRunning: 1, organizationMax: 1 });
      // A quota above the host's limit is refused at startup (the API and the worker must agree).
      await expect(createTestApp({ WORKER_MAX_RUNNING_ENVIRONMENTS: '2', WORKER_MAX_ENVIRONMENTS_PER_ORG: '3' })).rejects.toThrow(/WORKER_MAX_ENVIRONMENTS_PER_ORG/);
    } finally {
      await quota.close();
    }
  });
});

describe('production approval through /approvals (REQ-65–REQ-68)', () => {
  it('lists 25 pending production approvals with as many queries as one (F2)', async () => {
    const { owner, project } = await deliveredProject(app, stack, { policy: { productionApproval: 'always', separationOfDuties: true } });
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const counter = { queries: 0 };
    const counting = testPrisma.$extends({
      query: {
        $allOperations({ args, query }) {
          counter.queries++;
          return query(args);
        },
      },
    }) as unknown as PrismaClient;
    const counted = await createTestApp({ WORKER_DEPLOY_QUEUE: deployQueue, WORKER_MAX_RUNNING_ENVIRONMENTS: '50' }, { prisma: counting });
    try {
      const list = async () => {
        counter.queries = 0;
        const response = await counted.inject({ method: 'GET', url: '/api/v1/approvals?status=pending&limit=25', headers: authed(admin.cookie) });
        expect(response.statusCode, response.body).toBe(200);
        return { queries: counter.queries, page: approvalListResponseSchema.parse(response.json()) };
      };
      // Approvals about their own releases (other candidates), with separation of duties on in the snapshot and live.
      const first = await testPrisma.approval.findFirstOrThrow({ where: { projectId: project.id, kind: 'production_release', status: 'pending' } });
      const release = await testPrisma.release.findFirstOrThrow({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' } });
      const addApprovals = async (from: number, to: number) => {
        for (let n = from; n <= to; n++) {
          const candidate = await testPrisma.release.create({
            data: {
              organizationId: release.organizationId,
              projectId: release.projectId,
              repositoryId: release.repositoryId,
              taskId: release.taskId,
              runId: release.runId,
              version: `0.0.${n}`,
              candidate: 1,
              tag: `v0.0.${n}-rc.1`,
              commitSha: release.commitSha,
              status: 'verified',
              policy: release.policy as Prisma.InputJsonValue,
              changelog: release.changelog as Prisma.InputJsonValue,
            },
            select: { id: true },
          });
          await testPrisma.approval.create({
            data: {
              organizationId: owner.organizationId,
              kind: 'production_release',
              subjectType: 'deployment',
              subjectId: randomUUID(),
              projectId: project.id,
              payload: { ...(first.payload as object), releaseId: candidate.id, policy: { productionApproval: 'always', approverRole: 'ADMIN', separationOfDuties: true } },
            },
          });
        }
      };
      // Two (a task subject and a deployment subject), then 25: the same number of queries.
      await addApprovals(1, 1);
      const two = await list();
      expect(two.page.items).toHaveLength(2);
      expect(two.queries).toBeGreaterThan(0);
      await addApprovals(2, 24);
      const many = await list();
      expect(many.page.items).toHaveLength(25);
      expect(many.page.items.every((a) => a.kind === 'production_release' && a.decisionBlockedReason === null)).toBe(true);
      expect(many.queries).toBe(two.queries);
    } finally {
      await counted.close();
    }
  });

  it('lists the pipeline approval with its payload and approves it with the right role', async () => {
    const { owner, project } = await deliveredProject(app, stack, { policy: { productionApproval: 'always' } });
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const approvals = approvalListResponseSchema.parse((await get(admin, '/approvals')).json());
    const approval = approvals.items.find((a) => a.kind === 'production_release' && a.projectId === project.id)!;
    expect(approval).toMatchObject({ subjectType: 'task', deployment: null, decisionBlockedReason: null, status: 'pending' });
    const detail = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    expect(detail.pendingApproval).toMatchObject({ kind: 'production_release' });
    const releaseTask = detail.tasks.find((t) => t.kind === 'release')!;
    expect(releaseTask).toMatchObject({ status: 'awaiting_approval', approvalKind: 'production_release', release: { version: '0.1.0', candidate: 1, status: 'verified', phase: 'awaiting_approval' } });
    expect(detail.releaseTaskId).toBe(releaseTask.id);
    const approved = await post(admin, `/approvals/${approval.id}/approve`, { reason: 'Ship it' });
    expect(approved.statusCode, approved.body).toBe(200);
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { targetId: approval.id, action: 'approval.approved' } });
    expect(audit.metadata).toMatchObject({ kind: 'production_release', decisionReason: 'Ship it' });
    await stack.drain(project.id);
    const release = await testPrisma.release.findFirstOrThrow({ where: { projectId: project.id } });
    expect(release.status).toBe('released');
  });
});

describe('POST /projects/:id/releases (REQ-19)', () => {
  it('creates the release task of a finished project once, for admins, audited', async () => {
    const { owner, project } = await deliveredProject(app, stack, { policy: { enabled: false } });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await post(owner, `/projects/${project.id}/releases`)).json()).toMatchObject({ error: { code: 'RELEASE_POLICY_DISABLED' } });
    await testPrisma.organization.update({ where: { id: owner.organizationId }, data: { releasePolicy: DEFAULT_RELEASE_POLICY } });
    expect((await post(viewer, `/projects/${project.id}/releases`)).statusCode).toBe(403);
    expect((await post(await createOtherOrg(), `/projects/${project.id}/releases`)).statusCode).toBe(404);
    const created = await post(owner, `/projects/${project.id}/releases`);
    expect(created.statusCode, created.body).toBe(201);
    const { taskId } = createReleaseResponseSchema.parse(created.json());
    expect(await testPrisma.auditLog.count({ where: { targetId: taskId, action: 'release.created_manually' } })).toBe(1);
    expect((await post(owner, `/projects/${project.id}/releases`)).json()).toMatchObject({ error: { code: 'RELEASE_TASK_EXISTS' } });
    const board = taskListResponseSchema.parse((await get(viewer, `/tasks?projectId=${project.id}`)).json());
    expect(board.items.find((t) => t.id === taskId)).toMatchObject({ kind: 'release', release: null });
    await stack.drain(project.id);
    const after = taskListResponseSchema.parse((await get(viewer, `/tasks?projectId=${project.id}`)).json());
    expect(after.items.find((t) => t.id === taskId)).toMatchObject({ kind: 'release', status: 'succeeded', release: { status: 'released', candidate: 1 } });
    expect(after.items.filter((t) => t.id !== taskId).every((t) => t.kind === 'work')).toBe(true);
  });
});

describe('organization settings, overview and defects (REQ-14, REQ-111)', () => {
  it('replaces the release policy and caps with audits, refuses separation without two approvers, and only for owners', async () => {
    const { owner, project } = await deliveredProject(app, stack, { policy: { freeze: { active: true, reason: 'Launch week' } } });
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const patch = (session: TestSession, payload: object) => app.inject({ method: 'PATCH', url: '/api/v1/organization/settings', headers: authed(session.cookie), payload });
    // Frozen: the release waits for production.
    const waiting = await testPrisma.release.findFirstOrThrow({ where: { projectId: project.id } });
    expect(waiting).toMatchObject({ status: 'verified', phase: 'waiting_for_window' });
    expect((await patch(admin, { releasePolicy: DEFAULT_RELEASE_POLICY })).statusCode).toBe(403);
    expect((await patch(owner, { releasePolicy: { ...DEFAULT_RELEASE_POLICY, freeze: { active: true, reason: '' } } })).statusCode).toBe(400);
    expect((await patch(owner, { maxConcurrentRunsPerProject: 9 })).statusCode).toBe(400);
    const lifted = await patch(owner, { releasePolicy: DEFAULT_RELEASE_POLICY, maxConcurrentRunsPerProject: 3, maxConcurrentRuns: 4 });
    expect(lifted.statusCode, lifted.body).toBe(200);
    expect(organizationSettingsSchema.parse(lifted.json())).toMatchObject({ releasePolicy: DEFAULT_RELEASE_POLICY, maxConcurrentRunsPerProject: 3, maxConcurrentRuns: 4 });
    const policyAudit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'organization.release_policy_updated' } });
    expect(policyAudit.metadata).toMatchObject({ from: { freeze: { active: true, reason: 'Launch week' } }, to: { freeze: { active: false } } });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'organization.scheduling_updated' } })).toBe(1);
    // The waiting release job became due at once (REQ-14).
    const job = await testPrisma.job.findFirstOrThrow({ where: { payload: { path: ['taskId'], equals: waiting.taskId }, status: 'queued' } });
    expect(job.runAfter.getTime()).toBeLessThanOrEqual(Date.now());
    // The same policy again changes nothing (deep comparison).
    await patch(owner, { releasePolicy: { ...DEFAULT_RELEASE_POLICY } });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'organization.release_policy_updated' } })).toBe(1);
    // Separation of duties needs two approvers at the role: OWNER only has one; ADMIN counts the admin too.
    const owners = await patch(owner, { releasePolicy: { ...DEFAULT_RELEASE_POLICY, approverRole: 'OWNER', separationOfDuties: true } });
    expect(owners.statusCode).toBe(409);
    expect(owners.json()).toMatchObject({ error: { code: 'NOT_ENOUGH_APPROVERS', details: { approvers: 1 } } });
    expect((await patch(owner, { releasePolicy: { ...DEFAULT_RELEASE_POLICY, separationOfDuties: true } })).statusCode).toBe(200);

    await stack.drain(project.id);
    const overview = overviewResponseSchema.parse((await get(admin, '/overview')).json());
    expect(overview.delivery).toEqual({ releasesInProduction: 1, environmentsUnhealthy: 0, productionApprovalsWaiting: 0 });
    const defects = defectListResponseSchema.parse((await get(admin, `/defects?releaseId=${waiting.id}`)).json());
    expect(defects.items).toEqual([]);
  });
});
