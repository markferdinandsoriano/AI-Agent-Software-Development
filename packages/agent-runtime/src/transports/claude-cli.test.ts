import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { outputJsonSchema } from '@aico/shared';
import { TransportError } from '../types.ts';
import { buildClaudeArgs, ClaudeCliTransport, cliEnvironment } from './claude-cli.ts';
import { parseClaudeEnvelope } from './envelope.ts';

// Envelopes recorded from the real `claude` CLI v2.1.296 on 2026-10-10: one claude-haiku-5-5 call with a
// two-field schema ($0.0002665), and an unknown-model error (no cost). Automated tests never call the CLI.
const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const successEnvelope = readFileSync(path.join(fixtures, 'claude-cli-success.json'), 'utf8');
const errorEnvelope = readFileSync(path.join(fixtures, 'claude-cli-error-unknown-model.json'), 'utf8');
const fakeCliSource = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../test/fake-cli/record-and-reply.mjs');

function fakeCli(mode: string, envelope = successEnvelope): { cliPath: string; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'aico-fake-cli-'));
  const cliPath = path.join(dir, 'claude');
  copyFileSync(fakeCliSource, cliPath);
  writeFileSync(path.join(dir, 'mode.txt'), mode);
  writeFileSync(path.join(dir, 'envelope.json'), envelope);
  return { cliPath, dir };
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
  maxBudgetUsd: '0.420000',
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
  it('passes exactly the spec flags with the budget cap', () => {
    expect(buildClaudeArgs({ model: 'claude-haiku-5-5', system: 'S', outputJsonSchema: { type: 'object' }, maxBudgetUsd: '0.5' })).toEqual([
      '-p',
      '--output-format',
      'json',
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
      '--max-budget-usd',
      '0.5',
    ]);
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

describe('ClaudeCliTransport', () => {
  it('spawns without a shell, sends the prompt on stdin from an empty temp dir, and removes it afterwards', async () => {
    const { cliPath, dir } = fakeCli('ok');
    const transport = new ClaudeCliTransport({
      cliPath,
      envSource: { PATH: process.env.PATH, HOME: '/home/x', DATABASE_URL: 'postgres://secret' },
    });
    const result = await transport.generate(request());
    expect(result).toMatchObject({ output: { word: 'ok', n: 7 }, costUsd: '0.000267', costSource: 'transport_reported' });

    const seen = record(dir);
    expect(seen.stdin).toBe(request().prompt);
    expect(seen.argv).toEqual(
      buildClaudeArgs({ model: 'claude-haiku-5-5', system: 'You are the CEO.', outputJsonSchema: schema, maxBudgetUsd: '0.420000' }),
    );
    expect(seen.cwdEntries).toEqual([]);
    expect(seen.cwd).not.toBe(process.cwd());
    expect(existsSync(seen.cwd)).toBe(false);
    expect(seen.env.DATABASE_URL).toBeUndefined();
    expect(seen.env.HOME).toBe('/home/x');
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

  it('keeps the usage of an error envelope', async () => {
    const { cliPath } = fakeCli('error-envelope', errorEnvelope);
    await expect(new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } }).generate(request())).rejects.toMatchObject(
      { category: 'model_error', costUsd: '0.000000' },
    );
  });

  it('stops reading and kills the CLI once stdout passes the size limit', async () => {
    const { cliPath } = fakeCli('flood');
    const transport = new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH }, killGraceMs: 200, stdoutLimitBytes: 256 * 1024 });
    const error = await transport.generate(request()).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ category: 'model_error', message: expect.stringMatching(/too large/) });
    expect(transport.lastStdoutBytes).toBeLessThanOrEqual(256 * 1024 + 64 * 1024);
  });

  it('reports a missing executable as a model_error', async () => {
    await expect(
      new ClaudeCliTransport({ cliPath: '/nonexistent/claude', envSource: { PATH: process.env.PATH } }).generate(request()),
    ).rejects.toMatchObject({ category: 'model_error' });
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
});
