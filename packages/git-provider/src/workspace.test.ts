import { describe, expect, it } from 'vitest';
import { scanSecrets } from './secrets.ts';
import { parseAddedLines, unquoteGitPath } from './workspace.ts';

/** Assembled at runtime so no literal key sits in the repository. */
const KEY = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');

const diff = (...lines: string[]) => `${lines.join('\n')}\n`;

describe('parseAddedLines by position (S5-1)', () => {
  it('keeps scanning after an added line that reads "++ hi" (+++ hi in the diff) and finds the key', () => {
    const out = parseAddedLines(
      diff('diff --git a/api/src/a.ts b/api/src/a.ts', 'new file mode 100644', 'index 0000000..1111111', '--- /dev/null', '+++ b/api/src/a.ts', '@@ -0,0 +1,3 @@', '+x', '+++ hi', `+${KEY}`),
    );
    expect(out).toEqual([
      { path: 'api/src/a.ts', line: 1, text: 'x' },
      { path: 'api/src/a.ts', line: 2, text: '++ hi' },
      { path: 'api/src/a.ts', line: 3, text: KEY },
    ]);
    expect(scanSecrets(out).map((f) => [f.ruleId, f.path, f.line])).toEqual([['aws_access_key_id', 'api/src/a.ts', 3]]);
  });

  it('treats a "--- " line inside a hunk as content and reads later hunks and files with their own counts', () => {
    const out = parseAddedLines(
      diff(
        'diff --git a/a.md b/a.md',
        'index 1..2 100644',
        '--- a/a.md',
        '+++ b/a.md',
        '@@ -3,2 +3,3 @@',
        '--- removed rule',
        '-old',
        '+--- new rule',
        '++++ b/evil.ts',
        `+${KEY}`,
        '@@ -10 +11 @@ section',
        '-x',
        '+y',
        'diff --git a/b.ts b/b.ts',
        'index 3..4 100644',
        '--- a/b.ts',
        '+++ b/b.ts',
        '@@ -1,0 +2,1 @@',
        '+z',
      ),
    );
    expect(out).toEqual([
      { path: 'a.md', line: 3, text: '--- new rule' },
      { path: 'a.md', line: 4, text: '+++ b/evil.ts' },
      { path: 'a.md', line: 5, text: KEY },
      { path: 'a.md', line: 11, text: 'y' },
      { path: 'b.ts', line: 2, text: 'z' },
    ]);
  });

  it('skips "\\ No newline at end of file", deletions and binary files; reads quoted paths', () => {
    const out = parseAddedLines(
      diff(
        'diff --git a/x.ts b/x.ts',
        '--- a/x.ts',
        '+++ b/x.ts',
        '@@ -1 +1 @@',
        '-a',
        '\\ No newline at end of file',
        '+b',
        '\\ No newline at end of file',
        'diff --git a/gone.ts b/gone.ts',
        'deleted file mode 100644',
        '--- a/gone.ts',
        '+++ /dev/null',
        '@@ -1,2 +0,0 @@',
        '-p',
        '-q',
        'diff --git a/img.png b/img.png',
        'Binary files a/img.png and b/img.png differ',
        'diff --git "a/\\303\\244 b.ts" "b/\\303\\244 b.ts"',
        '--- "a/\\303\\244 b.ts"',
        '+++ "b/\\303\\244 b.ts"',
        '@@ -0,0 +1 @@',
        '+ü',
      ),
    );
    expect(out).toEqual([
      { path: 'x.ts', line: 1, text: 'b' },
      { path: 'ä b.ts', line: 1, text: 'ü' },
    ]);
  });

  it('a "+++ " line is a header only right after "--- " and before the first hunk', () => {
    const out = parseAddedLines(diff('diff --git a/a b/a', '+++ b/forged', '--- a/a', '+++ b/a', '@@ -0,0 +1 @@', '+v'));
    expect(out).toEqual([{ path: 'a', line: 1, text: 'v' }]);
  });

  it('fuzz: any added text, whatever it starts with, is reported once at its line', () => {
    const tricky = ['', '+', '++', '+++ ', '+++ b/x', '--- a/x', '-', '@@ -1 +1 @@', 'diff --git a/q b/q', '\\ No newline at end of file', ' ', KEY];
    for (let n = 0; n < 200; n++) {
      const body = Array.from({ length: 1 + (n % 7) }, (_, i) => tricky[(n * 7 + i * 3) % tricky.length]!);
      const out = parseAddedLines(diff('diff --git a/f b/f', '--- a/f', '+++ b/f', `@@ -0,0 +1,${body.length} @@`, ...body.map((t) => `+${t}`)));
      expect(out.map((l) => l.text), JSON.stringify(body)).toEqual(body);
      expect(out.map((l) => l.line)).toEqual(body.map((_, i) => i + 1));
    }
  });

  it('unquotes git paths', () => {
    expect(unquoteGitPath('b/plain.ts')).toBe('b/plain.ts');
    expect(unquoteGitPath('"b/tab\\there"')).toBe('b/tab\there');
    expect(unquoteGitPath('"b/\\303\\244"')).toBe('b/ä');
    expect(unquoteGitPath('"b/\\377"')).toBeNull();
    expect(unquoteGitPath('"unterminated')).toBeNull();
  });
});
