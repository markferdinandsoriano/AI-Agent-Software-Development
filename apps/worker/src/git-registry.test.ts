import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { encryptSecret, GitHubGitProvider, LocalGitProvider, tokenLast4 } from '@aico/git-provider';
import { FakeGitHub, TEST_CREDENTIAL_KEY, TEST_CREDENTIAL_KEY_BASE64 } from '@aico/git-provider/testing';
import { GitProviderResolutionError } from '@aico/orchestration';
import { createCompany } from '@aico/orchestration/testing';
import { deprecatedConfigWarnings, loadWorkerEnv } from './env.ts';
import { createGitProviderRegistry } from './engineering.ts';
import { assertWorkerCredentialKey, WorkerGitProviderRegistry } from './git-registry.ts';

/** ADR 0020 worker provider registry (REQ-25, REQ-26, REQ-37, AC-30–AC-32, AC-43) against the real test database. */

const prisma = createPrismaClient(TEST_DATABASE_URL);
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-registry-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});

const TOKEN = 'github_pat_REGISTRY_TOKEN_NEVER_LOGGED_0123456789';
const NEW_TOKEN = 'github_pat_REGISTRY_REPLACED_TOKEN_9876543210';

function registry(github: FakeGitHub, extra: Partial<ConstructorParameters<typeof WorkerGitProviderRegistry>[0]> = {}) {
  const warnings: string[] = [];
  const instance = new WorkerGitProviderRegistry({
    prisma,
    credentialKey: TEST_CREDENTIAL_KEY,
    reposDir: path.join(scratch, 'repos'),
    templateDir: path.join(scratch, 'template'),
    apiUrl: 'http://fake-github.test',
    testMode: true,
    fakeGitHub: true,
    privateRepositories: true,
    logger: { warn: (_data, message) => warnings.push(message) },
    fetch: github.fetch,
    ...extra,
  });
  return { instance, warnings };
}

async function connect(organizationId: string, userId: string, token = TOKEN, ownerLogin = 'Octo') {
  const secret = encryptSecret(token, TEST_CREDENTIAL_KEY, organizationId);
  const data = {
    ownerLogin,
    ownerType: 'Organization' as const,
    tokenCiphertext: secret.ciphertext,
    tokenIv: secret.iv,
    tokenTag: secret.tag,
    keyVersion: secret.keyVersion,
    tokenLast4: tokenLast4(token),
    status: 'active' as const,
    statusDetail: null,
    verifiedAt: new Date(),
    connectedById: userId,
  };
  return prisma.gitHubConnection.upsert({ where: { organizationId }, create: { organizationId, ...data }, update: data });
}

const company = () => createCompany(prisma);
const repo = (organizationId: string, githubOwner: string | null) => ({ organizationId, provider: 'github' as const, githubOwner });

describe('WorkerGitProviderRegistry (REQ-25)', () => {
  it('builds a GitHub provider from the connection with the decrypted token, for its owner only (C-17)', async () => {
    const c = await company();
    await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    github.repository('Octo', 'app', { id: 42 });
    const { instance } = registry(github);
    const provider = await instance.forRepository(repo(c.organizationId, 'octo'));
    expect(provider).toBeInstanceOf(GitHubGitProvider);
    expect(provider.owner).toBe('Octo');
    expect(await provider.resolveRepository({ githubRepositoryId: '42' })).toMatchObject({ name: 'app', owner: 'Octo' });
    expect(github.calls.at(-1)?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.stringify(provider)).not.toContain(TOKEN);
    // New repositories of a connected organization go under the connection's owner.
    expect(await instance.forNewRepository(c.organizationId)).toBe(provider);
    // Another owner (an env-created repository) is not served by this connection.
    await expect(instance.forRepository(repo(c.organizationId, 'someone-else'))).rejects.toMatchObject({ detail: 'github_not_connected' });
    expect(await instance.forRepository({ organizationId: c.organizationId, provider: 'local', githubOwner: null })).toBeInstanceOf(LocalGitProvider);
  });

  it('drops a disconnected organization\'s cached provider (F6) and gives its providers a 10 s request deadline (F3)', async () => {
    const c = await company();
    await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    const { instance } = registry(github);
    await instance.forRepository(repo(c.organizationId, 'octo'));
    const before = instance.cachedOrganizations;
    await prisma.gitHubConnection.delete({ where: { organizationId: c.organizationId } });
    await expect(instance.forRepository(repo(c.organizationId, 'octo'))).rejects.toMatchObject({ detail: 'github_not_connected' });
    expect(instance.cachedOrganizations).toBe(before - 1);
    // A hanging GitHub ends at the provider's request deadline.
    await connect(c.organizationId, c.userId);
    const hanging = registry(github, {
      requestTimeoutMs: 50,
      fetch: (_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
    }).instance;
    const provider = await hanging.forRepository(repo(c.organizationId, 'octo'));
    const started = Date.now();
    await expect(provider.resolveRepository({ githubRepositoryId: '1' })).rejects.toMatchObject({ failure: 'provider_unavailable' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('gives pipeline providers 30 s per GitHub request and lane providers 10 s', async () => {
    const c = await company();
    await connect(c.organizationId, c.userId);
    const env = loadWorkerEnv({ DATABASE_URL: 'postgresql://localhost/x', NODE_ENV: 'test', GITHUB_API_URL: 'http://fake-github.test', INTEGRATION_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY_BASE64 });
    const github = new FakeGitHub().token('octo', TOKEN);
    const pipeline = await createGitProviderRegistry(env, { prisma, logger: { warn: () => undefined }, fetch: github.fetch }).forRepository(repo(c.organizationId, 'octo'));
    const lane = await createGitProviderRegistry(env, { prisma, logger: { warn: () => undefined }, fetch: github.fetch }, 'lane').forRepository(repo(c.organizationId, 'octo'));
    expect((pipeline as GitHubGitProvider).requestTimeoutMs).toBe(30_000);
    expect((lane as GitHubGitProvider).requestTimeoutMs).toBe(10_000);
  });

  it('decrypts a token still under the previous key during a rotation, without rewriting it (S6)', async () => {
    const c = await company();
    await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    github.repository('Octo', 'app', { id: 47 });
    const current = { version: 2, key: Buffer.alloc(32, 5) };
    await expect(registry(github, { credentialKey: current }).instance.forRepository(repo(c.organizationId, 'octo'))).rejects.toMatchObject({ statusDetail: 'key_unavailable' });
    await connect(c.organizationId, c.userId);
    const provider = await registry(github, { credentialKey: current, previousKey: TEST_CREDENTIAL_KEY }).instance.forRepository(repo(c.organizationId, 'octo'));
    expect(await provider.resolveRepository({ githubRepositoryId: '47' })).toMatchObject({ name: 'app' });
    expect((await prisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: c.organizationId } })).keyVersion).toBe(1);
  });

  it('without a connection: github repositories fail github_not_connected (not retried) and new ones are local; no env fallback exists', async () => {
    const c = await company();
    const github = new FakeGitHub();
    const plain = registry(github).instance;
    const error = await plain.forRepository(repo(c.organizationId, 'octo')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitProviderResolutionError);
    expect(error).toMatchObject({ detail: 'github_not_connected' });
    expect(await plain.forNewRepository(c.organizationId)).toBeInstanceOf(LocalGitProvider);
    // ADR 0020: the removed WORKER_GIT_PROVIDER/GITHUB_TOKEN/GITHUB_OWNER are ignored with a warning, never used.
    const removed = { WORKER_GIT_PROVIDER: 'github', GITHUB_TOKEN: 'github_pat_ENV_TOKEN_0123456789012345', GITHUB_OWNER: 'env-owner', GIT_CREDENTIALS_KEY: 'x' };
    const warnings = deprecatedConfigWarnings(removed);
    expect(warnings).toHaveLength(4);
    expect(warnings.join('\n')).toContain('Settings → Integrations');
    expect(warnings.join('\n')).toContain('INTEGRATION_CREDENTIALS_KEY');
    expect(warnings.join('\n')).not.toContain('github_pat_ENV_TOKEN');
    expect(loadWorkerEnv({ DATABASE_URL: 'postgresql://localhost/x', NODE_ENV: 'test', ...removed })).not.toHaveProperty('GITHUB_TOKEN');
  });

  it('caches per organization until the connection changes (AC-31)', async () => {
    const c = await company();
    await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN).token('octo', NEW_TOKEN);
    github.repository('Octo', 'app', { id: 43 });
    const { instance } = registry(github);
    const first = await instance.forRepository(repo(c.organizationId, 'Octo'));
    expect(await instance.forRepository(repo(c.organizationId, 'Octo'))).toBe(first);
    await connect(c.organizationId, c.userId, NEW_TOKEN);
    const second = await instance.forRepository(repo(c.organizationId, 'Octo'));
    expect(second).not.toBe(first);
    await second.resolveRepository({ githubRepositoryId: '43' });
    expect(github.calls.at(-1)?.authorization).toBe(`Bearer ${NEW_TOKEN}`);
    expect(instance.cachedOrganizations).toBeGreaterThanOrEqual(1);
  });

  it('never uses an invalid connection (zero GitHub calls); a tampered row becomes invalid/key_unavailable (AC-32, REQ-9)', async () => {
    const c = await company();
    const row = await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    await prisma.gitHubConnection.update({ where: { id: row.id }, data: { status: 'invalid', statusDetail: 'token_rejected' } });
    await expect(registry(github).instance.forRepository(repo(c.organizationId, 'octo'))).rejects.toMatchObject({ detail: 'github_connection_invalid', statusDetail: 'token_rejected' });
    expect(github.calls).toHaveLength(0);
    // Tampered ciphertext (or another key version): invalid, key_unavailable, never a crash.
    const tampered = new Uint8Array(row.tokenCiphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await prisma.gitHubConnection.update({ where: { id: row.id }, data: { status: 'active', statusDetail: null, tokenCiphertext: tampered } });
    await expect(registry(github).instance.forRepository(repo(c.organizationId, 'octo'))).rejects.toMatchObject({ detail: 'github_connection_invalid', statusDetail: 'key_unavailable' });
    expect(await prisma.gitHubConnection.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'invalid', statusDetail: 'key_unavailable' });
  });

  it('a 401 marks the connection invalid/token_rejected (AC-32)', async () => {
    const c = await company();
    const row = await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    github.repository('Octo', 'app', { id: 44 });
    const { instance } = registry(github);
    const provider = await instance.forRepository(repo(c.organizationId, 'octo'));
    github.revoke(TOKEN);
    await expect(provider.resolveRepository({ githubRepositoryId: '44' })).rejects.toMatchObject({ reason: 'token_rejected' });
    expect(await prisma.gitHubConnection.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'invalid', statusDetail: 'token_rejected' });
    await expect(instance.forRepository(repo(c.organizationId, 'octo'))).rejects.toMatchObject({ detail: 'github_connection_invalid' });
  });

  it('a 401 from a provider built from a replaced token never invalidates the new token (compare-and-set, edge case 5)', async () => {
    const c = await company();
    const row = await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN).token('octo', NEW_TOKEN);
    github.repository('Octo', 'app', { id: 46 });
    const { instance } = registry(github);
    const old = await instance.forRepository(repo(c.organizationId, 'octo'));
    await connect(c.organizationId, c.userId, NEW_TOKEN);
    github.revoke(TOKEN);
    await expect(old.resolveRepository({ githubRepositoryId: '46' })).rejects.toMatchObject({ reason: 'token_rejected' });
    expect(await prisma.gitHubConnection.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'active', statusDetail: null });
    const fresh = await instance.forRepository(repo(c.organizationId, 'octo'));
    expect(await fresh.resolveRepository({ githubRepositoryId: '46' })).toMatchObject({ name: 'app' });
  });

  it('a 403 naming a permission fails the call with the permission but leaves the connection active (CR-4)', async () => {
    const c = await company();
    const row = await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    github.repository('Octo', 'app', { id: 45 });
    github.forbidden.set('/pulls', 'pull_requests');
    const provider = await registry(github).instance.forRepository(repo(c.organizationId, 'octo'));
    const error = await provider.openPullRequest({ name: 'app', branch: 'task/api-1', title: 't', body: 'b', baseBranch: 'main' }).catch((e: unknown) => e);
    expect(error).toMatchObject({ failure: 'provider_refused', reason: 'permission_missing', permission: 'pull_requests' });
    expect(await prisma.gitHubConnection.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'active', statusDetail: null });
    // Only the verify probes (API) invalidate a connection for a missing permission; a 401 here still does.
    github.revoke(TOKEN);
    await expect(provider.resolveRepository({ githubRepositoryId: '45' })).rejects.toMatchObject({ reason: 'token_rejected' });
    expect(await prisma.gitHubConnection.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: 'invalid', statusDetail: 'token_rejected' });
  });

  it('under NODE_ENV=test a connection needs a fake GitHub and never gets git transport (C-33, AC-43)', async () => {
    const c = await company();
    await connect(c.organizationId, c.userId);
    const github = new FakeGitHub().token('octo', TOKEN);
    await expect(registry(github, { fakeGitHub: false }).instance.forRepository(repo(c.organizationId, 'octo'))).rejects.toThrow(/GITHUB_API_URL/);
    const provider = await registry(github).instance.forRepository(repo(c.organizationId, 'octo'));
    expect(() => provider.remoteUrl('app')).toThrow(/Git transport is disabled/);
    expect(() => provider.gitAuthEnv()).toThrow(/Git transport is disabled/);
  });
});

describe('worker credentials configuration (REQ-9, REQ-10, AC-12, AC-13)', () => {
  const base = { DATABASE_URL: 'postgresql://localhost/x' };
  it('validates the key, honours GITHUB_API_URL under test only, and refuses production without a key while connections exist', async () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' })).toMatchObject({ INTEGRATION_CREDENTIALS_KEY_VERSION: 1, WORKER_REPOSITORY_QUEUE: 'repositories' });
    expect(() => loadWorkerEnv({ ...base, INTEGRATION_CREDENTIALS_KEY: 'not-base64-32' })).toThrow(/INTEGRATION_CREDENTIALS_KEY/);
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'production', GITHUB_API_URL: 'http://fake', WORKER_MODEL_TRANSPORT: 'claude-cli' })).toThrow(/GITHUB_API_URL/);
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test', GITHUB_API_URL: 'http://127.0.0.1:9999' }).GITHUB_API_URL).toBe('http://127.0.0.1:9999');
    // S4: the published test key is refused in production; S6: the previous key needs its version; F3: lane concurrency.
    expect(() => loadWorkerEnv({ ...base, NODE_ENV: 'production', INTEGRATION_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY_BASE64 })).toThrow(/test key/);
    expect(() => loadWorkerEnv({ ...base, INTEGRATION_CREDENTIALS_KEY_PREVIOUS: Buffer.alloc(32, 4).toString('base64') })).toThrow(/INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION/);
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' }).WORKER_REPOSITORY_CONCURRENCY).toBe(1);
    // CR-1: empty values (KEY= in .env) count as unset, like the API.
    expect(
      loadWorkerEnv({ ...base, NODE_ENV: 'test', INTEGRATION_CREDENTIALS_KEY: '', INTEGRATION_CREDENTIALS_KEY_VERSION: '', INTEGRATION_CREDENTIALS_KEY_PREVIOUS: ' ', INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: '' }),
    ).toMatchObject({ INTEGRATION_CREDENTIALS_KEY: undefined, INTEGRATION_CREDENTIALS_KEY_VERSION: 1, INTEGRATION_CREDENTIALS_KEY_PREVIOUS: undefined, INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: undefined });
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_REPOSITORY_CONCURRENCY: '3' }).WORKER_REPOSITORY_CONCURRENCY).toBe(3);
    expect(() => loadWorkerEnv({ ...base, WORKER_REPOSITORY_CONCURRENCY: '9' })).toThrow(/WORKER_REPOSITORY_CONCURRENCY/);
    await expect(assertWorkerCredentialKey({ NODE_ENV: 'production' }, null, async () => 1)).rejects.toThrow(/INTEGRATION_CREDENTIALS_KEY/);
    await expect(assertWorkerCredentialKey({ NODE_ENV: 'production' }, null, async () => 0)).resolves.toBeUndefined();
    await expect(assertWorkerCredentialKey({ NODE_ENV: 'production' }, TEST_CREDENTIAL_KEY, async () => 1)).resolves.toBeUndefined();
    await expect(assertWorkerCredentialKey({ NODE_ENV: 'development' }, null, async () => 1)).resolves.toBeUndefined();
  });
});
