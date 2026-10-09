import 'server-only';
import { cache } from 'react';
import { meResponseSchema } from '@aico/shared';
import { apiGet } from './api/client';

/** Memoized per request: layouts and pages can both call it without extra API round trips. */
export const getMe = cache(() => apiGet('/api/v1/auth/me', meResponseSchema));
