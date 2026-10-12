import type { ReactNode } from 'react';
import type { SubscriptionCard as SubscriptionCardData } from '@aico/shared';
import { Alert, Badge, Card, CardContent, CardFooter, CardHeader, CardTitle } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { type CardState, formatResetUtc, providerStatusText, providerTitle, providerWord } from '@/lib/usage/format';
import { LocalReset } from './local-reset';
import { WindowRow } from './window-row';

const BADGES: Partial<Record<CardState, { label: string; variant: 'warning' | 'destructive' }>> = {
  near: { label: 'Near the limit', variant: 'warning' },
  limit_reached: { label: 'Limit reached', variant: 'destructive' },
};

function FooterPart({ first = false, children }: { first?: boolean; children: ReactNode }) {
  return (
    <span className="block sm:inline">
      {first ? null : (
        <span aria-hidden="true" className="hidden sm:inline">
          {' · '}
        </span>
      )}
      {children}
    </span>
  );
}

/**
 * One provider's subscription card (Phase 7 ux §3.3): both windows, the limit-reached note, and when and by which CLI
 * version the figures were observed. Read-only: nothing on it is focusable. `others` are the organization's other
 * providers that are not exhausted (the note says their runs continue).
 */
export function SubscriptionCard({ card, state, now, others }: { card: SubscriptionCardData; state: CardState; now: Date; others: readonly string[] }) {
  const headingId = `sub-${card.provider}-heading`;
  const title = providerTitle(card.provider);
  const word = providerWord(card.provider);
  const badge = BADGES[state];
  const status = card.status ? providerStatusText(card.status) : null;
  return (
    <Card aria-labelledby={headingId}>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle as="h3" id={headingId}>
            {title ?? <code className="font-mono">{card.provider}</code>}
          </CardTitle>
          {badge ? <Badge variant={badge.variant}>{badge.label}</Badge> : null}
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        {card.windows === null ? (
          <p className="text-sm">No data yet: shown after the first run on this provider.</p>
        ) : (
          <>
            <dl className="grid gap-4">
              <WindowRow provider={card.provider} window="five_hour" view={card.windows.five_hour} now={now} />
              <WindowRow provider={card.provider} window="seven_day" view={card.windows.seven_day} now={now} />
            </dl>
            {state === 'limit_reached' && card.exhaustedUntil ? (
              <Alert variant="warning" role="note">
                New runs on {word} wait until {formatResetUtc(card.exhaustedUntil, now)}
                <LocalReset iso={card.exhaustedUntil} />. Queued tasks start on their own after the reset: nothing fails and no attempts are used. The
                platform doesn’t use paid extra usage, such as Claude overage or Codex credits.
                {others.length > 0 ? ` Runs on ${others.map(providerWord).join(' and ')} continue.` : null}
              </Alert>
            ) : null}
          </>
        )}
      </CardContent>
      {card.windows !== null && card.observedAt ? (
        <CardFooter className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <FooterPart first>
            Last observed <time dateTime={card.observedAt}>{formatDateTime(card.observedAt)}</time>
          </FooterPart>
          {status ? (
            <FooterPart>
              Provider status: {status.raw ? <code className="font-mono">{status.text}</code> : status.text}
            </FooterPart>
          ) : null}
          {card.cliVersion ? (
            <FooterPart>
              Reported by {word} CLI <code className="font-mono">{card.cliVersion}</code>
            </FooterPart>
          ) : null}
        </CardFooter>
      ) : null}
    </Card>
  );
}
