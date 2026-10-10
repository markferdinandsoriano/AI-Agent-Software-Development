/**
 * Moves focus to the element with `id` once it is in the document. Used after a Server Action whose control
 * disappears with the revalidated page (Pause → Resume, a decided approval card, a retried task): the replacement is
 * rendered a moment after the action resolves. Gives up after `timeoutMs`.
 */
export function focusWhenReady(id: string | (() => HTMLElement | null), timeoutMs = 3000): void {
  const find = typeof id === 'string' ? () => document.getElementById(id) : id;
  const started = Date.now();
  const attempt = () => {
    const element = find();
    if (element?.isConnected) {
      element.focus();
      return;
    }
    if (Date.now() - started < timeoutMs) setTimeout(attempt, 50);
  };
  // Let React commit the refreshed tree first; an element that is about to unmount must not take focus.
  setTimeout(attempt, 50);
}
