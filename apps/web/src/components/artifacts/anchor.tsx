'use client';

import { type ReactNode, useEffect } from 'react';

/** Opens any closed <details> around the target, then moves focus to it (tabIndex=-1) and scrolls it into view. */
export function focusAnchor(id: string): boolean {
  const target = document.getElementById(id);
  if (!target) return false;
  for (let node = target.parentElement; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
  }
  target.focus({ preventScroll: true });
  target.scrollIntoView?.({ block: 'start' });
  return true;
}

function currentHashId(): string | null {
  const raw = window.location.hash.slice(1);
  if (!raw) return null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Arriving with a hash (ux spec §4.3, §5.2): focus the element it names, after the route's own focus handling
 * (RouteFocus) has run. An unknown hash does nothing. In-page hash changes (Back, Forward) move focus the same way.
 */
export function HashFocus() {
  useEffect(() => {
    const focusCurrent = () => {
      const id = currentHashId();
      if (id) focusAnchor(id);
    };
    const timer = setTimeout(focusCurrent, 0);
    window.addEventListener('hashchange', focusCurrent);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('hashchange', focusCurrent);
    };
  }, []);
  return null;
}

/**
 * An in-page link to an anchored element. The browser navigates the hash natively (so Back returns), and focus follows
 * the target: through `HashFocus` on hashchange, or here when the hash already names it.
 */
export function AnchorLink({ targetId, className, children, ...rest }: { targetId: string; className?: string; children: ReactNode; 'aria-label'?: string }) {
  return (
    <a
      href={`#${targetId}`}
      className={className}
      onClick={() => {
        if (currentHashId() === targetId) focusAnchor(targetId);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
