import { describe, expect, it } from 'vitest';
import { type ChangedFile, checkGuardrails, describeGuardrailReasons, isProtectedPath, isSafeRelativePath } from './guardrails.ts';
import { renderPullRequestBody } from './pr-body.ts';
import { branchNameFor, plainText, squashMessage, workspacePaths } from './workspace.ts';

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

  it('allows ordinary files that merely resemble protected ones', () => {
    for (const path of ['api/src/package.ts', 'docs/github.md', 'web/src/claude-notes.ts', '.gitignore']) expect(isProtectedPath(path), path).toBe(false);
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
});
