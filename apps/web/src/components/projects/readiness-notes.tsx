import Link from 'next/link';
import { type Agent, AGENT_ROLE_LABELS, ENGINEERING_RUNNABLE_ROLES, PLANNING_ROLES, type UsageSubscriptionsResponse } from '@aico/shared';
import { Alert } from '@aico/ui';
import { providerRestriction } from '@/lib/agents/codex';
import { joinWords } from '@/lib/artifacts/format';
import { formatResetUtc, providerWord } from '@/lib/usage/format';

const eligible = (agent: Agent, role: Agent['role']) => agent.role === role && agent.enabled && agent.suspendedAt === null && agent.archivedAt === null;

/** Planning runs read earlier documents and can use 35,000 tokens or more; below this a limit may stop them (U-8). */
export const SMALL_TOKEN_LIMIT = 100_000;
const tokens = new Intl.NumberFormat('en-US');

function RegisterLink() {
  return (
    <Link href="/organization/agents/new" className="mt-1 inline-block py-0.5 underline underline-offset-4">
      Register agent
    </Link>
  );
}

/** " {Provider} is at its usage limit, so the CEO starts after the reset at 14:00 UTC." when its provider is exhausted. */
function ceoWaitSentence(ceo: Agent, subscriptions: UsageSubscriptionsResponse | null | undefined): string {
  if (!subscriptions) return '';
  const now = new Date(subscriptions.now);
  const card = subscriptions.providers.find((item) => item.provider === ceo.currentConfig.provider);
  if (!card?.exhaustedUntil || Date.parse(card.exhaustedUntil) <= now.getTime()) return '';
  return ` ${providerWord(card.provider)} is at its usage limit, so the CEO starts after the reset at ${formatResetUtc(card.exhaustedUntil, now)}.`;
}

/**
 * "Is my organization ready?" before submitting (ux spec §6.7, Phase 4 §8.2, Phase 7 §4.3, §8.18). Precedence: no CEO,
 * then missing planning agents, then missing engineering agents, then engineering agents on Codex, then small token
 * limits; at most two notes. A convenience only: nothing renders when the agents can't be loaded. `subscriptions`
 * (Owners and Admins) adds the CEO's wait when its provider is at its usage limit.
 */
export function ReadinessNotes({ agents, subscriptions }: { agents: readonly Agent[] | null; subscriptions?: UsageSubscriptionsResponse | null }) {
  if (!agents) return null;
  const ceo = agents.find((agent) => eligible(agent, 'CEO'));
  if (!ceo) {
    return (
      <Alert variant="warning" title="No CEO agent can take this brief" className="mb-6">
        <p>Projects start with the CEO agent. Register a CEO, or re-enable a CEO that is disabled or suspended.</p>
        <RegisterLink />
      </Alert>
    );
  }
  const missing = PLANNING_ROLES.filter((role) => !agents.some((agent) => eligible(agent, role)));
  const limited = agents.filter(
    (agent) =>
      PLANNING_ROLES.some((role) => eligible(agent, role)) &&
      agent.currentConfig.maxTokensPerRun !== null &&
      agent.currentConfig.maxTokensPerRun < SMALL_TOKEN_LIMIT,
  );
  const missingEngineering = ENGINEERING_RUNNABLE_ROLES.filter((role) => !agents.some((agent) => eligible(agent, role)));
  // Phase 7 ux §4.3: enabled engineering agents whose provider can't open a workspace (Codex) fail their tasks.
  const onCodex = agents.filter((agent) => agent.enabled && agent.archivedAt === null && providerRestriction(agent.currentConfig.provider, agent.role) !== null);
  if (missing.length === 0 && missingEngineering.length === 0 && onCodex.length === 0 && limited.length === 0) {
    return (
      <p className="mb-6 text-sm text-muted-foreground [overflow-wrap:anywhere]">
        {ceo.name} (CEO) will receive this brief.{ceoWaitSentence(ceo, subscriptions)}
      </p>
    );
  }
  const one = missing.length === 1;
  const oneEngineering = missingEngineering.length === 1;
  // At most two notes: planning, then engineering, then engineering agents on Codex, then the token-limit note.
  const present = { planning: missing.length > 0, engineering: missingEngineering.length > 0, codex: onCodex.length > 0, limited: limited.length > 0 };
  const shown = (['planning', 'engineering', 'codex', 'limited'] as const).filter((note) => present[note]).slice(0, 2);
  const showEngineering = shown.includes('engineering');
  const showCodex = shown.includes('codex');
  const showLimited = shown.includes('limited');
  const oneCodex = onCodex.length === 1;
  return (
    <div className="mb-6 grid gap-3">
      {missing.length > 0 ? (
        <Alert variant="info" title="Some planning agents aren’t available">
          <p>
            No {joinWords(missing.map((role) => AGENT_ROLE_LABELS[role]))} agent is available. The CEO will still plan the project, but{' '}
            {one ? 'that task' : 'those tasks'} will be blocked, the planning steps after {one ? 'it' : 'them'} won’t run, and the project will fail.
          </p>
          <RegisterLink />
        </Alert>
      ) : null}
      {showEngineering ? (
        <Alert variant="info" title="Some engineering agents aren’t available">
          <p>
            No {joinWords(missingEngineering.map((role) => AGENT_ROLE_LABELS[role]))} agent is available. Planning still runs, but the engineering
            tasks for {oneEngineering ? 'that role' : 'those roles'} will be blocked and the project will fail.
          </p>
          <RegisterLink />
        </Alert>
      ) : null}
      {showCodex ? (
        <Alert variant="warning" title="Some engineering agents can’t work on Codex yet">
          <p className="[overflow-wrap:anywhere]">
            {onCodex.map((agent) => `${agent.name} (${AGENT_ROLE_LABELS[agent.role]})`).join(', ')} {oneCodex ? 'runs' : 'run'} on Codex, which can’t read or
            change code yet, so {oneCodex ? 'its' : 'their'} tasks will fail. Move {oneCodex ? 'it' : 'them'} to a Claude model before the Engineering Lead
            plans.
          </p>
        </Alert>
      ) : null}
      {showLimited ? (
        <Alert variant="info" title="A token limit may stop planning">
          <ul className="grid gap-2">
            {limited.map((agent) => (
              <li key={agent.id} className="[overflow-wrap:anywhere]">
                <p>
                  {agent.name} ({AGENT_ROLE_LABELS[agent.role]}) has a per-run limit of {tokens.format(agent.currentConfig.maxTokensPerRun ?? 0)} tokens.
                  Planning runs read earlier documents and write long ones, and can use 35,000 tokens or more. A run over the limit is stopped, its output
                  isn’t used, and the agent is suspended.
                </p>
                <Link href={`/organization/agents/${agent.id}/edit`} className="inline-block py-0.5 underline underline-offset-4">
                  Edit {agent.name}
                </Link>
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}
    </div>
  );
}
