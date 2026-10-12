import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcDir = path.dirname(fileURLToPath(import.meta.url));

/** Runtime (non-type-only) module specifiers imported by a file, following relative imports transitively. */
function runtimeImports(entry: string, seen = new Set<string>()): Set<string> {
  const specifiers = new Set<string>();
  if (seen.has(entry)) return specifiers;
  seen.add(entry);
  const source = readFileSync(entry, 'utf8');
  for (const match of source.matchAll(/^(import|export)\s+(type\s+)?[^;]*?from\s+'([^']+)'/gms)) {
    if (match[2]) continue;
    const specifier = match[3]!;
    if (specifier.startsWith('.')) {
      for (const nested of runtimeImports(path.resolve(path.dirname(entry), specifier), seen)) specifiers.add(nested);
    } else {
      specifiers.add(specifier);
    }
  }
  return specifiers;
}

describe('@aico/orchestration/control', () => {
  it('pulls in no agent-runtime (model transport) code, so the API bundle never contains it (A-1)', () => {
    const imports = runtimeImports(path.join(srcDir, 'control.ts'));
    expect([...imports].sort()).toEqual(['@aico/database', '@aico/observability', '@aico/shared', 'zod']);
  });
});
