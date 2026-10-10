import { CHECK_LOG_CONTENT_TYPE, CHECK_LOG_MAX_BYTES, CHECK_STEPS } from '@aico/shared';
import { z } from 'zod';
import { proxyAttachment, redirect } from '../downloads/attachment-proxy';

/** The only Content-Disposition the API sends: the server-built `pr-<n>-<step>-<id8>.log` (checkLogFilename). */
const DISPOSITION = new RegExp(`^attachment; filename="pr-[1-9][0-9]*-(${CHECK_STEPS.join('|')})-[0-9a-f]{8}\\.log"$`);
/** Logs are stored capped at 256 KB (head and tail with a marker); anything much larger is refused, never relayed. */
export const MAX_LOG_BYTES = CHECK_LOG_MAX_BYTES + 16 * 1024;

/** The web route of a log download: same origin, carrying the pull request so a failure can land back on its page. */
export function checkLogHref(checkRunId: string, pullRequestId: string): string {
  return `/api/check-runs/${checkRunId}/log?pr=${pullRequestId}`;
}

/**
 * GET /api/check-runs/:id/log?pr=<pullRequestId> on the web origin (Phase 4 ux §5.4.1): streams the API's log with
 * its plain-text type, attachment name and nosniff, never rendered. Failures redirect to the pull request page: a
 * missing or other organization's log (404) without a notice, a log that is missing or failed its integrity check
 * (500 ARTIFACT_UNAVAILABLE) with `log-unavailable`, anything else with `log-download-failed`; 401 to sign in.
 */
export async function proxyCheckLog(input: {
  request: Request;
  id: string;
  pullRequestId: string | null;
  apiUrl: string;
  cookieName: string;
  trustProxy?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const pullRequest = z.uuid().safeParse(input.pullRequestId);
  const page = pullRequest.success ? `/pull-requests/${pullRequest.data}` : '/repositories';
  const id = z.uuid().safeParse(input.id);
  if (!id.success) return redirect(page);
  return proxyAttachment({
    request: input.request,
    apiUrl: input.apiUrl,
    cookieName: input.cookieName,
    ...(input.trustProxy === undefined ? {} : { trustProxy: input.trustProxy }),
    ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    apiPath: `/api/v1/check-runs/${id.data}/log`,
    accept: 'text/plain',
    contentType: CHECK_LOG_CONTENT_TYPE,
    disposition: DISPOSITION,
    maxBytes: MAX_LOG_BYTES,
    page,
    failedLocation: `${page}?notice=log-download-failed`,
    unavailableLocation: `${page}?notice=log-unavailable`,
  });
}
