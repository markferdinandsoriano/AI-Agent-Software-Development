import { ExternalLink } from 'lucide-react';
import type { BoardProvider } from '@aico/shared';
import { Badge, cn } from '@aico/ui';
import { connectionStatusWord, httpsUrl, providerLabel, syncWord } from '@/lib/integrations/format';

/** Connection status as a word (MCP UX §1.1); the colour only reinforces it. Never animates. */
export function ConnectionStatusBadge({ status }: { status: string }) {
  const word = connectionStatusWord(status);
  return <Badge variant={word.variant}>{word.label}</Badge>;
}

export function SyncBadge({ status }: { status: string }) {
  const word = syncWord(status);
  return <Badge variant={word.variant}>{word.label}</Badge>;
}

/** §1.3: plain text, not a badge; "Tools only" is muted. */
export function ProviderText({ provider, className }: { provider: BoardProvider; className?: string }) {
  return <span className={cn(provider === 'none' && 'text-muted-foreground', className)}>{providerLabel(provider)}</span>;
}

/** External text (§0.1): a React text node that wraps anywhere. */
export function ExternalText({ children, className }: { children: string; className?: string }) {
  return <span className={cn('whitespace-pre-wrap [overflow-wrap:anywhere]', className)}>{children}</span>;
}

/**
 * §0.2: a link only when the URL is https, opening a new tab, with a name that starts with the visible text and ends
 * with "(opens in a new tab)". Non-https URLs render nothing. The icon-only variant keeps a 24 px target (SC 2.5.8).
 */
export function ExternalAnchor({ href, children, label, className }: { href: string | null; children?: string; label?: string; className?: string }) {
  const url = httpsUrl(href);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cn('inline-flex items-center gap-1 rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring', !children && 'min-h-6 min-w-6 justify-center', className)}
    >
      {children}
      {children && label ? ' ' : null}
      {label ? <span className="sr-only">{label}</span> : null}{' '}
      <span className="sr-only">(opens in a new tab)</span>
      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
    </a>
  );
}

export const LINK_CLASSES = 'inline-block rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
