'use client';

import type { MouseEvent, ReactNode } from 'react';

export const taskAnchorId = (taskId: string) => `task-${taskId}`;

/** In-page link to a task block: moves focus to the block (tabIndex=-1) and scrolls it into view. */
export function TaskLink({ taskId, children }: { taskId: string; children: ReactNode }) {
  const id = taskAnchorId(taskId);
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    const target = document.getElementById(id);
    if (!target) return;
    event.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: 'start' });
    window.history.replaceState(window.history.state, '', `#${id}`);
  }
  return (
    <a href={`#${id}`} onClick={handleClick} className="inline-block py-0.5 underline underline-offset-4 [overflow-wrap:anywhere]">
      {children}
    </a>
  );
}
