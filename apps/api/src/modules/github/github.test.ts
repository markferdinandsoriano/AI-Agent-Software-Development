import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decryptSecret } from '@aico/git-provider/github';
import { TEST_CREDENTIAL_KEY as TEST_CREDENTIAL_KEY_BASE64 } from '@aico/credentials/testing';

/** The key testEnv() seals with (`@aico/credentials/testing`, ADR 0020: one key for every integration secret). */
const TEST_CREDENTIAL_KEY = { version: 1, key: Buffer.from(TEST_CREDENTIAL_KEY_BASE64, 'base64') };
import {
  auditLogListResponseSchema,
  errorResponseSchema,
  githubConnectionSchema,
  githubRepositoryBranchListResponseSchema,
  githubRepositoryListResponseSchema,
  linkableProjectListResponseSchema,
} from '@aico/shared';
import { createMemberSession, signUp, testPrisma } from '../../../test/helpers.ts';
import { FakeGitHub, testToken } from '../../../test/github.ts';
import { connectedOrganization, del, get, githubApp, post, project, put, startCoding } from '../../../test/github-fixtures.ts';

const fake = new FakeGitHub();
const logs: string[] = [];
let app: FastifyInstance;
beforeAll(async () => {
  app = await githubApp(fake, { LOG_LEVEL: 'info' }, { logStream: new Writable({ write: (chunk, _enc, done) => (logs.push(String(chunk)), done()) }) });
});
afterAll(() => app.close());

/** Every 8-character window of the token's secret part (REQ-8: no substring of 8+ characters may leak). */
function leaks(text: string, token: string): boolean {
  const secret = token.slice('github_pat_'.length);
  for (let i = 0; i + 8 <= secret.length; i += 1) if (text.includes(secret.slice(i, i + 8))) return true;
  return false;
}

const errorOf = (body: string) => errorResponseSchema.parse(JSON.parse(body)).error;

describe('PUT /github/connection (REQ-2, REQ-3, AC-3–AC-6)', () => {
  it('verifies, encrypts with the organization as AAD, audits and never returns the token', async () => {
    const owner = await signUp(app, { organizationName: 'Gh connect' });
    const token = testToken('connect-happy');
    fake.organization('Acme-Connect').user('octo-connect', token);
    fake.repository('Acme-Connect', 'probe');
    fake.expiration = '2026-12-01 00:00:00 UTC';
    const response = await put(app, owner, '/github/connection', { owner: 'acme-connect', token });
    fake.expiration = null;
    expect(response.statusCode).toBe(200);
    expect(githubConnectionSchema.parse(response.json())).toEqual({
      connected: true,
      ownerLogin: 'Acme-Connect',
      ownerType: 'Organization',
      status: 'active',
      statusDetail: null,
      verifiedAt: expect.any(String),
      tokenLast4: token.slice(-4),
      tokenExpiresAt: '2026-12-01T00:00:00.000Z',
    });
    expect(leaks(response.body, token)).toBe(false);
    // The probe touched the reachable repository for each permission, with the token as a bearer header.
    expect(fake.callsTo('/repos/Acme-Connect/probe/').map((c) => c.path.split('?')[0])).toEqual([
      '/repos/Acme-Connect/probe/branches/main/protection',
      '/repos/Acme-Connect/probe/contents/',
      '/repos/Acme-Connect/probe/pulls',
      '/repos/Acme-Connect/probe/commits/main/statuses',
    ]);
    const row = await testPrisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: owner.organizationId } });
    expect(Buffer.from(row.tokenCiphertext).toString('utf8')).not.toContain(token.slice(11, 19));
    expect(row).toMatchObject({ keyVersion: 1, connectedById: owner.userId, status: 'active' });
    const secret = { ciphertext: row.tokenCiphertext, iv: row.tokenIv, tag: row.tokenTag, keyVersion: row.keyVersion };
    expect(decryptSecret(secret, TEST_CREDENTIAL_KEY, owner.organizationId)).toBe(token);
    expect(() => decryptSecret(secret, TEST_CREDENTIAL_KEY, '01900000-0000-7000-8000-000000000000')).toThrow();
    const audit = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: { startsWith: 'github.' } } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'github.connected', targetType: 'github_connection', targetId: row.id, metadata: { ownerLogin: 'Acme-Connect', ownerType: 'Organization', tokenLast4: token.slice(-4) } });
    expect(leaks(JSON.stringify(audit), token)).toBe(false);

    // Viewers see the status, never token metadata (AC-1); admins see both.
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect(githubConnectionSchema.parse((await get(app, viewer, '/github/connection')).json())).toMatchObject({ connected: true, ownerLogin: 'Acme-Connect', tokenLast4: null, tokenExpiresAt: null });
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await get(app, admin, '/github/connection')).json()).toMatchObject({ tokenLast4: token.slice(-4) });
    // Another organization sees nothing (AC-2).
    const other = await signUp(app, { organizationName: 'Gh other' });
    expect((await get(app, other, '/github/connection')).json()).toEqual({ connected: false });
    // A viewer's audit view hides owner and last 4 (AC-47).
    const viewerAudit = auditLogListResponseSchema.parse((await get(app, viewer, '/audit-logs?limit=100')).json());
    expect(viewerAudit.items.find((e) => e.action === 'github.connected')?.metadata).toEqual({});
  });

  it('refuses classic tokens, rejected tokens, unknown owners, other users and missing permissions, writing nothing', async () => {
    const owner = await signUp(app, { organizationName: 'Gh refusals' });
    const token = testToken('refusals');
    fake.organization('acme-refusals').user('octo-refusals', token).user('someone-else', testToken('someone-else'));
    const classic = `ghp_${'a'.repeat(36)}`;
    const cases: [unknown, number, string, unknown][] = [
      [{ owner: 'acme-refusals', token: classic }, 400, 'VALIDATION_FAILED', undefined],
      [{ owner: 'a/b', token }, 400, 'VALIDATION_FAILED', undefined],
      [{ owner: 'acme-refusals', token: testToken('unknown-token') }, 400, 'GITHUB_TOKEN_REJECTED', undefined],
      [{ owner: 'nobody-here', token }, 400, 'GITHUB_OWNER_INVALID', { reason: 'not_found' }],
      [{ owner: 'someone-else', token }, 400, 'GITHUB_OWNER_INVALID', { reason: 'not_token_user' }],
    ];
    for (const [payload, status, code, details] of cases) {
      const response = await put(app, owner, '/github/connection', payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(status);
      expect(errorOf(response.body)).toMatchObject({ code, ...(details ? { details } : {}) });
      expect(response.body).not.toContain(classic);
      expect(leaks(response.body, token)).toBe(false);
    }
    expect(errorOf((await put(app, owner, '/github/connection', { owner: 'acme-refusals', token: classic })).body).details).toEqual([
      { path: '/token', message: 'Use a fine-grained personal access token (it starts with github_pat_).' },
    ]);
    fake.repository('acme-refusals', 'probe');
    fake.missing.add('administration');
    try {
      const response = await put(app, owner, '/github/connection', { owner: 'acme-refusals', token });
      expect(response.statusCode).toBe(400);
      expect(errorOf(response.body)).toMatchObject({ code: 'GITHUB_PERMISSION_MISSING', details: { permission: 'administration' } });
    } finally {
      fake.missing.clear();
    }
    expect(await testPrisma.gitHubConnection.count({ where: { organizationId: owner.organizationId } })).toBe(0);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: { startsWith: 'github.' } } })).toBe(0);
  });

  it('maps GitHub rate limits and outages without writing (AC-46)', async () => {
    const owner = await signUp(app, { organizationName: 'Gh outage' });
    const token = testToken('outage');
    fake.organization('acme-outage').user('octo-outage', token);
    for (const [failWith, status, code, details] of [
      [{ status: 429, headers: { 'retry-after': '42' } }, 429, 'RATE_LIMITED', { reason: 'github_rate_limited', retryAfterSeconds: 42 }],
      [{ status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) } }, 429, 'RATE_LIMITED', { reason: 'github_rate_limited' }],
      [{ status: 502 }, 503, 'SERVICE_UNAVAILABLE', { reason: 'github_unavailable' }],
    ] as const) {
      fake.failWith = failWith;
      try {
        const response = await put(app, owner, '/github/connection', { owner: 'acme-outage', token });
        expect(response.statusCode).toBe(status);
        expect(errorOf(response.body)).toMatchObject({ code, details });
        expect(response.body).not.toContain('fake failure');
      } finally {
        fake.failWith = null;
      }
    }
    expect(await testPrisma.gitHubConnection.count({ where: { organizationId: owner.organizationId } })).toBe(0);
  });

  it('blocks an owner change while repositories live under the current owner, and reconnects the same owner (REQ-4, AC-7)', async () => {
    const { owner, login } = await connectedOrganization(app, fake, 'owner-change');
    const p = await project(app, owner);
    await testPrisma.repository.create({
      data: { organizationId: owner.organizationId, projectId: p.id, provider: 'github', name: 'aico-x', templateVersion: 4, githubOwner: login, status: 'ready' },
    });
    const newToken = testToken('owner-change-2');
    fake.organization('beta-owner-change').user('octo-beta', newToken);
    const before = await testPrisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: owner.organizationId } });
    const blocked = await put(app, owner, '/github/connection', { owner: 'beta-owner-change', token: newToken });
    expect(blocked.statusCode).toBe(409);
    expect(errorOf(blocked.body)).toMatchObject({ code: 'CONFLICT', details: { reason: 'github_owner_change_blocked' } });
    expect((await testPrisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: owner.organizationId } })).updatedAt).toEqual(before.updatedAt);
    fake.user(`octo-again-${login}`.slice(0, 39), newToken);
    const again = await put(app, owner, '/github/connection', { owner: login.toUpperCase(), token: newToken });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ ownerLogin: login, tokenLast4: newToken.slice(-4) });
    expect((await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'github.reconnected' } })).metadata).toMatchObject({ ownerLogin: login });
  });

  it('limits connection attempts to 10 per hour per organization, keyed by organization (REQ-5, AC-8)', async () => {
    const a = await signUp(app, { organizationName: 'Gh limit A' });
    const b = await signUp(app, { organizationName: 'Gh limit B' });
    const bad = { owner: 'acme-limit', token: testToken('never-valid') };
    for (let i = 0; i < 10; i += 1) expect((await put(app, a, '/github/connection', bad)).statusCode).toBe(400);
    const limited = await put(app, a, '/github/connection', bad);
    expect(limited.statusCode).toBe(429);
    expect(errorOf(limited.body)).toMatchObject({ code: 'RATE_LIMITED', details: { reason: 'github_connect_limit', retryAfterSeconds: expect.any(Number) } });
    expect((await put(app, b, '/github/connection', bad)).statusCode).toBe(400);
    // A viewer's refused request never spends the budget.
    const viewer = await createMemberSession(app, b.organizationId, 'VIEWER');
    for (let i = 0; i < 12; i += 1) expect((await put(app, viewer, '/github/connection', bad)).statusCode).toBe(403);
    expect((await put(app, b, '/github/connection', bad)).statusCode).toBe(400);
  });

  it('answers 503 without a credentials key and writes nothing (REQ-9, A-11)', async () => {
    const noKey = await githubApp(fake, { INTEGRATION_CREDENTIALS_KEY: '' });
    try {
      const owner = await signUp(noKey, { organizationName: 'Gh no key' });
      const calls = fake.calls.length;
      const response = await put(noKey, owner, '/github/connection', { owner: 'acme', token: testToken('no-key') });
      expect(response.statusCode).toBe(503);
      expect(errorOf(response.body)).toMatchObject({ code: 'SERVICE_UNAVAILABLE', details: { reason: 'credentials_key_missing' } });
      expect(fake.calls.length).toBe(calls);
      expect((await get(noKey, owner, '/github/connection')).json()).toEqual({ connected: false });
    } finally {
      await noKey.close();
    }
  });
});

describe('POST /github/connection/verify and DELETE /github/connection (REQ-6, REQ-7)', () => {
  it('marks a revoked token invalid, recovers on success, and audits each verification (AC-9)', async () => {
    const { owner, token } = await connectedOrganization(app, fake, 'verify');
    const ok = await post(app, owner, '/github/connection/verify');
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ status: 'active', statusDetail: null });
    fake.revoke(token);
    const invalid = await post(app, owner, '/github/connection/verify');
    expect(invalid.statusCode).toBe(200);
    expect(githubConnectionSchema.parse(invalid.json())).toMatchObject({ status: 'invalid', statusDetail: 'token_rejected' });
    const audits = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'github.verified' }, orderBy: { id: 'asc' } });
    expect(audits.map((a) => a.metadata)).toEqual([
      { result: 'active', statusDetail: null },
      { result: 'invalid', statusDetail: 'token_rejected' },
    ]);
  });

  it('turns an undecryptable token into key_unavailable, never a 500 (REQ-9, AC-12)', async () => {
    const { owner } = await connectedOrganization(app, fake, 'key-version');
    const rotated = await githubApp(fake, { INTEGRATION_CREDENTIALS_KEY_VERSION: '2' });
    try {
      const response = await post(rotated, owner, '/github/connection/verify');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'invalid', statusDetail: 'key_unavailable' });
      // And reads through the connection refuse with the detail.
      const listing = await get(rotated, owner, '/github/repositories');
      expect(listing.statusCode).toBe(409);
      expect(errorOf(listing.body)).toMatchObject({ code: 'GITHUB_CONNECTION_INVALID', details: { statusDetail: 'key_unavailable' } });
    } finally {
      await rotated.close();
    }
  });

  it('rotates keys: a token under INTEGRATION_CREDENTIALS_KEY_PREVIOUS still works and verify re-encrypts it under the current key (S6)', async () => {
    const { owner, token } = await connectedOrganization(app, fake, 'rotate');
    const newKey = Buffer.alloc(32, 9).toString('base64');
    const rotated = await githubApp(fake, { INTEGRATION_CREDENTIALS_KEY: newKey, INTEGRATION_CREDENTIALS_KEY_VERSION: '2', INTEGRATION_CREDENTIALS_KEY_PREVIOUS: TEST_CREDENTIAL_KEY_BASE64, INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: '1' });
    try {
      // Reads decrypt with the previous key.
      expect((await get(rotated, owner, '/github/repositories')).statusCode).toBe(200);
      expect((await testPrisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: owner.organizationId } })).keyVersion).toBe(1);
      const verified = await post(rotated, owner, '/github/connection/verify');
      expect(verified.statusCode).toBe(200);
      expect(verified.json()).toMatchObject({ status: 'active' });
      const row = await testPrisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: owner.organizationId } });
      expect(row.keyVersion).toBe(2);
      const secret = { ciphertext: row.tokenCiphertext, iv: row.tokenIv, tag: row.tokenTag, keyVersion: row.keyVersion };
      expect(decryptSecret(secret, { version: 2, key: Buffer.from(newKey, 'base64') }, owner.organizationId)).toBe(token);
      // The old key no longer decrypts it.
      expect(() => decryptSecret(secret, TEST_CREDENTIAL_KEY, owner.organizationId)).toThrow();
    } finally {
      await rotated.close();
    }
  });

  it('charges every GitHub call of a verify against the 120 proxied reads a minute (S6)', async () => {
    const { owner } = await connectedOrganization(app, fake, 'verify-limit');
    const before = fake.calls.length;
    expect((await post(app, owner, '/github/connection/verify')).statusCode).toBe(200);
    // The token's user, the owner, one repository and four permission probes.
    expect(fake.calls.length - before).toBeLessThanOrEqual(7);
    // 7 units each: 17 verifies spend 119; the 18th is refused before it calls GitHub.
    for (let i = 1; i < 17; i++) expect((await post(app, owner, '/github/connection/verify')).statusCode).toBe(200);
    const calls = fake.calls.length;
    const refused = await post(app, owner, '/github/connection/verify');
    expect(refused.statusCode).toBe(429);
    expect(errorOf(refused.body).details).toMatchObject({ reason: 'github_proxy_limit' });
    expect(fake.calls.length).toBe(calls);
  });

  it('disconnects: the row and its ciphertext go, repositories stay (AC-10)', async () => {
    const { owner, login } = await connectedOrganization(app, fake, 'disconnect');
    const p = await project(app, owner);
    await testPrisma.repository.create({ data: { organizationId: owner.organizationId, projectId: p.id, provider: 'github', name: 'aico-y', templateVersion: 4, githubOwner: login } });
    const response = await del(app, owner, '/github/connection');
    expect(response.statusCode).toBe(204);
    expect((await get(app, owner, '/github/connection')).json()).toEqual({ connected: false });
    expect(await testPrisma.gitHubConnection.count({ where: { organizationId: owner.organizationId } })).toBe(0);
    expect(await testPrisma.repository.count({ where: { organizationId: owner.organizationId } })).toBe(1);
    expect((await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'github.disconnected' } })).metadata).toEqual({ ownerLogin: login });
    expect((await del(app, owner, '/github/connection')).statusCode).toBe(404);
    expect((await post(app, owner, '/github/connection/verify')).statusCode).toBe(404);
  });

  it('forbids viewers every write (C-2)', async () => {
    const { owner } = await connectedOrganization(app, fake, 'viewer-writes');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await put(app, viewer, '/github/connection', { owner: 'acme', token: testToken('v') })).statusCode).toBe(403);
    expect((await post(app, viewer, '/github/connection/verify')).statusCode).toBe(403);
    expect((await del(app, viewer, '/github/connection')).statusCode).toBe(403);
    expect((await get(app, viewer, '/github/repositories')).statusCode).toBe(403);
    expect((await get(app, viewer, '/github/linkable-projects')).statusCode).toBe(403);
    expect((await get(app, viewer, '/github/repositories/1/branches')).statusCode).toBe(403);
    expect(await testPrisma.gitHubConnection.count({ where: { organizationId: owner.organizationId } })).toBe(1);
  });
});

describe('GET /github/repositories, branches and linkable projects (REQ-12, REQ-13, AC-15, AC-16)', () => {
  it('pages the owner’s repositories by 30 and names the linked project', async () => {
    const { owner, login } = await connectedOrganization(app, fake, 'repos');
    const repos = Array.from({ length: 31 }, (_, i) => fake.repository(login, `repo-${String(i).padStart(2, '0')}`));
    const p = await project(app, owner, 'Linked one');
    await testPrisma.repository.create({
      data: { organizationId: owner.organizationId, projectId: p.id, provider: 'github', origin: 'linked', name: repos[0]!.name, githubRepositoryId: BigInt(repos[0]!.id), githubOwner: login, targetBranch: 'main' },
    });
    const first = githubRepositoryListResponseSchema.parse((await get(app, owner, '/github/repositories')).json());
    expect(first.items).toHaveLength(30);
    expect(first.nextCursor).toBe('2');
    expect(first.items[0]).toEqual({ id: String(repos[0]!.id), fullName: `${login}/repo-00`, name: 'repo-00', defaultBranch: 'main', private: true, linkedProject: { id: p.id, name: 'Linked one' }, linkedProjectId: p.id });
    const second = githubRepositoryListResponseSchema.parse((await get(app, owner, '/github/repositories?cursor=2')).json());
    expect(second).toMatchObject({ items: [{ name: 'repo-30', linkedProject: null }], nextCursor: null });
    expect((await get(app, owner, '/github/repositories?cursor=0')).statusCode).toBe(400);
  });

  it('lists a repository’s branches with their protection kind, under the connected owner only', async () => {
    const { owner, login } = await connectedOrganization(app, fake, 'branches');
    const repo = fake.repository(login, 'app', { branches: ['ours', 'theirs', 'hidden'] });
    repo.branches.set('ours', { ...repo.branches.get('ours')!, protected: true, checks: ['aico/checks'] });
    repo.branches.set('theirs', { ...repo.branches.get('theirs')!, protected: true, checks: ['ci'] });
    repo.branches.set('hidden', { ...repo.branches.get('hidden')!, protected: true, checks: null });
    const list = githubRepositoryBranchListResponseSchema.parse((await get(app, owner, `/github/repositories/${repo.id}/branches`)).json());
    expect(list.items.map((b) => [b.name, b.protection, b.isDefault])).toEqual([
      ['hidden', 'other', false],
      ['main', 'none', true],
      ['ours', 'platform', false],
      ['theirs', 'other', false],
    ]);
    const foreign = fake.repository('someone-elses-org', 'secret');
    const response = await get(app, owner, `/github/repositories/${foreign.id}/branches`);
    expect(response.statusCode).toBe(404);
    expect(errorOf(response.body).details).toEqual({ reason: 'github_not_found' });
  });

  it('refuses GitHub reads without a usable connection, and marks a rejected token invalid', async () => {
    const owner = await signUp(app, { organizationName: 'Gh none' });
    const none = await get(app, owner, '/github/repositories');
    expect(none.statusCode).toBe(409);
    expect(errorOf(none.body).code).toBe('GITHUB_NOT_CONNECTED');
    const { owner: other, token } = await connectedOrganization(app, fake, 'revoked');
    fake.revoke(token);
    const rejected = await get(app, other, '/github/repositories');
    expect(rejected.statusCode).toBe(409);
    expect(errorOf(rejected.body)).toMatchObject({ code: 'GITHUB_CONNECTION_INVALID', details: { statusDetail: 'token_rejected' } });
    expect((await get(app, other, '/github/connection')).json()).toMatchObject({ status: 'invalid', statusDetail: 'token_rejected' });
    const calls = fake.calls.length;
    expect(errorOf((await get(app, other, '/github/repositories')).body).code).toBe('GITHUB_CONNECTION_INVALID');
    expect(fake.calls.length).toBe(calls);
  });

  it('lists only open projects without a repository or a coding run (AC-16)', async () => {
    const { owner } = await connectedOrganization(app, fake, 'linkable');
    const p1 = await project(app, owner, 'Open one');
    const p2 = await project(app, owner, 'Has repo');
    await testPrisma.repository.create({ data: { organizationId: owner.organizationId, projectId: p2.id, provider: 'local', name: p2.id, templateVersion: 4 } });
    const p3 = await project(app, owner, 'Cancelled');
    await testPrisma.project.update({ where: { id: p3.id }, data: { status: 'cancelled', cancelledAt: new Date() } });
    const p4 = await project(app, owner, 'Coding');
    await startCoding(app, owner, p4.id);
    const p5 = await project(app, owner, 'Paused Ünïcode');
    await testPrisma.project.update({ where: { id: p5.id }, data: { status: 'paused', pausedAt: new Date(), pausedReason: 'owner', pausedById: owner.userId } });
    const list = linkableProjectListResponseSchema.parse((await get(app, owner, '/github/linkable-projects')).json());
    expect(list.items).toEqual([
      { id: p5.id, name: 'Paused Ünïcode', slug: 'paused-unicode', status: 'paused' },
      { id: p1.id, name: 'Open one', slug: 'open-one', status: 'active' },
    ]);
    // The project detail says the same (REQ-39).
    expect((await get(app, owner, `/projects/${p1.id}`)).json()).toMatchObject({ linkable: true, repository: null });
    expect((await get(app, owner, `/projects/${p4.id}`)).json()).toMatchObject({ linkable: false });
    expect((await get(app, owner, `/projects/${p2.id}`)).json()).toMatchObject({ linkable: false, repository: { origin: 'created', targetBranch: 'main', githubOwner: null } });
  });

  it('limits GitHub-proxied reads to 120 per minute per organization (REQ-60, AC-60)', async () => {
    const a = await connectedOrganization(app, fake, 'proxy-a');
    const b = await connectedOrganization(app, fake, 'proxy-b');
    for (let i = 0; i < 120; i += 1) expect((await get(app, a.owner, '/github/repositories')).statusCode).toBe(200);
    const limited = await get(app, a.owner, '/github/repositories');
    expect(limited.statusCode).toBe(429);
    expect(errorOf(limited.body)).toMatchObject({ code: 'RATE_LIMITED', details: { reason: 'github_proxy_limit' } });
    expect((await get(app, b.owner, '/github/repositories')).statusCode).toBe(200);
  });
});

describe('token absence (REQ-8, AC-11)', () => {
  it('never logs a token', () => {
    // Every token any test sent to GitHub (revoked ones included).
    const tokens = [...new Set(fake.calls.map((c) => c.authorization?.replace(/^Bearer /, '') ?? '').filter((t) => t.startsWith('github_pat_')))];
    expect(tokens.length).toBeGreaterThan(5);
    const all = logs.join('\n');
    expect(all.length).toBeGreaterThan(0);
    for (const token of tokens) expect(leaks(all, token), token.slice(-4)).toBe(false);
  });
});
