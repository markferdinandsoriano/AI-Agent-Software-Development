import { describe, expect, it } from 'vitest';
import { loginBodySchema } from '@aico/shared';
import { API_UNREACHABLE_MESSAGE } from '../api/request';
import { apiErrorState, errorsFor, formValues, valueFor, zodErrorState } from './state';

describe('action state helpers', () => {
  it('maps API validation details to field errors', () => {
    const state = apiErrorState(
      {
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Request validation failed.',
        details: [{ path: '/config/model', message: 'Unknown model for provider' }],
      },
      {},
    );
    expect(errorsFor(state, 'config.model')).toEqual(['Unknown model for provider']);
  });

  it('uses a helpful message when the API is unreachable', () => {
    const state = apiErrorState({ status: 0, code: 'API_UNREACHABLE', message: 'x' }, {});
    expect(state).toMatchObject({ status: 'error', message: API_UNREACHABLE_MESSAGE });
  });

  it('collects Zod issues by dotted path and keeps entered values', () => {
    const parsed = loginBodySchema.safeParse({ email: 'nope', password: '' });
    expect(parsed.success).toBe(false);
    const state = zodErrorState(parsed.error!, { email: 'nope' });
    expect(errorsFor(state, 'email')?.[0]).toMatch(/valid email/);
    expect(valueFor(state, 'email')).toBe('nope');
  });

  it('never echoes passwords back into the form', () => {
    const data = new FormData();
    data.set('email', 'a@b.co');
    data.set('password', 'secret secret');
    expect(formValues(data)).toEqual({ email: 'a@b.co' });
  });
});
