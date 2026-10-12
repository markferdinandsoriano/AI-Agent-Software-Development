import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { outputJsonSchema } from '@aico/shared';
import { TransportError } from '../types.ts';
import type { WindowObservation } from '../types.ts';
import { buildClaudeArgs, ClaudeCliTransport, cliEnvironment } from './claude-cli.ts';
import { parseClaudeRateLimitEvent } from './claude-stream.ts';
import { parseClaudeEnvelope, parseClaudeResult } from './envelope.ts';

// Envelopes recorded from the real `claude` CLI v2.1.296 on 2026-10-10: one claude-haiku-5-5 call with a
// two-field schema ($0.0002665), and an unknown-model error (no cost). Phase 7: `claude-cli-stream-hi.jsonl` is one real
// `claude -p --output-format stream-json --verbose --model claude-haiku-5-5 --max-turns 1 "hi"` stream recorded on
// 2026-10-11 (session ids, paths, hook and plugin details removed; reply text replaced). Automated tests never call the CLI.
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const successEnvelope = readFileSync(path.join(fixtures, 'claude-cli-success.json'), 'utf8');
const errorEnvelope = readFileSync(path.join(fixtures, 'claude-cli-error-unknown-model.json'), 'utf8');
const fakeCliSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../test/fake-cli/record-and-reply.mjs');

const streamFixture = readFileSync(path.join(fixtures, 'claude-cli-stream-hi.jsonl'), 'utf8');
const RECORDED_AT = new Date('2026-10-11T13:16:17.000Z');

/** The recorded stream with every `resetsAt` moved so it is the same distance from `now` as at recording time. */
function shiftedStream(text: string, now = new Date()): string {
  const shift = Math.round((now.getTime() - RECORDED_AT.getTime()) / 1000);
  return text.replace(/"resetsAt":(\d+)/g, (_m, value: string) => `"resetsAt":${Number(value) + shift}`);
}

const nowSeconds = () => Math.floor(Date.now() / 1000);
const rateLimitLine = (info: Record<string, unknown>) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info, uuid: 'x', session_id: 'x' });
const windowsInfo = (five: number, seven: number, extra: Record<string, unknown> = {}) => ({
  status: 'allowed',
  resetsAt: nowSeconds() + 3600,
  rateLimitType: 'five_hour',
  overageStatus: 'rejected',
  isUsingOverage: false,
  unifiedWindows: { five_hour: { utilization: five, resetsAt: nowSeconds() + 3600 }, seven_day: { utilization: seven, resetsAt: nowSeconds() + 86_400 } },
  ...extra,
});
/** A stream-json run: init, a window report, then the result event (the former single envelope). */
function stream(envelope: string, info: Record<string, unknown> | null = windowsInfo(0.01, 0.1)): string {
  const lines = [JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5', session_id: 'x' })];
  if (info) lines.push(rateLimitLine(info));
  lines.push(JSON.stringify({ type: 'result', ...JSON.parse(envelope) }));
  return `${lines.join('\n')}\n`;
}

function fakeCli(mode: string, stdout = stream(successEnvelope)): { cliPath: string; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'aico-fake-cli-'));
  const cliPath = path.join(dir, 'claude');
  copyFileSync(fakeCliSource, cliPath);
  writeFileSync(path.join(dir, 'mode.txt'), mode);
  writeFileSync(path.join(dir, 'stdout.txt'), stdout);
  return { cliPath, dir };
}

function collector(): { sink: (o: WindowObservation[]) => void; seen: WindowObservation[][] } {
  const seen: WindowObservation[][] = [];
  return { sink: (o) => seen.push(o), seen };
}

function record(dir: string): { argv: string[]; cwd: string; cwdEntries: string[]; env: Record<string, string>; stdin: string } {
  return JSON.parse(readFileSync(path.join(dir, 'record.json'), 'utf8'));
}

const schema = outputJsonSchema('ceo.delegation');
const request = (overrides: Partial<Parameters<ClaudeCliTransport['generate']>[0]> = {}) => ({
  model: 'claude-haiku-5-5',
  system: 'You are the CEO.',
  prompt: 'Plan this: $(rm -rf /) `whoami` "quotes"',
  outputJsonSchema: schema,
  outputSchemaId: 'ceo.delegation' as const,
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  ...overrides,
});

describe('parseClaudeEnvelope', () => {
  it('parses the recorded success envelope', () => {
    const parsed = parseClaudeEnvelope(successEnvelope);
    expect(parsed.output).toEqual({ word: 'ok', n: 7 });
    expect(parsed.usage).toEqual({ inputTokens: 2, outputTokens: 73, cacheReadTokens: 0, cacheWriteTokens: 1149 });
    expect(parsed.costUsd).toBe('0.000267');
    expect(parsed.stopReason).toBe('tool_use');
    expect(parsed.rawText).toBe('{"word":"ok","n":7}');
  });

  it('treats the recorded error envelope as a model_error and keeps its usage', () => {
    const error = (() => {
      try {
        parseClaudeEnvelope(errorEnvelope);
      } catch (caught) {
        return caught;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(TransportError);
    expect(error).toMatchObject({ category: 'model_error', costUsd: '0.000000' });
    expect((error as TransportError).message).not.toContain('claude-nonexistent');
  });

  it('rejects non-JSON and an envelope without structured_output', () => {
    expect(() => parseClaudeEnvelope('nope')).toThrow(TransportError);
    const noOutput = JSON.parse(successEnvelope) as Record<string, unknown>;
    delete noOutput.structured_output;
    expect(() => parseClaudeEnvelope(JSON.stringify(noOutput))).toThrow(/structured output/i);
  });
});

describe('buildClaudeArgs', () => {
  it('passes exactly the spec flags: stream-json with --verbose, and no spend cap (Phase 7)', () => {
    expect(buildClaudeArgs({ model: 'claude-haiku-5-5', system: 'S', outputJsonSchema: { type: 'object' } })).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--model',
      'claude-haiku-5-5',
      '--system-prompt',
      'S',
      '--json-schema',
      '{"type":"object"}',
      '--tools',
      '',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--no-session-persistence',
    ]);
    for (const mode of [undefined, 'read', 'edit'] as const) {
      const args = buildClaudeArgs({ model: 'm', system: 'S', outputJsonSchema: {}, ...(mode ? { workspace: { dir: '/w', mode } } : {}) });
      expect(args).not.toContain('--max-budget-usd');
      expect(args).not.toContain('--add-dir');
    }
  });
});

describe('cliEnvironment', () => {
  it('passes only the allowlist (no DATABASE_URL, API keys or Claude Code session variables)', () => {
    const env = cliEnvironment({
      PATH: '/bin',
      HOME: '/home/u',
      USER: 'u',
      LANG: 'C.UTF-8',
      TMPDIR: '/tmp',
      CLAUDE_CONFIG_DIR: '/home/u/.claude',
      DATABASE_URL: 'postgres://secret',
      ANTHROPIC_API_KEY: 'sk-secret',
      CLAUDECODE: '1',
      CLAUDE_CODE_SESSION_ID: 'x',
    });
    expect(env).toEqual({
      PATH: '/bin',
      HOME: '/home/u',
      USER: 'u',
      LANG: 'C.UTF-8',
      TMPDIR: '/tmp',
      CLAUDE_CONFIG_DIR: '/home/u/.claude',
    });
  });
});

describe('the recorded stream-json fixture (REQ-28, REQ-32, REQ-58)', () => {
  it('parses its window report into two observations at the recorded values (AC-23)', () => {
    const event = streamFixture
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string })
      .find((e) => e.type === 'rate_limit_event');
    const parsed = parseClaudeRateLimitEvent(event, RECORDED_AT, '2.1.296');
    expect(parsed.kind).toBe('report');
    if (parsed.kind !== 'report') return;
    expect(parsed.rejected).toBeNull();
    expect(parsed.observations).toEqual([
      expect.objectContaining({ provider: 'anthropic', window: 'five_hour', utilization: 0.1, resetsAt: new Date(1791736800 * 1000), status: 'allowed', limited: false, source: 'event', cliVersion: '2.1.296' }),
      expect.objectContaining({ provider: 'anthropic', window: 'seven_day', utilization: 0.12, resetsAt: new Date(1792299600 * 1000), status: 'allowed', limited: false }),
    ]);
    // REQ-56: only the fields we use survive; overage and account details never reach an observation.
    expect(JSON.stringify(parsed.observations)).not.toMatch(/overage|org_level|session/i);
  });

  it('reads the result event like the former envelope: usage and cost (AC-21)', () => {
    const result = streamFixture
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string })
      .find((e) => e.type === 'result');
    // That call had no --json-schema, so it has no structured output: a model_error that keeps its accounting.
    const error = (() => {
      try {
        parseClaudeResult(result);
      } catch (caught) {
        return caught as TransportError;
      }
      return null;
    })();
    expect(error).toMatchObject({ category: 'model_error', costUsd: '0.004025', usage: { inputTokens: 2, outputTokens: 62, cacheReadTokens: 10977, cacheWriteTokens: 19418 } });
  });

  it('ignores unknown events, hook lines and stray non-JSON lines, and stores the window report through the sink', async () => {
    const { cliPath } = fakeCli('ok', `garbage line\n${shiftedStream(streamFixture)}`);
    const { sink, seen } = collector();
    const error = await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, onWindows: sink, cliVersion: '2.1.296' })
      .generate(request())
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ category: 'model_error', message: expect.stringMatching(/no structured output/) });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.map((o) => [o.window, o.utilization])).toEqual([
      ['five_hour', 0.1],
      ['seven_day', 0.12],
    ]);
  });
});

describe('parseClaudeRateLimitEvent (REQ-32, REQ-34)', () => {
  const now = new Date();
  it('marks the window named by rateLimitType limited on a rejection, and keeps a model-scoped name (A-16, edge 12)', () => {
    const parsed = parseClaudeRateLimitEvent(JSON.parse(rateLimitLine(windowsInfo(0.4, 1.02, { status: 'rejected', rateLimitType: 'seven_day_opus' }))), now, null);
    if (parsed.kind !== 'report') throw new Error('expected a report');
    expect(parsed.observations.map((o) => [o.window, o.limited, o.limitType])).toEqual([
      ['five_hour', false, null],
      ['seven_day', true, 'seven_day_opus'],
    ]);
    expect(parsed.rejected).toMatchObject({ provider: 'anthropic', window: 'seven_day', limitType: 'seven_day_opus' });
  });

  it('marks both windows when a rejection names neither', () => {
    const parsed = parseClaudeRateLimitEvent(JSON.parse(rateLimitLine(windowsInfo(1, 1, { status: 'rejected', rateLimitType: undefined }))), now, null);
    if (parsed.kind !== 'report') throw new Error('expected a report');
    expect(parsed.observations.every((o) => o.limited)).toBe(true);
  });

  it('treats allowed_warning as a report, not a rejection (REQ-41)', () => {
    const parsed = parseClaudeRateLimitEvent(JSON.parse(rateLimitLine(windowsInfo(0.95, 0.5, { status: 'allowed_warning' }))), now, null);
    expect(parsed.kind === 'report' && parsed.rejected).toBe(null);
  });

  it('refuses a negative utilization or a reset 30 days ahead or 2 days past (AC-25)', () => {
    const ahead = windowsInfo(0.1, 0.1);
    (ahead.unifiedWindows.seven_day as { resetsAt: number }).resetsAt = nowSeconds() + 30 * 86_400;
    expect(parseClaudeRateLimitEvent(JSON.parse(rateLimitLine(ahead)), now, null).kind).toBe('invalid');
    const past = windowsInfo(0.1, 0.1);
    (past.unifiedWindows.five_hour as { resetsAt: number }).resetsAt = nowSeconds() - 2 * 86_400;
    expect(parseClaudeRateLimitEvent(JSON.parse(rateLimitLine(past)), now, null).kind).toBe('invalid');
    expect(parseClaudeRateLimitEvent(JSON.parse(rateLimitLine(windowsInfo(-0.1, 0.1))), now, null).kind).toBe('invalid');
    expect(parseClaudeRateLimitEvent({ type: 'rate_limit_event', rate_limit_info: { nope: 1 } }, now, null).kind).toBe('invalid');
    expect(parseClaudeRateLimitEvent({ type: 'assistant' }, now, null).kind).toBe('none');
  });
});

describe('ClaudeCliTransport', () => {
  it('spawns without a shell, sends the prompt on stdin from an empty temp dir, records the windows, and removes the dir', async () => {
    const { cliPath, dir } = fakeCli('ok');
    const { sink, seen } = collector();
    const transport = new ClaudeCliTransport({
      cliPath,
      envSource: { PATH: process.env.PATH, HOME: '/home/x', DATABASE_URL: 'postgres://secret', ANTHROPIC_API_KEY: 'sk-secret' },
      onWindows: sink,
      cliVersion: '2.1.296',
    });
    const result = await transport.generate(request());
    expect(result).toMatchObject({ output: { word: 'ok', n: 7 }, costUsd: '0.000267', costSource: 'transport_reported' });
    // AC-21: the stream's result equals the former envelope parse.
    expect(result).toMatchObject(parseClaudeEnvelope(successEnvelope));

    const seenCall = record(dir);
    expect(seenCall.stdin).toBe(request().prompt);
    expect(seenCall.argv).toEqual(buildClaudeArgs({ model: 'claude-haiku-5-5', system: 'You are the CEO.', outputJsonSchema: schema }));
    expect(seenCall.cwdEntries).toEqual([]);
    expect(seenCall.cwd).not.toBe(process.cwd());
    expect(existsSync(seenCall.cwd)).toBe(false);
    expect(seenCall.env.DATABASE_URL).toBeUndefined();
    expect(seenCall.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(seenCall.env.HOME).toBe('/home/x');
    expect(seen.flat().map((o) => [o.window, o.utilization, o.status, o.cliVersion])).toEqual([
      ['five_hour', 0.01, 'allowed', '2.1.296'],
      ['seven_day', 0.1, 'allowed', '2.1.296'],
    ]);
  });

  it('turns a non-zero exit with stderr into a user-safe model_error', async () => {
    const { cliPath } = fakeCli('fail');
    const error = await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } })
      .generate(request())
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ category: 'model_error' });
    expect((error as TransportError).message).not.toContain('secret');
    expect((error as TransportError).detail).toContain('Not logged in');
  });

  it('turns unreadable output into a model_error', async () => {
    const { cliPath } = fakeCli('garbage');
    await expect(new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } }).generate(request())).rejects.toMatchObject(
      { category: 'model_error' },
    );
  });

  it('keeps the usage of an error result', async () => {
    const { cliPath } = fakeCli('exit-1', stream(errorEnvelope));
    await expect(new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } }).generate(request())).rejects.toMatchObject(
      { category: 'model_error', costUsd: '0.000000' },
    );
  });

  it('stops reading and kills the CLI once stdout passes the total cap (REQ-54)', async () => {
    const { cliPath } = fakeCli('flood');
    const transport = new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 200, stdoutLimitBytes: 256 * 1024 });
    const error = await transport.generate(request()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ category: 'model_error', message: expect.stringMatching(/too large/) });
    expect(transport.lastStdoutBytes).toBeLessThanOrEqual(256 * 1024 + 64 * 1024);
  });

  it('skips an oversized line instead of buffering it, and still reads the result (REQ-54)', async () => {
    const big = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(200 * 1024) } });
    const { cliPath } = fakeCli('ok', `${big}\n${stream(successEnvelope)}`);
    const result = await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, lineLimitBytes: 64 * 1024 }).generate(request());
    expect(result.output).toEqual({ word: 'ok', n: 7 });
  });

  it('reports a missing executable as a non-retryable model_error naming the Claude CLI (REQ-23, REQ-29)', async () => {
    await expect(
      new ClaudeCliTransport({ cliPath: '/nonexistent/claude', envSource: { PATH: process.env.PATH } }).generate(request()),
    ).rejects.toMatchObject({ category: 'model_error', retryable: false, message: 'The Claude CLI was not found on the worker host.' });
  });

  it('on timeout sends SIGTERM, then SIGKILL after the grace period', async () => {
    const { cliPath, dir } = fakeCli('hang');
    const started = Date.now();
    const error = await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 200 })
      .generate(request({ timeoutMs: 500 }))
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ category: 'timeout' });
    expect(existsSync(path.join(dir, 'sigterm.txt'))).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(existsSync(record(dir).cwd)).toBe(false);
  });

  it('on abort kills the process and reports aborted', async () => {
    const { cliPath } = fakeCli('hang');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    await expect(
      new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 100 }).generate(
        request({ signal: controller.signal }),
      ),
    ).rejects.toMatchObject({ category: 'aborted' });
  });

  it('kills the whole process group on abort: no grandchild survives (REQ-22)', async () => {
    const { cliPath, dir } = fakeCli('fork-hang');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 400);
    await expect(
      new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 200 }).generate(request({ signal: controller.signal })),
    ).rejects.toMatchObject({ category: 'aborted' });
    const pid = Number(readFileSync(path.join(dir, 'grandchild.pid'), 'utf8'));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('stops at once on a rejected window report and raises rate_limited with its reset (§8.5 rule 1, AC-35)', async () => {
    const reset = nowSeconds() + 7200;
    const { cliPath, dir } = fakeCli('lines-then-hang', `${rateLimitLine(windowsInfo(1, 0.4, { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset }))}\n`);
    const { sink, seen } = collector();
    const started = Date.now();
    const error = (await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 200, onWindows: sink })
      .generate(request({ timeoutMs: 20_000 }))
      .catch((caught: unknown) => caught)) as TransportError;
    expect(error).toMatchObject({ category: 'rate_limited', rateLimit: { provider: 'anthropic', window: 'five_hour', resetsAt: new Date(reset * 1000) } });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(existsSync(path.join(dir, 'sigterm.txt'))).toBe(true);
    expect(seen.flat().find((o) => o.window === 'five_hour')).toMatchObject({ limited: true, status: 'rejected' });
  });

  it('coalesces window reports: 10,000 events give a few sink calls, the latest values, stored at call end (P2)', async () => {
    const lines = [JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-haiku-5-5', session_id: 'x' })];
    for (let i = 0; i < 10_000; i++) lines.push(rateLimitLine(windowsInfo(0.1 + i / 100_000, 0.2)));
    lines.push(JSON.stringify({ type: 'result', ...JSON.parse(successEnvelope) }));
    const { cliPath } = fakeCli('ok', `${lines.join('\n')}\n`);
    const { sink, seen } = collector();
    const result = await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, onWindows: sink }).generate(request());
    expect(result.output).toEqual({ word: 'ok', n: 7 });
    // The first report at once, at most one per second while streaming, and the rest at call end.
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.length).toBeLessThanOrEqual(4);
    for (const batch of seen) expect(new Set(batch.map((o) => `${o.provider}:${o.window}`)).size).toBe(batch.length);
    const last = seen.at(-1) ?? [];
    expect(last.find((o) => o.window === 'five_hour')?.utilization).toBeCloseTo(0.1 + 9_999 / 100_000, 10);
    expect(last.find((o) => o.window === 'seven_day')?.utilization).toBe(0.2);
  });

  it('flushes at once on a rejected report after 10,000 coalesced ones (P2)', async () => {
    const reset = nowSeconds() + 7200;
    const lines: string[] = [];
    for (let i = 0; i < 10_000; i++) lines.push(rateLimitLine(windowsInfo(0.5 + i / 100_000, 0.3)));
    lines.push(rateLimitLine(windowsInfo(1, 0.4, { status: 'rejected', rateLimitType: 'five_hour', resetsAt: reset })));
    const { cliPath } = fakeCli('lines-then-hang', `${lines.join('\n')}\n`);
    const { sink, seen } = collector();
    const error = (await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 200, onWindows: sink })
      .generate(request({ timeoutMs: 20_000 }))
      .catch((caught: unknown) => caught)) as TransportError;
    expect(error.category).toBe('rate_limited');
    expect(seen.length).toBeLessThanOrEqual(5);
    const limitedBatch = seen.findIndex((batch) => batch.some((o) => o.limited));
    expect(limitedBatch).toBeGreaterThanOrEqual(0);
    expect(seen[limitedBatch]?.find((o) => o.window === 'five_hour')).toMatchObject({ limited: true, status: 'rejected', utilization: 1 });
    expect(seen[limitedBatch]?.find((o) => o.window === 'seven_day')).toMatchObject({ utilization: 0.4 });
    // Nothing older is stored after the rejection.
    expect(seen.slice(limitedBatch + 1).flat().filter((o) => o.window === 'five_hour' && !o.limited)).toEqual([]);
  });

  it('treats an error result with status 429 as rate_limited, with the reset of the last window report (§8.5 rule 2)', async () => {
    const limited = JSON.stringify({ ...JSON.parse(errorEnvelope), api_error_status: 429, result: 'Rate limited' });
    const { cliPath } = fakeCli('exit-1', stream(limited, windowsInfo(1, 0.3)));
    const error = (await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } }).generate(request()).catch((caught: unknown) => caught)) as TransportError;
    expect(error.category).toBe('rate_limited');
    expect(error.rateLimit?.window).toBe('five_hour');
    expect(error.rateLimit?.resetsAt).toBeInstanceOf(Date);
    expect(error.usage).toBeDefined();
  });

  it('ignores an unusable window report: no observation, one warning, the call unaffected (AC-25)', async () => {
    const bad = windowsInfo(0.1, 0.1);
    (bad.unifiedWindows.seven_day as { resetsAt: number }).resetsAt = nowSeconds() + 30 * 86_400;
    const { cliPath } = fakeCli('ok', stream(successEnvelope, bad));
    const { sink, seen } = collector();
    const warnings: string[] = [];
    const result = await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, onWindows: sink, onWarning: (message) => warnings.push(message) }).generate(
      request(),
    );
    expect(result.output).toEqual({ word: 'ok', n: 7 });
    expect(seen).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  it('keeps a redacted stdout tail on an unclassified failure near the limit (REQ-57)', async () => {
    const broken = `${rateLimitLine(windowsInfo(0.97, 0.5))}\n{"type":"assistant","note":"token sk-abcdefghijklmnopqrstuvwxyz0123"}\n`;
    const { cliPath } = fakeCli('exit-1', broken);
    const error = (await new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } }).generate(request()).catch((caught: unknown) => caught)) as TransportError;
    expect(error.category).toBe('model_error');
    expect(error.detail).toContain('stdout:');
    expect(error.detail).toContain('[redacted-key]');
    expect(error.detail).not.toContain('sk-abcdefghijklmnopqrstuvwxyz0123');
  });
});
