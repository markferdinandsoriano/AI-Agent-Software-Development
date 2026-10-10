import { render } from '@testing-library/react';
import type { ComponentType } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let path = '/a';
let search = '';
vi.mock('next/navigation', () => ({ usePathname: () => path, useSearchParams: () => new URLSearchParams(search) }));

let RouteFocus: ComponentType;

function Page() {
  return (
    <>
      <button type="button">outside</button>
      <main id="main-content" tabIndex={-1}>
        <button type="button">inside</button>
        <RouteFocus />
      </main>
    </>
  );
}

beforeEach(async () => {
  vi.resetModules();
  ({ RouteFocus } = await import('./route-focus'));
  path = '/a';
  search = '';
});

describe('RouteFocus', () => {
  it('focuses main after the route changes, but not on first render', async () => {
    const { rerender } = render(<Page />);
    const main = document.getElementById('main-content');
    expect(main).not.toHaveFocus();
    path = '/b';
    rerender(<Page />);
    expect(main).toHaveFocus();
  });

  it('leaves focus alone when it is already inside main', () => {
    const { rerender, getByText } = render(<Page />);
    path = '/c';
    getByText('inside').focus();
    search = 'cursor=1';
    rerender(<Page />);
    expect(getByText('inside')).toHaveFocus();
  });

  it('ignores the one-shot notice query', () => {
    const { rerender } = render(<Page />);
    search = 'notice=agent-created';
    rerender(<Page />);
    expect(document.getElementById('main-content')).not.toHaveFocus();
  });
});
