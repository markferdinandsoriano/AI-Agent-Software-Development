import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FormMessage } from './form-message';

describe('FormMessage', () => {
  it('renders an error link inside the alert so it is found right after focus moves there', () => {
    render(
      <FormMessage
        state={{ status: 'error', message: 'No CEO.', fieldErrors: {}, values: {}, link: { href: '/organization/agents/new', label: 'Register agent' } }}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('No CEO.');
    expect(within(alert).getByRole('link', { name: 'Register agent' })).toHaveAttribute('href', '/organization/agents/new');
  });
});
