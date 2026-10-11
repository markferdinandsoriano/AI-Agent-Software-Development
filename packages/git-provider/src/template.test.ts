import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isProtectedPath, PROTECTED_PATH_PATTERNS } from './guardrails.ts';
import { describeTemplate, templateFiles } from './template.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('describeTemplate (agent input: what the template provides and protects)', () => {
  it('describes the shipped template from its files and package.json manifests', () => {
    const summary = describeTemplate();
    expect(summary.files).toEqual(templateFiles());
    expect(summary.files).toEqual(expect.arrayContaining(['api/src/app.ts', 'api/tsconfig.json', 'web/src/App.tsx', 'tsconfig.base.json', 'vitest.config.ts']));
    expect(summary.workspaces).toEqual(['api', 'web']);
    expect(summary.scripts['.']).toMatchObject({ build: expect.any(String), test: 'vitest run' });
    expect(summary.dependencies['.']).toEqual(expect.arrayContaining([expect.stringMatching(/^vitest@/), expect.stringMatching(/^typescript@/)]));
    expect(summary.dependencies.api).toEqual([expect.stringMatching(/^fastify@/)]);
    expect(summary.protectedFiles).toEqual([
      '.aico-template',
      '.github/workflows/ci.yml',
      '.gitignore',
      'api/package.json',
      'eslint.config.js',
      'package-lock.json',
      'package.json',
      'vitest.config.smoke.ts',
      'vitest.config.ts',
      'web/package.json',
    ]);
    expect(summary.files).toEqual(expect.arrayContaining(['smoke/health.smoke.test.ts', 'vitest.config.smoke.ts']));
    expect(summary.scripts['.']).toMatchObject({ smoke: 'vitest run --config vitest.config.smoke.ts --configLoader runner' });
    expect(summary.scripts['.']).toMatchObject({ lint: 'eslint . --no-inline-config' });
    expect(summary.dependencies['.']).toEqual(expect.arrayContaining([expect.stringMatching(/^eslint-plugin-security@/), expect.stringMatching(/^typescript-eslint@/)]));
    expect(summary.protectedPathPatterns).toEqual([...PROTECTED_PATH_PATTERNS]);
  });

  it('is derived, not hand-copied: a file added to the template appears, protected or not', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aico-template-describe-'));
    dirs.push(dir);
    mkdirSync(path.join(dir, 'svc', 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ workspaces: ['svc'], scripts: { test: 'vitest run' } }));
    writeFileSync(path.join(dir, 'svc', 'package.json'), JSON.stringify({ dependencies: { zod: '4.0.0' } }));
    writeFileSync(path.join(dir, 'svc', 'src', 'index.ts'), 'export {};\n');
    expect(describeTemplate(dir)).toMatchObject({
      files: ['package.json', 'svc/package.json', 'svc/src/index.ts'],
      workspaces: ['svc'],
      scripts: { '.': { test: 'vitest run' } },
      dependencies: { svc: ['zod@4.0.0'] },
      protectedFiles: ['package.json', 'svc/package.json'],
    });
  });

  it('lists protected patterns that the guardrail itself enforces', () => {
    // Each pattern, instantiated, is a path isProtectedPath refuses.
    for (const pattern of PROTECTED_PATH_PATTERNS) {
      const example = pattern.replace(/^\*\*\//, 'a/').replace(/\/\*\*$/, '/f.txt').replace(/\*/g, 'x');
      expect(isProtectedPath(example), `${pattern} → ${example}`).toBe(true);
    }
  });
});
