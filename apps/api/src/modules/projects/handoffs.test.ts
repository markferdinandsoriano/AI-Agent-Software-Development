import { describe, expect, it } from 'vitest';
import { orderHandoffTasks } from './handoffs.ts';

const at = (s: number) => new Date(Date.UTC(2026, 9, 10, 0, 0, s));
const task = (id: string, s: number, parentTaskId: string | null, deps: string[] = []) => ({
  id,
  parentTaskId,
  createdAt: at(s),
  dependencies: deps.map((dependsOnTaskId) => ({ dependsOnTaskId })),
});

describe('orderHandoffTasks (Q-1)', () => {
  it('orders by dependencies and parents, then creation time and id', () => {
    const tasks = [
      task('root', 0, null),
      task('el', 1, 'root', ['ba', 'pm']),
      task('pm', 1, 'root', ['ba']),
      task('ba', 1, 'root'),
      task('fe', 1, 'root', ['el']),
      task('e2', 2, 'el', ['e1']),
      task('e1', 2, 'el'),
    ];
    expect(orderHandoffTasks(tasks).map((t) => t.id)).toEqual(['root', 'ba', 'pm', 'el', 'fe', 'e1', 'e2']);
  });

  it('appends tasks caught in a cycle in creation order instead of dropping them', () => {
    const tasks = [task('root', 0, null), task('a', 1, 'root', ['b']), task('b', 2, 'root', ['a'])];
    expect(orderHandoffTasks(tasks).map((t) => t.id)).toEqual(['root', 'a', 'b']);
  });
});
