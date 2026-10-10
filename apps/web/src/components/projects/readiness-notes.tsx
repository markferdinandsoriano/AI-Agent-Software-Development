import Link from 'next/link';
import { type Agent, AGENT_ROLE_LABELS, ENGINEERING_RUNNABLE_ROLES, PLANNING_ROLES } from '@aico/shared';
import { Alert } from '@aico/ui';
import { joinWords } from '@/lib/artifacts/format';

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

/**
 * "Is my organization ready?" before submitting (ux spec §6.7, Phase 4 §8.2). Precedence: no CEO, then missing planning
 * agents, then missing engineering agents, then small token limits; at most two notes. A convenience only: nothing
 * renders when the agents can't be loaded.
 */
export function ReadinessNotes({ agents }: { agents: readonly Agent[] | null }) {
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
  if (missing.length === 0 && missingEngineering.length === 0 && limited.length === 0) {
    const limit = ceo.currentConfig.dailyCostLimitUsd;
    return (
      <p className="mb-6 text-sm text-muted-foreground [overflow-wrap:anywhere]">
        {ceo.name} (CEO) will receive this brief.{' '}
        {limit ? `Daily cost limit: $${limit}.` : 'No daily cost limit set; the worker’s default daily limit applies.'}
      </p>
    );
  }
  const one = missing.length === 1;
  const oneEngineering = missingEngineering.length === 1;
  // At most two notes: the planning note first, then the engineering note, then the token-limit note.
  const shown = (['planning', 'engineering', 'limited'] as const)
    .filter((note) => (note === 'planning' ? missing.length > 0 : note === 'engineering' ? missingEngineering.length > 0 : limited.length > 0))
    .slice(0, 2);
  const showEngineering = shown.includes('engineering');
  const showLimited = shown.includes('limited');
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
