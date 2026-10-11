import { describe, expect, it } from 'vitest';
import { releaseSummary } from '../../../test/release-fixtures';
import { deployOptions } from './deploy-options';

describe('deployOptions (Phase 6 ux §9.5.1)', () => {
  it('offers releases with an image, verified or released ones for production, newest first', () => {
    const old = releaseSummary({ id: 'a', status: 'released', finalTag: 'v0.1.0', createdAt: '2026-10-09T00:00:00.000Z', verdict: 'passed' });
    const verifying = releaseSummary({ id: 'b', status: 'verifying', createdAt: '2026-10-10T00:00:00.000Z' });
    const pruned = releaseSummary({ id: 'c', status: 'verified', imageAvailable: false, createdAt: '2026-10-11T00:00:00.000Z' });
    expect(deployOptions([old, verifying, pruned], 'staging', null).map((o) => o.id)).toEqual(['b', 'a']);
    const production = deployOptions([old, verifying, pruned], 'production', 'a');
    expect(production).toEqual([
      { id: 'a', tag: 'v0.1.0', statusWord: 'released', date: 'Oct 9, 2026, 12:00 AM UTC', commitShort: 'ccccccc', verdictWord: 'passed', current: true },
    ]);
  });
});
