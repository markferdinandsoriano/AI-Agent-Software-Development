import { describe, expect, it } from 'vitest';
import { relativeAgo } from './relative';

describe('relativeAgo', () => {
  it('words elapsed time without a ticker', () => {
    const now = Date.parse('2026-10-11T12:00:00.000Z');
    expect(relativeAgo('2026-10-11T11:59:50.000Z', now)).toBe('just now');
    expect(relativeAgo('2026-10-11T11:58:00.000Z', now)).toBe('2 min ago');
    expect(relativeAgo('2026-10-11T09:00:00.000Z', now)).toBe('3 h ago');
    expect(relativeAgo('2026-10-08T12:00:00.000Z', now)).toBe('3 days ago');
  });
});
