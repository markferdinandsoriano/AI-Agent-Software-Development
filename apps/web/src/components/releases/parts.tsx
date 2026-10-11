import { ExternalLink } from 'lucide-react';
import { Badge } from '@aico/ui';
import { deploymentStatusBadge, environmentHealthBadge, environmentStatusBadge, environmentLower, environmentWord } from '@/lib/environments/format';
import { formatImageId, releaseStatusBadge, releaseVerdictBadge } from '@/lib/releases/format';

/**
 * Phase 6 building blocks (ux spec §0): statuses are words first, tags, commits, image ids and ports are monospace and
 * wrap anywhere, and environment links come only from the API's `url` (never built from text).
 */

export const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
export const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';

export function ReleaseStatusBadge({ status }: { status: string }) {
  const badge = releaseStatusBadge(status);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

/** The verdict badge, or "—" with "no verdict yet" for screen readers (§1.3). */
export function ReleaseVerdictBadge({ verdict }: { verdict: string | null }) {
  if (verdict === null) return <None label="no verdict yet" />;
  const badge = releaseVerdictBadge(verdict);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

export function EnvironmentStatusBadge({ status }: { status: string }) {
  const badge = environmentStatusBadge(status);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

export function HealthBadge({ health }: { health: string }) {
  const badge = environmentHealthBadge(health);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

export function DeploymentStatusBadge({ status, notBefore = null }: { status: string; notBefore?: string | null }) {
  const badge = deploymentStatusBadge(status, { notBefore });
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
}

/** "—" with a spoken word (tables and value cells). */
export function None({ label = 'none' }: { label?: string }) {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{label}</span>
    </>
  );
}

/** A release tag as written (`v0.1.0-rc.2`), monospace. */
export function Tag({ children }: { children: string }) {
  return <code className={MONO}>{children}</code>;
}

/** `sha256:` plus 12 hex characters, the full id in `title` and for screen readers (§0.2). */
export function ImageId({ imageId }: { imageId: string }) {
  return (
    <span>
      <code title={imageId} className={MONO}>
        {formatImageId(imageId)}
      </code>{' '}
      <span className="sr-only">(full image id {imageId})</span>
    </span>
  );
}

/** Only loopback addresses the API documents are ever rendered as links: 127.0.0.1 or a `*.localhost` host name. */
const ENVIRONMENT_URL = /^http:\/\/(127\.0\.0\.1|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.localhost):[0-9]{4,5}$/;
export const isEnvironmentUrl = (url: string | null | undefined): url is string => typeof url === 'string' && ENVIRONMENT_URL.test(url);

/**
 * An environment's address (§0.11). A link (new tab, `noopener noreferrer`) with the "runs AI-written code" note only
 * while it serves; otherwise the plain address with "(not serving)", so the address is known without a link to an address that refuses connections.
 */
export function EnvironmentAddress({
  url,
  serving,
  projectName,
  environment,
}: {
  url: string | null;
  serving: boolean;
  projectName: string;
  environment: string;
}) {
  if (!isEnvironmentUrl(url)) return <p className="text-sm text-muted-foreground">Address: assigned on the first deploy</p>;
  if (!serving) {
    return (
      <p className="text-sm">
        <code className={MONO}>{url}</code> <span className="text-muted-foreground">(not serving)</span>
      </p>
    );
  }
  return (
    <div className="grid gap-0.5 text-sm">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open ${projectName} ${environmentLower(environment)} at ${url} (opens in a new tab, runs AI-written code)`}
        className="inline-flex w-fit items-center gap-1 py-1 font-mono text-xs underline underline-offset-4 [overflow-wrap:anywhere]"
      >
        {url}
        <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
      </a>
      <span className="text-xs text-muted-foreground">Runs AI-written code; reachable only from this computer.</span>
    </div>
  );
}

export const environmentTitle = (projectName: string, environment: string) => `${projectName} — ${environmentWord(environment)}`;
