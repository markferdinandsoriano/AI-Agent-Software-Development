import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { NoticeToast } from './notice-toast';

let search = 'notice=agent-created';
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(search),
  usePathname: () => '/organization/agents/1',
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  search = 'notice=agent-created';
});

describe('NoticeToast', () => {
  it('shows the toast once and drops the query without a navigation', () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    render(<NoticeToast />);
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith('Agent registered.', { id: 'agent-created' });
    expect(replace).toHaveBeenCalledWith(null, '', '/organization/agents/1');
  });

  it('shows an error notice as an error toast', () => {
    search = 'notice=download-failed';
    render(<NoticeToast />);
    expect(toast.error).toHaveBeenCalledWith('The Markdown file couldn’t be downloaded. Try again.', { id: 'download-failed' });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('ignores unknown notices', () => {
    search = 'notice=__proto__';
    const replace = vi.spyOn(window.history, 'replaceState');
    render(<NoticeToast />);
    expect(toast.success).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});
