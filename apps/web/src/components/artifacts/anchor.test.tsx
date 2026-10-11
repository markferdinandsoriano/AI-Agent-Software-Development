import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusAnchor, HashFocus } from './anchor';

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('anchors', () => {
  it('opens a closed disclosure around the target before focusing it', () => {
    render(
      <details>
        <summary>Group</summary>
        <div id="handoff-x" tabIndex={-1}>
          Row
        </div>
      </details>,
    );
    expect(focusAnchor('handoff-x')).toBe(true);
    expect(screen.getByText('Row')).toHaveFocus();
    expect(screen.getByText('Row').closest('details')).toHaveAttribute('open');
    expect(focusAnchor('missing')).toBe(false);
  });

  it('focuses the element named by the hash on arrival and on hash changes, and ignores unknown hashes', () => {
    vi.useFakeTimers();
    window.history.replaceState(null, '', '/artifacts/1#FR-3');
    render(
      <>
        <HashFocus />
        <h2 id="FR-3" tabIndex={-1}>
          FR-3
        </h2>
        <h2 id="US-1" tabIndex={-1}>
          US-1
        </h2>
      </>,
    );
    act(() => vi.runAllTimers());
    expect(screen.getByText('FR-3')).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '#US-1');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByText('US-1')).toHaveFocus();
    act(() => {
      window.history.replaceState(null, '', '#nope');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.getByText('US-1')).toHaveFocus();
  });
});
