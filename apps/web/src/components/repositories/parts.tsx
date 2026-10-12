import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CheckSummary } from '@aico/shared';
import { Badge, Button } from '@aico/ui';
import { checkStatusBadge, checkSummaryDescription, checkSummaryText, providerBadge, pullRequestStatusBadge, repositoryStatusBadge, shortSha } from '@/lib/repositories/format';

/** Branch names, paths and SHAs: monospace, wrapping anywhere so they never widen the page (Phase 4 ux §0.1). */
export const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
export const LINK = 'inline-block py-1 underline underline-offset-4 [overflow-wrap:anywhere]';

/** The status word by origin and pending target (GitHub ux §1.4): "Checking", "Switching branch", "Check failed". */
export const RepositoryStatusBadge = ({ status, origin, pendingTargetBranch }: { status: string; origin?: string | null; pendingTargetBranch?: string | null }) => {
  const badge = repositoryStatusBadge(status, origin, pendingTargetBranch);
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
 * The check summary phrase (§1.5) as plain text, never tinted. `not_run` adds its reason as a muted line below, so a
 * merged or closed pull request's unfinished checks read as neutral, not as a failure. A screen-reader-only ". "
 * separates the label from the reason so they aren't read as one phrase.
 */
export function CheckSummaryText({ summary, running }: { summary: CheckSummary; running: boolean }) {
  const description = checkSummaryDescription(summary);
  return (
    <span>
      {checkSummaryText(summary, running)}
      {description ? (
        <>
          {/* A spoken pause between label and reason (W-3); visually the reason is its own line. */}
          <span className="sr-only">. </span>
          <span className="block text-xs text-muted-foreground">{description}</span>
        </>
      ) : null}
    </span>
  );
}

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

/** Only https links to github.com are ever rendered, whatever the API sent (defence in depth). */
export function isGitHubUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'github.com';
  } catch {
    return false;
  }
}

/**
 * "Open on GitHub" (§0.4): only for the github provider with an API-given https github.com URL, never from agent
 * text. Its accessible name starts with the visible text (SC 2.5.3), then says it opens a new tab and what it opens.
 */
export function OpenOnGitHub({ provider, url, subject, className }: { provider: string; url: string | null; subject: string; className?: string }): ReactNode {
  if (provider !== 'github' || !url || !isGitHubUrl(url)) return null;
  return (
    <Button variant="outline" asChild className={className}>
      <a href={url} target="_blank" rel="noopener noreferrer">
        Open on GitHub{' '}
        <span className="sr-only">(opens in a new tab): {subject}</span>
        <ExternalLink aria-hidden="true" className="size-4" />
      </a>
    </Button>
  );
}
