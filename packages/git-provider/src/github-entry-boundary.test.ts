import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = path.dirname(fileURLToPath(import.meta.url));

/** Runtime (non-type-only) module specifiers and relative files reached from an entry, transitively. */
function graph(entry: string, seen = new Set<string>(), external = new Set<string>()): { files: Set<string>; external: Set<string> } {
  if (seen.has(entry)) return { files: seen, external };
  seen.add(entry);
  const source = readFileSync(entry, 'utf8');
  for (const match of source.matchAll(/^(import|export)\s+(type\s+)?[^;]*?from\s+'([^']+)'/gms)) {
    if (match[2]) continue;
    const specifier = match[3]!;
    if (specifier.startsWith('.')) graph(path.resolve(path.dirname(entry), specifier), seen, external);
    else external.add(specifier);
  }
  return { files: seen, external };
}

describe('@aico/git-provider/github (C-1, AC-14)', () => {
  it('reaches no git, workspace or template code and no child_process, so the API never runs git', () => {
    const { files, external } = graph(path.join(srcDir, 'github-entry.ts'));
    const names = [...files].map((file) => path.basename(file)).sort();
    expect(names).toEqual(['compatibility.ts', 'credentials.ts', 'github-client.ts', 'github-entry.ts']);
    expect([...external].sort()).toEqual(['node:crypto']);
  });

  it('is the package subpath export', () => {
    const manifest = JSON.parse(readFileSync(path.join(srcDir, '..', 'package.json'), 'utf8')) as { exports: Record<string, string> };
    expect(manifest.exports['./github']).toBe('./src/github-entry.ts');
  });
});
