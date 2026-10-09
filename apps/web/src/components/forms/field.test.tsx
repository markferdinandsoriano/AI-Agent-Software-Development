import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TextField } from './field';

describe('TextField', () => {
  it('associates the label, hint and errors with the input', () => {
    render(<TextField name="email" label="Email" hint="We never share it." errors={['Enter a valid email address']} />);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('We never share it. Enter a valid email address');
  });

  it('is not marked invalid without errors', () => {
    render(<TextField name="name" label="Name" />);
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid');
  });
});
