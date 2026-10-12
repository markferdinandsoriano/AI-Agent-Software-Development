import Link from 'next/link';
import type { UsageSubscriptionsResponse } from '@aico/shared';
import { ApiErrorState } from '@/components/states/api-error-state';
import type { ApiResult } from '@/lib/api/request';
import { cardState } from '@/lib/usage/format';
import { SubscriptionCard } from './subscription-card';

export const VIEWER_LINE = 'Subscription windows are shown to owners and admins. Usage by model, agent and project is below.';

/** The one muted line a Viewer sees instead of the cards (Phase 7 ux §3.1, V-5): never an error. */
export function SubscriptionsViewerLine() {
  return <p className="text-sm text-muted-foreground">{VIEWER_LINE}</p>;
}

/**
 * The Subscriptions section for Owners and Admins (Phase 7 ux §3.2): intro, one card per provider the organization's
 * agents use (Claude first), or the no-agents line. A failed request keeps the heading and intro and shows its own
 * error; a 403 (the role changed since the page was built) shows the Viewer line instead.
 */
export function SubscriptionsSection({ result }: { result: ApiResult<UsageSubscriptionsResponse> }) {
  if (!result.ok && result.error.code === 'FORBIDDEN') return <SubscriptionsViewerLine />;
  return (
    <section aria-labelledby="subscriptions-heading" className="grid gap-4">
      <h2
        id="subscriptions-heading"
        tabIndex={-1}
        className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Subscriptions
      </h2>
      <div className="grid max-w-prose gap-2 text-sm text-muted-foreground">
        <p>
          Read from the Claude and Codex CLIs each time an agent runs, so a figure is only as fresh as the last run on that provider. Nothing is checked
          between runs, because a check would itself use the subscription.
        </p>
        <p>
          These windows belong to the subscription logins on this computer. They include usage by every organization here and by anyone using those
          logins directly, for example in a terminal.
        </p>
      </div>
      {result.ok ? <Cards data={result.data} /> : <ApiErrorState error={result.error} title="Subscription windows couldn’t be loaded." as="h3" />}
    </section>
  );
}

function Cards({ data }: { data: UsageSubscriptionsResponse }) {
  if (data.providers.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No agents yet. A card appears here for each AI subscription your agents use.{' '}
        <Link href="/organization/agents/new" className="inline-block min-h-6 py-0.5 text-foreground underline underline-offset-4">
          Register an agent
        </Link>
      </p>
    );
  }
  const now = new Date(data.now);
  const cards = data.providers.map((card) => ({ card, state: cardState(card, now) }));
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {cards.map(({ card, state }) => (
        <SubscriptionCard
          key={card.provider}
          card={card}
          state={state}
          now={now}
          others={cards.filter((other) => other.card.provider !== card.provider && other.state !== 'limit_reached').map((other) => other.card.provider)}
        />
      ))}
    </div>
  );
}
