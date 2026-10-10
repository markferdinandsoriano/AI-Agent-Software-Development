import { randomUUID } from 'node:crypto';
import { chmodSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema, reviewDetailSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testArtifactStore, testPrisma, type TestSession } from '../../../test/helpers.ts';
import { gatedProject } from '../../../test/phase5.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const get = (session: TestSession, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });

describe('GET /reviews/:id (REQ-60, AC-48)', () => {
  it('serves a review with its verified document and the finding → defect map to any member', async () => {
    const { owner, pullRequestId, project } = await gatedProject(app, { scenario: 'exhaust' });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const row = await testPrisma.pullRequestReview.findFirstOrThrow({ where: { pullRequestId, kind: 'security', round: 0 } });
    const response = await get(viewer, `/reviews/${row.id}`);
    expect(response.statusCode, response.body).toBe(200);
    const review = reviewDetailSchema.parse(response.json());
    expect(review).toMatchObject({
      id: row.id,
      pullRequestId,
      kind: 'security',
      round: 0,
      verdict: 'changes_requested',
      hasDocument: true,
      project: { id: project.id },
      agent: { name: expect.any(String) },
      document: { kind: 'security' },
    });
    const defect = await testPrisma.defect.findFirstOrThrow({ where: { reviewId: row.id } });
    expect(review.findingDefects).toContainEqual(expect.objectContaining({ defectId: defect.id }));
  });

  it('never serves a tampered document (500 ARTIFACT_UNAVAILABLE) and has no document for a skipped review', async () => {
    const { owner, pullRequestId } = await gatedProject(app, { scenario: 'exhaust' });
    const row = await testPrisma.pullRequestReview.findFirstOrThrow({ where: { pullRequestId, kind: 'security', round: 0 } });
    const file = path.join(testArtifactStore.root, row.documentKey!);
    chmodSync(file, 0o600);
    writeFileSync(file, JSON.stringify({ kind: 'security', tampered: 'TAMPERED CONTENT' }));
    const tampered = await get(owner, `/reviews/${row.id}`);
    expect(tampered.statusCode).toBe(500);
    expect(errorResponseSchema.parse(tampered.json()).error.code).toBe('ARTIFACT_UNAVAILABLE');
    expect(tampered.body).not.toContain('TAMPERED');
    expect(tampered.body).not.toContain(testArtifactStore.root);

    const skipped = await testPrisma.pullRequestReview.create({
      data: {
        id: randomUUID(),
        organizationId: row.organizationId,
        projectId: row.projectId,
        pullRequestId,
        parentRunId: row.parentRunId,
        kind: 'qa',
        round: 9,
        headSha: row.headSha,
        verdict: 'skipped',
        counts: { critical: 0, high: 0, medium: 0, low: 0 },
        summary: 'Documentation-only change; not reviewed.',
        skipReason: 'docs_only',
      },
    });
    const body = reviewDetailSchema.parse((await get(owner, `/reviews/${skipped.id}`)).json());
    expect(body).toMatchObject({ verdict: 'skipped', skipReason: 'docs_only', hasDocument: false, document: null, findingDefects: [], agent: null, runId: null });
  });

  it('returns 404 for another organization’s review and for unknown or malformed ids', async () => {
    const { pullRequestId } = await gatedProject(app, { scenario: 'exhaust' });
    const row = await testPrisma.pullRequestReview.findFirstOrThrow({ where: { pullRequestId } });
    const stranger = await signUp(app);
    const foreign = await get(stranger, `/reviews/${row.id}`);
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).not.toContain(row.summary);
    expect((await get(stranger, `/reviews/${randomUUID()}`)).statusCode).toBe(404);
    expect((await get(stranger, '/reviews/not-a-uuid')).statusCode).toBe(400);
  });
});
