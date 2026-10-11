import { describe, expect, it } from 'vitest';
import { readAll } from './queries.ts';

function tracker() {
  let active = 0;
  let peak = 0;
  const read = <T>(value: T) => async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return value;
  };
  return { read, peak: () => peak };
}

describe('readAll', () => {
  it('runs reads one at a time on a transaction client (no $transaction) and keeps their order', async () => {
    const t = tracker();
    const result = await readAll({}, [t.read(1), t.read('two'), t.read(true)] as const);
    expect(result).toEqual([1, 'two', true]);
    expect(t.peak()).toBe(1);
  });

  it('runs reads concurrently on the root client', async () => {
    const t = tracker();
    const result = await readAll({ $transaction: () => undefined }, [t.read(1), t.read(2), t.read(3)] as const);
    expect(result).toEqual([1, 2, 3]);
    expect(t.peak()).toBe(3);
  });
});
