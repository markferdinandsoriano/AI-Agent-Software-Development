import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ActionState } from '@/lib/actions/state';
import { ActionForm } from './action-form';
import { StateTextField } from './field';

const noop = () => {};
const withFieldError: ActionState = { status: 'error', message: 'Fix it', fieldErrors: { email: ['Bad'] }, values: {} };
const formLevel: ActionState = { status: 'error', message: 'API down', fieldErrors: {}, values: {} };

describe('ActionForm focus management', () => {
  it('moves focus to the first invalid field after an error', () => {
    render(
      <ActionForm action={noop} state={withFieldError}>
        <StateTextField state={withFieldError} name="email" label="Email" />
      </ActionForm>,
    );
    expect(screen.getByLabelText('Email')).toHaveFocus();
  });

  it('falls back to the alert region when no field is flagged', () => {
    render(
      <ActionForm action={noop} state={formLevel}>
        <StateTextField state={formLevel} name="email" label="Email" />
      </ActionForm>,
    );
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('API down');
  });

  it('does not steal focus on the idle state', () => {
    render(
      <ActionForm action={noop} state={{ status: 'idle' }}>
        <StateTextField state={{ status: 'idle' }} name="email" label="Email" />
      </ActionForm>,
    );
    expect(document.body).toHaveFocus();
  });
});
