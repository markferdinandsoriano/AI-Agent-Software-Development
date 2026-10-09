import { describe, expect, it } from 'vitest';
import { homeGate } from './home-gate';

const fail = (code: 'UNAUTHENTICATED' | 'API_UNREACHABLE' | 'INTERNAL') =>
  ({ ok: false, error: { status: 0, code, message: 'm' } }) as const;

describe('homeGate', () => {
  it('signs in only on UNAUTHENTICATED', () => {
    expect(homeGate({ ok: true, data: {}, sessionToken: null })).toBe('ok');
    expect(homeGate(fail('UNAUTHENTICATED'))).toBe('sign-in');
    expect(homeGate(fail('API_UNREACHABLE'))).toBe('unavailable');
    expect(homeGate(fail('INTERNAL'))).toBe('unavailable');
  });
});
