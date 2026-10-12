import { describe, expect, it } from 'vitest';
import { runAgentTask, type RunAgentTaskInput } from './run-agent-task.ts';
import { FakeTransport, parseFakeUsage, type FakeReply } from './transports/fake.ts';
import type { TaskHandoff, WindowObservation } from './types.ts';

/** Phase 7 (ADR 0018): provider on every call, deferral on the rate-limit signal, the Codex refusal, fake windows. */
const handoff: TaskHandoff = {
  handoffId: 'h',
  organizationId: 'o',
  projectId: 'p',
  taskId: 't',
  fromAgentId: null,
  toAgentId: 'a',
  agentConfigVersionId: 'v',
  objective: 'Build a todo app',
  context: { summary: 'Project: Todo', artifactRefs: [] },
  requiredInputs: {},
  expectedOutput: { schemaId: 'ceo.delegation', schemaVersion: 1 },
  acceptanceCriteria: [],
  limits: { maxIterations: 2, timeoutSeconds: 60, maxTokens: null },
  idempotencyKey: 'task:t',
};
const input = (transport: FakeTransport, overrides: Partial<RunAgentTaskInput> = {}): RunAgentTaskInput => ({
  handoff,
  role: 'CEO',
  systemInstructions: 'x',
  model: 'gpt-5.6-terra',
  provider: 'openai',
  transport,
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  ...overrides,
});
const once = (reply: FakeReply) => () => reply;

describe('Phase 7 runtime', () => {
  it('records the provider on every call; a Codex call has no cost (null, never 0)', async () => {
    const transport = new FakeTransport();
    const result = await runAgentTask(input(transport));
    expect(result.status).toBe('succeeded');
    expect(result.calls[0]).toMatchObject({ provider: 'openai', costUsd: null });
    expect(transport.requests[0]?.provider).toBe('openai');
    expect(result.events.find((e) => e.type === 'model.call')?.payload).toMatchObject({ provider: 'openai' });
  });

  it('ends deferred, never failed, on the rate-limit signal, with the window and reset (REQ-45)', async () => {
    const resetsAt = new Date(Date.now() + 7_200_000);
    const transport = new FakeTransport({ respond: once({ kind: 'rate_limited', window: 'five_hour', resetsAt }) });
    const result = await runAgentTask(input(transport, { provider: 'anthropic', model: 'claude-haiku-5-5' }));
    expect(result).toMatchObject({
      status: 'deferred',
      failure: { category: 'provider_rate_limited', retryable: true },
      deferral: { provider: 'anthropic', window: 'five_hour', resetsAt },
    });
    expect(result.calls).toHaveLength(0);
    const event = result.events.find((e) => e.type === 'model.result');
    expect(event?.payload).toMatchObject({ rateLimited: true, provider: 'anthropic', window: 'five_hour', resetsAt: resetsAt.toISOString() });
  });

  it('keeps the calls already made when a later call is rate limited', async () => {
    const transport = new FakeTransport({ respond: (_r, i) => (i === 0 ? { kind: 'invalid' } : { kind: 'rate_limited' }) });
    const result = await runAgentTask(input(transport));
    expect(result.status).toBe('deferred');
    expect(result.calls).toHaveLength(1);
  });

  it('fails a Codex call given a workspace as a non-retryable policy_violation, without a model call (A-1)', async () => {
    const transport = new FakeTransport();
    const result = await runAgentTask(input(transport, { workspace: { dir: '/tmp/ws', mode: 'read' } }));
    expect(result).toMatchObject({ status: 'failed', failure: { category: 'policy_violation', retryable: false } });
    expect(result.calls).toHaveLength(0);
  });

  it('fakes both providers: a window snapshot per call, an exhausted window, and a scripted rate limit (REQ-30)', async () => {
    const seen: WindowObservation[][] = [];
    const transport = new FakeTransport({ onWindows: (o) => seen.push(o), usage: parseFakeUsage('openai:exhausted:120,anthropic:rate_limited_once:90') });
    expect((await runAgentTask(input(transport))).status).toBe('succeeded');
    expect(seen[0]?.map((o) => [o.provider, o.window, o.utilization])).toEqual([
      ['openai', 'five_hour', 1],
      ['openai', 'seven_day', 0.09],
    ]);
    const resetIn = (seen[0]?.[0]?.resetsAt.getTime() ?? 0) - Date.now();
    expect(resetIn).toBeGreaterThan(100_000);
    expect(resetIn).toBeLessThanOrEqual(120_000);
    const claude = { provider: 'anthropic' as const, model: 'claude-haiku-5-5' };
    expect((await runAgentTask(input(transport, claude))).status).toBe('deferred');
    expect(seen[1]?.[0]).toMatchObject({ provider: 'anthropic', window: 'five_hour', limited: true, status: 'rejected' });
    expect((await runAgentTask(input(transport, claude))).status).toBe('succeeded');
    expect(seen[2]?.[0]).toMatchObject({ provider: 'anthropic', utilization: 0.1, limited: false, status: 'allowed' });
  });

  it('refuses unknown fake usage scripts', () => {
    expect(() => parseFakeUsage('gemini:exhausted')).toThrow();
    expect(() => parseFakeUsage('openai:sometimes')).toThrow();
    expect(() => parseFakeUsage('openai:exhausted:0')).toThrow();
    expect(parseFakeUsage('')).toEqual({});
  });
});
