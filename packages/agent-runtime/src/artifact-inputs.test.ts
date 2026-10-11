import { describe, expect, it } from 'vitest';
import { ARTIFACT_INPUT_MAX_BYTES, ARTIFACT_INPUTS_TOTAL_MAX_BYTES } from '@aico/shared';
import { buildArtifactInputs, emittedBytes, truncateUtf8 } from './artifact-inputs.ts';
import { inertJson } from './prompt.ts';

const base = { artifactId: 'a1', kind: 'requirements' as const, version: 1, title: 'Req', sha256: 'f'.repeat(64), ids: ['US-1', 'FR-1'] };
const shownOf = (content: unknown) => Number(/truncated: (\d+) of/.exec(String(content))?.[1]);

describe('artifact inputs (REQ-9, AC-6, P1)', () => {
  it('passes a small artifact whole as parsed JSON, so the prompt serializes it once', () => {
    const [input] = buildArtifactInputs([{ ...base, text: '{"summary":"say \\"hi\\" <b>"}' }]);
    expect(input).toEqual({ ...base, truncated: false, content: { summary: 'say "hi" <b>' } });
    // One level of escaping only: the quotes appear as \" once, and < stays inert.
    expect(inertJson(input)).toContain('"summary":"say \\"hi\\" \\u003cb>"');
    expect(inertJson(input)).not.toContain('\\\\"');
  });

  it('cuts an artifact whose emitted JSON exceeds 48 KB, with a marker and the full id index', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `FR-${i + 1}`);
    const text = JSON.stringify({ text: 'é"'.repeat(30_000) });
    const [input] = buildArtifactInputs([{ ...base, ids, text }]);
    expect(input!.truncated).toBe(true);
    expect(input!.ids).toEqual(ids);
    expect(typeof input!.content).toBe('string');
    expect(String(input!.content)).toMatch(new RegExp(`…\\[truncated: \\d+ of ${Buffer.byteLength(text)} bytes, sha256 ${'f'.repeat(64)}\\]$`));
    const cut = String(input!.content).replace(/…\[truncated:.*$/, '');
    expect(emittedBytes(cut)).toBeLessThanOrEqual(ARTIFACT_INPUT_MAX_BYTES);
    expect(emittedBytes(cut)).toBeGreaterThan(ARTIFACT_INPUT_MAX_BYTES - 16);
    expect(cut).not.toContain('�');
  });

  it('caps the emitted total at 128 KB in the given (precedence) order', () => {
    const big = JSON.stringify({ x: 'x'.repeat(100_000) });
    const inputs = buildArtifactInputs(['a', 'b', 'c', 'd'].map((artifactId) => ({ ...base, artifactId, text: big })));
    const emitted = inputs.filter((i) => shownOf(i.content) > 0).map((i) => emittedBytes(String(i.content).replace(/…\[truncated:.*$/, '')));
    expect(emitted[0]).toBeLessThanOrEqual(ARTIFACT_INPUT_MAX_BYTES);
    expect(emitted.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(ARTIFACT_INPUTS_TOTAL_MAX_BYTES);
    expect(shownOf(inputs[3]!.content)).toBe(0);
    expect(inputs.every((i) => i.truncated)).toBe(true);
  });

  it('truncates on a UTF-8 boundary', () => {
    expect(truncateUtf8('aé', 2)).toBe('a');
    expect(truncateUtf8('aé', 3)).toBe('aé');
    expect(truncateUtf8('€€', 4)).toBe('€');
  });
});
