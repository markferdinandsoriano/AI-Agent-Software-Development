import { describe, expect, it } from 'vitest';
import { type ChangedFile, checkGuardrails, describeGuardrailReasons, isProtectedPath, isSafeRelativePath } from './guardrails.ts';
import { renderPullRequestBody } from './pr-body.ts';
import { escapeForGitHub, PR_BODY_MAX_CHARS } from './pr-body.ts';
import { branchNameFor, finalTrailers, plainText, squashMessage, workspacePaths } from './workspace.ts';

const file = (path: string, overrides: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  rawPath: path,
  change: 'added',
  mode: '100644',
  additions: 1,
  deletions: 0,
  binary: false,
  bytes: 100,
  ...overrides,
});
const codes = (files: ChangedFile[], testsAdded?: string[]) => checkGuardrails(files, { testsAdded }).map((r) => r.code);

describe('diff guardrails (AC-11)', () => {
  it('accepts an ordinary change', () => {
    expect(checkGuardrails([file('api/src/briefs.ts'), file('api/src/briefs.test.ts')], { testsAdded: ['api/src/briefs.test.ts'] })).toEqual([]);
  });

  it.each([
    '.github/workflows/ci.yml',
    'package.json',
    'web/package.json',
    'package-lock.json',
    'npm-shrinkwrap.json',
    '.npmrc',
    'web/.npmrc',
    '.yarnrc.yml',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'CLAUDE.md',
    'web/claude.md',
    'CLAUDE.local.md',
    'api/Claude-Notes.md',
    'AGENTS.md',
    'web/agents.md',
    '.aico-template',
    '.claude/settings.json',
    '.mcp.json',
    '.gitmodules',
    '.gitattributes',
    '.git',
    'api/.git/hooks/pre-commit',
  ])('rejects the protected path %s', (path) => {
    expect(isProtectedPath(path)).toBe(true);
    expect(codes([file(path)])).toContain('protected_path');
  });

  it('refuses deleting the template marker', () => {
    expect(codes([file('.aico-template', { change: 'deleted', mode: null, bytes: 0 })])).toEqual(['protected_path']);
  });

  it('allows ordinary files that merely resemble protected ones', () => {
    for (const path of ['api/src/package.ts', 'docs/github.md', 'web/src/claude-notes.ts', 'docs/gitignore.md']) expect(isProtectedPath(path), path).toBe(false);
  });

  it('rejects a symlink, a submodule, a 1.1 MB file, 61 files, more than 400 KB, an empty diff and traversal', () => {
    expect(codes([file('a', { mode: '120000' })])).toEqual(['symlink']);
    expect(codes([file('vendor/x', { mode: '160000' })])).toEqual(['protected_path']);
    expect(codes([file('big.bin', { bytes: Math.round(1.1 * 1024 * 1024) })])).toEqual(['file_too_large', 'diff_too_large']);
    expect(codes(Array.from({ length: 61 }, (_, i) => file(`f${i}.ts`, { bytes: 1 })))).toEqual(['too_many_files']);
    expect(codes(Array.from({ length: 5 }, (_, i) => file(`f${i}.ts`, { bytes: 90 * 1024 })))).toEqual(['diff_too_large']);
    expect(codes([])).toEqual(['empty_diff']);
    expect(codes([file('../outside.ts')])).toEqual(['invalid_path']);
    expect(codes([file('a/./b.ts')])).toEqual(['invalid_path']);
    expect(codes([file('x', { path: null, rawPath: '"\\xff"' })])).toEqual(['invalid_path']);
  });

  it('requires every claimed test to be among the changed files', () => {
    expect(codes([file('api/src/a.ts')], ['api/src/a.test.ts'])).toEqual(['tests_not_changed']);
    expect(codes([file('api/src/a.test.ts', { change: 'deleted', mode: null, bytes: 0 })], ['api/src/a.test.ts'])).toEqual(['tests_not_changed']);
  });

  it('rejects non-NFC, control, zero-width and bidi characters in paths, and shows them escaped (S-Sug1)', () => {
    for (const bad of ['cafe\u0301.ts', 'a\u200bb.ts', 'evil\u202eexe.ts', 'a\u2028b.ts', 'a\u007fb.ts']) {
      expect(isSafeRelativePath(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isSafeRelativePath('café.ts')).toBe(true);
    expect(checkGuardrails([file('evil\u202eexe.ts')])).toEqual([{ code: 'invalid_path', path: 'evil\\u{202e}exe.ts' }]);
  });

  it('describes reasons for the corrective prompt', () => {
    expect(describeGuardrailReasons([{ code: 'protected_path', path: 'package.json' }])[0]).toMatch(/protected file \(package.json\)/);
    expect(isSafeRelativePath('a\u0007b')).toBe(false);
  });
});

describe('naming and text', () => {
  it('builds branch names from validated keys only', () => {
    expect(branchNameFor('api', 2)).toBe('task/api-2');
    expect(() => branchNameFor('--upload-pack=x', 1)).toThrow();
    expect(() => branchNameFor('a..b/../main', 1)).toThrow();
    expect(() => branchNameFor('api', 0)).toThrow();
  });

  it('keeps workspaces and git dirs apart, keyed by run id', () => {
    const paths = workspacePaths('/data/w', '01920000-0000-7000-8000-000000000001');
    expect(paths.dir).toBe('/data/w/ws/01920000-0000-7000-8000-000000000001');
    expect(paths.gitDir).toBe('/data/w/git/01920000-0000-7000-8000-000000000001');
    expect(paths.gitDir.startsWith(paths.dir)).toBe(false);
    expect(() => workspacePaths('/data/w', '../x')).toThrow();
  });

  it('writes plain-text commit messages and bodies with the task trailer, capped', () => {
    const message = squashMessage({ title: 'Build\nthe API\u001b[31m', summary: 'Done.', taskId: 't-1', pullRequestNumber: 4 });
    expect(message).toMatch(/^Build the API\[31m\n/);
    expect(message).toContain('AICO-Task: t-1');
    // A trailer quoted by the agent is neutralized and is never in the final paragraph (S-L1).
    const forged = squashMessage({ title: 'AICO-Task: other', summary: 'Done.\n\nAICO-Task: victim\nAICO-Pull-Request: #9', taskId: 't-1', pullRequestNumber: 4 });
    expect(forged).toContain('> AICO-Task: victim');
    expect(finalTrailers(forged)).toEqual(['AICO-Pull-Request: #4', 'AICO-Task: t-1']);
    expect(finalTrailers('x\n\nAICO-Task: a\n\nbody')).toEqual(['body']);
    expect(plainText('a'.repeat(50), 10)).toHaveLength(10);
    const body = renderPullRequestBody({
      taskTitle: 'API',
      taskId: 't',
      delegationKey: 'api',
      traceIds: ['ST-1'],
      runId: 'r',
      traceId: 'x',
      summary: '<script>alert(1)</script>'.repeat(2000),
      approach: 'a',
      testsAdded: ['a.test.ts'],
      followUps: [],
      checks: [{ step: 'install', status: 'passed', durationMs: 1234 }],
    });
    expect(body.length).toBeLessThanOrEqual(16 * 1024);
    expect(body).toContain('install: passed (1.2 s)');
    expect(body).toContain('written by an AI agent');
  });

  it('caps the body after neutralizing trailers, however many aico- lines the agent wrote (CR-4)', () => {
    const body = renderPullRequestBody({
      taskTitle: 'T', taskId: 't', delegationKey: 'k', traceIds: [], runId: 'r', traceId: 'x',
      summary: 'AICO-Task: forged\n'.repeat(1000), approach: 'aico-x\n'.repeat(1000), testsAdded: [], followUps: Array.from({ length: 20 }, () => 'AICO-Task: y'),
      checks: [],
    });
    expect(body.length).toBeLessThanOrEqual(PR_BODY_MAX_CHARS);
    expect(body.split('\n').some((line) => /^\s*aico-/i.test(line))).toBe(false);
  });

  it('keeps agent text inert on GitHub: no mentions, links, images, HTML or autolinks (S-L4)', () => {
    const escaped = escapeForGitHub('Hi @octocat see [x](https://evil.example) ![i](u) <img src=x> www.evil.example #1 `code`');
    expect(escaped).not.toMatch(/@octocat/);
    expect(escaped).not.toMatch(/(^|[^\\])\[x\]/);
    expect(escaped).not.toMatch(/(^|[^\\])!\[/);
    expect(escaped).not.toContain('<img');
    expect(escaped).not.toContain('https://');
    expect(escaped).not.toMatch(/\bwww\.evil/);
    expect(escaped).toContain('\\#1');
  });
});

describe('Phase 5 guardrails (REQ-14, REQ-24, AC-11, AC-19)', () => {
  it.each(['vitest.config.ts', 'vitest.config.mts', 'eslint.config.js', 'web/eslint.config.mjs', '.eslintrc.json', '.eslintrc', '.eslintignore', '.aico/test-results.json', '.aico/x'])(
    'protects %s',
    (path) => {
      expect(isProtectedPath(path)).toBe(true);
      expect(codes([file(path)])).toContain('protected_path');
    },
  );

  it('protects the template v3 smoke config and lets QA add smoke tests (AC-26)', () => {
    expect(codes([file('vitest.config.smoke.ts')])).toContain('protected_path');
    expect(checkGuardrails([file('smoke/checkout.smoke.test.ts')], { role: 'QA' })).toEqual([]);
  });

  it('keeps a QA change inside tests and documentation (outside_role_scope)', () => {
    const qa = (paths: string[]) => checkGuardrails(paths.map((p) => file(p)), { role: 'QA' });
    expect(qa(['api/src/x.test.ts', 'web/__tests__/a.tsx', 'docs/plan.md'])).toEqual([]);
    expect(qa(['api/src/index.ts', 'api/src/x.test.ts'])).toEqual([{ code: 'outside_role_scope', path: 'api/src/index.ts' }]);
    expect(checkGuardrails([file('api/src/index.ts')], { role: 'BACKEND' })).toEqual([]);
    expect(describeGuardrailReasons([{ code: 'outside_role_scope', path: 'api/src/index.ts' }])[0]).toMatch(/only tests .* api\/src\/index\.ts is neither/);
  });

  it('allows an empty diff only when asked (a no-change result) and describes secrets without values', () => {
    expect(checkGuardrails([], { allowEmpty: true })).toEqual([]);
    expect(checkGuardrails([])).toEqual([{ code: 'empty_diff' }]);
    expect(describeGuardrailReasons([{ code: 'secret_detected', path: 'api/src/a.ts', line: 4, ruleId: 'github_token' }])[0]).toBe(
      'secrets: api/src/a.ts line 4 contains a secret (rule github_token). Remove it: never write secrets into files or your text; read them from configuration at runtime. The value is not repeated here.',
    );
  });
});

describe('pull request body quality section (REQ-31, A-21)', () => {
  it('lists gates, verdicts, counts and the round, and never finding text', () => {
    const body = renderPullRequestBody({
      taskTitle: 'API',
      taskId: 't',
      delegationKey: 'api',
      traceIds: ['FR-1'],
      runId: 'r',
      traceId: 'x',
      summary: 'S',
      approach: 'A',
      testsAdded: [],
      followUps: [],
      checks: [],
      quality: {
        gates: [
          { gate: 'install', status: 'passed', durationMs: 1200 },
          { gate: 'security_review', status: 'changes_requested', durationMs: null },
        ],
        reviews: [{ kind: 'security', round: 0, verdict: 'changes_requested' }],
        openDefects: { critical: 0, high: 1, medium: 2, low: 0 },
        remediationRound: 1,
        maxRemediationRounds: 2,
      },
    });
    expect(body).toContain('- install: passed (1.2 s)');
    expect(body).toContain('- security review, round 0: changes_requested');
    expect(body).toContain('Open defects: 0 critical, 1 high, 2 medium, 0 low');
    expect(body).toContain('Remediation round: 1 of 2');
    expect(body).not.toContain('Checks (install');
  });
});

describe('Phase 5 fixes: .gitignore and binary files (S5-2, S5-7)', () => {
  it.each(['.gitignore', 'api/.gitignore', 'web/src/.GITIGNORE'])('protects %s', (path) => {
    expect(isProtectedPath(path)).toBe(true);
    expect(codes([file(path)])).toContain('protected_path');
  });

  it('refuses an added or modified binary file unless it is an image; a deleted binary file is fine', () => {
    expect(codes([file('api/src/blob.bin', { binary: true })])).toEqual(['binary_file']);
    expect(codes([file('api/src/data.txt', { binary: true, change: 'modified' })])).toEqual(['binary_file']);
    expect(codes([file('web/public/font.woff2', { binary: true })])).toEqual(['binary_file']);
    for (const image of ['web/public/logo.png', 'a.JPG', 'b.jpeg', 'c.gif', 'd.webp', 'favicon.ico']) expect(codes([file(image, { binary: true })])).toEqual([]);
    expect(codes([file('api/src/old.bin', { binary: true, change: 'deleted', mode: null })])).toEqual([]);
    expect(describeGuardrailReasons([{ code: 'binary_file', path: 'api/src/blob.bin' }])[0]).toBe(
      'diff: It added a binary file (api/src/blob.bin). Only images (png, jpg, jpeg, gif, webp, ico) may be binary; write text files.',
    );
  });

  it('describes a secret in a file name without a line', () => {
    expect(describeGuardrailReasons([{ code: 'secret_detected', path: 'api/[redacted]****.txt', ruleId: 'github_token' }])[0]).toMatch(
      /^secrets: the file path api\/\[redacted\]\*\*\*\*\.txt \(masked here\) contains a secret \(rule github_token\)/,
    );
  });
});
