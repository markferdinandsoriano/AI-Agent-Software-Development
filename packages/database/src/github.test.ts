import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

/** GitHub connection schema (ADR 0018, REQ-38, AC-44): connection checks, repository rules, unique link, backfills. */
const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());
const migration = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations', '20261011230100_github_connection', 'migration.sql'),
  'utf8',
);

async function org() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  const project = () => prisma.project.create({ data: { organizationId: organization.id, name: 'P', brief: 'B', createdById: user.id } });
  return { organization, user, project };
}

const connection = (organizationId: string, connectedById: string, extra: Record<string, unknown> = {}) => ({
  organizationId,
  connectedById,
  ownerLogin: 'acme',
  ownerType: 'Organization' as const,
  tokenCiphertext: new Uint8Array(randomBytes(40)),
  tokenIv: new Uint8Array(randomBytes(12)),
  tokenTag: new Uint8Array(randomBytes(16)),
  keyVersion: 1,
  tokenLast4: 'abcd',
  verifiedAt: new Date(),
  ...extra,
});

describe('GitHubConnection (ADR 0018)', () => {
  it('stores one connection per organization and checks its values', async () => {
    const g = await org();
    const row = await prisma.gitHubConnection.create({ data: connection(g.organization.id, g.user.id) });
    expect(row.status).toBe('active');
    await expect(prisma.gitHubConnection.create({ data: connection(g.organization.id, g.user.id) })).rejects.toThrow();
    const h = await org();
    for (const bad of [
      { tokenLast4: 'abc' },
      { tokenIv: new Uint8Array(8) },
      { tokenTag: new Uint8Array(12) },
      { keyVersion: 0 },
      { ownerLogin: 'a/b' },
      { status: 'invalid' },
      { statusDetail: 'token_rejected' },
      { status: 'invalid', statusDetail: 'permission_missing:everything' },
    ]) {
      await expect(prisma.gitHubConnection.create({ data: connection(h.organization.id, h.user.id, bad) }), JSON.stringify(bad)).rejects.toThrow();
    }
    for (const detail of ['token_rejected', 'owner_not_found', 'key_unavailable', 'permission_missing:statuses']) {
      await prisma.gitHubConnection.update({ where: { id: row.id }, data: { status: 'invalid', statusDetail: detail } });
    }
  });
});

describe('Repository rules (C-6, C-7, C-9)', () => {
  it('allows linked GitHub repositories with no template version and refuses inconsistent rows', async () => {
    const g = await org();
    const base = { organizationId: g.organization.id, provider: 'github' as const, name: 'app', status: 'provisioning' as const };
    const linked = await prisma.repository.create({
      data: { ...base, projectId: (await g.project()).id, origin: 'linked', githubRepositoryId: 42n, githubOwner: 'acme', defaultBranch: 'd'.repeat(255), targetBranch: 'aico/p', createdTargetBranch: true },
    });
    expect(linked.templateVersion).toBeNull();
    // The same GitHub repository twice in one organization (unique index).
    await expect(prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, origin: 'linked', githubRepositoryId: 42n, githubOwner: 'acme' } })).rejects.toThrow();
    const bad: Record<string, unknown>[] = [
      { origin: 'linked', githubOwner: 'acme' }, // no GitHub id
      { origin: 'linked', githubRepositoryId: 43n, githubOwner: 'acme', templateVersion: 4 },
      { origin: 'linked', githubRepositoryId: 44n }, // no owner
      { provider: 'local', templateVersion: 4, targetBranch: 'aico/x' },
      { provider: 'local', origin: 'linked', githubRepositoryId: 45n, githubOwner: 'acme' },
      { templateVersion: null }, // created without a template version
      { templateVersion: 4, failureDetail: 'link_incompatible' }, // no reason
      { templateVersion: 4, incompatibleReason: 'not_npm' }, // reason without the detail
      { templateVersion: 4, retargetFailureDetail: 'target_branch_busy' }, // without branch and time
      { templateVersion: 4, targetBranch: 'x'.repeat(201) },
      { templateVersion: 4, checkCapabilities: [] },
      { templateVersion: 4, createdTargetBranch: true },
    ];
    for (const extra of bad) {
      await expect(prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, ...extra } as never }), JSON.stringify(extra, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).rejects.toThrow();
    }
    await prisma.repository.update({
      where: { id: linked.id },
      data: { status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'missing_script_test', checkCapabilities: { lint: true, smoke: false } },
    });
    await prisma.repository.update({
      where: { id: linked.id },
      data: { status: 'ready', failureDetail: null, incompatibleReason: null, retargetFailureDetail: 'target_branch_protected', retargetFailedBranch: 'release', retargetFailedAt: new Date() },
    });
    // Another organization may link the same GitHub repository (A-14).
    const h = await org();
    await prisma.repository.create({ data: { ...base, organizationId: h.organization.id, projectId: (await h.project()).id, origin: 'linked', githubRepositoryId: 42n, githubOwner: 'acme' } });
  });

  it('backfills target branch, GitHub owner and pull request base branch with the migration statements', async () => {
    const g = await org();
    const project = await g.project();
    const repository = await prisma.repository.create({
      data: { organizationId: g.organization.id, projectId: project.id, provider: 'github', name: 'aico-p-1', templateVersion: 4, status: 'provisioning', defaultBranch: 'trunk', targetBranch: 'trunk', externalUrl: 'https://github.com/Acme-Co/aico-p-1' },
    });
    for (const pattern of [/UPDATE "Repository" SET "githubOwner"[\s\S]*?;/, /UPDATE "Repository" SET "targetBranch" = "defaultBranch";/]) {
      const statement = pattern.exec(migration)?.[0];
      expect(statement).toBeDefined();
      // Scoped to this row: other tests' linked rows are not pre-migration data.
      const scoped = (statement as string).replace(/;$/, '').concat(statement!.includes('WHERE') ? ` AND id = '${repository.id}'` : ` WHERE id = '${repository.id}'`);
      await prisma.$executeRawUnsafe(scoped);
    }
    expect(await prisma.repository.findUniqueOrThrow({ where: { id: repository.id } })).toMatchObject({ githubOwner: 'Acme-Co', targetBranch: 'trunk', origin: 'created' });
    // F4: pull requests are not backfilled; readers fall back to the repository's target branch.
    expect(/UPDATE "PullRequest"/.test(migration)).toBe(false);
  });
});

describe('Run failure reasons (ADR 0018)', () => {
  it('allows the GitHub run failure details', () => {
    for (const detail of ['github_not_connected', 'github_connection_invalid', 'github_permission_missing', 'target_branch_missing', 'link_incompatible']) {
      expect(migration).toContain(`'${detail}'`);
    }
  });
});

const workerMigration = readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations', '20261011233000_github_worker', 'migration.sql'),
  'utf8',
);

describe('GitHub owner and linked scripts (ADR 0018 slice 2, C-17, REQ-32)', () => {
  it('a ready GitHub repository must record its owner; linked scripts are an object on linked rows only', async () => {
    const g = await org();
    const base = { organizationId: g.organization.id, provider: 'github' as const, name: 'app', templateVersion: 4 };
    await expect(prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, status: 'ready' } })).rejects.toThrow();
    // A provisioning row created before owners were recorded is still allowed (the worker records it on success).
    const legacy = await prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, status: 'provisioning' } });
    await expect(prisma.repository.update({ where: { id: legacy.id }, data: { status: 'ready' } })).rejects.toThrow();
    await prisma.repository.update({ where: { id: legacy.id }, data: { status: 'ready', githubOwner: 'acme' } });
    await expect(prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, githubOwner: 'acme', linkedScripts: { build: 'tsc' } } })).rejects.toThrow();
    const linked = { organizationId: g.organization.id, provider: 'github' as const, name: 'l', origin: 'linked' as const, githubOwner: 'acme', status: 'provisioning' as const };
    await expect(prisma.repository.create({ data: { ...linked, projectId: (await g.project()).id, githubRepositoryId: 901n, linkedScripts: ['x'] } })).rejects.toThrow();
    await prisma.repository.create({ data: { ...linked, projectId: (await g.project()).id, githubRepositoryId: 902n, linkedScripts: { build: 'tsc', test: 'vitest' } } });
  });

  it('backfills a GitHub owner from the external URL, then from the organization connection', async () => {
    const g = await org();
    await prisma.gitHubConnection.create({ data: connection(g.organization.id, g.user.id, { ownerLogin: 'Conn-Owner' }) });
    const base = { organizationId: g.organization.id, provider: 'github' as const, templateVersion: 4, status: 'provisioning' as const };
    const fromUrl = await prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, name: 'a', externalUrl: 'https://github.com/Url-Owner/a' } });
    const fromConnection = await prisma.repository.create({ data: { ...base, projectId: (await g.project()).id, name: 'b' } });
    const statements = workerMigration.match(/UPDATE "Repository"[\s\S]*?;/g) ?? [];
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      // Scoped to these rows: other tests' rows are not pre-migration data.
      const alias = statement.includes('UPDATE "Repository" r') ? 'r.' : '';
      await prisma.$executeRawUnsafe(statement.replace(/;$/, ` AND ${alias}id IN ('${fromUrl.id}', '${fromConnection.id}')`));
    }
    expect((await prisma.repository.findUniqueOrThrow({ where: { id: fromUrl.id } })).githubOwner).toBe('Url-Owner');
    expect((await prisma.repository.findUniqueOrThrow({ where: { id: fromConnection.id } })).githubOwner).toBe('Conn-Owner');
  });
});
