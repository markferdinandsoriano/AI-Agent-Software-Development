import { INTEGRATION_LIMITS } from '@aico/shared';

/**
 * The import selection (plan Task 13, MCP UX §10.2): item ids in the order they were chosen, at most `max`. Immutable:
 * every change returns a new selection, so it can live in React state or an external store.
 */
export interface Selection {
  readonly max: number;
  readonly size: number;
  readonly full: boolean;
  has(id: string): boolean;
  ids(): string[];
  /** Adds or removes one id; adding past the cap is refused (the same selection comes back). */
  toggle(id: string): Selection;
  /**
   * The page checkbox: when every id on the page is selected, removes them; otherwise adds the unselected ones in table
   * order up to the remaining capacity. `added` and `skipped` say how many fit.
   */
  togglePage(ids: readonly string[]): { selection: Selection; added: number; skipped: number };
  remove(ids: readonly string[]): Selection;
  clear(): Selection;
}

export function createSelection(max: number = INTEGRATION_LIMITS.importMaxItems, initial: readonly string[] = []): Selection {
  const order = [...new Set(initial)].slice(0, max);
  const set = new Set(order);
  const make = (next: string[]) => createSelection(max, next);
  return {
    max,
    size: order.length,
    full: order.length >= max,
    has: (id) => set.has(id),
    ids: () => [...order],
    toggle(id) {
      if (set.has(id)) return make(order.filter((item) => item !== id));
      if (order.length >= max) return this;
      return make([...order, id]);
    },
    togglePage(ids) {
      if (ids.length > 0 && ids.every((id) => set.has(id))) {
        const page = new Set(ids);
        return { selection: make(order.filter((id) => !page.has(id))), added: 0, skipped: 0 };
      }
      const missing = ids.filter((id) => !set.has(id));
      const room = Math.max(0, max - order.length);
      const adding = missing.slice(0, room);
      return { selection: make([...order, ...adding]), added: adding.length, skipped: missing.length - adding.length };
    },
    remove(ids) {
      const drop = new Set(ids);
      return make(order.filter((id) => !drop.has(id)));
    },
    clear: () => make([]),
  };
}
