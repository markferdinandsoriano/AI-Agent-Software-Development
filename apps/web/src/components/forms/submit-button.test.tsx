import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SubmitButton } from './submit-button';

describe('SubmitButton', () => {
  it('stays focusable and not natively disabled while pending, and announces the pending label', () => {
    render(<SubmitButton pending pendingLabel="Saving…">Save</SubmitButton>);
    const button = screen.getByRole('button', { name: 'Saving…' });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveClass('aria-disabled:cursor-not-allowed', 'aria-disabled:opacity-50');
    expect(button).not.toHaveClass('pointer-events-none');
    button.focus();
    expect(button).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Saving…');
  });

  it('blocks submits while pending but submits otherwise', async () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const { rerender } = render(
      <form onSubmit={onSubmit}>
        <SubmitButton pending pendingLabel="Saving…">Save</SubmitButton>
      </form>,
    );
    await userEvent.click(screen.getByRole('button'));
    expect(onSubmit).not.toHaveBeenCalled();
    rerender(
      <form onSubmit={onSubmit}>
        <SubmitButton pending={false} pendingLabel="Saving…">Save</SubmitButton>
      </form>,
    );
    await userEvent.click(screen.getByRole('button'));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
});
