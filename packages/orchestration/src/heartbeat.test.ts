import { describe, expect, it } from 'vitest';
import { HeartbeatPolicy } from './heartbeat.ts';

describe('HeartbeatPolicy', () => {
  it('aborts at once when the lease is actually lost', () => {
    expect(new HeartbeatPolicy().record('lost')).toBe(true);
  });

  it('tolerates one failed heartbeat but aborts on two in a row', () => {
    const policy = new HeartbeatPolicy();
    expect(policy.record('error')).toBe(false);
    expect(policy.record('error')).toBe(true);
  });

  it('resets the failure count after a successful renewal', () => {
    const policy = new HeartbeatPolicy();
    expect(policy.record('error')).toBe(false);
    expect(policy.record('held')).toBe(false);
    expect(policy.record('error')).toBe(false);
  });
});
