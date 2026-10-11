'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { createSelection, type Selection } from './selection';

/**
 * The import selection per board, in memory for this tab (MCP UX §8.1, A-14): it survives step changes, Back and
 * Forward, searches, pages and live refreshes, and is gone after a reload. It also keeps each selected task's key and
 * title so "Show selected" and the review can list tasks that aren't on the current page, plus a one-shot note for the
 * next step render (items dropped on submit).
 */
export interface SelectedTask {
  id: string;
  key: string | null;
  title: string;
}

interface BoardState {
  ids: readonly string[];
  tasks: Readonly<Record<string, SelectedTask>>;
  /** A message the Select step shows once (focused alert), e.g. tasks removed on submit. */
  notice: string | null;
}

/** §8.1: step 3 reached without a selection (a reload or a shared link). */
export const CLEARED_NOTE = 'Your selection was cleared when the page reloaded. Select the tasks again.';

const EMPTY: BoardState = { ids: [], tasks: {}, notice: null };
const boards = new Map<string, BoardState>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function readBoard(boardId: string): BoardState {
  return boards.get(boardId) ?? EMPTY;
}

export function writeSelection(boardId: string, selection: Selection, known: readonly SelectedTask[] = []): void {
  const current = readBoard(boardId);
  const ids = selection.ids();
  const tasks: Record<string, SelectedTask> = {};
  const lookup = new Map(known.map((task) => [task.id, task]));
  for (const id of ids) {
    const task = lookup.get(id) ?? current.tasks[id];
    if (task) tasks[id] = task;
  }
  boards.set(boardId, { ...current, ids, tasks });
  emit();
}

export function setBoardNotice(boardId: string, notice: string | null): void {
  if (readBoard(boardId).notice === notice) return;
  boards.set(boardId, { ...readBoard(boardId), notice });
  emit();
}

export function clearBoard(boardId: string): void {
  if (boards.delete(boardId)) emit();
}

/** Test helper: forget every board. */
export function resetImportStore(): void {
  boards.clear();
  emit();
}

export function useImportBoard(boardId: string | null): { state: BoardState; selection: Selection } {
  const state = useSyncExternalStore(
    subscribe,
    () => (boardId ? readBoard(boardId) : EMPTY),
    () => EMPTY,
  );
  const selection = useMemo(() => createSelection(undefined, state.ids), [state.ids]);
  return { state, selection };
}

/** Boards already auto-refreshed in this visit (§10.3: once per board per visit). */
export const autoRefreshed = new Set<string>();
