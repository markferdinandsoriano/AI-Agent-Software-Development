import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeCodeChangeFiles, type FakeResponder } from '@aico/agent-runtime';
import { auditLogListResponseSchema, defectDetailSchema, defectListResponseSchema, errorResponseSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';
import { gatedProject } from '../../../test/phase5.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const get = (session: TestSession, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });
const resolve = (session: TestSession, id: string, payload: unknown) =>
  app.inject({ method: 'POST', url: `/api/v1/defects/${id}/resolution`, headers: authed(session.cookie), payload: payload as object });

// A made-up value for the secret scanner tests, assembled at runtime so repository secret scanners don't flag the fixture.
const SCANNER_FIXTURE_VALUE = ['Zq7R', 'k2Wm', '9Tn4', 'Xv8B'].join('');

/** The backend change carries a low-severity credential-like value in a test file: a non-blocking secrets defect. */
const lowSecret: FakeResponder = (request) => {
  if (request.outputSchemaId !== 'engineer.code_change') return { kind: 'fixture' };
  const fixture = fakeCodeChangeFiles('BACKEND', 'Store briefs and serve task statuses.');
  const test = Object.keys(fixture.files).find((p) => p.endsWith('.test.ts'))!;
  return { kind: 'files', files: { ...fixture.files, [test]: `const password = '${SCANNER_FIXTURE_VALUE}';\n${fixture.files[test]}` }, output: fixture.output };
};

/** A project with one blocking security defect (exhausted, waiting for a decision) and one non-blocking secrets defect. */
async function defectsProject() {
  const gated = await gatedProject(app, { scenario: 'exhaust', respond: lowSecret });
  const defects = await testPrisma.defect.findMany({ where: { projectId: gated.project.id }, orderBy: { id: 'asc' } });
  const blocking = defects.find((d) => d.source === 'security_review')!;
  const low = defects.find((d) => d.source === 'secrets')!;
  return { ...gated, blocking, low };
}

describe('GET /defects and /defects/:id (REQ-57, REQ-58, AC-46)', () => {
  it('lists the organization’s defects newest first with facet counts, filters and stable cursor pages', async () => {
    const { owner, project, blocking, low, pullRequestId } = await defectsProject();
    expect(blocking).toMatchObject({ blocking: true, remediable: true, status: 'open', severity: 'high' });
    expect(low).toMatchObject({ blocking: false, severity: 'low', status: 'open' });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const all = defectListResponseSchema.parse((await get(viewer, '/defects')).json());
    expect(all.items.map((d) => d.id)).toEqual([low.id, blocking.id].sort().reverse());
    expect(all.counts.byStatus).toEqual({ open: 2, fixed: 0, accepted: 0, wont_fix: 0, obsolete: 0 });
    expect(all.counts.bySeverity).toEqual({ critical: 0, high: 1, medium: 0, low: 1 });
    expect(all.items.find((d) => d.id === blocking.id)).toMatchObject({
      project: { id: project.id, name: 'Todo app' },
      task: { key: 'api', role: 'BACKEND' },
      pullRequest: { id: pullRequestId, status: 'open' },
      source: 'security_review',
      category: 'injection',
      cwe: 'CWE-89',
    });
    const high = defectListResponseSchema.parse((await get(viewer, '/defects?severity=high')).json());
    expect(high.items.map((d) => d.id)).toEqual([blocking.id]);
    // Facets: the severity filter does not narrow the severity counts; it narrows the status counts.
    expect(high.counts.bySeverity).toEqual({ critical: 0, high: 1, medium: 0, low: 1 });
    expect(high.counts.byStatus.open).toBe(1);
    expect(defectListResponseSchema.parse((await get(viewer, '/defects?source=secrets&source=audit')).json()).items.map((d) => d.id)).toEqual([low.id]);
    expect(defectListResponseSchema.parse((await get(viewer, `/defects?pullRequestId=${pullRequestId}&status=open`)).json()).items).toHaveLength(2);
    const fixed = defectListResponseSchema.parse((await get(viewer, '/defects?status=fixed')).json());
    expect(fixed.items).toEqual([]);
    expect(fixed.counts.byStatus.open).toBe(2);
    const first = defectListResponseSchema.parse((await get(viewer, '/defects?limit=1')).json());
    const second = defectListResponseSchema.parse((await get(viewer, `/defects?limit=1&cursor=${first.nextCursor}`)).json());
    expect([...first.items, ...second.items].map((d) => d.id)).toEqual(all.items.map((d) => d.id));
    expect(second.nextCursor).toBeNull();
    expect((await get(viewer, '/defects?limit=101')).statusCode).toBe(400);
    expect((await get(viewer, '/defects?severity=severe')).statusCode).toBe(400);
  });

  it('returns a defect with its task, pull request, run, review, secret rule and the pending approval', async () => {
    const { owner, blocking, low, apiTaskId } = await defectsProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const approval = await testPrisma.approval.findFirstOrThrow({ where: { subjectId: apiTaskId, kind: 'quality_gate' } });
    const detail = defectDetailSchema.parse((await get(viewer, `/defects/${blocking.id}`)).json());
    expect(detail).toMatchObject({
      run: { purpose: 'security_review' },
      review: { kind: 'security', round: 0 },
      fixedByReview: null,
      resolvedBy: null,
      resolutionReason: null,
      advisoryUrl: null,
      secretRuleId: null,
      pendingApprovalId: approval.id,
      repository: { name: expect.any(String) },
    });
    const secret = defectDetailSchema.parse((await get(viewer, `/defects/${low.id}`)).json());
    expect(secret).toMatchObject({ source: 'secrets', secretRuleId: 'credential_assignment', secretPreview: '(16 chars)', run: { purpose: 'task' }, review: null });
    expect(JSON.stringify(secret)).not.toContain('Zq7Rk2Wm');
  });

  it('hides another organization’s defects: 404 by id, empty lists for foreign filters', async () => {
    const { project, blocking } = await defectsProject();
    const stranger = await signUp(app);
    expect((await get(stranger, `/defects/${blocking.id}`)).statusCode).toBe(404);
    expect((await resolve(stranger, blocking.id, { status: 'accepted', reason: 'x' })).statusCode).toBe(404);
    const foreign = defectListResponseSchema.parse((await get(stranger, `/defects?projectId=${project.id}`)).json());
    expect(foreign.items).toEqual([]);
    expect(foreign.counts.byStatus.open).toBe(0);
    expect((await get(stranger, '/defects')).body).not.toContain(blocking.id);
  });
});

describe('POST /defects/:id/resolution (REQ-59, AC-47)', () => {
  it('lets an admin accept a non-blocking defect once, audited; refuses another status, blocking defects and viewers', async () => {
    const { owner, blocking, low } = await defectsProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await resolve(viewer, low.id, { status: 'accepted', reason: 'Fixture' })).statusCode).toBe(403);
    for (const payload of [{ status: 'fixed', reason: 'x' }, { status: 'accepted', reason: '  ' }, { status: 'accepted' }, { status: 'accepted', reason: 'x'.repeat(1001) }, { status: 'accepted', reason: 'x', extra: 1 }]) {
      expect((await resolve(admin, low.id, payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    const accepted = await resolve(admin, low.id, { status: 'accepted', reason: 'Known test fixture' });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(defectDetailSchema.parse(accepted.json())).toMatchObject({ status: 'accepted', resolvedBy: { id: admin.userId }, resolutionReason: 'Known test fixture', resolvedAt: expect.any(String) });
    const audits = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'defect.resolved' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: admin.userId, targetType: 'defect', targetId: low.id });
    expect(audits[0]!.metadata).toMatchObject({ status: 'accepted', severity: 'low', source: 'secrets', decisionReason: 'Known test fixture' });
    // Repeat: no-op, no second audit row; another status: 409.
    expect((await resolve(admin, low.id, { status: 'accepted', reason: 'Again' })).statusCode).toBe(200);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'defect.resolved' } })).toBe(1);
    const other = await resolve(admin, low.id, { status: 'wont_fix', reason: 'No' });
    expect(other.statusCode).toBe(409);
    expect(errorResponseSchema.parse(other.json()).error).toMatchObject({ code: 'CONFLICT', details: { reason: 'defect_already_resolved' } });
    const decided = await resolve(admin, blocking.id, { status: 'accepted', reason: 'Not here' });
    expect(decided.statusCode).toBe(409);
    expect(errorResponseSchema.parse(decided.json()).error.code).toBe('DEFECT_DECIDED_BY_APPROVAL');
    // Viewers see the audit row without the reason (REQ-62).
    const log = auditLogListResponseSchema.parse((await get(viewer, '/audit-logs?limit=100')).json());
    const row = log.items.find((entry) => entry.action === 'defect.resolved')!;
    expect(row.metadata).not.toHaveProperty('decisionReason');
    // S5-9: nor in the defect itself; admins and owners read it.
    expect(defectDetailSchema.parse((await get(viewer, `/defects/${low.id}`)).json()).resolutionReason).toBeNull();
    expect(defectDetailSchema.parse((await get(admin, `/defects/${low.id}`)).json()).resolutionReason).toBe('Known test fixture');
    expect(defectDetailSchema.parse((await get(owner, `/defects/${low.id}`)).json()).resolutionReason).toBe('Known test fixture');
  });
});

describe('defect facets from one grouped query (P-6)', () => {
  it('counts by status ignoring the status filter and by severity ignoring the severity filter, under every other filter', async () => {
    const { owner, blocking, pullRequestId } = await defectsProject();
    const base = await testPrisma.defect.findUniqueOrThrow({ where: { id: blocking.id } });
    const statuses = ['open', 'fixed', 'accepted', 'wont_fix', 'obsolete'] as const;
    const severities = ['critical', 'high', 'medium', 'low'] as const;
    // A spread of rows on the same pull request (direct writes: the shapes, not the workflow, are under test here).
    for (let i = 0; i < 14; i++) {
      const status = statuses[i % statuses.length]!;
      await testPrisma.defect.create({
        data: {
          organizationId: base.organizationId, projectId: base.projectId, repositoryId: base.repositoryId, taskId: base.taskId, pullRequestId: base.pullRequestId,
          runId: base.runId, source: i % 3 === 0 ? 'qa_review' : 'security_review', severity: severities[(i * 3) % severities.length]!, category: 'other',
          title: `f${i}`, description: 'd', recommendation: 'r', fingerprint: `${i.toString(16).padStart(2, '0')}`.repeat(32), blocking: false, remediable: true,
          status, ...(status === 'open' ? {} : { resolvedAt: new Date() }),
        },
      });
    }
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const rows = await testPrisma.defect.findMany({ where: { organizationId: owner.organizationId }, select: { status: true, severity: true, source: true, pullRequestId: true } });
    const expected = (filter: { status?: string[]; severity?: string[]; source?: string[] }) => {
      const scoped = rows.filter((r) => !filter.source || filter.source.includes(r.source));
      return {
        byStatus: Object.fromEntries(statuses.map((s) => [s, scoped.filter((r) => r.status === s && (!filter.severity || filter.severity.includes(r.severity))).length])),
        bySeverity: Object.fromEntries(severities.map((v) => [v, scoped.filter((r) => r.severity === v && (!filter.status || filter.status.includes(r.status))).length])),
      };
    };
    const cases: { query: string; filter: { status?: string[]; severity?: string[]; source?: string[] } }[] = [
      { query: '', filter: {} },
      { query: 'status=open', filter: { status: ['open'] } },
      { query: 'severity=high&severity=low', filter: { severity: ['high', 'low'] } },
      { query: 'status=fixed&status=accepted&severity=critical', filter: { status: ['fixed', 'accepted'], severity: ['critical'] } },
      { query: 'source=qa_review&status=open&severity=medium', filter: { source: ['qa_review'], status: ['open'], severity: ['medium'] } },
      { query: `pullRequestId=${pullRequestId}&status=obsolete`, filter: { status: ['obsolete'] } },
    ];
    for (const { query, filter } of cases) {
      const page = defectListResponseSchema.parse((await get(viewer, `/defects?${query}`)).json());
      expect(page.counts, query).toEqual(expected(filter));
    }
  });
});
