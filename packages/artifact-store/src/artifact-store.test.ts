import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ArtifactStoreError,
  artifactStorageKey,
  collectOrphans,
  createArtifactStore,
  FilesystemArtifactStore,
  MAX_ARTIFACT_OBJECT_BYTES,
  readOnlyArtifactStore,
  resolveArtifactStoreDir,
  sha256Hex,
  uuidv7,
} from './index.ts';

const dirs: string[] = [];
function tempRoot(): string {
  const parent = mkdtempSync(path.join(tmpdir(), 'aico-store-'));
  dirs.push(parent);
  return path.join(parent, 'artifacts');
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const ids = () => ({ organizationId: uuidv7(), projectId: uuidv7(), artifactId: uuidv7() });
const bytes = (text: string) => Buffer.from(text, 'utf8');

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof ArtifactStoreError ? error.code : `unexpected: ${String(error)}`;
  }
  return undefined;
}

describe('uuidv7 and storage keys', () => {
  it('generates time-ordered version-7 uuids', () => {
    const a = uuidv7();
    const b = uuidv7();
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a.slice(0, 13) <= b.slice(0, 13)).toBe(true);
  });

  it('builds keys from validated ids only', async () => {
    const value = ids();
    const key = artifactStorageKey(value);
    expect(key).toBe(`org/${value.organizationId}/project/${value.projectId}/artifact/${value.artifactId}.json`);
    // The built key is accepted by the store's own key validation (exists() validates before touching the disk).
    await expect(new FilesystemArtifactStore({ root: tempRoot() }).exists(key)).resolves.toBe(false);
    expect(() => artifactStorageKey({ ...value, projectId: '../../etc' })).toThrow(ArtifactStoreError);
    expect(() => artifactStorageKey({ ...value, artifactId: value.artifactId.toUpperCase() })).toThrow(ArtifactStoreError);
  });
});

describe('FilesystemArtifactStore (ADR 0009, AC-12)', () => {
  it('writes once with 0600 files in 0700 directories and reads back verified content', async () => {
    const root = tempRoot();
    const store = new FilesystemArtifactStore({ root });
    const key = artifactStorageKey(ids());
    const result = await store.put(key, bytes('{"a":1}'));
    expect(result).toEqual({ sha256: sha256Hex(bytes('{"a":1}')), size: 7 });
    expect((await store.get(key, result.sha256)).toString()).toBe('{"a":1}');
    expect(await store.exists(key)).toBe(true);
    expect(statSync(path.join(root, key)).mode & 0o777).toBe(0o600);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(statSync(path.dirname(path.join(root, key))).mode & 0o777).toBe(0o700);
    // No temp file is left behind.
    expect(readdirSync(path.dirname(path.join(root, key)))).toEqual([path.basename(key)]);
  });

  it('refuses a second put on the same key and keeps the original', async () => {
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    const key = artifactStorageKey(ids());
    const first = await store.put(key, bytes('first'));
    expect(await errorCode(store.put(key, bytes('second')))).toBe('exists');
    expect((await store.get(key, first.sha256)).toString()).toBe('first');
  });

  it('refuses traversal and non-id keys', async () => {
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    for (const key of ['../escape.json', 'org/../../x.json', '/etc/passwd', 'org/a/project/b/artifact/c.json', '']) {
      expect(await errorCode(store.put(key, bytes('x'))), key).toBe('invalid_key');
      expect(await errorCode(store.get(key, 'a'.repeat(64))), key).toBe('invalid_key');
    }
  });

  it('never serves content whose sha256 does not match, and reports a missing object', async () => {
    const root = tempRoot();
    const store = new FilesystemArtifactStore({ root });
    const key = artifactStorageKey(ids());
    const { sha256 } = await store.put(key, bytes('original'));
    expect(await errorCode(store.get(key, 'b'.repeat(64)))).toBe('integrity');
    chmodSync(path.join(root, key), 0o600);
    writeFileSync(path.join(root, key), 'tampered');
    expect(await errorCode(store.get(key, sha256))).toBe('integrity');
    expect(await errorCode(store.get(artifactStorageKey(ids()), sha256))).toBe('not_found');
    expect(await store.exists(artifactStorageKey(ids()))).toBe(false);
  });

  it('does not follow a symlink planted in place of an object or a directory', async () => {
    const root = tempRoot();
    const store = new FilesystemArtifactStore({ root });
    const value = ids();
    const key = artifactStorageKey(value);
    await store.checkWritable();
    const outside = path.join(path.dirname(root), 'outside');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'secret.json'), 'secret');
    mkdirSync(path.join(root, 'org', value.organizationId, 'project', value.projectId, 'artifact'), { recursive: true });
    symlinkSync(path.join(outside, 'secret.json'), path.join(root, key));
    expect(await errorCode(store.get(key, sha256Hex(bytes('secret'))))).toBe('integrity');

    const other = ids();
    mkdirSync(path.join(root, 'org', other.organizationId), { recursive: true });
    symlinkSync(outside, path.join(root, 'org', other.organizationId, 'project'));
    expect(await errorCode(store.put(artifactStorageKey(other), bytes('x')))).toBe('io');
    expect(readdirSync(outside)).toEqual(['secret.json']);
  });

  it('probes that the root can be created and written', async () => {
    const root = tempRoot();
    const store = new FilesystemArtifactStore({ root });
    await store.checkWritable();
    expect(lstatSync(root).isDirectory()).toBe(true);
    expect(readdirSync(root)).toEqual([]);

    const readOnlyParent = path.join(path.dirname(tempRoot()), 'ro');
    mkdirSync(readOnlyParent, { mode: 0o500 });
    const blocked = new FilesystemArtifactStore({ root: path.join(readOnlyParent, 'artifacts') });
    expect(await errorCode(blocked.checkWritable())).toBe('io');
    chmodSync(readOnlyParent, 0o700);
  });

  it('refuses to read an object larger than expected or than the cap, before reading it (S4)', async () => {
    const root = tempRoot();
    const store = new FilesystemArtifactStore({ root });
    const key = artifactStorageKey(ids());
    const big = Buffer.alloc(MAX_ARTIFACT_OBJECT_BYTES + 1, 'x');
    const { sha256, size } = await store.put(key, big);
    expect(await errorCode(store.get(key, sha256))).toBe('integrity');
    expect(await errorCode(store.get(key, sha256, { expectedSize: size }))).toBeUndefined();
    const small = artifactStorageKey(ids());
    const written = await store.put(small, bytes('{"a":1}'));
    // Within the cap the sha256 decides; a size far over the expectation is refused.
    expect(await errorCode(store.get(small, written.sha256, { expectedSize: 7 }))).toBeUndefined();
    chmodSync(path.join(root, small), 0o600);
    writeFileSync(path.join(root, small), Buffer.alloc(MAX_ARTIFACT_OBJECT_BYTES + 10, 'y'));
    expect(await errorCode(store.get(small, written.sha256, { expectedSize: 7 }))).toBe('integrity');
  });

  it('tightens a group- or other-accessible root to 0700 and refuses a symlinked root (S5)', async () => {
    const root = tempRoot();
    mkdirSync(root, { mode: 0o755 });
    chmodSync(root, 0o755);
    await new FilesystemArtifactStore({ root }).checkWritable();
    expect(statSync(root).mode & 0o777).toBe(0o700);

    const link = path.join(path.dirname(tempRoot()), 'linked-root');
    symlinkSync(root, link);
    expect(await errorCode(new FilesystemArtifactStore({ root: link }).checkWritable())).toBe('invalid_config');
  });

  it('exposes only verified reads through the read-only wrapper (S3)', async () => {
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    const key = artifactStorageKey(ids());
    const { sha256 } = await store.put(key, bytes('x'));
    const reader = readOnlyArtifactStore(store);
    expect(Object.keys(reader).sort()).toEqual(['exists', 'get']);
    expect('put' in reader || 'remove' in reader || 'list' in reader).toBe(false);
    expect(Object.isFrozen(reader)).toBe(true);
    expect((await reader.get(key, sha256)).toString()).toBe('x');
    expect(await reader.exists(key)).toBe(true);
  });

  it('requires an absolute root', () => {
    expect(() => new FilesystemArtifactStore({ root: 'relative/dir' })).toThrow(ArtifactStoreError);
  });
});

describe('configuration', () => {
  it('defaults to <repo>/.data/artifacts and requires ARTIFACT_STORE_DIR to be absolute (A-8)', () => {
    expect(resolveArtifactStoreDir(undefined, '/repo')).toBe(path.join('/repo', '.data', 'artifacts'));
    expect(resolveArtifactStoreDir('/srv/artifacts', '/repo')).toBe('/srv/artifacts');
    expect(() => resolveArtifactStoreDir('artifacts', '/repo')).toThrow(/absolute/);
  });

  it('fails fast for the reserved s3 driver', () => {
    expect(() => createArtifactStore({ driver: 's3', dir: '/tmp/x' })).toThrow(/s3/);
    expect(createArtifactStore({ driver: 'filesystem', dir: '/tmp/x' })).toBeInstanceOf(FilesystemArtifactStore);
  });
});

describe('collectOrphans (REQ-18, AC-13)', () => {
  it('deletes only unreferenced objects older than the grace period; dry run deletes nothing', async () => {
    const root = tempRoot();
    const store = new FilesystemArtifactStore({ root });
    const referenced = artifactStorageKey(ids());
    const oldOrphan = artifactStorageKey(ids());
    const newOrphan = artifactStorageKey(ids());
    for (const key of [referenced, oldOrphan, newOrphan]) await store.put(key, bytes(key));
    const day = 24 * 60 * 60 * 1000;
    const old = new Date(Date.now() - 2 * day);
    utimesSync(path.join(root, referenced), old, old);
    utimesSync(path.join(root, oldOrphan), old, old);
    // A temp file left by a crashed write, also old.
    const tmp = path.join(path.dirname(path.join(root, oldOrphan)), '.tmp-01920000-0000-7000-8000-000000000001');
    writeFileSync(tmp, 'partial');
    utimesSync(tmp, old, old);

    const isReferenced = async (keys: readonly string[]) => new Set(keys.filter((k) => k === referenced));
    const dry = await collectOrphans({ store, isReferenced, graceMs: day, dryRun: true });
    expect(dry.deleted.sort()).toEqual([oldOrphan, path.relative(root, tmp)].sort());
    expect(existsSync(path.join(root, oldOrphan))).toBe(true);

    const real = await collectOrphans({ store, isReferenced, graceMs: day, dryRun: false });
    expect(real.deleted.sort()).toEqual([oldOrphan, path.relative(root, tmp)].sort());
    expect(existsSync(path.join(root, oldOrphan))).toBe(false);
    expect(existsSync(tmp)).toBe(false);
    expect(existsSync(path.join(root, referenced))).toBe(true);
    expect(existsSync(path.join(root, newOrphan))).toBe(true);
    expect(real).toMatchObject({ scanned: 4, scannedObjects: 3, deletedObjects: 1 });
  });

  it('handles a root that does not exist yet', async () => {
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    expect(await collectOrphans({ store, isReferenced: async () => new Set(), graceMs: 1, dryRun: false })).toEqual({ scanned: 0, scannedObjects: 0, deleted: [], deletedObjects: 0 });
  });
});

describe('check-log key family (Phase 4, A-14)', () => {
  it('stores and verifies a check log, lists it for gc, and refuses other suffixes', async () => {
    const { checkLogStorageKey } = await import('./index.ts');
    const value = { organizationId: uuidv7(), projectId: uuidv7(), checkRunId: uuidv7() };
    const key = checkLogStorageKey(value);
    expect(key).toBe(`org/${value.organizationId}/project/${value.projectId}/check-log/${value.checkRunId}.log`);
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    const { sha256 } = await store.put(key, bytes('npm test\nok\n'));
    expect((await store.get(key, sha256)).toString()).toBe('npm test\nok\n');
    const listed = [];
    for await (const entry of store.list()) listed.push(entry.key);
    expect(listed).toEqual([key]);
    expect(await errorCode(store.put(key.replace('.log', '.json'), bytes('x')))).toBe('invalid_key');
    expect(await errorCode(store.put(key.replace('check-log', 'logs'), bytes('x')))).toBe('invalid_key');
    expect(() => checkLogStorageKey({ ...value, checkRunId: '../x' })).toThrow(ArtifactStoreError);
  });
});

describe('review and audit key families (Phase 5, REQ-6, A-28)', () => {
  it('stores and verifies review documents and audit logs, lists them for gc, and refuses other shapes', async () => {
    const { auditLogStorageKey, reviewStorageKey } = await import('./index.ts');
    const base = { organizationId: uuidv7(), projectId: uuidv7() };
    const review = reviewStorageKey({ ...base, reviewId: uuidv7() });
    const audit = auditLogStorageKey({ ...base, auditId: uuidv7() });
    expect(review).toMatch(/\/review\/[0-9a-f-]{36}\.json$/);
    expect(audit).toMatch(/\/audit\/[0-9a-f-]{36}\.json$/);
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    const r = await store.put(review, bytes('{"summary":"ok"}'));
    const a = await store.put(audit, bytes('{"vulnerabilities":{}}'));
    expect((await store.get(review, r.sha256)).toString()).toBe('{"summary":"ok"}');
    expect((await store.get(audit, a.sha256)).toString()).toBe('{"vulnerabilities":{}}');
    const listed: (string | null)[] = [];
    for await (const entry of store.list()) listed.push(entry.key);
    expect(listed.sort()).toEqual([audit, review].sort());
    expect(await errorCode(store.put(review.replace('.json', '.log'), bytes('x')))).toBe('invalid_key');
    expect(await errorCode(store.put(audit.replace('/audit/', '/audits/'), bytes('x')))).toBe('invalid_key');
    expect(() => reviewStorageKey({ ...base, reviewId: 'x/../y' })).toThrow(ArtifactStoreError);
    expect(() => auditLogStorageKey({ ...base, auditId: 'X' })).toThrow(ArtifactStoreError);
  });

  it('stores the Phase 6 families (release reviews, reports, manifests, deployment logs) and refuses nested report keys (AC-2)', async () => {
    const { phase6StorageKey } = await import('./index.ts');
    const base = { organizationId: uuidv7(), projectId: uuidv7() };
    const store = new FilesystemArtifactStore({ root: tempRoot() });
    const keys = (['release-review', 'release-report', 'release-manifest', 'deployment-log'] as const).map((family) => phase6StorageKey(family, { ...base, id: uuidv7() }));
    expect(keys[3]).toMatch(/\/deployment-log\/[0-9a-f-]{36}\.log$/);
    expect(keys[1]).toMatch(/\/release-report\/[0-9a-f-]{36}\.json$/);
    for (const key of keys) await store.put(key, bytes('{}'));
    const listed: (string | null)[] = [];
    for await (const entry of store.list()) listed.push(entry.key);
    expect(listed.sort()).toEqual([...keys].sort());
    // A 1 MB report reads back when its recorded size is given (above the 256 KB default cap).
    const big = phase6StorageKey('release-report', { ...base, id: uuidv7() });
    const put = await store.put(big, Buffer.alloc(600 * 1024, 0x20));
    expect((await store.get(big, put.sha256, { expectedSize: put.size })).length).toBe(600 * 1024);
    expect(await errorCode(store.put(`org/${base.organizationId}/project/${base.projectId}/release/${uuidv7()}/report-1.json`, bytes('x')))).toBe('invalid_key');
    expect(await errorCode(store.put(keys[3]!.replace('.log', '.json'), bytes('x')))).toBe('invalid_key');
    expect(() => phase6StorageKey('release-report', { ...base, id: '../x' })).toThrow(ArtifactStoreError);
  });
});
