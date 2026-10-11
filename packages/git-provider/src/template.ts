import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isProtectedPath, PROTECTED_PATH_PATTERNS } from './guardrails.ts';

/**
 * Bump when the template changes; recorded on Repository.templateVersion (REQ-18). v2 (Phase 5): ESLint and the lint
 * script. v3 (Phase 6): smoke tests (`smoke/`, `vitest.config.smoke.ts`, `npm run smoke`) and the `/api` dev proxy. v4 (Phase 6
 * fix F1): `npm run smoke` writes nothing outside `.aico/` (`--configLoader runner`, Vitest cache off), so it runs on the
 * read-only release workspace; v3's smoke script cannot load its config there.
 */
export const TEMPLATE_VERSION = 4;
/**
 * Repositories from this version on carry smoke tests that run on the read-only workspace (A-21); older ones (v3
 * included, whose protected smoke script cannot run read-only) record the smoke step as skipped.
 */
export const SMOKE_TEMPLATE_VERSION = 4;

/**
 * The file every repository created from the template carries (S-L5). Provisioning adopts an existing repository only
 * when it has this file on its default branch; anything else (someone else's repository with the same name) is refused.
 */
export const TEMPLATE_MARKER_PATH = '.aico-template';

/** The template directory (npm workspaces api/ and web/, TypeScript, Vitest, lockfile, CI workflow). */
export function templateDir(): string {
  // From src/ (development and tests). A bundled worker passes the directory explicitly (providers take `templateDir`).
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'template');
}

/** The template's files (relative paths), for checks. */
export function templateFiles(dir = templateDir()): string[] {
  const out: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      if (entry.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk('');
  return out.sort();
}

/**
 * What every project repository starts with, for agent inputs (the Engineering Lead plans around it, coding agents
 * work inside it): derived from the template directory and the guardrail rules, never hand-copied.
 */
export interface ProjectTemplateSummary {
  note: string;
  /** Every file of the template (repository-relative). */
  files: string[];
  /** npm workspaces of the root package.json. */
  workspaces: string[];
  /** npm scripts per package.json ("." is the root). */
  scripts: Record<string, Record<string, string>>;
  /** Dependencies (name@version) per package.json, dev dependencies included. */
  dependencies: Record<string, string[]>;
  /** Template files agents may not change. */
  protectedFiles: string[];
  /** Every protected path, as case-insensitive glob patterns. */
  protectedPathPatterns: string[];
}

const TEMPLATE_NOTE =
  'The repository is created from this template before any engineering task runs: the files, workspaces, scripts and ' +
  'dependencies below already exist. Agents cannot change protected paths (dependency manifests, lockfile, CI, lint and test configuration, agent ' +
  'configuration) or add dependencies; the checks run npm ci, npm run build, npm run lint (ESLint with --no-inline-config: eslint-disable comments have no effect) and npm test, then a dependency audit, a secret scan and security and QA reviews.';

interface PackageJson {
  workspaces?: string[];
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export function describeTemplate(dir = templateDir()): ProjectTemplateSummary {
  const files = templateFiles(dir);
  const scripts: Record<string, Record<string, string>> = {};
  const dependencies: Record<string, string[]> = {};
  let workspaces: string[] = [];
  for (const manifest of files.filter((file) => file === 'package.json' || file.endsWith('/package.json'))) {
    const pkg = JSON.parse(readFileSync(path.join(dir, manifest), 'utf8')) as PackageJson;
    const where = path.posix.dirname(manifest);
    if (where === '.') workspaces = pkg.workspaces ?? [];
    if (pkg.scripts) scripts[where] = pkg.scripts;
    const deps = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).map(([name, version]) => `${name}@${version}`);
    if (deps.length > 0) dependencies[where] = deps.sort();
  }
  return {
    note: TEMPLATE_NOTE,
    files,
    workspaces,
    scripts,
    dependencies,
    protectedFiles: files.filter(isProtectedPath),
    protectedPathPatterns: [...PROTECTED_PATH_PATTERNS],
  };
}

/**
 * Writes the template as one commit into `gitDir` (objects only; no ref is changed) using a private index, and returns
 * the commit. The template's own .gitignore applies (no node_modules or dist).
 */
export async function createTemplateCommit(input: { gitDir: string; templateDir: string; message?: string }): Promise<string> {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { git, gitText } = await import('./git.ts');
  const scratch = await mkdtemp(path.join(tmpdir(), 'aico-template-index-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    await git(['add', '--all', '--', '.'], { gitDir: input.gitDir, workTree: input.templateDir, env });
    const tree = await gitText(['write-tree'], { gitDir: input.gitDir, workTree: input.templateDir, env });
    return await gitText(['commit-tree', tree, '-F', '-'], {
      gitDir: input.gitDir,
      input: input.message ?? `Project template v${TEMPLATE_VERSION}\n`,
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
