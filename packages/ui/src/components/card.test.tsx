import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CardTitle } from './card.tsx';

describe('CardTitle', () => {
  it('is an h2 by default', () => {
    render(<CardTitle>Totals</CardTitle>);
    expect(screen.getByRole('heading', { level: 2, name: 'Totals' })).toBeInTheDocument();
  });

  it('renders the requested heading level with the same styling', () => {
    render(
      <CardTitle as="h3" id="sub-heading" className="extra">
        Claude
      </CardTitle>,
    );
    const heading = screen.getByRole('heading', { level: 3, name: 'Claude' });
    expect(heading).toHaveAttribute('id', 'sub-heading');
    expect(heading).toHaveClass('text-base', 'font-semibold', 'extra');
  });
});
