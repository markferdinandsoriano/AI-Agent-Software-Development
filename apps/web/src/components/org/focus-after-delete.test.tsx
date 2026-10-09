import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FocusMainAfterDelete, hasPendingMainFocus, requestMainFocus } from './focus-after-delete';

function renderWithMain() {
  const main = document.createElement('main');
  main.id = 'main-content';
  main.tabIndex = -1;
  document.body.append(main);
  return main;
}

describe('FocusMainAfterDelete', () => {
  it('focuses main after a delete request, once', () => {
    const main = renderWithMain();
    requestMainFocus();
    render(<FocusMainAfterDelete />);
    expect(main).toHaveFocus();
    expect(hasPendingMainFocus()).toBe(false);
    main.blur();
    render(<FocusMainAfterDelete />);
    expect(main).not.toHaveFocus();
    main.remove();
  });

  it('does not steal focus on a plain visit', () => {
    const main = renderWithMain();
    render(<FocusMainAfterDelete />);
    expect(main).not.toHaveFocus();
    main.remove();
  });
});
