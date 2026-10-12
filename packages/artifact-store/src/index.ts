import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * Content-addressed artifact storage (ADR 0009). Objects are written once under a server-generated key built from
 * ids only, and every read verifies the sha256 recorded on the database row. Node built-ins only: the worker writes
 * through it and the API reads through it (read-only use).
 */

export type ArtifactStoreErrorCode = 'invalid_key' | 'exists' | 'not_found' | 'integrity' | 'io' | 'invalid_config' | 'unsupported_driver';

/** Messages never contain filesystem paths or content; they are safe to log, never shown to users verbatim. */
export class ArtifactStoreError extends Error {
  constructor(
    readonly code: ArtifactStoreErrorCode,
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options);
    this.name = 'ArtifactStoreError';
  }
}

export interface PutResult {
  /** Hex sha256 of the bytes written. */
  sha256: string;
  size: number;
}

/**
 * Objects larger than this (or than the caller's expected size, if larger) are refused before they are read (S4):
 * planning outputs are capped at 256 KB, so anything bigger was not written by the orchestrator.
 */
export const MAX_ARTIFACT_OBJECT_BYTES = 256 * 1024;

export interface GetOptions {
  /** The size recorded on the Artifact row; the read is refused when the file is larger than max(this, the cap). */
  expectedSize?: number;
}

/** What the API needs: verified reads only. */
export interface ArtifactReader {
  /** The object's bytes, only when they hash to `sha256` (else `integrity`); `not_found` when missing. */
  get(key: string, sha256: string, options?: GetOptions): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
}

/**
 * A frozen object exposing only `get` and `exists` (S3): what apps/api is given, so no write, list or delete path is
 * reachable from the API process. Deploy the API with the store mounted read-only as well.
 */
export function readOnlyArtifactStore(store: ArtifactReader): ArtifactReader {
  return Object.freeze({
    get: (key: string, sha256: string, options?: GetOptions) => store.get(key, sha256, options),
    exists: (key: string) => store.exists(key),
  });
}

export interface ArtifactStore extends ArtifactReader {
  /** Writes a new object; refuses (`exists`) when the key is taken. */
  put(key: string, bytes: Uint8Array): Promise<PutResult>;
}

/** One stored file as seen by maintenance: an object (`key`) or a temp file left by an interrupted write. */
export interface StoredEntry {
  /** Path relative to the root (forward slashes). */
  path: string;
  /** The storage key, or null for a temp file. */
  key: string | null;
  modifiedAt: Date;
  size: number;
}

export interface ArtifactStoreMaintenance {
  list(): AsyncIterable<StoredEntry>;
  /** Deletes an object or temp file by its relative path (validated like a key). */
  remove(relativePath: string): Promise<void>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_PATTERN = new RegExp(`^${UUID}$`);
/**
 * Key families, all built from ids only: `artifact/<id>.json` (Artifact rows), from Phase 4 `check-log/<id>.log`
 * (CheckRun rows: a step's capped log, A-14), and from Phase 5 `review/<id>.json` (PullRequestReview rows: the validated
 * review document) and `audit/<id>.json` (DependencyAudit rows: the capped `npm audit` report, A-28).
 */
const KEY_PATTERN = new RegExp(
  `^org/${UUID}/project/${UUID}/(?:artifact/${UUID}\\.json|check-log/${UUID}\\.log|review/${UUID}\\.json|audit/${UUID}\\.json` +
    // Phase 6 (A-8): release reviews, release reports, release image manifests and deployment logs.
    `|release-review/${UUID}\\.json|release-report/${UUID}\\.json|release-manifest/${UUID}\\.json|deployment-log/${UUID}\\.log)$`,
);
const TEMP_PATTERN = new RegExp(
  `^org/${UUID}/project/${UUID}/(?:artifact|check-log|review|audit|release-review|release-report|release-manifest|deployment-log)/\\.tmp-${UUID}$`,
);
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** RFC 9562 UUIDv7 (time-ordered), generated in the app so the storage key exists before the row (REQ-10). */
export function uuidv7(): string {
  const bytes = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x70, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** `org/<orgId>/project/<projectId>/artifact/<artifactId>.json`, from lowercase uuids only (no agent-controlled text). */
export function artifactStorageKey(ids: { organizationId: string; projectId: string; artifactId: string }): string {
  for (const value of [ids.organizationId, ids.projectId, ids.artifactId]) {
    if (!UUID_PATTERN.test(value)) throw new ArtifactStoreError('invalid_key', 'Artifact keys are built from lowercase uuids only.');
  }
  return `org/${ids.organizationId}/project/${ids.projectId}/artifact/${ids.artifactId}.json`;
}

/** `org/<orgId>/project/<projectId>/check-log/<checkRunId>.log` (Phase 4, A-14), from lowercase uuids only. */
export function checkLogStorageKey(ids: { organizationId: string; projectId: string; checkRunId: string }): string {
  for (const value of [ids.organizationId, ids.projectId, ids.checkRunId]) {
    if (!UUID_PATTERN.test(value)) throw new ArtifactStoreError('invalid_key', 'Check log keys are built from lowercase uuids only.');
  }
  return `org/${ids.organizationId}/project/${ids.projectId}/check-log/${ids.checkRunId}.log`;
}

/** `org/<orgId>/project/<projectId>/review/<reviewId>.json` (Phase 5), from lowercase uuids only. */
export function reviewStorageKey(ids: { organizationId: string; projectId: string; reviewId: string }): string {
  for (const value of [ids.organizationId, ids.projectId, ids.reviewId]) {
    if (!UUID_PATTERN.test(value)) throw new ArtifactStoreError('invalid_key', 'Review keys are built from lowercase uuids only.');
  }
  return `org/${ids.organizationId}/project/${ids.projectId}/review/${ids.reviewId}.json`;
}

/** Phase 6 (A-8) key families, each `org/<orgId>/project/<projectId>/<family>/<id>.<ext>`, from lowercase uuids only. */
export type Phase6KeyFamily = 'release-review' | 'release-report' | 'release-manifest' | 'deployment-log';

export function phase6StorageKey(family: Phase6KeyFamily, ids: { organizationId: string; projectId: string; id: string }): string {
  for (const value of [ids.organizationId, ids.projectId, ids.id]) {
    if (!UUID_PATTERN.test(value)) throw new ArtifactStoreError('invalid_key', 'Store keys are built from lowercase uuids only.');
  }
  return `org/${ids.organizationId}/project/${ids.projectId}/${family}/${ids.id}.${family === 'deployment-log' ? 'log' : 'json'}`;
}

/** `org/<orgId>/project/<projectId>/audit/<auditId>.json` (Phase 5, A-28), from lowercase uuids only. */
export function auditLogStorageKey(ids: { organizationId: string; projectId: string; auditId: string }): string {
  for (const value of [ids.organizationId, ids.projectId, ids.auditId]) {
    if (!UUID_PATTERN.test(value)) throw new ArtifactStoreError('invalid_key', 'Audit keys are built from lowercase uuids only.');
  }
  return `org/${ids.organizationId}/project/${ids.projectId}/audit/${ids.auditId}.json`;
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

export interface FilesystemArtifactStoreOptions {
  /** Absolute directory; created with mode 0700 on first write. */
  root: string;
}

/**
 * The `filesystem` driver: write-once via a 0600 temp file, fsync, `link()` to the final name (EEXIST refuses; never
 * `rename`, which would overwrite, C-13), unlink the temp file, fsync the directory. Keys are validated against an
 * id-only pattern, the resolved path must stay inside the root, and no symlink below the root is followed.
 */
export class FilesystemArtifactStore implements ArtifactStore, ArtifactStoreMaintenance {
  readonly root: string;

  constructor(options: FilesystemArtifactStoreOptions) {
    if (!path.isAbsolute(options.root)) throw new ArtifactStoreError('invalid_config', 'The artifact store root must be an absolute path.');
    this.root = path.resolve(options.root);
  }

  /** Startup check (REQ-17): the root exists or can be created (0700), and a file can be written in it. */
  async checkWritable(): Promise<void> {
    try {
      await this.ensureRoot();
      const probe = path.join(this.root, `.probe-${randomUUID()}`);
      const handle = await open(probe, 'wx', 0o600);
      await handle.close();
      await unlink(probe);
    } catch (error) {
      if (error instanceof ArtifactStoreError) throw error;
      throw new ArtifactStoreError('io', `The artifact store root is not writable (${errnoCode(error) ?? 'error'}).`, { cause: error });
    }
  }

  async put(key: string, bytes: Uint8Array): Promise<PutResult> {
    const file = this.resolveKey(key);
    const dir = path.dirname(file);
    const result = { sha256: sha256Hex(bytes), size: bytes.byteLength };
    try {
      await this.ensureDirectories(dir);
      const temp = path.join(dir, `.tmp-${randomUUID()}`);
      const handle = await open(temp, 'wx', 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await link(temp, file);
      } catch (error) {
        if (errnoCode(error) === 'EEXIST') throw new ArtifactStoreError('exists', 'An artifact object already exists under this key.');
        throw error;
      } finally {
        await unlink(temp).catch(() => undefined);
      }
      const dirHandle = await open(dir, 'r');
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
      return result;
    } catch (error) {
      if (error instanceof ArtifactStoreError) throw error;
      throw new ArtifactStoreError('io', `Could not write the artifact object (${errnoCode(error) ?? 'error'}).`, { cause: error });
    }
  }

  async get(key: string, sha256: string, options: GetOptions = {}): Promise<Buffer> {
    const file = this.resolveKey(key);
    if (!SHA256_PATTERN.test(sha256)) throw new ArtifactStoreError('integrity', 'The expected sha256 is malformed.');
    let content: Buffer;
    try {
      await this.assertNoSymlinkedDirectories(path.dirname(file));
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        // Stat the open descriptor (no TOCTOU) and refuse an oversized object before reading it (S4).
        const limit = Math.max(options.expectedSize ?? 0, MAX_ARTIFACT_OBJECT_BYTES);
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > limit) throw new ArtifactStoreError('integrity', 'The artifact object has an unexpected size.');
        content = await handle.readFile();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof ArtifactStoreError) throw error;
      const code = errnoCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') throw new ArtifactStoreError('not_found', 'The artifact object is missing.');
      if (code === 'ELOOP') throw new ArtifactStoreError('integrity', 'The artifact object is a symbolic link.');
      throw new ArtifactStoreError('io', `Could not read the artifact object (${code ?? 'error'}).`, { cause: error });
    }
    if (sha256Hex(content) !== sha256) throw new ArtifactStoreError('integrity', 'The artifact object failed its sha256 check.');
    return content;
  }

  async exists(key: string): Promise<boolean> {
    const file = this.resolveKey(key);
    try {
      return (await lstat(file)).isFile();
    } catch (error) {
      if (errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ENOTDIR') return false;
      throw new ArtifactStoreError('io', `Could not check the artifact object (${errnoCode(error) ?? 'error'}).`, { cause: error });
    }
  }

  async *list(): AsyncIterable<StoredEntry> {
    const walk = async function* (this: FilesystemArtifactStore, relative: string): AsyncGenerator<StoredEntry> {
      let entries;
      try {
        entries = await readdir(path.join(this.root, relative), { withFileTypes: true });
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const child = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          yield* walk.call(this, child);
        } else if (entry.isFile() && (KEY_PATTERN.test(child) || TEMP_PATTERN.test(child))) {
          const stat = await lstat(path.join(this.root, child));
          yield { path: child, key: KEY_PATTERN.test(child) ? child : null, modifiedAt: stat.mtime, size: stat.size };
        }
      }
    };
    yield* walk.call(this, '');
  }

  async remove(relativePath: string): Promise<void> {
    if (!KEY_PATTERN.test(relativePath) && !TEMP_PATTERN.test(relativePath)) {
      throw new ArtifactStoreError('invalid_key', 'Only artifact objects and temp files can be removed.');
    }
    const file = this.resolveInside(relativePath);
    await this.assertNoSymlinkedDirectories(path.dirname(file));
    await unlink(file).catch((error: unknown) => {
      if (errnoCode(error) !== 'ENOENT') throw error;
    });
  }

  private resolveKey(key: string): string {
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) throw new ArtifactStoreError('invalid_key', 'Invalid artifact storage key.');
    return this.resolveInside(key);
  }

  private resolveInside(relativePath: string): string {
    const file = path.resolve(this.root, relativePath);
    const relative = path.relative(this.root, file);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new ArtifactStoreError('invalid_key', 'The artifact path resolves outside the store root.');
    }
    return file;
  }

  /**
   * Creates the root (0700) if needed. The root is never a symbolic link (S5), and a root that is group- or
   * other-accessible is tightened to 0700. The root and its parents are trusted (operator configuration); see
   * ADR 0009 for the intermediate-directory assumption.
   */
  private async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const stat = await lstat(this.root);
    if (stat.isSymbolicLink()) throw new ArtifactStoreError('invalid_config', 'The artifact store root must not be a symbolic link.');
    if (!stat.isDirectory()) throw new ArtifactStoreError('io', 'The artifact store root is not a directory.');
    if ((stat.mode & 0o077) !== 0) await chmod(this.root, 0o700);
  }

  /** Creates each directory between the root and `dir` (0700), refusing any component that is not a real directory. */
  private async ensureDirectories(dir: string): Promise<void> {
    await this.ensureRoot();
    let current = this.root;
    for (const part of path.relative(this.root, dir).split(path.sep)) {
      current = path.join(current, part);
      try {
        await mkdir(current, { mode: 0o700 });
      } catch (error) {
        if (errnoCode(error) !== 'EEXIST') throw error;
      }
      const stat = await lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new ArtifactStoreError('io', 'A directory in the artifact store is not a real directory.');
      }
    }
  }

  private async assertNoSymlinkedDirectories(dir: string): Promise<void> {
    let current = this.root;
    for (const part of path.relative(this.root, dir).split(path.sep)) {
      current = path.join(current, part);
      let stat;
      try {
        stat = await lstat(current);
      } catch (error) {
        if (errnoCode(error) === 'ENOENT') throw new ArtifactStoreError('not_found', 'The artifact object is missing.');
        throw error;
      }
      if (stat.isSymbolicLink()) throw new ArtifactStoreError('integrity', 'A directory in the artifact store is a symbolic link.');
    }
  }
}

export const ARTIFACT_STORE_DRIVERS = ['filesystem', 's3'] as const;
export type ArtifactStoreDriver = (typeof ARTIFACT_STORE_DRIVERS)[number];

/** The default root (A-8): `<repo root>/.data/artifacts`. A configured directory must be absolute. */
export function resolveArtifactStoreDir(configured: string | undefined, repoRoot: string): string {
  if (configured === undefined || configured === '') return path.join(repoRoot, '.data', 'artifacts');
  if (!path.isAbsolute(configured)) throw new ArtifactStoreError('invalid_config', 'ARTIFACT_STORE_DIR must be an absolute path.');
  return path.resolve(configured);
}

/** The configured driver. `s3` is reserved (ADR 0009) and fails fast. */
export function createArtifactStore(config: { driver: ArtifactStoreDriver; dir: string }): FilesystemArtifactStore {
  if (config.driver === 's3') {
    throw new ArtifactStoreError('unsupported_driver', 'The s3 artifact store driver is not implemented yet (ADR 0009); use filesystem.');
  }
  return new FilesystemArtifactStore({ root: config.dir });
}

export interface CollectOrphansOptions {
  store: ArtifactStoreMaintenance;
  /** Which of these keys an Artifact row references (the caller queries the database). */
  isReferenced: (keys: readonly string[]) => Promise<Set<string>>;
  /** Only files older than this are considered (REQ-18: 24 h, so an in-flight completion is never raced). */
  graceMs: number;
  dryRun: boolean;
  now?: Date;
}

/**
 * Sweeps orphans (ADR 0009): objects with no Artifact row and temp files left by interrupted writes, older than the
 * grace period. Returns the relative paths deleted (or that would be, with `dryRun`).
 */
export async function collectOrphans(
  options: CollectOrphansOptions,
): Promise<{ scanned: number; scannedObjects: number; deleted: string[]; deletedObjects: number }> {
  const cutoff = (options.now ?? new Date()).getTime() - options.graceMs;
  const candidates: StoredEntry[] = [];
  let scanned = 0;
  let scannedObjects = 0;
  for await (const entry of options.store.list()) {
    scanned++;
    if (entry.key) scannedObjects++;
    if (entry.modifiedAt.getTime() <= cutoff) candidates.push(entry);
  }
  const deleted: string[] = [];
  let deletedObjects = 0;
  const BATCH = 500;
  for (let i = 0; i < candidates.length; i += BATCH) {
    const batch = candidates.slice(i, i + BATCH);
    const keys = batch.flatMap((entry) => (entry.key ? [entry.key] : []));
    const referenced = keys.length > 0 ? await options.isReferenced(keys) : new Set<string>();
    for (const entry of batch) {
      if (entry.key && referenced.has(entry.key)) continue;
      if (!options.dryRun) await options.store.remove(entry.path);
      deleted.push(entry.path);
      if (entry.key) deletedObjects++;
    }
  }
  return { scanned, scannedObjects, deleted, deletedObjects };
}
