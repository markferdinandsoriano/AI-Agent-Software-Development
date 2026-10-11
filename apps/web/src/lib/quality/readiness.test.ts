import { describe, expect, it } from 'vitest';
import { missingReviewers } from './readiness';

const agent = (role: string, overrides: Partial<{ enabled: boolean; archivedAt: string | null; suspendedAt: string | null }> = {}) => ({
  role,
  enabled: true,
  archivedAt: null,
  suspendedAt: null,
  ...overrides,
});
const on = { securityReview: true, qaReview: true };

describe('missingReviewers', () => {
  it('names the reviewers the policy needs that have no usable agent', () => {
    expect(missingReviewers(on, [])).toEqual(['SECURITY', 'QA']);
    expect(missingReviewers(on, [agent('SECURITY'), agent('QA', { enabled: false })])).toEqual(['QA']);
    expect(missingReviewers(on, [agent('SECURITY', { suspendedAt: '2026-10-10T00:00:00Z' }), agent('QA', { archivedAt: '2026-10-10T00:00:00Z' })])).toEqual([
      'SECURITY',
      'QA',
    ]);
    expect(missingReviewers({ securityReview: false, qaReview: true }, [agent('QA')])).toEqual([]);
  });
});
