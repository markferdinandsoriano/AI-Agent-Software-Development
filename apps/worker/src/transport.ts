import { ClaudeCliTransport, FakeTransport, type ModelTransport, parseFakeScenarios } from '@aico/agent-runtime';
import type { WorkerEnv } from './env.ts';

/** The transport is deployment configuration, not agent data (AgentConfigVersion.provider stays anthropic). */
export function createTransport(env: WorkerEnv): ModelTransport {
  switch (env.WORKER_MODEL_TRANSPORT) {
    case 'claude-cli':
      return new ClaudeCliTransport({ cliPath: env.CLAUDE_CLI_PATH });
    case 'fake':
      return new FakeTransport({ delayMs: env.WORKER_FAKE_DELAY_MS, scenarios: parseFakeScenarios(env.WORKER_FAKE_SCENARIOS) });
    case 'anthropic-api':
      throw new Error('The anthropic-api transport is not implemented yet (ADR 0007).');
  }
}

/** Startup warning for transports that spend real money (pnpm dev runs the worker with claude-cli by default). */
export function transportWarning(env: WorkerEnv): string | null {
  if (env.WORKER_MODEL_TRANSPORT !== 'claude-cli') return null;
  return (
    'Model transport is claude-cli: agent runs bill the Claude login on this machine ' +
    `(daily default limit $${env.WORKER_DEFAULT_DAILY_LIMIT_USD}, per-run cap $${env.WORKER_DEFAULT_RUN_BUDGET_USD}). ` +
    'Set WORKER_MODEL_TRANSPORT=fake to run without cost.'
  );
}
