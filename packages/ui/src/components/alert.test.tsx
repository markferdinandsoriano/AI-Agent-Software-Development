import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Alert } from './alert.tsx';

describe('Alert', () => {
  it('announces destructive alerts assertively and others politely', () => {
    render(
      <>
        <Alert variant="destructive" title="Failed">Could not save</Alert>
        <Alert variant="warning" title="Careful">Heads up</Alert>
        <Alert title="FYI">Note</Alert>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Error:');
    expect(screen.getAllByRole('status')).toHaveLength(2);
  });

  it('lets callers override the role', () => {
    render(<Alert role="alert" variant="info">x</Alert>);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
