import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { departmentListResponseSchema, departmentSchema, errorResponseSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const url = (id?: string) => (id ? `/api/v1/departments/${id}` : '/api/v1/departments');

async function create(session: TestSession, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: url(), headers: authed(session.cookie), payload });
}
async function list(session: TestSession) {
  const response = await app.inject({ method: 'GET', url: url(), headers: authed(session.cookie) });
  return departmentListResponseSchema.parse(response.json()).items;
}
const codeOf = (body: unknown) => errorResponseSchema.parse(body).error.code;

describe('departments', () => {
  it('lists the seeded hierarchy with agent counts', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    expect(items).toHaveLength(9);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    expect(items.filter((d) => d.parentDepartmentId === engineering.id)).toHaveLength(4);
    expect(items.every((d) => d.agentCount === 0)).toBe(true);
  });

  it('creates top-level and nested departments and audits them', async () => {
    const owner = await signUp(app);
    const top = departmentSchema.parse((await create(owner, { name: 'Operations' })).json());
    const nested = await create(owner, { name: 'Support', description: 'Tier 1', parentDepartmentId: top.id });
    expect(nested.statusCode).toBe(201);
    expect(departmentSchema.parse(nested.json())).toMatchObject({ parentDepartmentId: top.id, description: 'Tier 1' });
    const audits = await testPrisma.auditLog.count({
      where: { organizationId: owner.organizationId, action: 'department.created' },
    });
    expect(audits).toBe(2);
  });

  it('rejects duplicate names under the same parent case-insensitively', async () => {
    const owner = await signUp(app);
    const duplicate = await create(owner, { name: 'engineering' });
    expect(duplicate.statusCode).toBe(409);
    const engineering = (await list(owner)).find((d) => d.name === 'Engineering')!;
    expect((await create(owner, { name: 'Engineering', parentDepartmentId: engineering.id })).statusCode).toBe(201);
  });

  it('rejects whitespace-only names and accepts the maximum length', async () => {
    const owner = await signUp(app);
    expect((await create(owner, { name: '     ' })).statusCode).toBe(400);
    expect((await create(owner, { name: 'n'.repeat(80) })).statusCode).toBe(201);
  });

  it('renames and moves departments but rejects cycles', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    const frontend = items.find((d) => d.name === 'Frontend Development')!;

    const cycle = await app.inject({
      method: 'PATCH',
      url: url(engineering.id),
      headers: authed(owner.cookie),
      payload: { parentDepartmentId: frontend.id },
    });
    expect(cycle.statusCode).toBe(409);

    const moved = await app.inject({
      method: 'PATCH',
      url: url(frontend.id),
      headers: authed(owner.cookie),
      payload: { name: 'Web Platform', parentDepartmentId: null },
    });
    expect(moved.statusCode).toBe(200);
    expect(departmentSchema.parse(moved.json())).toMatchObject({ name: 'Web Platform', parentDepartmentId: null });
  });

  it('refuses to delete a department that has sub-departments, and deletes a leaf', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    const qa = items.find((d) => d.name === 'Quality Assurance')!;
    const blocked = await app.inject({ method: 'DELETE', url: url(engineering.id), headers: authed(owner.cookie) });
    expect(blocked.statusCode).toBe(409);
    const deleted = await app.inject({ method: 'DELETE', url: url(qa.id), headers: authed(owner.cookie) });
    expect(deleted.statusCode).toBe(204);
    expect((await list(owner)).some((d) => d.id === qa.id)).toBe(false);
  });

  it('lets viewers read but not write', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const [first] = await list(viewer);
    expect(first).toBeDefined();
    const created = await create(viewer, { name: 'Nope' });
    expect(created.statusCode).toBe(403);
    expect(codeOf(created.json())).toBe('FORBIDDEN');
    const patched = await app.inject({
      method: 'PATCH',
      url: url(first!.id),
      headers: authed(viewer.cookie),
      payload: { name: 'Nope' },
    });
    expect(patched.statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: url(first!.id), headers: authed(viewer.cookie) })).statusCode).toBe(
      403,
    );
  });

  it('lets admins write', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await create(admin, { name: 'Admin Dept' })).statusCode).toBe(201);
  });

  it('hides other organizations’ departments behind 404', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const [target] = await list(owner);
    const headers = authed(stranger.cookie);
    expect((await app.inject({ method: 'GET', url: url(target!.id), headers })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'PATCH', url: url(target!.id), headers, payload: { name: 'Hijack' } })).statusCode,
    ).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: url(target!.id), headers })).statusCode).toBe(404);
    expect((await create(stranger, { name: 'Child', parentDepartmentId: target!.id })).statusCode).toBe(404);
  });

  it('requires authentication', async () => {
    expect((await app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
  });
});
