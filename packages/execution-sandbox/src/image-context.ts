import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { generateContainerfile } from './deploy-args.ts';

/**
 * Phase 6 release image context (REQ-31, ADR 0015): the orchestrator copies the built outputs and the manifests from
 * the release workspace into `<contextDir>/app`, adds the platform gateway and a generated Containerfile. Nothing from
 * the repository becomes a build instruction; symbolic links and special files are refused (they could pull host files
 * into the image), and `api/dist/server.js` and `web/dist/index.html` must exist.
 */

export const IMAGE_CONTEXT_FILES = ['package.json', 'package-lock.json', 'api/package.json', 'web/package.json'] as const;
export const IMAGE_CONTEXT_DIRS = ['api/dist', 'web/dist'] as const;
export const REQUIRED_OUTPUTS = ['api/dist/server.js', 'web/dist/index.html'] as const;
/** At most this many files are copied from the build outputs (a runaway build is refused, not imaged). */
export const MAX_CONTEXT_FILES = 20_000;

export type ContextResult = { ok: true; files: number } | { ok: false; reason: string };

async function copyTree(source: string, target: string, counter: { files: number }): Promise<string | null> {
  const stat = await lstat(source).catch(() => null);
  if (!stat) return null;
  if (stat.isSymbolicLink()) return `${path.basename(source)} is a symbolic link`;
  if (stat.isFile()) {
    counter.files++;
    if (counter.files > MAX_CONTEXT_FILES) return `the build output has more than ${MAX_CONTEXT_FILES} files`;
    await mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
    await copyFile(source, target);
    return null;
  }
  if (!stat.isDirectory()) return `${path.basename(source)} is not a regular file`;
  await mkdir(target, { recursive: true, mode: 0o755 });
  for (const entry of await readdir(source)) {
    const problem = await copyTree(path.join(source, entry), path.join(target, entry), counter);
    if (problem) return problem;
  }
  return null;
}

/** Copies the release's runtime files into `<contextDir>/app` and writes `gateway.mjs` and the Containerfile. */
export async function assembleImageContext(input: {
  workspaceDir: string;
  contextDir: string;
  gatewayScript: string;
  baseImage: string;
  revision: string;
  version: string;
  projectId: string;
}): Promise<ContextResult> {
  for (const required of REQUIRED_OUTPUTS) {
    const stat = await lstat(path.join(input.workspaceDir, required)).catch(() => null);
    if (!stat?.isFile()) return { ok: false, reason: `${required} is missing: the build produced no ${required.startsWith('api') ? 'API server' : 'web app'}.` };
  }
  const app = path.join(input.contextDir, 'app');
  await mkdir(app, { recursive: true, mode: 0o755 });
  const counter = { files: 0 };
  for (const file of IMAGE_CONTEXT_FILES) {
    const stat = await lstat(path.join(input.workspaceDir, file)).catch(() => null);
    if (!stat) return { ok: false, reason: `${file} is missing.` };
    if (!stat.isFile()) return { ok: false, reason: `${file} is not a regular file.` };
    await mkdir(path.dirname(path.join(app, file)), { recursive: true, mode: 0o755 });
    await copyFile(path.join(input.workspaceDir, file), path.join(app, file));
  }
  for (const dir of IMAGE_CONTEXT_DIRS) {
    const problem = await copyTree(path.join(input.workspaceDir, dir), path.join(app, dir), counter);
    if (problem) return { ok: false, reason: `${dir}: ${problem}.` };
  }
  await writeFile(path.join(input.contextDir, 'gateway.mjs'), await readFile(input.gatewayScript), { mode: 0o644 });
  await writeFile(
    path.join(input.contextDir, 'Containerfile'),
    generateContainerfile({ baseImage: input.baseImage, revision: input.revision, version: input.version, projectId: input.projectId }),
    { mode: 0o644 },
  );
  return { ok: true, files: counter.files };
}

export interface ManifestEntry {
  path: string;
  size: number;
  sha256: string;
}

/**
 * The image's file manifest (REQ-31): every regular file under `<contextDir>/app` and the gateway, sorted by path, with
 * size and sha256. Capped at `maxEntries` (with `truncated`).
 */
export async function buildManifest(contextDir: string, maxEntries = 10_000): Promise<{ entries: ManifestEntry[]; totalCount: number; truncated: boolean }> {
  const entries: ManifestEntry[] = [];
  let total = 0;
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const full = path.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = await lstat(full);
      if (stat.isDirectory()) await walk(full, rel);
      else if (stat.isFile()) {
        total++;
        if (entries.length < maxEntries) entries.push({ path: rel, size: stat.size, sha256: createHash('sha256').update(await readFile(full)).digest('hex') });
      }
    }
  };
  await walk(path.join(contextDir, 'app'), 'app');
  const gateway = path.join(contextDir, 'gateway.mjs');
  const gatewayStat = await lstat(gateway).catch(() => null);
  if (gatewayStat?.isFile()) {
    total++;
    entries.push({ path: 'aico/gateway.mjs', size: gatewayStat.size, sha256: createHash('sha256').update(await readFile(gateway)).digest('hex') });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { entries, totalCount: total, truncated: total > entries.length };
}
