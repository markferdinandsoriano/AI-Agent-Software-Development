/**
 * Moves focus to the element with `id` once it is in the document. Used after a Server Action whose control
 * disappears with the revalidated page (Pause → Resume, a decided approval card, a retried task): the replacement is
 * rendered a moment after the action resolves. Gives up after `timeoutMs`, and stops quietly when the document is gone
 * (a torn-down test environment). Not cancelled on unmount on purpose: the calling control is often the one that
 * disappears. Returns a function that cancels the pending attempt.
 */
export function focusWhenReady(id: string | (() => HTMLElement | null), timeoutMs = 3000): () => void {
  const find = typeof id === 'string' ? () => document.getElementById(id) : id;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const attempt = () => {
    timer = null;
    if (typeof document === 'undefined') return;
    const element = find();
    if (element?.isConnected) {
      element.focus();
      return;
    }
    if (Date.now() - started < timeoutMs) timer = setTimeout(attempt, 50);
  };
  // Let React commit the refreshed tree first; an element that is about to unmount must not take focus.
  timer = setTimeout(attempt, 50);
  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
