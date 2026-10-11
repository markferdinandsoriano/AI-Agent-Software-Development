import { describe, expect, it } from 'vitest';
import { earliestFuture } from './schedule';

describe('earliestFuture', () => {
  it('picks the earliest time still ahead, ignoring past and missing ones', () => {
    const now = new Date('2026-10-11T13:00:00.000Z');
    expect(earliestFuture(['2026-10-11T15:00:00.000Z', null, '2026-10-11T12:00:00.000Z', '2026-10-11T14:00:00.000Z', undefined], now)).toBe('2026-10-11T14:00:00.000Z');
    expect(earliestFuture(['2026-10-11T12:00:00.000Z'], now)).toBeNull();
    expect(earliestFuture([], now)).toBeNull();
  });
});
