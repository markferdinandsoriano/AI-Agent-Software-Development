import { describe, expect, it } from 'vitest';
import { environmentSummary, releaseRef } from '../../../test/release-fixtures';
import { environmentActions } from './actions';

const prod = (overrides: Parameters<typeof environmentSummary>[0] = {}) => environmentSummary({ name: 'production', ...overrides });
const ctx = { role: 'ADMIN' as const, approverRole: 'ADMIN' as const, slotFree: true };

describe('environmentActions (Phase 6 ux §9.4, V-1, V-13)', () => {
  it('gives a viewer nothing', () => {
    const result = environmentActions(prod(), { ...ctx, role: 'VIEWER' });
    expect(result.deploy).toEqual({ kind: 'hidden' });
    expect(result.rollback).toEqual({ kind: 'hidden' });
    expect(result.roleNote).toBe('Owners and admins can deploy, roll back, stop and start environments.');
  });

  it('hides production deploy from an admin when only owners decide, with the sentence', () => {
    const result = environmentActions(prod(), { ...ctx, approverRole: 'OWNER' });
    expect(result.deploy).toEqual({ kind: 'hidden' });
    expect(result.roleNote).toBe('Only owners deploy to production in this organization. You can still roll back, stop and start it.');
    expect(environmentActions(environmentSummary(), { ...ctx, approverRole: 'OWNER' }).deploy).toEqual({ kind: 'shown' });
  });

  it('replaces roll back with text when there is no previous release or its image was removed', () => {
    expect(environmentActions(prod(), ctx).rollback).toEqual({ kind: 'text', text: 'Roll back: not available. This environment has no previous release yet.' });
    expect(environmentActions(prod({ previousRelease: releaseRef({ tag: 'v0.0.9', imageRemoved: true }) }), ctx).rollback).toEqual({
      kind: 'text',
      text: 'Roll back: not available. The previous release’s image (v0.0.9) was removed from this computer.',
    });
    expect(environmentActions(prod({ previousRelease: releaseRef({ tag: 'v0.0.9' }) }), ctx).rollback).toEqual({ kind: 'shown', tag: 'v0.0.9' });
  });

  it('offers stop while running and start while stopped, with the slot and image rules', () => {
    expect(environmentActions(prod(), ctx).stop).toEqual({ kind: 'shown' });
    expect(environmentActions(prod(), ctx).start).toEqual({ kind: 'hidden' });
    const stopped = prod({ status: 'stopped', desiredState: 'stopped' });
    expect(environmentActions(stopped, ctx).stop).toEqual({ kind: 'hidden' });
    expect(environmentActions(stopped, ctx).start).toEqual({ kind: 'shown' });
    expect(environmentActions(stopped, { ...ctx, slotFree: false }).start).toEqual({ kind: 'text', text: 'Start: not available. No free environment slot.' });
    expect(environmentActions(prod({ status: 'stopped', currentRelease: releaseRef({ imageRemoved: true }) }), ctx).start).toEqual({
      kind: 'text',
      text: 'Start: not available. Its release’s image was removed; deploy a release instead.',
    });
  });

  it('replaces every action while an operation is queued or running, but a pending request blocks only deploy', () => {
    const busy = environmentActions(prod({ previousRelease: releaseRef(), activeDeployment: { id: 'd', action: 'deploy', status: 'queued', notBefore: null, approvalId: null } }), ctx);
    expect(busy.inProgress).toBe(true);
    expect(busy.deploy).toEqual({ kind: 'text', text: 'Deploy: not available. An operation is in progress.' });
    expect(busy.rollback).toEqual({ kind: 'text', text: 'Roll back: not available. An operation is in progress.' });
    expect(busy.stop).toEqual({ kind: 'text', text: 'Stop: not available. An operation is in progress.' });
    const pending = environmentActions(prod({ previousRelease: releaseRef({ tag: 'v0.0.9' }), activeDeployment: { id: 'd', action: 'deploy', status: 'awaiting_approval', notBefore: null, approvalId: 'a' } }), ctx);
    expect(pending.deploy).toEqual({ kind: 'text', text: 'Deploy: not available. A deploy request is already waiting.' });
    expect(pending.rollback).toEqual({ kind: 'shown', tag: 'v0.0.9' });
    expect(pending.stop).toEqual({ kind: 'shown' });
  });

  it('says deploy is blocked by capacity only when the environment is not already running', () => {
    expect(environmentActions(prod({ status: 'stopped', desiredState: 'stopped' }), { ...ctx, slotFree: false }).deploy).toEqual({
      kind: 'text',
      text: 'Deploy: not available. No free environment slot.',
    });
    expect(environmentActions(prod(), { ...ctx, slotFree: false }).deploy).toEqual({ kind: 'shown' });
  });
});
