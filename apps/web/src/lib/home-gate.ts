import type { ApiResult } from './api/request';

export type HomeGate = 'ok' | 'sign-in' | 'unavailable';

/** Only a definite UNAUTHENTICATED answer sends the visitor to sign-in; outages must not look like sign-out. */
export function homeGate(result: ApiResult<unknown>): HomeGate {
  if (result.ok) return 'ok';
  return result.error.code === 'UNAUTHENTICATED' ? 'sign-in' : 'unavailable';
}

/** Heading for the non-sign-in failure state: only a network failure is "can't reach". */
export function unavailableHeading(code: string): string {
  if (code === 'API_TIMEOUT') return 'The API didn’t answer in time';
  return code === 'API_UNREACHABLE' ? 'Can’t reach the API' : 'Something went wrong';
}
