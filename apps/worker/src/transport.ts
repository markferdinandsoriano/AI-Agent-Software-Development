import { ClaudeCliTransport, FakeTransport, type ModelTransport } from '@aico/agent-runtime';
import type { WorkerEnv } from './env.ts';

/** The transport is deployment configuration, not agent data (AgentConfigVersion.provider stays anthropic). */
export function createTransport(env: WorkerEnv): ModelTransport {
  switch (env.WORKER_MODEL_TRANSPORT) {
    case 'claude-cli':
      return new ClaudeCliTransport({ cliPath: env.CLAUDE_CLI_PATH });
    case 'fake':
      return new FakeTransport({ delayMs: env.WORKER_FAKE_DELAY_MS });
    case 'anthropic-api':
      throw new Error('The anthropic-api transport is not implemented yet (ADR 0007).');
  }
}
