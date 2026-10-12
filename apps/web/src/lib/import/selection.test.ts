import { describe, expect, it } from 'vitest';
import { createSelection } from './selection';

const ids = (n: number, prefix = 'id') => Array.from({ length: n }, (_, i) => `${prefix}-${i}`);

describe('createSelection', () => {
  it('keeps ids in the order they were chosen', () => {
    const selection = createSelection().toggle('c').toggle('a').toggle('b');
    expect(selection.ids()).toEqual(['c', 'a', 'b']);
    expect(selection.toggle('a').ids()).toEqual(['c', 'b']);
    expect(selection.has('b')).toBe(true);
  });

  it('refuses toggling past 50 and reports full', () => {
    let selection = createSelection();
    for (const id of ids(50)) selection = selection.toggle(id);
    expect(selection.size).toBe(50);
    expect(selection.full).toBe(true);
    const refused = selection.toggle('one-more');
    expect(refused.size).toBe(50);
    expect(refused.has('one-more')).toBe(false);
    expect(selection.toggle('id-3').full).toBe(false);
  });

  it('selects a page only up to the remaining capacity, in table order', () => {
    let selection = createSelection(50, ids(45, 'old'));
    const page = ids(10, 'page');
    const result = selection.togglePage(page);
    selection = result.selection;
    expect(result).toMatchObject({ added: 5, skipped: 5 });
    expect(selection.ids().slice(-5)).toEqual(page.slice(0, 5));
    expect(selection.full).toBe(true);
  });

  it('unselects only this page when the whole page is selected', () => {
    const page = ids(3, 'p');
    const selection = createSelection(50, ['keep', ...page]).togglePage(page).selection;
    expect(selection.ids()).toEqual(['keep']);
  });

  it('removes and clears', () => {
    const selection = createSelection(50, ['a', 'b', 'c']);
    expect(selection.remove(['b', 'x']).ids()).toEqual(['a', 'c']);
    expect(selection.clear().size).toBe(0);
  });
});
