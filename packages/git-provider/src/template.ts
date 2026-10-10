import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Bump when the template changes; recorded on Repository.templateVersion (REQ-18). */
export const TEMPLATE_VERSION = 1;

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
