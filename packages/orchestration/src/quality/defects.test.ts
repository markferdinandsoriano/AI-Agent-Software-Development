import { describe, expect, it } from 'vitest';
import type { QaReviewOutput, SecurityReviewOutput } from '@aico/shared';
import { reviewFingerprint, settleReview } from './defects.ts';

/** settleReview (REQ-40, REQ-43): pure; the review completion transaction applies what it decides. */
const finding = {
  id: 'SF-1',
  severity: 'high',
  category: 'injection',
  cwe: 'CWE-89',
  path: 'api/src/briefs.ts',
  line: 3,
  title: 'SQL built from input',
  description: 'The query concatenates the brief.',
  recommendation: 'Use a parameterized query.',
} as const;
const defectId = '00000000-0000-4000-8000-000000000001';
const open = [{ id: defectId, blocking: true, fingerprint: reviewFingerprint({ source: 'security_review', category: 'injection', path: 'api/src/briefs.ts', cwe: 'CWE-89', title: 'SQL built from input' }) }];
let n = 0;
const newId = () => `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`;

describe('settleReview', () => {
  it('a defect marked fixed that the same output re-reports stays open and blocking: changes_requested (CR-1)', () => {
    const output: SecurityReviewOutput = { summary: 's', scope: [], findings: [{ ...finding, title: 'sql built  FROM input' }], previousDefects: [{ defectId, status: 'fixed', note: 'Fixed.' }] };
    const settled = settleReview({ kind: 'security', output, acceptanceCriteria: [], openDefects: open, blockSeverity: 'high', newId });
    expect(settled.fixedIds).toEqual([]);
    expect(settled.contradictedIds).toEqual([defectId]);
    expect(settled.findings).toEqual([expect.objectContaining({ defectId, isNew: false })]);
    expect(settled.verdict).toBe('changes_requested');
  });

  it('a defect marked fixed and not reported again is fixed: passed', () => {
    const output: SecurityReviewOutput = { summary: 's', scope: [], findings: [], previousDefects: [{ defectId, status: 'fixed', note: 'Fixed.' }] };
    const settled = settleReview({ kind: 'security', output, acceptanceCriteria: [], openDefects: open, blockSeverity: 'high', newId });
    expect(settled).toMatchObject({ fixedIds: [defectId], contradictedIds: [], verdict: 'passed' });
  });

  it('QA: a not_covered criterion maps to its synthesized defect, so marking that defect fixed is ignored (CR-1)', () => {
    const missing = [{ id: defectId, blocking: true, fingerprint: reviewFingerprint({ source: 'qa_review', category: 'missing_test', path: null, cwe: null, title: 'Acceptance criterion 1 has no test' }) }];
    const output: QaReviewOutput = {
      summary: 's',
      criteria: [{ index: 1, status: 'not_covered', tests: [], testCaseIds: [], notes: '' }],
      findings: [],
      previousDefects: [{ defectId, status: 'fixed', note: 'Covered now.' }],
    };
    const settled = settleReview({ kind: 'qa', output, acceptanceCriteria: ['Saves a brief'], openDefects: missing, blockSeverity: 'high', newId });
    expect(settled).toMatchObject({ fixedIds: [], contradictedIds: [defectId], verdict: 'changes_requested' });
    expect(settled.findings).toEqual([expect.objectContaining({ defectId, isNew: false, synthesized: true, criterionIndex: 1 })]);
  });
});
