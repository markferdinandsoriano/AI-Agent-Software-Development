import { describe, expect, it } from 'vitest';
import { ARTIFACT_INPUT_MAX_BYTES, ARTIFACT_INPUTS_TOTAL_MAX_BYTES } from '@aico/shared';
import { buildArtifactInputs, truncateUtf8 } from './artifact-inputs.ts';

const base = { artifactId: 'a1', kind: 'requirements' as const, version: 1, title: 'Req', sha256: 'f'.repeat(64), ids: ['US-1', 'FR-1'] };

describe('artifact inputs (REQ-9, AC-6)', () => {
  it('passes small artifacts whole with their id index', () => {
    const [input] = buildArtifactInputs([{ ...base, content: '{"summary":"x"}' }]);
    expect(input).toEqual({ ...base, truncated: false, content: '{"summary":"x"}' });
  });

  it('cuts an artifact over 48 KB with a marker naming the sizes and sha256, keeping the full id index', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `FR-${i + 1}`);
    const content = JSON.stringify({ text: 'é'.repeat(40_000) });
    const [input] = buildArtifactInputs([{ ...base, ids, content }]);
    const total = Buffer.byteLength(content);
    expect(input!.truncated).toBe(true);
    expect(input!.ids).toEqual(ids);
    expect(input!.content).toMatch(new RegExp(`…\\[truncated: \\d+ of ${total} bytes, sha256 ${'f'.repeat(64)}\\]$`));
    const shown = Number(/truncated: (\d+) of/.exec(input!.content)![1]);
    expect(shown).toBeLessThanOrEqual(ARTIFACT_INPUT_MAX_BYTES);
    // Never splits a multi-byte character.
    expect(input!.content).not.toContain('�');
  });

  it('caps the total at 128 KB in the given (precedence) order', () => {
    const big = 'x'.repeat(100_000);
    const inputs = buildArtifactInputs([
      { ...base, artifactId: 'a', content: big },
      { ...base, artifactId: 'b', content: big },
      { ...base, artifactId: 'c', content: big },
      { ...base, artifactId: 'd', content: big },
    ]);
    const shown = inputs.map((i) => Number(/truncated: (\d+) of/.exec(i.content)?.[1] ?? Buffer.byteLength(i.content)));
    expect(shown.slice(0, 2)).toEqual([ARTIFACT_INPUT_MAX_BYTES, ARTIFACT_INPUT_MAX_BYTES]);
    expect(shown.reduce((a, b) => a + b, 0)).toBe(ARTIFACT_INPUTS_TOTAL_MAX_BYTES);
    expect(shown[3]).toBe(0);
    expect(inputs.every((i) => i.truncated)).toBe(true);
  });

  it('truncates on a UTF-8 boundary', () => {
    expect(truncateUtf8('aé', 2)).toBe('a');
    expect(truncateUtf8('aé', 3)).toBe('aé');
    expect(truncateUtf8('€€', 4)).toBe('€');
  });
});
