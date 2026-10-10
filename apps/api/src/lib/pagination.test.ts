import { describe, expect, it } from 'vitest';
import { toPage } from './pagination.ts';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `id-${i}` }));

describe('toPage', () => {
  it('returns all rows and no cursor when there is no extra row', () => {
    expect(toPage(rows(2), 2)).toEqual({ items: rows(2), nextCursor: null });
  });

  it('drops the extra row and points the cursor at the last returned item', () => {
    expect(toPage(rows(3), 2)).toEqual({ items: rows(2), nextCursor: 'id-1' });
  });
});
