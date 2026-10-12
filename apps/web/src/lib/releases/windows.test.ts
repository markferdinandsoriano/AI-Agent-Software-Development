import { describe, expect, it } from 'vitest';
import { formatLocalSlot, formatUtcSlot, localWindowHint, opensNow, windowDaysText, windowLocalRange, windowText } from './windows';

const window = { days: ['mon', 'tue'] as ('mon' | 'tue')[], start: '22:00', end: '02:00' };

describe('deploy window text (Phase 6 ux §0.10, §6.3, §14.5)', () => {
  it('words a window in UTC', () => {
    expect(windowDaysText(['mon', 'tue'])).toBe('Mon, Tue');
    expect(windowText(window)).toBe('Mon, Tue · 22:00–02:00 UTC');
  });

  it('formats a slot in UTC and in a given time zone', () => {
    expect(formatUtcSlot('2026-10-12T22:00:00.000Z')).toBe('Mon 22:00 UTC');
    expect(formatLocalSlot('2026-10-12T22:00:00.000Z', 'Asia/Manila')).toBe('Tue 06:00');
  });

  it('converts a window to the reader’s zone, naming the day when it moves', () => {
    const reference = new Date('2026-10-11T12:00:00.000Z');
    expect(windowLocalRange(window, 'Asia/Manila', reference)).toBe('Tue 06:00–10:00');
    expect(windowLocalRange({ days: ['wed'], start: '09:00', end: '17:00' }, 'UTC', reference)).toBe('Wed 09:00–17:00');
    expect(localWindowHint({ days: ['mon'], start: '22:00', end: '02:00' }, 'Asia/Manila', reference)).toBe(
      'In your time (Asia/Manila): Tue 06:00 to Tue 10:00. Runs past midnight into the next day.',
    );
    expect(localWindowHint({ days: [], start: '22:00', end: '02:00' }, 'UTC', reference)).toBeNull();
  });

  it('treats a next window at or before now as now', () => {
    const now = new Date('2026-10-11T12:00:00.000Z');
    expect(opensNow('2026-10-11T12:00:00.000Z', now)).toBe(true);
    expect(opensNow('2026-10-11T11:59:00.000Z', now)).toBe(true);
    expect(opensNow('2026-10-12T22:00:00.000Z', now)).toBe(false);
  });
});
