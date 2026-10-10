import { describe, expect, it } from 'vitest';
import { HeartbeatPolicy } from './heartbeat.ts';

describe('HeartbeatPolicy', () => {
  it('aborts at once when the lease is actually lost', () => {
    expect(new HeartbeatPolicy().record('lost')).toBe('lease_lost');
  });

  it('tolerates one failed heartbeat but aborts on two in a row', () => {
    const policy = new HeartbeatPolicy();
    expect(policy.record('error')).toBeNull();
    expect(policy.record('error')).toBe('lease_lost');
  });

  it('resets the failure count after a successful renewal', () => {
    const policy = new HeartbeatPolicy();
    expect(policy.record('error')).toBeNull();
    expect(policy.record('held')).toBeNull();
    expect(policy.record('error')).toBeNull();
  });

  it('stops the run for the owner when the project is being cancelled', () => {
    expect(new HeartbeatPolicy().record('cancelling')).toBe('owner_cancel');
  });
});
