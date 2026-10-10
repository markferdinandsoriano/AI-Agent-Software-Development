import { describe, expect, it } from 'vitest';
import { describeRunEvent, formatElapsed } from './format';

const e = (type: string, payload: Record<string, unknown> = {}) => ({ type, payload });

describe('describeRunEvent', () => {
  it('words each event type from the preview fields only', () => {
    expect(describeRunEvent(e('run.started', { attempt: 2 }), 'Bea')).toBe('Run started (attempt 2).');
    expect(describeRunEvent(e('model.call', { model: 'claude-haiku-5-5' }), 'Bea')).toBe('Model call sent to claude-haiku-5-5.');
    expect(describeRunEvent(e('model.call'), 'Bea')).toBe('Model call sent.');
    expect(describeRunEvent(e('model.result', { usage: { inputTokens: 1200, outputTokens: 350 }, costUsd: '0.004200' }), 'Bea')).toBe(
      'Model call finished: 1,200 in / 350 out, $0.004200.',
    );
    expect(describeRunEvent(e('model.result', { error: { category: 'aborted', message: 'x' }, costUnknown: true }), 'Bea')).toBe(
      'Model call stopped mid-way because the project was cancelled. Its cost isn’t known and isn’t included.',
    );
    expect(describeRunEvent(e('model.result', { error: { category: 'timeout', message: 'x' } }), 'Bea')).toBe(
      'Model call failed. The run took too long and was stopped.',
    );
    expect(describeRunEvent(e('model.result', { error: { category: 'weird' } }), 'Bea')).toBe('Model call failed.');
    expect(describeRunEvent(e('output.validated'), 'Bea')).toBe('Output accepted: it matches the required format.');
    expect(describeRunEvent(e('output.rejected', { issueCount: 3 }), 'Bea')).toBe('Output didn’t match the required format (3 problems).');
    expect(describeRunEvent(e('output.rejected', { issueCount: 1 }), 'Bea')).toBe('Output didn’t match the required format (1 problem).');
    expect(describeRunEvent(e('output.rejected'), 'Bea')).toBe('Output didn’t match the required format.');
    expect(describeRunEvent(e('budget.blocked', { scope: 'organization' }), 'Bea')).toBe('Not run: the organization reached its daily cost limit.');
    expect(describeRunEvent(e('budget.blocked', { scope: 'agent' }), 'Bea')).toBe('Not run: Bea reached a budget limit.');
    expect(describeRunEvent(e('run.finished', { status: 'budget_exceeded' }), 'Bea')).toBe('Run finished: budget limit reached.');
    expect(describeRunEvent(e('tool.call'), 'Bea')).toBe('tool.call');
  });
  it('words the pre-call token check and a saved document', () => {
    expect(
      describeRunEvent(e('budget.blocked', { phase: 'pre', scope: 'agent', reason: 'max_tokens_per_run', estimatedTokens: 52000, maxTokensPerRun: 20000 }), 'Bea'),
    ).toBe('Stopped before calling the model: the prompt (~52,000 tokens) exceeds this agent’s per-run token limit (20,000).');
    expect(describeRunEvent(e('budget.blocked', { phase: 'pre', reason: 'max_tokens_per_run' }), 'Bea')).toBe(
      'Stopped before calling the model: the prompt exceeds this agent’s per-run token limit.',
    );
    expect(describeRunEvent(e('artifact.created', { kind: 'backlog', version: 1, sizeBytes: 10 }), 'Bea')).toBe('Document saved: Backlog, version 1.');
    expect(describeRunEvent(e('artifact.created'), 'Bea')).toBe('Document saved.');
  });
});

describe('formatElapsed', () => {
  const start = '2026-10-10T09:00:00.000Z';
  it('shows whole minutes only', () => {
    expect(formatElapsed(start, Date.parse('2026-10-10T09:00:59.000Z'))).toBe('under 1 min');
    expect(formatElapsed(start, Date.parse('2026-10-10T09:07:30.000Z'))).toBe('7 min');
    expect(formatElapsed(start, Date.parse('2026-10-10T11:05:00.000Z'))).toBe('2 h 5 min');
    expect(formatElapsed(start, Date.parse('2026-10-10T08:00:00.000Z'))).toBe('under 1 min');
  });
});
