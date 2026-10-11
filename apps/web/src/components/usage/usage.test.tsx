import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubscriptionCard as CardData, UsageSubscriptionsResponse, UsageTotals, UsageWindowView } from '@aico/shared';
import { cardState } from '@/lib/usage/format';
import { BreakdownTable } from './breakdown-table';
import { SubscriptionCard } from './subscription-card';
import { SubscriptionsSection, VIEWER_LINE } from './subscriptions-section';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const NOW = '2026-10-11T13:12:00.000Z';
const now = new Date(NOW);
// LocalReset reads the real clock (and the zone, fixed to Asia/Manila in vitest.config.ts): freeze it at NOW, so the
// reader's day is Sunday 11 October (21:12 in Manila) whatever the host's date.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});
const view = (window: 'five_hour' | 'seven_day', utilization: number, resetsAt: string, overrides: Partial<UsageWindowView> = {}): UsageWindowView => ({
  window,
  utilization,
  resetsAt,
  limited: false,
  limitType: null,
  status: 'allowed',
  source: 'event',
  observedAt: NOW,
  ...overrides,
});
const claude = (overrides: Partial<CardData> = {}): CardData => ({
  provider: 'anthropic',
  windows: { five_hour: view('five_hour', 0.42, '2026-10-11T14:00:00.000Z'), seven_day: view('seven_day', 0.18, '2026-10-12T09:00:00.000Z') },
  status: 'allowed',
  observedAt: NOW,
  exhaustedUntil: null,
  cliVersion: '2.1.296',
  ...overrides,
});
const codexExhausted = (): CardData => ({
  provider: 'openai',
  windows: { five_hour: view('five_hour', 1, '2026-10-11T14:00:00.000Z', { status: null }), seven_day: view('seven_day', 0.61, '2026-10-15T08:00:00.000Z', { status: null }) },
  status: null,
  observedAt: NOW,
  exhaustedUntil: '2026-10-11T14:00:00.000Z',
  cliVersion: '0.154.0',
});
const renderCard = (card: CardData, others: string[] = []) => render(<SubscriptionCard card={card} state={cardState(card, now)} now={now} others={others} />);
const bars = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[aria-hidden="true"] > div')];

describe('SubscriptionCard (Phase 7 ux §3.3, §3.5)', () => {
  it('renders a normal Claude card: an h3, both windows as text, decorative bars and the footer', () => {
    const { container } = renderCard(claude());
    const card = screen.getByRole('region', { name: 'Claude' });
    expect(within(card).getByRole('heading', { level: 3, name: 'Claude' })).toBeInTheDocument();
    expect(within(card).queryByText('Near the limit')).not.toBeInTheDocument();
    const terms = within(card).getAllByRole('term').map((term) => term.textContent);
    expect(terms).toEqual(['5-hour window', 'Weekly window']);
    const values = within(card).getAllByRole('definition');
    expect(values[0]).toHaveTextContent('42% used · resets 14:00 UTC');
    expect(values[1]).toHaveTextContent('18% used · resets Mon 09:00 UTC');
    expect(bars(container).map((bar) => bar.style.width)).toEqual(['42%', '18%']);
    expect(container.querySelector('[role="progressbar"], [role="meter"]')).toBeNull();
    expect(card).toHaveTextContent('Last observed Oct 11, 2026, 1:12 PM UTC · Provider status: Allowed · Reported by Claude CLI 2.1.296');
    expect(within(card).queryByRole('link')).not.toBeInTheDocument();
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
  });

  it('marks a card near the limit at 80% or on the provider’s warning', () => {
    renderCard(claude({ windows: { five_hour: view('five_hour', 0.85, '2026-10-11T14:00:00.000Z'), seven_day: null } }));
    expect(screen.getByText('Near the limit')).toBeInTheDocument();
    expect(screen.getAllByRole('definition')[1]).toHaveTextContent('Not reported yet.');
  });

  it('renders Codex at the limit: the note, a full bar, the other provider continuing, and no status row', () => {
    const { container } = renderCard(codexExhausted(), ['anthropic']);
    const card = screen.getByRole('region', { name: 'OpenAI Codex' });
    expect(within(card).getByText('Limit reached')).toBeInTheDocument();
    expect(within(card).getAllByRole('definition')[0]).toHaveTextContent('100% used · limit reached · resets 14:00 UTC');
    expect(bars(container)[0]?.style.width).toBe('100%');
    // The local part follows the UTC reset once hydrated; the reset is on the reader's current day, so no weekday.
    expect(within(card).getByRole('note')).toHaveTextContent(/^Warning:New runs on Codex wait until 14:00 UTC \(22:00 your time\)\. /);
    expect(within(card).getByRole('note')).toHaveTextContent(
      'Queued tasks start on their own after the reset: nothing fails and no attempts are used. The platform doesn’t use paid extra usage, such as Claude overage or Codex credits. Runs on Claude continue.',
    );
    expect(card).not.toHaveTextContent('Provider status');
    expect(card).toHaveTextContent('Reported by Codex CLI 0.154.0');
  });

  it('names the local weekday when the reset falls on another local day than the reader’s', () => {
    // 17:00 UTC on Sunday is 01:00 on Monday in Manila; the reader's day (frozen) is still Sunday there.
    const card = { ...codexExhausted(), exhaustedUntil: '2026-10-11T17:00:00.000Z' };
    card.windows = { five_hour: view('five_hour', 1, '2026-10-11T17:00:00.000Z', { status: null }), seven_day: null };
    renderCard(card, ['anthropic']);
    expect(screen.getByRole('note')).toHaveTextContent(/^Warning:New runs on Codex wait until 17:00 UTC \(Mon 01:00 your time\)\. /);
  });

  it('caps the bar at 100% while the text shows the real overage, and names a model-scoped limit', () => {
    const card = claude({
      windows: { five_hour: null, seven_day: view('seven_day', 1.04, '2026-10-17T09:00:00.000Z', { limitType: 'seven_day_opus', status: 'rejected' }) },
      status: 'rejected',
      exhaustedUntil: '2026-10-17T09:00:00.000Z',
    });
    const { container } = renderCard(card);
    expect(screen.getByText(/104% used · limit reached · resets Sat 09:00 UTC/)).toBeInTheDocument();
    expect(screen.getByText('Claude reported its weekly Opus limit as reached.')).toBeInTheDocument();
    expect(bars(container)[0]?.style.width).toBe('100%');
    expect(screen.getByRole('region')).toHaveTextContent('Provider status: Rejecting runs');
    expect(screen.getByRole('note')).not.toHaveTextContent('continue');
  });

  it('shows a stale window without a percentage or bar', () => {
    const { container } = renderCard(claude({ windows: { five_hour: view('five_hour', 0.97, '2026-10-11T12:00:00.000Z'), seven_day: null } }));
    expect(screen.getAllByRole('definition')[0]).toHaveTextContent('Reset at 12:00 UTC, after the last observation. The next Claude run reports the new figure.');
    expect(screen.getAllByRole('definition')[0]).not.toHaveTextContent('%');
    expect(bars(container)).toHaveLength(0);
    expect(screen.queryByText('Near the limit')).not.toBeInTheDocument();
  });

  it('shows the empty state with no bars and no footer before the first run', () => {
    const { container } = renderCard({ provider: 'openai', windows: null, status: null, observedAt: null, exhaustedUntil: null, cliVersion: null });
    expect(screen.getByText('No data yet: shown after the first run on this provider.')).toBeInTheDocument();
    expect(container).not.toHaveTextContent('0%');
    expect(container).not.toHaveTextContent('Last observed');
  });
});

describe('SubscriptionsSection (Phase 7 ux §3.2)', () => {
  const ok = (data: UsageSubscriptionsResponse) => ({ ok: true as const, data, sessionToken: null });
  it('keeps the heading and intro, lays the cards out in catalog order, and says when no agent uses a provider', () => {
    const { unmount } = render(<SubscriptionsSection result={ok({ providers: [claude(), codexExhausted()], now: NOW })} />);
    const section = screen.getByRole('region', { name: 'Subscriptions' });
    expect(within(section).getByRole('heading', { level: 2, name: 'Subscriptions' })).toHaveAttribute('tabindex', '-1');
    expect(section).toHaveTextContent('so a figure is only as fresh as the last run on that provider');
    expect(within(section).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Claude', 'OpenAI Codex']);
    unmount();
    render(<SubscriptionsSection result={ok({ providers: [], now: NOW })} />);
    expect(screen.getByText(/No agents yet\. A card appears here for each AI subscription your agents use\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Register an agent' })).toHaveAttribute('href', '/organization/agents/new');
    // A 24 px minimum target (SC 2.5.8).
    expect(screen.getByRole('link', { name: 'Register an agent' })).toHaveClass('inline-block', 'min-h-6');
  });

  it('shows its own error with Try again, and the Viewer line on a 403', () => {
    const { unmount } = render(<SubscriptionsSection result={{ ok: false, error: { status: 500, code: 'INTERNAL', message: 'Something went wrong.' } }} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Subscriptions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Subscription windows couldn’t be loaded.' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    unmount();
    render(<SubscriptionsSection result={{ ok: false, error: { status: 403, code: 'FORBIDDEN', message: 'no' } }} />);
    expect(screen.getByText(VIEWER_LINE)).toBeInTheDocument();
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

const totals = (overrides: Partial<UsageTotals> = {}): UsageTotals => ({
  apiEquivalentCostUsd: null,
  costPartial: false,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  runCount: 0,
  ...overrides,
});

describe('BreakdownTable (Phase 7 ux §3.7)', () => {
  it('sorts by total tokens then name, never by cost, and footers the page totals as given', () => {
    const rows = [
      { ...totals({ totalTokens: 100, runCount: 1, apiEquivalentCostUsd: '9.000000' }), key: 'a', name: 'Beta' },
      { ...totals({ totalTokens: 100, runCount: 1 }), key: 'b', name: 'Alpha' },
      { ...totals({ totalTokens: 900, runCount: 2, apiEquivalentCostUsd: '0.100000', costPartial: true }), key: 'c', name: 'Gamma' },
    ];
    render(<BreakdownTable noun="project" rangeLabel="today (UTC)" rows={rows} totals={totals({ totalTokens: 1100, runCount: 4, apiEquivalentCostUsd: '9.100000', costPartial: true })} />);
    const table = screen.getByRole('table', { name: 'Usage by project, today (UTC)' });
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.firstChild?.textContent)).toEqual(['Gamma', 'Alpha', 'Beta', 'Total']);
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Project',
      'RunsRuns started',
      'Tokens',
      'Input tokens',
      'Output tokens',
      'API-equivalent cost',
    ]);
    const gamma = within(table).getAllByRole('row')[1]!;
    expect(gamma).toHaveTextContent('$0.100000 partial (some runs didn’t report a cost)');
    expect(gamma).toHaveTextContent('API-equivalent $0.100000, partial');
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('Not reported');
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('API-equivalent cost not reported');
    expect(within(table).getAllByRole('row').at(-1)).toHaveTextContent('$9.100000 partial');
    expect(screen.getByRole('region', { name: 'Usage by project' })).toBeInTheDocument();
  });

  it('adds the cache column only when a row has cache tokens', () => {
    render(<BreakdownTable noun="agent" rangeLabel="today" rows={[{ ...totals({ cacheReadTokens: 5, cacheWriteTokens: 2, totalTokens: 7 }), key: 'a', name: 'Bea' }]} totals={totals({ cacheReadTokens: 5, cacheWriteTokens: 2, totalTokens: 7 })} />);
    expect(screen.getByRole('columnheader', { name: 'Cache tokens' })).toBeInTheDocument();
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('7');
  });

  it('groups models under their provider subtotal, one tbody per provider', () => {
    const { container } = render(
      <BreakdownTable
        noun="provider and model"
        rangeLabel="today"
        totals={totals({ totalTokens: 300, runCount: 3 })}
        groups={[
          {
            key: 'anthropic',
            subtotal: { ...totals({ totalTokens: 100, runCount: 1 }), key: 'p-a', name: 'Claude, all models' },
            rows: [{ ...totals({ totalTokens: 100, runCount: 1 }), key: 'm1', name: 'Claude Sonnet 5.5', detail: 'claude-sonnet-5-5' }],
          },
          {
            key: 'openai',
            subtotal: { ...totals({ totalTokens: 200, runCount: 2 }), key: 'p-o', name: 'OpenAI Codex, all models' },
            rows: [
              { ...totals({ totalTokens: 50, runCount: 1 }), key: 'm2', name: 'gpt-x', mono: true },
              { ...totals({ totalTokens: 150, runCount: 1 }), key: 'm3', name: 'GPT-5.6-Terra', detail: 'gpt-5.6-terra' },
            ],
          },
        ]}
      />,
    );
    expect(container.querySelectorAll('tbody')).toHaveLength(2);
    // Sentence case, as the spec words it (QA-3): never CSS capitalize's "Provider And Model".
    expect(screen.getAllByRole('columnheader')[0]).toHaveTextContent(/^Provider and model$/);
    expect(screen.getAllByRole('columnheader')[0]).not.toHaveClass('capitalize');
    expect(screen.getAllByRole('rowheader').map((cell) => cell.firstChild?.textContent)).toEqual([
      'OpenAI Codex, all models',
      'GPT-5.6-Terra',
      'gpt-x',
      'Claude, all models',
      'Claude Sonnet 5.5',
      'Total',
    ]);
    expect(screen.getByText('gpt-5.6-terra').tagName).toBe('CODE');
  });

  it('replaces an empty range with one line', () => {
    render(<BreakdownTable noun="model" rangeLabel="today" rows={[]} totals={totals()} />);
    expect(screen.getByText('No runs in this period.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
