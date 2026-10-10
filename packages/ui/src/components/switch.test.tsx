import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Switch } from './switch.tsx';

describe('Switch', () => {
  it('toggles aria-checked and submits name=on only when checked', async () => {
    const user = userEvent.setup();
    render(
      <form aria-label="prefs">
        <Switch name="notify" aria-label="Notify" />
      </form>,
    );
    const toggle = screen.getByRole('switch', { name: 'Notify' });
    const form = screen.getByRole('form', { name: 'prefs' }) as HTMLFormElement;
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(new FormData(form).get('notify')).toBeNull();
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(new FormData(form).get('notify')).toBe('on');
  });
});
