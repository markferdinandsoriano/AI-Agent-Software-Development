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
    expect(items.every((d) => d.agentCount === 0 && d.archivedAgentCount === 0)).toBe(true);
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

  const patch = (session: TestSession, id: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'PATCH', url: url(id), headers: authed(session.cookie), payload });

  it('serializes concurrent creates of the same name', async () => {
    const owner = await signUp(app);
    const responses = await Promise.all(Array.from({ length: 5 }, () => create(owner, { name: 'Ops' })));
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409, 409, 409, 409]);
    expect((await list(owner)).filter((d) => d.name === 'Ops')).toHaveLength(1);
  });

  it('rejects renaming into a sibling name but allows a case-only self-rename', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    const productManagement = items.find((d) => d.name === 'Product Management')!;
    const engineering = items.find((d) => d.name === 'Engineering')!;
    expect((await patch(owner, productManagement.id, { name: 'engineering' })).statusCode).toBe(409);
    const renamed = await patch(owner, engineering.id, { name: 'ENGINEERING' });
    expect(renamed.statusCode).toBe(200);
    expect(departmentSchema.parse(renamed.json()).name).toBe('ENGINEERING');
  });

  it('returns 404 when moving under another organization’s or a missing department', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const [mine] = await list(owner);
    const [foreign] = await list(stranger);
    expect((await patch(owner, mine!.id, { parentDepartmentId: foreign!.id })).statusCode).toBe(404);
    expect(
      (await patch(owner, mine!.id, { parentDepartmentId: '0190a000-0000-7000-8000-000000000000' })).statusCode,
    ).toBe(404);
  });

  it('refuses to delete a department that still has agents', async () => {
    const owner = await signUp(app);
    const qa = (await list(owner)).find((d) => d.name === 'Quality Assurance')!;
    await testPrisma.agent.create({
      data: { organizationId: owner.organizationId, departmentId: qa.id, name: 'Tester', role: 'QA' },
    });
    const blocked = await app.inject({ method: 'DELETE', url: url(qa.id), headers: authed(owner.cookie) });
    expect(blocked.statusCode).toBe(409);
    expect(errorResponseSchema.parse(blocked.json()).error.details).toMatchObject({ agentCount: 1, childCount: 0 });
  });

  it('counts archived agents separately and still refuses to delete their department', async () => {
    const owner = await signUp(app);
    const qa = (await list(owner)).find((d) => d.name === 'Quality Assurance')!;
    const base = { organizationId: owner.organizationId, departmentId: qa.id, role: 'QA' as const };
    await testPrisma.agent.create({ data: { ...base, name: 'Retired', archivedAt: new Date() } });
    await testPrisma.agent.create({ data: { ...base, name: 'Retired 2', archivedAt: new Date() } });
    const listed = (await list(owner)).find((d) => d.id === qa.id)!;
    expect(listed).toMatchObject({ agentCount: 0, archivedAgentCount: 2 });
    const blocked = await app.inject({ method: 'DELETE', url: url(qa.id), headers: authed(owner.cookie) });
    expect(blocked.statusCode).toBe(409);
    expect(errorResponseSchema.parse(blocked.json()).error.details).toEqual({
      agentCount: 0,
      archivedAgentCount: 2,
      childCount: 0,
    });
  });

  it('audits updates and deletions with metadata', async () => {
    const owner = await signUp(app);
    const qa = (await list(owner)).find((d) => d.name === 'Quality Assurance')!;
    await patch(owner, qa.id, { name: 'QA Team', description: 'Testing' });
    await app.inject({ method: 'DELETE', url: url(qa.id), headers: authed(owner.cookie) });
    const updated = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'department.updated', targetId: qa.id },
    });
    expect(updated.metadata).toEqual({ changedFields: ['name', 'description'] });
    const deleted = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'department.deleted', targetId: qa.id },
    });
    expect(deleted.metadata).toEqual({ name: 'QA Team' });
  });

  it('skips writes and audit rows when an update changes nothing', async () => {
    const owner = await signUp(app);
    const qa = (await list(owner)).find((d) => d.name === 'Quality Assurance')!;
    const response = await patch(owner, qa.id, { name: qa.name, parentDepartmentId: qa.parentDepartmentId });
    expect(response.statusCode).toBe(200);
    expect(departmentSchema.parse(response.json()).updatedAt).toBe(qa.updatedAt);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'department.updated' } })).toBe(0);
    await patch(owner, qa.id, { name: qa.name, description: 'Only description' });
    const audit = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'department.updated' },
    });
    expect(audit.metadata).toEqual({ changedFields: ['description'] });
  });

  it('keeps children attached when a subtree moves, and clears descriptions with null', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    const productManagement = items.find((d) => d.name === 'Product Management')!;
    const children = items.filter((d) => d.parentDepartmentId === engineering.id);
    expect((await patch(owner, engineering.id, { parentDepartmentId: productManagement.id })).statusCode).toBe(200);
    const after = await list(owner);
    expect(after.filter((d) => d.parentDepartmentId === engineering.id)).toHaveLength(children.length);

    await patch(owner, productManagement.id, { description: 'Revenue' });
    const cleared = await patch(owner, productManagement.id, { description: null });
    expect(departmentSchema.parse(cleared.json()).description).toBeNull();
  });

  it('validates path ids and update names', async () => {
    const owner = await signUp(app);
    const [first] = await list(owner);
    expect((await app.inject({ method: 'GET', url: url('not-a-uuid'), headers: authed(owner.cookie) })).statusCode).toBe(400);
    expect((await patch(owner, first!.id, { name: '     ' })).statusCode).toBe(400);
    expect((await patch(owner, first!.id, { name: 'n'.repeat(80) })).statusCode).toBe(200);
  });

  it('treats canonically equivalent Unicode names as duplicates', async () => {
    const owner = await signUp(app);
    expect((await create(owner, { name: 'Caf\u00e9' })).statusCode).toBe(201);
    expect((await create(owner, { name: 'Cafe\u0301' })).statusCode).toBe(409);
  });
});

describe('department name matching', () => {
  async function seededUiUx(owner: TestSession) {
    const found = (await list(owner)).find((d) => d.name === 'UI/UX');
    expect(found).toBeDefined();
    return found!;
  }
  const rename = (owner: TestSession, id: string, name: string) =>
    app.inject({ method: 'PATCH', url: url(id), headers: authed(owner.cookie), payload: { name } });

  it('treats _ and % literally on create, and still matches case-insensitively', async () => {
    const owner = await signUp(app);
    await seededUiUx(owner);
    expect((await create(owner, { name: 'UI_UX' })).statusCode).toBe(201);
    expect((await create(owner, { name: '%' })).statusCode).toBe(201);
    expect((await create(owner, { name: '%' })).statusCode).toBe(409);
    expect((await create(owner, { name: 'ui/ux' })).statusCode).toBe(409);
  });

  it('treats _ and % literally on rename, and still matches case-insensitively', async () => {
    const owner = await signUp(app);
    await seededUiUx(owner);
    const extra = departmentSchema.parse((await create(owner, { name: 'Scratch' })).json());
    expect((await rename(owner, extra.id, 'UI_UX')).statusCode).toBe(200);
    expect((await rename(owner, extra.id, '%')).statusCode).toBe(200);
    expect((await rename(owner, extra.id, 'ui/ux')).statusCode).toBe(409);
  });
});
