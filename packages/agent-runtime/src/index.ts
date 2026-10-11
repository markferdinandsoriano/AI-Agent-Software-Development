export * from './artifact-inputs.ts';
export * from './money.ts';
export * from './prompt.ts';
export * from './run-agent-task.ts';
export * from './transports/claude-cli.ts';
export * from './transports/envelope.ts';
export * from './transports/fake.ts';
export * from './types.ts';

/** Reserved for server deployments (ADR 0007). Selecting it fails fast at worker start. */
export function createAnthropicApiTransport(): never {
  throw new Error('The anthropic-api transport is not implemented yet (ADR 0007). Use claude-cli or fake.');
}
