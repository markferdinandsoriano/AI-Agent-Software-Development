import { describe, expect, it } from 'vitest';
import { defectsHref, orderPullRequestDefects, parseDefectFilters, pullRequestCountsLine, safeDefectsReturn, totalCount } from './defects';

const id = '0190a000-0000-7000-8000-000000000001';

describe('defect lists (§5, §6)', () => {
  it('orders a pull request’s defects: open blocking, open, then the rest', () => {
    const rows = [
      { id: 'fixed', status: 'fixed', blocking: true, severity: 'critical', createdAt: '2026-10-10T09:00:00Z' },
      { id: 'open-low', status: 'open', blocking: false, severity: 'low', createdAt: '2026-10-10T09:00:00Z' },
      { id: 'open-high-b', status: 'open', blocking: true, severity: 'high', createdAt: '2026-10-10T08:00:00Z' },
      { id: 'open-crit-b', status: 'open', blocking: true, severity: 'critical', createdAt: '2026-10-10T07:00:00Z' },
    ];
    expect(orderPullRequestDefects(rows).map((r) => r.id)).toEqual(['open-crit-b', 'open-high-b', 'open-low', 'fixed']);
  });

  it('words the counts line without zero parts', () => {
    expect(pullRequestCountsLine({ open: 3, fixed: 2, accepted: 0, wont_fix: 1, obsolete: 0 }, 1)).toBe('3 open (1 blocking) · 2 fixed · 1 won’t fix');
    expect(pullRequestCountsLine({ open: 0, fixed: 0, accepted: 0, wont_fix: 0, obsolete: 0 }, 0)).toBeNull();
    expect(totalCount({ open: 3, fixed: 2, accepted: 0, wont_fix: 1, obsolete: 0 })).toBe(6);
  });

  it('drops unknown filter values and builds list links', () => {
    expect(parseDefectFilters({ status: 'open', severity: 'nope', source: 'audit', projectId: 'x', taskId: id })).toEqual({
      projectId: undefined,
      pullRequestId: undefined,
      taskId: id,
      cursor: undefined,
      status: 'open',
      severity: undefined,
      source: 'audit',
    });
    expect(defectsHref({ status: 'open', taskId: id })).toBe(`/defects?status=open&taskId=${id}`);
    expect(defectsHref({})).toBe('/defects');
  });

  it('returns to the list with its filters, never elsewhere', () => {
    expect(safeDefectsReturn('/defects?status=open&severity=bogus')).toBe('/defects?status=open');
    expect(safeDefectsReturn('https://evil.example/defects')).toBe('/defects');
    expect(safeDefectsReturn('//evil.example/defects')).toBe('/defects');
    expect(safeDefectsReturn('/defects/123')).toBe('/defects');
    expect(safeDefectsReturn(undefined)).toBe('/defects');
  });
});
