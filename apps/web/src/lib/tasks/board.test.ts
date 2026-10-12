import { describe, expect, it } from 'vitest';
import { TASK_STATUSES } from '@aico/shared';
import { BOARD_COLUMNS, blockedShortLabel, columnCount, columnOf, initialPhoneColumn, parseColumn } from './board';

describe('board columns', () => {
  it('has the seven columns in the fixed order', () => {
    expect(BOARD_COLUMNS.map((c) => c.label)).toEqual(['Pending', 'Queued', 'Running', 'Awaiting approval', 'Blocked', 'Done', 'Failed/Cancelled']);
  });
  it('maps every task status to exactly one column', () => {
    for (const status of TASK_STATUSES) expect(BOARD_COLUMNS.filter((c) => c.statuses.includes(status))).toHaveLength(1);
    expect(columnOf('succeeded').label).toBe('Done');
    expect(columnOf('cancelled').key).toBe('failed');
    expect(columnOf('failed').key).toBe('failed');
  });
  it('sums the API counts for a column', () => {
    const counts = { pending: 1, awaiting_approval: 0, queued: 2, running: 0, succeeded: 4, failed: 3, blocked: 0, cancelled: 5 };
    expect(columnCount(counts, columnOf('failed'))).toBe(8);
    expect(columnCount(counts, columnOf('succeeded'))).toBe(4);
  });
  it('starts phones on the first non-empty column that needs attention', () => {
    const zero = { pending: 0, awaiting_approval: 0, queued: 0, running: 0, succeeded: 0, failed: 0, blocked: 0, cancelled: 0 };
    expect(initialPhoneColumn(zero)).toBe('pending');
    expect(initialPhoneColumn({ ...zero, succeeded: 3, queued: 1 })).toBe('queued');
    expect(initialPhoneColumn({ ...zero, succeeded: 3, blocked: 1, running: 1 })).toBe('running');
    expect(initialPhoneColumn({ ...zero, succeeded: 3, cancelled: 1 })).toBe('failed');
    expect(initialPhoneColumn({ ...zero, succeeded: 3 })).toBe('done');
  });
  it('parses the ?column= value', () => {
    expect(parseColumn('blocked')).toBe('blocked');
    expect(parseColumn('nope')).toBeNull();
    expect(parseColumn(undefined)).toBeNull();
  });
  it('words blocked reasons briefly', () => {
    expect(blockedShortLabel('org_budget_exceeded')).toBe('Stopped by a removed limit');
    expect(blockedShortLabel('budget_exceeded')).toBe('Run limit reached');
    expect(blockedShortLabel('role_not_runnable_until_phase_3')).toBe('Recorded before its role could run');
    expect(blockedShortLabel('role_not_runnable_until_phase_4')).toBe('Recorded before its role could run');
    expect(blockedShortLabel('dependency_not_runnable_until_phase_5')).toBe('Waits on an earlier-recorded task');
    expect(blockedShortLabel('role_not_runnable_until_phase_5')).toBe('Recorded before its role could run');
    expect(blockedShortLabel(null)).toBe('Can’t run');
    expect(blockedShortLabel('weird')).toBe('Can’t run');
  });
});
