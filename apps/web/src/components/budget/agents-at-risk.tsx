import Link from 'next/link';
import type { AgentBudget } from '@aico/shared';
import { Badge } from '@aico/ui';
import { formatUsd, usdPercent } from '@/lib/projects/format';

const ORDER = { over: 0, suspended: 1, near: 2, ok: 3 } as const;

function percentOf(agent: AgentBudget): number {
  return agent.limitUsd === null ? 0 : usdPercent(agent.spentTodayUsd, agent.limitUsd);
}

function StateBadge({ state }: { state: AgentBudget['state'] }) {
  if (state === 'near') return <Badge variant="warning">Near limit</Badge>;
  if (state === 'over') return <Badge variant="destructive">Over limit</Badge>;
  return (
    <Badge variant="warning">
      Suspended<span className="sr-only"> by a budget limit</span>
    </Badge>
  );
}

/** Agents near, over or suspended by their daily limit today, most urgent first (ux spec §6.4). */
export function AgentsAtRisk({ agents, manage }: { agents: AgentBudget[]; manage: boolean }) {
  const risky = agents
    .filter((agent) => agent.state !== 'ok')
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || percentOf(b) - percentOf(a));
  if (risky.length === 0) return <p className="text-sm text-muted-foreground">No agent is near its daily limit.</p>;
  return (
    <ul className="grid gap-3">
      {risky.map((agent) => (
        <li key={agent.agentId} className="grid gap-0.5 text-sm">
          <span className="flex flex-wrap items-center gap-2">
            <Link href={`/organization/agents/${agent.agentId}`} className="underline underline-offset-4 [overflow-wrap:anywhere]">
              {agent.name}
            </Link>
            <StateBadge state={agent.state} />
          </span>
          <span className="tabular-nums">
            {agent.limitUsd === null
              ? `${formatUsd(agent.spentTodayUsd)} today`
              : `${formatUsd(agent.spentTodayUsd)} of $${agent.limitUsd} today (${percentOf(agent)}%)`}
            {agent.limitSource === 'worker_default' ? <span className="text-muted-foreground"> (worker default limit)</span> : null}
          </span>
          {agent.state === 'suspended' ? (
            manage ? (
              <span>
                Re-enable it on{' '}
                <Link href={`/organization/agents/${agent.agentId}`} className="underline underline-offset-4">
                  its page
                </Link>
                .
              </span>
            ) : (
              <span className="text-muted-foreground">An owner or admin can re-enable it.</span>
            )
          ) : null}
        </li>
      ))}
    </ul>
  );
}
