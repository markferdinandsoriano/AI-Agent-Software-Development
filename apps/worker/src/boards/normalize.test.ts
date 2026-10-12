import { describe, expect, it } from 'vitest';
import { clip, httpsUrlOrNull, lineOrNull, mapLimit, parseDate } from './normalize.ts';

describe('normalize', () => {
  it('keeps https URLs only', () => {
    expect(httpsUrlOrNull('https://app.clickup.com/t/1')).toBe('https://app.clickup.com/t/1');
    for (const bad of ['http://x.example', 'javascript:alert(1)', 'https://u:p@x.example/', 'data:text/html,hi', 42, null, `https://x.example/${'a'.repeat(2_100)}`]) {
      expect(httpsUrlOrNull(bad)).toBeNull();
    }
  });

  it('clips without splitting a surrogate pair and strips NUL characters', () => {
    expect(clip('a\u0000b', 10)).toEqual({ text: 'ab', truncated: false });
    expect(clip('abcdef', 3)).toEqual({ text: 'abc', truncated: true });
    expect(clip('ab😀', 3)).toEqual({ text: 'ab', truncated: true });
  });

  it('flattens single-line fields', () => {
    expect(lineOrNull(' a\nb\t c\u0000 ', 100)).toBe('a b c');
    expect(lineOrNull('   ', 100)).toBeNull();
    expect(lineOrNull({}, 100)).toBeNull();
  });

  it('parses epoch milliseconds, seconds and ISO dates; refuses nonsense', () => {
    expect(parseDate('1790170862848')).toEqual(new Date(1790170862848));
    expect(parseDate(1790170862)).toEqual(new Date(1790170862000));
    expect(parseDate('2026-10-11T10:00:00Z')).toEqual(new Date('2026-10-11T10:00:00Z'));
    for (const bad of ['soon', '', null, '99999999999999999', {}]) expect(parseDate(bad)).toBeNull();
  });

  it('mapLimit keeps order and bounds concurrency', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return n * 2;
    });
    expect(result).toEqual([2, 4, 6, 8, 10, 12]);
    expect(peak).toBe(2);
  });
});
