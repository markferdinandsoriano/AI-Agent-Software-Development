import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, Button } from '@aico/ui';
import { checkStatusBadge, providerBadge, pullRequestStatusBadge, repositoryStatusBadge, shortSha } from '@/lib/repositories/format';

/** Branch names, paths and SHAs: monospace, wrapping anywhere so they never widen the page (Phase 4 ux §0.1). */
export const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
export const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';

export const RepositoryStatusBadge = ({ status }: { status: string }) => {
  const badge = repositoryStatusBadge(status);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
};

/** Outline and never tinted (§1.2). */
export const ProviderBadge = ({ provider }: { provider: string }) => {
  const badge = providerBadge(provider);
  return (
    <Badge variant="outline" title={badge.title}>
      {badge.label}
    </Badge>
  );
};

export const PullRequestStatusBadge = ({ status }: { status: string }) => {
  const badge = pullRequestStatusBadge(status);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
};

export const CheckStatusBadge = ({ status }: { status: string }) => {
  const badge = checkStatusBadge(status);
  return <Badge variant={badge.variant}>{badge.label}</Badge>;
};

/**
 * A commit: the first 7 characters in monospace, the full SHA in `title`. `full` adds it as sr-only text where a reader
 * compares commits (§0.2). Reads "commit a1b2c3d".
 */
export function Sha({ sha, full = false, prefix = true }: { sha: string; full?: boolean; prefix?: boolean }) {
  return (
    <span>
      {prefix ? 'commit ' : null}
      <code title={sha} className="font-mono text-xs">
        {shortSha(sha)}
      </code>
      {full ? (
        <>
          {' '}
          <span className="sr-only">(full SHA {sha})</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * "Open on GitHub" (§0.4): only for the github provider with an API-given URL, never from agent text. Opens a new tab
 * and says so to screen readers.
 */
export function OpenOnGitHub({ provider, url, label, className }: { provider: string; url: string | null; label: string; className?: string }): ReactNode {
  if (provider !== 'github' || !url) return null;
  return (
    <Button variant="outline" asChild className={className}>
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`${label} (opens in a new tab)`}>
        Open on GitHub
        <ExternalLink aria-hidden="true" className="size-4" />
      </a>
    </Button>
  );
}
