import { describe, expect, it } from 'vitest';
import { resolveClientIp } from './client-ip';

describe('resolveClientIp', () => {
  it('forwards nothing unless a trusted proxy is configured', () => {
    expect(resolveClientIp('203.0.113.9', false)).toBeUndefined();
    expect(resolveClientIp('6.6.6.6, 203.0.113.9', false)).toBeUndefined();
  });

  it('uses the rightmost hop, never the spoofable leftmost one', () => {
    expect(resolveClientIp('6.6.6.6, 203.0.113.9', true)).toBe('203.0.113.9');
    expect(resolveClientIp('203.0.113.9', true)).toBe('203.0.113.9');
    expect(resolveClientIp('2001:db8::1', true)).toBe('2001:db8::1');
  });

  it('drops missing or malformed values', () => {
    expect(resolveClientIp(null, true)).toBeUndefined();
    expect(resolveClientIp('', true)).toBeUndefined();
    expect(resolveClientIp('1.1.1.1, not-an-ip', true)).toBeUndefined();
  });
});
