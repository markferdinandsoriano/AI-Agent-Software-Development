import type { ApiResult } from './api/request';

export type HomeGate = 'ok' | 'sign-in' | 'unavailable';

/** Only a definite UNAUTHENTICATED answer sends the visitor to sign-in; outages must not look like sign-out. */
export function homeGate(result: ApiResult<unknown>): HomeGate {
  if (result.ok) return 'ok';
  return result.error.code === 'UNAUTHENTICATED' ? 'sign-in' : 'unavailable';
}
