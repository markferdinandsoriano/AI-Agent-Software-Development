import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@aico/ui';
import { GITHUB_TOKEN_PAGE } from '@/lib/github/format';

/**
 * An external GitHub link (ux §0.5): visible text first, the icon hidden, " (opens in a new tab)" for screen readers,
 * rel="noopener noreferrer". Only fixed GitHub URLs or URLs built from the API's login are passed in.
 */
export function ExternalGitHubLink({ href, children, button = false, className }: { href: string; children: ReactNode; button?: boolean; className?: string }) {
  const content = (
    <a href={href} target="_blank" rel="noopener noreferrer" className={button ? undefined : `inline-flex items-center gap-1 py-1 underline underline-offset-4 ${className ?? ''}`}>
      {children} <span className="sr-only">(opens in a new tab)</span>
      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
    </a>
  );
  if (!button) return content;
  return (
    <Button variant="outline" size="sm" asChild className={className}>
      {content}
    </Button>
  );
}

/** The settings to choose on GitHub's token page (ux §7.1 step 1): a real list, not a picture. */
export function TokenSettings() {
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
      <dt className="font-medium">Resource owner</dt>
      <dd>The GitHub user or organization you’ll enter below.</dd>
      <dt className="font-medium">Expiration</dt>
      <dd>Any. AI Company warns 14 days before it ends; you then replace the token here.</dd>
      <dt className="font-medium">Repository access</dt>
      <dd>
        <strong>All repositories</strong>, if AI Company should create new project repositories there. <strong>Only select repositories</strong> is enough if you
        only link existing ones; select those.
      </dd>
      <dt className="font-medium">Repository permissions</dt>
      <dd>
        <ul className="grid list-disc gap-1 pl-5">
          <li>Administration: Read and write (creates repositories and protects the target branch)</li>
          <li>Contents: Read and write</li>
          <li>Pull requests: Read and write</li>
          <li>Commit statuses: Read and write</li>
          <li>Metadata: Read-only (GitHub adds it automatically)</li>
        </ul>
      </dd>
    </dl>
  );
}

/** Step 1 of the connect form (ux §7.1). */
export function CreateTokenStep() {
  return (
    <div className="grid gap-3">
      <ExternalGitHubLink href={GITHUB_TOKEN_PAGE} button className="w-full sm:w-fit">
        Create a token on GitHub
      </ExternalGitHubLink>
      <TokenSettings />
      <p className="text-sm text-muted-foreground">
        Classic tokens (starting with <code className="font-mono text-xs">ghp_</code>) aren’t accepted: they reach every repository the account can.
      </p>
    </div>
  );
}
