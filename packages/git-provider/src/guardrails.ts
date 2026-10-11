import { GUARDRAIL_LIMITS } from '@aico/shared';

/** Limits of one engineering task's change (spec "Engineering run" 3, REQ-19), shared with the UI (CR-10). */
export { GUARDRAIL_LIMITS };

/** Mirrors GUARDRAIL_REASON_CODES in @aico/shared. */
export type GuardrailCode =
  | 'protected_path'
  | 'symlink'
  | 'file_too_large'
  | 'too_many_files'
  | 'diff_too_large'
  | 'empty_diff'
  | 'invalid_path'
  | 'tests_not_changed';

export interface GuardrailReason {
  code: GuardrailCode;
  path?: string;
}

/** One changed path of the workspace against the base commit, as git reports it. */
export interface ChangedFile {
  /** Repository-relative path; null when git's bytes are not valid UTF-8. */
  path: string | null;
  /** The raw path (for messages when not UTF-8, shown escaped). */
  rawPath: string;
  change: 'added' | 'modified' | 'deleted';
  /** New git mode: 100644/100755 file, 120000 symlink, 160000 gitlink (submodule); null when deleted. */
  mode: string | null;
  additions: number;
  deletions: number;
  binary: boolean;
  /** Size of the new blob (0 when deleted). */
  bytes: number;
}

const PROTECTED_BASENAMES = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  '.npmrc',
  '.gitmodules',
  '.gitattributes',
  '.mcp.json',
  'agents.md',
  // The adoption marker (S-L5): an agent change must not remove it.
  '.aico-template',
]);
const PROTECTED_DIRECTORIES = new Set(['.git', '.github', '.claude']);
const PROTECTED_BASENAME_PREFIXES = ['.yarnrc', 'pnpm-'];

/**
 * The protected paths as glob patterns (case-insensitive), derived from the rules `isProtectedPath` applies, for
 * agent inputs: agents see the same rules the guardrail enforces.
 */
export const PROTECTED_PATH_PATTERNS: readonly string[] = [
  ...[...PROTECTED_DIRECTORIES].map((dir) => `**/${dir}/**`),
  ...[...PROTECTED_BASENAMES].map((base) => `**/${base}`),
  ...PROTECTED_BASENAME_PREFIXES.map((prefix) => `**/${prefix}*`),
  '**/claude*.md',
];

/**
 * Paths agents may not change in Phase 4 (REQ-19): CI (`.github/**`), git metadata (`.git`, `.gitmodules`,
 * `.gitattributes`), every dependency manifest and lockfile (`**\/package.json`, `package-lock.json`,
 * `npm-shrinkwrap.json`, `.npmrc`, `.yarnrc*`, `pnpm-*`), and agent configuration (`claude*.md` such as `CLAUDE.md` and
 * `CLAUDE.local.md`, `AGENTS.md`, `.claude/**`, `.mcp.json`). Compared case-insensitively: a case-insensitive file system would treat them alike.
 */
export function isProtectedPath(path: string): boolean {
  const parts = path.toLowerCase().split('/');
  const base = parts.at(-1) ?? '';
  if (parts.slice(0, -1).some((part) => PROTECTED_DIRECTORIES.has(part))) return true;
  if (PROTECTED_DIRECTORIES.has(base)) return true;
  if (PROTECTED_BASENAMES.has(base)) return true;
  // Agent memory files of any variant (CLAUDE.md, CLAUDE.local.md, claude-notes.md, ...).
  if (base.startsWith('claude') && base.endsWith('.md')) return true;
  return PROTECTED_BASENAME_PREFIXES.some((prefix) => base.startsWith(prefix));
}

/**
 * A repository-relative path that cannot escape the repository or disguise itself: no absolute path, no empty, `.` or
 * `..` segment, NFC only, and no control, format (zero-width, bidi), line or paragraph separator characters.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 500 || path.startsWith('/') || path.includes('\\')) return false;
  if (path.normalize('NFC') !== path) return false;
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) return false;
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** A path made safe to show: invisible and control characters become `\u{…}` escapes; capped at 200 characters. */
export function visiblePath(path: string): string {
  return path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`).slice(0, 200);
}

/**
 * Every reason the change may not be committed (empty when it may). `testsAdded` (the agent's claim) must name changed,
 * non-deleted files. Sizes and counts come from git, never from the agent.
 */
export function checkGuardrails(files: readonly ChangedFile[], input: { testsAdded?: readonly string[] } = {}): GuardrailReason[] {
  const reasons: GuardrailReason[] = [];
  if (files.length === 0) return [{ code: 'empty_diff' }];
  if (files.length > GUARDRAIL_LIMITS.maxFiles) reasons.push({ code: 'too_many_files' });
  let total = 0;
  for (const file of files) {
    if (file.path === null || !isSafeRelativePath(file.path)) {
      reasons.push({ code: 'invalid_path', path: visiblePath(file.rawPath) });
      continue;
    }
    if (isProtectedPath(file.path)) reasons.push({ code: 'protected_path', path: file.path });
    if (file.mode === '120000') reasons.push({ code: 'symlink', path: file.path });
    if (file.mode === '160000') reasons.push({ code: 'protected_path', path: file.path });
    if (file.bytes > GUARDRAIL_LIMITS.maxFileBytes) reasons.push({ code: 'file_too_large', path: file.path });
    total += file.bytes;
  }
  if (total > GUARDRAIL_LIMITS.maxTotalBytes) reasons.push({ code: 'diff_too_large' });
  const present = new Set(files.filter((f) => f.change !== 'deleted' && f.path !== null).map((f) => f.path));
  for (const test of input.testsAdded ?? []) {
    if (!present.has(test)) reasons.push({ code: 'tests_not_changed', path: test.slice(0, 200) });
  }
  return reasons.slice(0, 50);
}

const PHRASES: Record<GuardrailCode, (path?: string) => string> = {
  protected_path: (p) => `It changed a protected file (${p}). Agents may not change CI, git, dependency, lockfile or agent-configuration files; leave them as they are.`,
  symlink: (p) => `It added a symbolic link (${p}). Write regular files only.`,
  file_too_large: (p) => `A file is over 1 MB (${p}).`,
  too_many_files: () => `It changed more than ${GUARDRAIL_LIMITS.maxFiles} files.`,
  diff_too_large: () => 'It changed more than 400 KB in total.',
  empty_diff: () => 'It did not change any file. Make the change in the repository files with your file tools.',
  invalid_path: (p) => `A file path is not a valid repository path (${p}).`,
  tests_not_changed: (p) => `testsAdded names ${p}, which is not among the files you added or changed.`,
};

/** One line per reason, for the corrective prompt (paths are agent-chosen: the prompt carries them as inert JSON). */
export function describeGuardrailReasons(reasons: readonly GuardrailReason[]): string[] {
  return reasons.map((reason) => `diff: ${PHRASES[reason.code](reason.path)}`);
}
