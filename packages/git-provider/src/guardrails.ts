import { type AgentRole, GUARDRAIL_LIMITS, isDocumentationPath, isTestPath } from '@aico/shared';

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
  | 'tests_not_changed'
  | 'secret_detected'
  | 'outside_role_scope'
  | 'binary_file';

export interface GuardrailReason {
  code: GuardrailCode;
  path?: string;
  /** `secret_detected`: the 1-based line (never the value). */
  line?: number;
  /** `secret_detected`: the scanner rule. */
  ruleId?: string;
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
  // S5-7: an agent must not un-ignore build output or hide files from the lint and the review export.
  '.gitignore',
  '.mcp.json',
  'agents.md',
  // The adoption marker (S-L5): an agent change must not remove it.
  '.aico-template',
]);
// `.aico` (Phase 5, A-29): the orchestrator's own files in the workspace (test results); never agent-written.
const PROTECTED_DIRECTORIES = new Set(['.git', '.github', '.claude', '.aico']);
// Lint and test configuration (Phase 5, ADR 0012): `eslint.config.*`, `.eslintrc*`, `.eslintignore`, `vitest.config.*`.
const PROTECTED_BASENAME_PREFIXES = ['.yarnrc', 'pnpm-', 'eslint.config.', '.eslintrc', '.eslintignore', 'vitest.config.'];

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
 * Paths agents may not change (REQ-19): CI (`.github/**`), git metadata (`.git`, `.gitmodules`, `.gitattributes`,
 * `.gitignore` at any depth), every
 * dependency manifest and lockfile (`**\/package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `.npmrc`, `.yarnrc*`,
 * `pnpm-*`), agent configuration (`claude*.md` such as `CLAUDE.md` and `CLAUDE.local.md`, `AGENTS.md`, `.claude/**`,
 * `.mcp.json`), and from Phase 5 the lint and test configuration (`eslint.config.*`, `.eslintrc*`, `.eslintignore`,
 * `vitest.config.*`) and `.aico/**`. Compared case-insensitively: a case-insensitive file system would treat them alike.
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
export function checkGuardrails(
  files: readonly ChangedFile[],
  input: { testsAdded?: readonly string[]; role?: AgentRole; allowEmpty?: boolean } = {},
): GuardrailReason[] {
  const reasons: GuardrailReason[] = [];
  if (files.length === 0) return input.allowEmpty ? [] : [{ code: 'empty_diff' }];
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
    // S5-2: the secret scanner reads text only; a binary file (git: NUL bytes) other than an image is refused.
    if (file.binary && file.change !== 'deleted' && !isImagePath(file.path)) reasons.push({ code: 'binary_file', path: file.path });
    // QA changes only tests and documentation (REQ-14, ADR 0014).
    if (input.role === 'QA' && !isQaScopePath(file.path)) reasons.push({ code: 'outside_role_scope', path: file.path });
    total += file.bytes;
  }
  if (total > GUARDRAIL_LIMITS.maxTotalBytes) reasons.push({ code: 'diff_too_large' });
  const present = new Set(files.filter((f) => f.change !== 'deleted' && f.path !== null).map((f) => f.path));
  for (const test of input.testsAdded ?? []) {
    if (!present.has(test)) reasons.push({ code: 'tests_not_changed', path: test.slice(0, 200) });
  }
  return reasons.slice(0, 50);
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico']);

/** The binary files an agent may add (S5-2): raster images by extension, case-insensitive. */
export function isImagePath(path: string): boolean {
  const base = (path.split('/').at(-1) ?? '').toLowerCase();
  const dot = base.lastIndexOf('.');
  return dot > 0 && IMAGE_EXTENSIONS.has(base.slice(dot + 1));
}

/** What a QA change may touch (REQ-14): test files, test directories and documentation. */
export function isQaScopePath(path: string): boolean {
  return isTestPath(path) || isDocumentationPath(path);
}

const PHRASES: Record<GuardrailCode, (path?: string) => string> = {
  protected_path: (p) =>
    `It changed a protected file (${p}). Agents may not change CI, git (including .gitignore), dependency, lockfile, lint or test configuration, .aico or agent-configuration files; leave them as they are.`,
  symlink: (p) => `It added a symbolic link (${p}). Write regular files only.`,
  file_too_large: (p) => `A file is over 1 MB (${p}).`,
  too_many_files: () => `It changed more than ${GUARDRAIL_LIMITS.maxFiles} files.`,
  diff_too_large: () => 'It changed more than 400 KB in total.',
  empty_diff: () => 'It did not change any file. Make the change in the repository files with your file tools.',
  invalid_path: (p) => `A file path is not a valid repository path (${p}).`,
  tests_not_changed: (p) => `testsAdded names ${p}, which is not among the files you added or changed.`,
  secret_detected: (p) => `A secret was found in ${p}. Remove it; the value is not repeated here.`,
  binary_file: (p) => `It added a binary file (${p}). Only images (png, jpg, jpeg, gif, webp, ico) may be binary; write text files.`,
  outside_role_scope: (p) =>
    `As QA you may change only tests (*.test.*, *.spec.*, __tests__/, __fixtures__/, __mocks__/, test-utils/) and documentation; ${p} is neither. Revert it.`,
};

/** One line per reason, for the corrective prompt (paths are agent-chosen: the prompt carries them as inert JSON). */
export function describeGuardrailReasons(reasons: readonly GuardrailReason[]): string[] {
  return reasons.map((reason) =>
    reason.code === 'secret_detected'
      ? `secrets: ${reason.line === undefined ? `the file path ${reason.path} (masked here)` : `${reason.path} line ${reason.line}`} contains a secret (rule ${reason.ruleId ?? 'unknown'}). Remove it: never write secrets into files or your text; read them from configuration at runtime. The value is not repeated here.`
      : `diff: ${PHRASES[reason.code](reason.path)}`,
  );
}
