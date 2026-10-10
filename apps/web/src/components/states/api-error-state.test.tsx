import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const { ApiErrorState } = await import('./api-error-state');

describe('ApiErrorState', () => {
  it('explains an unreachable API and retries by refreshing', async () => {
    render(<ApiErrorState error={{ status: 0, code: 'API_UNREACHABLE', message: 'x' }} />);
    expect(screen.getByRole('heading', { name: 'Can’t reach the API' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('shows the API message for other errors', () => {
    render(<ApiErrorState error={{ status: 404, code: 'NOT_FOUND', message: 'Agent not found.' }} />);
    expect(screen.getByText('Agent not found.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  });

  it('can render its heading as the page h1', () => {
    render(<ApiErrorState as="h1" error={{ status: 500, code: 'INTERNAL', message: 'Boom.' }} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeInTheDocument();
  });
});
