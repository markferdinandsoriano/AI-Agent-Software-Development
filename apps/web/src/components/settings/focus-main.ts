/**
 * After a row's own controls disappear (member removed, invitation revoked) focus would fall to <body>. Once the
 * revalidated page has rendered, move it to <main> unless something else has taken it meanwhile.
 */
export function focusMainIfLost(): void {
  setTimeout(() => {
    const active = document.activeElement;
    if (!active || active === document.body) document.getElementById('main-content')?.focus();
  }, 250);
}
