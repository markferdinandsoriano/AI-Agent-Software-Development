'use client';

import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { focusWhenReady } from '@/lib/focus';

/**
 * Keeps keyboard focus from falling to <body> when a live refresh removes the focused control (GitHub ux §6.7): if focus
 * is inside this wrapper when it unmounts, it moves to `targetId` (for example the repository status note). Layout-effect
 * cleanups run before the nodes leave the document, so `contains(activeElement)` still sees the focused control.
 */
export function FocusRescue({ targetId, children, className }: { targetId: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    return () => {
      if (node && typeof document !== 'undefined' && node.contains(document.activeElement)) focusWhenReady(targetId);
    };
  }, [targetId]);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
