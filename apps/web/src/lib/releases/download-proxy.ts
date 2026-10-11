import { CHECK_LOG_CONTENT_TYPE, DEPLOYMENT_ACTIONS, DEPLOYMENT_LOG_MAX_BYTES, ENVIRONMENT_NAMES, RELEASE_REPORT_MAX_BYTES } from '@aico/shared';
import { z } from 'zod';
import { proxyAttachment, redirect } from '../downloads/attachment-proxy';

/**
 * Same-origin downloads of release reports and deployment logs (Phase 6 ux §5.7, §5.9, §9.6; REQ-94, REQ-106): the
 * attachment-proxy pattern, so the browser never talks to the API. Exact content types, server-built attachment names,
 * a size cap, and redirects back to the page the link was on for every failure.
 */

const REPORT_TYPES = { json: 'application/json; charset=utf-8', md: 'text/markdown; charset=utf-8' } as const;
/** `releaseReportFilename`: `<slug>-v<version>-rc<n>-report-<v>.<json|md>`. */
const REPORT_DISPOSITION = (format: 'json' | 'md') =>
  new RegExp(`^attachment; filename="[a-z0-9]+(-[a-z0-9]+)*-v[0-9]{1,6}\\.[0-9]{1,6}\\.[0-9]{1,6}-rc[1-9][0-9]*-report-[1-9][0-9]*\\.${format}"$`);
export const MAX_REPORT_BYTES = RELEASE_REPORT_MAX_BYTES + 16 * 1024;

/** `deploymentLogFilename`: `deployment-<environment>-<action>-<id8>.log`. */
const LOG_DISPOSITION = new RegExp(`^attachment; filename="deployment-(${ENVIRONMENT_NAMES.join('|')})-(${DEPLOYMENT_ACTIONS.join('|')})-[0-9a-f]{8}\\.log"$`);
export const MAX_DEPLOYMENT_LOG_BYTES = DEPLOYMENT_LOG_MAX_BYTES + 16 * 1024;

export function releaseReportHref(releaseId: string, format: 'json' | 'md', version: number): string {
  return `/api/releases/${releaseId}/report?format=${format}&version=${version}`;
}

/** The page to come back to rides along: the environment page or the release page. */
export function deploymentLogHref(deploymentId: string, from: { environmentId?: string; releaseId?: string }): string {
  if (from.environmentId) return `/api/deployments/${deploymentId}/log?environment=${from.environmentId}`;
  if (from.releaseId) return `/api/deployments/${deploymentId}/log?release=${from.releaseId}`;
  return `/api/deployments/${deploymentId}/log`;
}

interface Common {
  request: Request;
  apiUrl: string;
  cookieName: string;
  trustProxy?: boolean;
  fetchImpl?: typeof fetch;
}

const optional = <T,>(value: T | undefined, key: string) => (value === undefined ? {} : { [key]: value });

export async function proxyReleaseReport(input: Common & { id: string; format: string | null; version: string | null }): Promise<Response> {
  const id = z.uuid().safeParse(input.id);
  if (!id.success) return redirect('/releases');
  const page = `/releases/${id.data}`;
  const failed = `${page}?notice=report-download-failed`;
  const format = input.format === 'md' || input.format === 'json' ? input.format : null;
  const version = input.version === null ? null : /^[1-9][0-9]{0,4}$/.test(input.version) ? input.version : undefined;
  if (!format || version === undefined) return redirect(failed);
  const query = new URLSearchParams({ format });
  if (version) query.set('version', version);
  return proxyAttachment({
    request: input.request,
    apiUrl: input.apiUrl,
    cookieName: input.cookieName,
    ...optional(input.trustProxy, 'trustProxy'),
    ...optional(input.fetchImpl, 'fetchImpl'),
    apiPath: `/api/v1/releases/${id.data}/report?${query.toString()}`,
    accept: format === 'md' ? 'text/markdown' : 'application/json',
    contentType: REPORT_TYPES[format],
    disposition: REPORT_DISPOSITION(format),
    maxBytes: MAX_REPORT_BYTES,
    page,
    failedLocation: failed,
    unavailableLocation: `${page}?notice=report-unavailable`,
  });
}

export async function proxyDeploymentLog(input: Common & { id: string; environmentId: string | null; releaseId: string | null }): Promise<Response> {
  const environment = z.uuid().safeParse(input.environmentId);
  const release = z.uuid().safeParse(input.releaseId);
  const page = environment.success ? `/environments/${environment.data}` : release.success ? `/releases/${release.data}` : '/environments';
  const id = z.uuid().safeParse(input.id);
  if (!id.success) return redirect(page);
  return proxyAttachment({
    request: input.request,
    apiUrl: input.apiUrl,
    cookieName: input.cookieName,
    ...optional(input.trustProxy, 'trustProxy'),
    ...optional(input.fetchImpl, 'fetchImpl'),
    apiPath: `/api/v1/deployments/${id.data}/log`,
    accept: 'text/plain',
    contentType: CHECK_LOG_CONTENT_TYPE,
    disposition: LOG_DISPOSITION,
    maxBytes: MAX_DEPLOYMENT_LOG_BYTES,
    page,
    failedLocation: `${page}?notice=log-download-failed`,
    unavailableLocation: `${page}?notice=log-unavailable`,
  });
}
