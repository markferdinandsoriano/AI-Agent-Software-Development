import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_OUTPUT_SCHEMAS, AGENT_ROLES, type AgentOutputSchemaId, outputJsonSchema, ROLE_OUTPUT_SCHEMA_IDS } from '@aico/shared';
import type { TransportError, WindowObservation } from '../types.ts';
import {
  buildCodexArgs,
  CODEX_FORBIDDEN_FLAGS,
  CodexCliTransport,
  codexEnvironment,
  sanitizeCodexCatalog,
  tomlString,
} from './codex-cli.ts';
import { codexOutputSchema, isCodexCompatibleSchema, stripOptionalNulls } from './codex-schema.ts';
import { applyCodexEvent, newCodexCallState } from './codex-stream.ts';
import { buildCodexAppServerArgs, CodexRateLimitReader, parseCodexRateLimits } from './codex-rate-limits.ts';

/**
 * P1 (analysis §8.4) and the parser tests. The Codex fixtures are SYNTHETIC (each stream's first line says so): built
 * from the documented 0.154.0 shapes without a real model call; the master records real ones later (REQ-58).
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, 'fixtures');
const fakeCliSource = path.resolve(here, '../../test/fake-cli/record-and-reply.mjs');
const FIXTURE_BASE = 1791720000; // 2026-10-11T12:00:00Z, the fixtures' time origin

/** A fixture stream with its `resets_at` values moved so they are as far from now as from the fixture's origin. */
function fixture(name: string, now = new Date()): string {
  const shift = Math.round(now.getTime() / 1000) - FIXTURE_BASE;
  return readFileSync(path.join(fixtures, name), 'utf8').replace(/"resets_at":(\d+)/g, (_m, v: string) => `"resets_at":${Number(v) + shift}`);
}

function fakeCodex(mode: string, stdout: string, answer: string | null): { cliPath: string; dir: string; home: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'aico-fake-codex-'));
  const cliPath = path.join(dir, 'codex');
  copyFileSync(fakeCliSource, cliPath);
  writeFileSync(path.join(dir, 'mode.txt'), mode);
  writeFileSync(path.join(dir, 'stdout.txt'), stdout);
  if (answer !== null) writeFileSync(path.join(dir, 'answer.txt'), answer);
  const home = path.join(dir, 'codex-home');
  mkdirSync(home);
  return { cliPath, dir, home };
}

interface Recorded {
  argv: string[];
  cwd: string;
  cwdEntries: string[];
  env: Record<string, string>;
  stdin: string;
  schema: Record<string, unknown> | null;
  catalog: { models: Record<string, unknown>[] } | null;
}
const recorded = (dir: string): Recorded => JSON.parse(readFileSync(path.join(dir, 'record.json'), 'utf8')) as Recorded;

const schema = outputJsonSchema('ceo.delegation');
const answer = JSON.stringify({ summary: 'Plan', delegations: [] });
const request = (overrides: Partial<Parameters<CodexCliTransport['generate']>[0]> = {}) => ({
  model: 'gpt-5.6-terra',
  system: 'You are the CEO.\n"Quoted" 123',
  prompt: 'Plan this: $(rm -rf /) `whoami`',
  outputJsonSchema: schema,
  outputSchemaId: 'ceo.delegation' as const,
  provider: 'openai' as const,
  timeoutMs: 10_000,
  signal: new AbortController().signal,
  ...overrides,
});

function collector(): { sink: (o: WindowObservation[]) => void; seen: WindowObservation[][] } {
  const seen: WindowObservation[][] = [];
  return { sink: (o) => seen.push(o), seen };
}

describe('buildCodexArgs (P1, REQ-18, REQ-25, REQ-26)', () => {
  const input = { model: 'gpt-5.6-terra', system: 'S', cwd: '/w/run', schemaPath: '/io/schema.json', outputPath: '/io/last-message.json', catalogPath: '/io/catalog.json' };

  it('is exactly the reviewed planning argv', () => {
    expect(buildCodexArgs(input)).toEqual([
      'exec',
      '--json',
      '-m',
      'gpt-5.6-terra',
      '--sandbox',
      'read-only',
      '-C',
      '/w/run',
      '--skip-git-repo-check',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--output-schema',
      '/io/schema.json',
      '-o',
      '/io/last-message.json',
      '-c',
      'approval_policy="never"',
      '-c',
      'project_doc_max_bytes=0',
      '-c',
      'include_apps_instructions=false',
      '-c',
      'include_collaboration_mode_instructions=false',
      '-c',
      'include_permissions_instructions=false',
      '-c',
      'include_environment_context=false',
      '-c',
      'skills.include_instructions=false',
      '-c',
      'skills.bundled.enabled=false',
      '-c',
      'web_search="disabled"',
      '-c',
      'check_for_update_on_startup=false',
      '-c',
      'analytics.enabled=false',
      '-c',
      'shell_environment_policy.inherit="core"',
      '-c',
      'model_catalog_json="/io/catalog.json"',
      '-c',
      'developer_instructions="S"',
      '--disable',
      'apps',
      '--disable',
      'plugins',
      '--disable',
      'multi_agent',
      '--disable',
      'skill_search',
      '--disable',
      'browser_use',
      '--disable',
      'computer_use',
      '--disable',
      'image_generation',
      '--disable',
      'hooks',
      '--disable',
      'memories',
      '--disable',
      'goals',
      '--disable',
      'tool_suggest',
      '--disable',
      'remote_plugin',
      '--disable',
      'in_app_browser',
      '--disable',
      'code_mode_host',
      '--disable',
      'view_image',
      '--disable',
      'sleep_tool',
      '--disable',
      'shell_snapshot',
      '--disable',
      'workspace_dependencies',
      '--disable',
      'shell_tool',
      '--disable',
      'unified_exec',
      '-',
    ]);
  });

  it('never passes a forbidden flag and never a write sandbox', () => {
    const args = buildCodexArgs(input);
    for (const flag of CODEX_FORBIDDEN_FLAGS) expect(args).not.toContain(flag);
    expect(args.join(' ')).not.toMatch(/danger|workspace-write|--add-dir|--profile/);
  });

  it('encodes the system prompt as a TOML string so it never parses as another type', () => {
    expect(tomlString('true')).toBe('"true"');
    expect(tomlString('a\n"b"')).toBe('"a\\n\\"b\\""');
    expect(tomlString('x\uD800y')).toBe('"x�y"');
  });

  it('escapes every control character, U+007F and the C1 range included (S6)', () => {
    expect(tomlString('a\u007Fb')).toBe('"a\\u007Fb"');
    for (let code = 0; code <= 0x9f; code++) {
      if (code > 0x1f && code < 0x7f) continue;
      const encoded = tomlString(`x${String.fromCharCode(code)}y`);
      // No raw control character in the encoded value, and it decodes back to the input (TOML and JSON share these escapes).
      expect([...encoded].some((c) => c.charCodeAt(0) <= 0x1f || (c.charCodeAt(0) >= 0x7f && c.charCodeAt(0) <= 0x9f))).toBe(false);
      expect(JSON.parse(encoded)).toBe(`x${String.fromCharCode(code)}y`);
    }
  });

  it('strips the multi-agent mode and the skills, apps and plugins usage instructions from the catalog', () => {
    const sanitized = sanitizeCodexCatalog({ models: [{ slug: 'gpt-5.6-terra', multi_agent_version: 'v2', multi_agent_reasoning_effort: 'xhigh', include_skills_usage_instructions: true, base_instructions: 'b' }] });
    expect(sanitized.models[0]).toEqual({
      slug: 'gpt-5.6-terra',
      base_instructions: 'b',
      include_skills_usage_instructions: false,
      include_apps_usage_instructions: false,
      include_plugin_usage_instructions: false,
    });
    expect(sanitizeCodexCatalog('nope')).toEqual({ models: [] });
  });
});

describe('codexEnvironment (REQ-20)', () => {
  it('passes only the allowlist with a per-call TMPDIR; API keys and DATABASE_URL are withheld', () => {
    expect(
      codexEnvironment(
        {
          PATH: '/bin',
          HOME: '/home/u',
          USER: 'u',
          LANG: 'C.UTF-8',
          TMPDIR: '/tmp',
          CODEX_HOME: '/home/u/.codex',
          OPENAI_API_KEY: 'sk-a',
          CODEX_API_KEY: 'sk-b',
          CODEX_ACCESS_TOKEN: 't',
          DATABASE_URL: 'postgres://secret',
          ANTHROPIC_API_KEY: 'sk-c',
        },
        '/io/tmp',
      ),
    ).toEqual({ PATH: '/bin', HOME: '/home/u', USER: 'u', LANG: 'C.UTF-8', CODEX_HOME: '/home/u/.codex', TMPDIR: '/io/tmp' });
  });
});

describe('Codex strict output schema (REQ-27, AC-20)', () => {
  it('produces a compatible variant of every role schema', () => {
    for (const role of AGENT_ROLES) {
      for (const id of Object.keys(AGENT_OUTPUT_SCHEMAS) as AgentOutputSchemaId[]) {
        let json: object;
        try {
          json = outputJsonSchema(id, role);
        } catch {
          continue;
        }
        expect(isCodexCompatibleSchema(codexOutputSchema(json)), `${role} ${id}`).toBe(true);
      }
    }
    expect(Object.keys(ROLE_OUTPUT_SCHEMA_IDS).length).toBeGreaterThan(0);
  });

  it('makes optional properties required and nullable, and strips those nulls from the answer', () => {
    const original = { type: 'object', properties: { a: { type: 'string', minLength: 1 }, b: { type: 'string' } }, required: ['a'], additionalProperties: false };
    expect(codexOutputSchema(original)).toEqual({
      type: 'object',
      properties: { a: { type: 'string' }, b: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
      required: ['a', 'b'],
      additionalProperties: false,
    });
    expect(stripOptionalNulls({ a: 'x', b: null }, original)).toEqual({ a: 'x' });
    // A null in a required property is left for Zod to reject.
    expect(stripOptionalNulls({ a: null, b: 'y' }, original)).toEqual({ a: null, b: 'y' });
    expect(isCodexCompatibleSchema(original)).toBe(false);
  });
});

describe('Codex JSONL parsing (REQ-21, AC-24, REAL-1)', () => {
  it('maps the recorded 0.154.0 stream: usage from turn.completed, no window report in the stream', () => {
    const state = newCodexCallState();
    for (const line of fixture('codex-cli-0.154.0-exec-success.jsonl').trim().split('\n')) applyCodexEvent(line, state, new Date());
    // input excludes cached input and cache writes; cached input is the cache read.
    expect(state.usage).toEqual({ inputTokens: 3397, outputTokens: 5, cacheReadTokens: 8960, cacheWriteTokens: 0 });
    expect(state).toMatchObject({ errorMessage: null, rateLimit: null, policyViolation: null });
    const written = newCodexCallState();
    applyCodexEvent(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 30, cache_write_input_tokens: 20, output_tokens: 7 } }), written, new Date());
    expect(written.usage).toEqual({ inputTokens: 50, outputTokens: 7, cacheReadTokens: 30, cacheWriteTokens: 20 });
  });

  it('recognizes the usage-limit signal, a reset the error names and a per-model limit (§8.5 rule 3)', () => {
    const now = new Date();
    const state = newCodexCallState();
    for (const line of fixture('codex-cli-synthetic-usage-limit.jsonl', now).trim().split('\n')) applyCodexEvent(line, state, now);
    // The window and the reset come from the account read after the call (REAL-1).
    expect(state.rateLimit).toEqual({ provider: 'openai', window: null, resetsAt: null, limitType: null });
    const perModel = newCodexCallState();
    applyCodexEvent(JSON.stringify({ type: 'error', message: "You've hit your usage limit for gpt-6-astra. Switch to another model now", reset_after_seconds: 600 }), perModel, now);
    expect(perModel.rateLimit).toMatchObject({ limitType: 'gpt-6-astra', window: null });
    expect(perModel.rateLimit?.resetsAt?.getTime()).toBe(now.getTime() + 600_000);
  });
});

describe('Codex account windows (REAL-1: codex app-server account/rateLimits/read)', () => {
  const APP_FIXTURE_BASE = 1791740000; // a time before the recorded resets (5 h and 7 d windows reset after it)
  const appFixture = (now = new Date()) => {
    const raw = JSON.parse(readFileSync(path.join(fixtures, 'codex-cli-0.154.0-app-server-rate-limits.json'), 'utf8')) as { result: unknown };
    const shift = Math.round(now.getTime() / 1000) - APP_FIXTURE_BASE;
    return JSON.parse(JSON.stringify(raw).replace(/"resetsAt":(\d+)/g, (_m, v: string) => `"resetsAt":${Number(v) + shift}`)) as { id: number; result: { rateLimits: Record<string, unknown> } };
  };

  it('maps the recorded 0.154.0 response by window duration, utilization = usedPercent / 100', () => {
    const now = new Date();
    const parsed = parseCodexRateLimits(appFixture(now).result, now, '0.154.0');
    expect(parsed.kind).toBe('ok');
    const observations = parsed.kind === 'ok' ? parsed.observations : [];
    expect(observations.map((o) => [o.provider, o.window, o.utilization, o.limited, o.source])).toEqual([
      ['openai', 'five_hour', 0, false, 'account'],
      ['openai', 'seven_day', 0, false, 'account'],
    ]);
    expect(observations[0]?.resetsAt.getTime()).toBe((1791757928 + Math.round(now.getTime() / 1000) - APP_FIXTURE_BASE) * 1000);
    for (const o of observations) expect(Object.keys(o).sort()).toEqual(['cliVersion', 'limitType', 'limited', 'observedAt', 'provider', 'resetsAt', 'source', 'status', 'utilization', 'window']);
  });

  it('drops account data, ignores unknown durations, never maps by position, refuses out-of-range values', () => {
    const now = new Date();
    const at = (s: number) => Math.round(now.getTime() / 1000) + s;
    const withAccountData = {
      accountId: '00000000-0000-0000-0000-000000000000',
      rateLimitResetCredits: [{ id: 'RESET-CREDIT-ID' }],
      rateLimits: {
        limitId: 'codex',
        planType: 'PLAN-NAME',
        credits: { hasCredits: true, balance: 'CREDIT-BALANCE' },
        primary: { usedPercent: 40, windowDurationMins: 1440, resetsAt: at(3600) },
        secondary: { usedPercent: 20, windowDurationMins: 300, resetsAt: at(3600) },
        rateLimitReachedType: null,
      },
    };
    const parsed = parseCodexRateLimits(withAccountData, now, null);
    expect(parsed).toMatchObject({ kind: 'ok', observations: [{ window: 'five_hour', utilization: 0.2 }] });
    expect(JSON.stringify(parsed)).not.toMatch(/PLAN-NAME|CREDIT|RESET-CREDIT|00000000-0000-0000-0000-000000000000|codex/);
    expect(parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: at(30 * 86_400) } } }, now, null)).toEqual({ kind: 'invalid', reason: 'out-of-range five_hour values' });
    expect(parseCodexRateLimits({ nope: true }, now, null)).toEqual({ kind: 'invalid', reason: 'unexpected rate limits shape' });
  });

  it('marks a window at 100% limited, and for a reached type with none at 100% only the fullest window', () => {
    const now = new Date();
    const at = (s: number) => Math.round(now.getTime() / 1000) + s;
    const full = parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: at(600) }, secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: at(86_400) } } }, now, null);
    expect(full).toMatchObject({ kind: 'ok', observations: [{ window: 'five_hour', limited: true, limitType: null }, { window: 'seven_day', limited: false }] });
    const reached = parseCodexRateLimits(
      { rateLimits: { primary: { usedPercent: 97, windowDurationMins: 300, resetsAt: at(600) }, secondary: { usedPercent: 60, windowDurationMins: 10080, resetsAt: at(86_400) }, rateLimitReachedType: 'rate_limit_reached' } },
      now,
      null,
    );
    expect(reached).toMatchObject({ kind: 'ok', observations: [{ window: 'five_hour', limited: true, limitType: 'rate_limit_reached' }, { window: 'seven_day', limited: false, limitType: null }] });
  });

  it('asks codex app-server with the Codex call’s environment rules, in an empty directory, and kills it after the answer', async () => {
    const { cliPath, dir, home } = fakeCodex('ok', '', null);
    const ioRoot = mkdtempSync(path.join(tmpdir(), 'aico-codex-ioroot-'));
    const tmpRoot = mkdtempSync(path.join(tmpdir(), 'aico-codex-tmproot-'));
    writeFileSync(path.join(dir, 'appserver.json'), JSON.stringify(appFixture()));
    const reader = new CodexRateLimitReader({
      cliPath,
      ioRoot,
      tmpRoot,
      cliVersion: '0.154.0',
      requireCliVersion: '0.154.0',
      envSource: { PATH: process.env.PATH, HOME: '/home/x', CODEX_HOME: home, OPENAI_API_KEY: 'sk-x', CODEX_API_KEY: 'k', CODEX_ACCESS_TOKEN: 't', DATABASE_URL: 'postgres://secret' },
    });
    const observations = await reader.read();
    expect(observations?.map((o) => [o.window, o.utilization, o.cliVersion])).toEqual([
      ['five_hour', 0, '0.154.0'],
      ['seven_day', 0, '0.154.0'],
    ]);
    const call = JSON.parse(readFileSync(path.join(dir, 'appserver-record.json'), 'utf8')) as { argv: string[]; cwd: string; cwdEntries: string[]; env: Record<string, string> };
    expect(call.argv).toEqual(buildCodexAppServerArgs());
    expect(call.argv.slice(0, 3)).toEqual(['app-server', '--listen', 'stdio://']);
    for (const flag of CODEX_FORBIDDEN_FLAGS) expect(call.argv).not.toContain(flag);
    expect(call.cwdEntries).toEqual([]);
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'DATABASE_URL']) expect(call.env[key]).toBeUndefined();
    expect(call.env.CODEX_HOME).toBe(home);
    expect(call.env.TMPDIR?.startsWith(ioRoot)).toBe(true);
    expect(existsSync(path.join(dir, 'appserver-sigterm.txt'))).toBe(true);
    expect(readdirSync(ioRoot)).toEqual([]);
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it('stops a hanging read at once on abort: the group is killed, no observation, no warning (CR-11)', async () => {
    const { cliPath, dir, home } = fakeCodex('ok', '', null);
    writeFileSync(path.join(dir, 'appserver-mode.txt'), 'hang');
    const warnings: string[] = [];
    const reader = new CodexRateLimitReader({ cliPath, timeoutMs: 10_000, killGraceMs: 200, envSource: { PATH: process.env.PATH, CODEX_HOME: home }, onWarning: (m) => warnings.push(m) });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 400);
    const started = Date.now();
    expect(await reader.read(controller.signal)).toBeNull();
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(existsSync(path.join(dir, 'appserver-sigterm.txt'))).toBe(true);
    expect(warnings).toEqual([]);
    // Already aborted: nothing is spawned.
    const calls = readFileSync(path.join(dir, 'appserver-calls.txt'), 'utf8');
    expect(await reader.read(controller.signal)).toBeNull();
    expect(readFileSync(path.join(dir, 'appserver-calls.txt'), 'utf8')).toBe(calls);
  });

  it('degrades to no observation on a timeout, an error, garbage or an unverified version, warning once without content', async () => {
    for (const mode of ['hang', 'error', 'garbage'] as const) {
      const { cliPath, dir, home } = fakeCodex('ok', '', null);
      writeFileSync(path.join(dir, 'appserver-mode.txt'), mode);
      const warnings: [string, Record<string, unknown>][] = [];
      const reader = new CodexRateLimitReader({ cliPath, timeoutMs: 800, killGraceMs: 200, envSource: { PATH: process.env.PATH, CODEX_HOME: home }, onWarning: (m, f) => warnings.push([m, f]) });
      expect(await reader.read()).toBeNull();
      expect(await reader.read()).toBeNull();
      expect(warnings).toHaveLength(1);
      expect(JSON.stringify(warnings)).not.toMatch(/SECRET/);
      expect(warnings[0]?.[1]).toMatchObject({ provider: 'openai', reason: mode === 'error' ? 'error response' : 'timeout' }) // a non-JSON reply is skipped, so garbage times out;
    }
    const { cliPath, dir, home } = fakeCodex('ok', '', null);
    const gated = new CodexRateLimitReader({ cliPath, cliVersion: '0.155.0', requireCliVersion: '0.154.0', envSource: { PATH: process.env.PATH, CODEX_HOME: home } });
    expect(await gated.read()).toBeNull();
    expect(existsSync(path.join(dir, 'appserver-calls.txt'))).toBe(false);
    expect(await new CodexRateLimitReader({ cliPath: '/nonexistent/codex' }).read()).toBeNull();
  });
});

describe('Codex tool-use refusal (S1)', () => {
  const now = new Date();
  const item = (event: string, type: unknown) => JSON.stringify({ type: event, item: { id: 'item_9', type } });

  it('accepts the model message, reasoning and the CLI error notice', () => {
    const state = newCodexCallState();
    for (const type of ['agent_message', 'reasoning', 'error']) for (const event of ['item.started', 'item.updated', 'item.completed']) applyCodexEvent(item(event, type), state, now);
    expect(state.policyViolation).toBeNull();
  });

  it.each(['command_execution', 'mcp_tool_call', 'file_change', 'web_search', 'todo_list', 'collab_tool_call', 'something_new'])('refuses a %s item', (type) => {
    const state = newCodexCallState();
    applyCodexEvent(item('item.started', type), state, now);
    expect(state.policyViolation).toMatch(new RegExp(`tool use \\(item type ${type}\\)`));
  });

  it('refuses an item without a type, and keeps the first violation', () => {
    const state = newCodexCallState();
    applyCodexEvent(JSON.stringify({ type: 'item.completed', item: { id: 'x' } }), state, now);
    applyCodexEvent(item('item.started', 'command_execution'), state, now);
    expect(state.policyViolation).toMatch(/an item without a type/);
  });

  it('stops the call at the first tool item, kills the group and fails non-retryable policy_violation', async () => {
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: 't' }),
      JSON.stringify({ type: 'turn.started' }),
      item('item.started', 'command_execution'),
      JSON.stringify({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: answer } }),
    ].join('\n');
    const { cliPath, dir, home } = fakeCodex('lines-then-hang', `${lines}\n`, answer);
    const started = Date.now();
    const error = (await new CodexCliTransport({ cliPath, killGraceMs: 200, envSource: { PATH: process.env.PATH, CODEX_HOME: home } })
      .generate(request({ timeoutMs: 20_000 }))
      .catch((caught: unknown) => caught)) as TransportError;
    expect(error).toMatchObject({ category: 'policy_violation', retryable: false, message: expect.stringMatching(/tried to use a tool/) });
    expect(error.detail).toMatch(/item type command_execution/);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(existsSync(path.join(dir, 'sigterm.txt'))).toBe(true);
  });
});

describe('Codex CLI version gate (S1)', () => {
  it('refuses an unverified or undetected version without spawning anything when a version is required', async () => {
    for (const cliVersion of ['0.155.0', null]) {
      const { cliPath, dir, home } = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
      await expect(
        new CodexCliTransport({ cliPath, cliVersion, requireCliVersion: '0.154.0', envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request()),
      ).rejects.toMatchObject({ category: 'policy_violation', retryable: false, message: expect.stringMatching(/WORKER_CODEX_ALLOW_UNVERIFIED_VERSION/) });
      expect(existsSync(path.join(dir, 'record.json'))).toBe(false);
      expect(existsSync(path.join(dir, 'catalog-env.json'))).toBe(false);
    }
  });

  it('runs the verified version, and any version when none is required', async () => {
    for (const options of [{ cliVersion: '0.154.0', requireCliVersion: '0.154.0' }, { cliVersion: '0.155.0', requireCliVersion: null }]) {
      const { cliPath, home } = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
      await expect(new CodexCliTransport({ cliPath, ...options, envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request())).resolves.toMatchObject({
        output: { summary: 'Plan', delegations: [] },
      });
    }
  });
});

describe('CodexCliTransport', () => {
  it('runs a planning call: stdin prompt, worker-owned files outside cwd, sanitized catalog, cost null (AC-14, AC-15)', async () => {
    const { cliPath, dir, home } = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
    const ioRoot = mkdtempSync(path.join(tmpdir(), 'aico-codex-ioroot-'));
    const { sink, seen } = collector();
    const envSource = { PATH: process.env.PATH, HOME: '/home/x', CODEX_HOME: home, OPENAI_API_KEY: 'sk-x', CODEX_API_KEY: 'k', CODEX_ACCESS_TOKEN: 't', DATABASE_URL: 'postgres://secret' };
    const transport = new CodexCliTransport({
      cliPath,
      ioRoot,
      envSource,
      onWindows: sink,
      cliVersion: '0.154.0',
      rateLimitReader: new CodexRateLimitReader({ cliPath, ioRoot, envSource, cliVersion: '0.154.0' }),
    });
    const result = await transport.generate(request());
    expect(result).toMatchObject({ output: { summary: 'Plan', delegations: [] }, costUsd: null, usage: { inputTokens: 3397, outputTokens: 5, cacheReadTokens: 8960, cacheWriteTokens: 0 } });

    const call = recorded(dir);
    expect(call.stdin).toBe(request().prompt);
    expect(call.cwdEntries).toEqual([]);
    expect(existsSync(call.cwd)).toBe(false);
    const schemaPath = call.argv[call.argv.indexOf('--output-schema') + 1] as string;
    const outputPath = call.argv[call.argv.indexOf('-o') + 1] as string;
    for (const file of [schemaPath, outputPath]) {
      expect(path.relative(call.cwd, file).startsWith('..')).toBe(true);
      expect(file.startsWith(ioRoot)).toBe(true);
      expect(existsSync(file)).toBe(false); // deleted after the call
    }
    expect(isCodexCompatibleSchema(call.schema)).toBe(true);
    expect(call.catalog?.models[0]).toMatchObject({ slug: 'gpt-5.6-terra', include_skills_usage_instructions: false });
    expect(call.catalog?.models[0]).not.toHaveProperty('multi_agent_version');
    expect(call.argv).toContain(`developer_instructions=${JSON.stringify(request().system)}`);
    for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'DATABASE_URL']) expect(call.env[key]).toBeUndefined();
    expect(call.env.CODEX_HOME).toBe(home);
    expect(call.env.TMPDIR?.startsWith(ioRoot)).toBe(true);
    // REAL-1: the windows come from codex app-server after the call (the fake's default answer: 17% and 9%).
    expect(seen.flat().map((o) => [o.provider, o.window, o.utilization, o.source])).toEqual([
      ['openai', 'five_hour', 0.17, 'account'],
      ['openai', 'seven_day', 0.09, 'account'],
    ]);
    // Without a reader no window is recorded, and the call is unaffected.
    const bare = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
    const quiet = collector();
    await expect(new CodexCliTransport({ cliPath: bare.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: bare.home }, onWindows: quiet.sink }).generate(request())).resolves.toMatchObject({ output: { summary: 'Plan' } });
    expect(quiet.seen).toEqual([]);
  });

  it('reads the windows after a failed call too, and a reader failure never fails the call (REAL-1)', async () => {
    const failing = fakeCodex('exit-1', fixture('codex-cli-synthetic-unknown-model.jsonl'), null);
    const { sink, seen } = collector();
    await expect(
      new CodexCliTransport({ cliPath: failing.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: failing.home }, onWindows: sink, rateLimitReader: new CodexRateLimitReader({ cliPath: failing.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: failing.home } }) }).generate(request()),
    ).rejects.toMatchObject({ category: 'model_error' });
    expect(seen.flat().map((o) => o.window)).toEqual(['five_hour', 'seven_day']);
    const ok = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
    // CR-11: the reader gets the run's signal.
    let given: AbortSignal | undefined;
    const spy = { read: async (signal?: AbortSignal) => ((given = signal), null) };
    const controller = new AbortController();
    const spied = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
    await new CodexCliTransport({ cliPath: spied.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: spied.home }, rateLimitReader: spy }).generate(request({ signal: controller.signal }));
    expect(given).toBe(controller.signal);
    const broken = { read: async () => Promise.reject(new Error('boom')) };
    await expect(new CodexCliTransport({ cliPath: ok.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: ok.home }, rateLimitReader: broken }).generate(request())).resolves.toMatchObject({ output: { summary: 'Plan' } });
  });

  it('removes the per-call working directory when the I/O directory cannot be created (CR-5)', async () => {
    const { cliPath, dir, home } = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
    const tmpRoot = mkdtempSync(path.join(tmpdir(), 'aico-codex-tmproot-'));
    const notADir = path.join(dir, 'io-is-a-file');
    writeFileSync(notADir, 'x');
    await expect(new CodexCliTransport({ cliPath, tmpRoot, ioRoot: notADir, envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request())).rejects.toThrow();
    expect(readdirSync(tmpRoot)).toEqual([]);
    expect(existsSync(path.join(dir, 'record.json'))).toBe(false);
  });

  it('refuses review and coding calls without spawning anything (A-1, AC-17)', async () => {
    const { cliPath, dir, home } = fakeCodex('ok', '', answer);
    const transport = new CodexCliTransport({ cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: home } });
    const ws = mkdtempSync(path.join(tmpdir(), 'aico-codex-ws-'));
    await expect(transport.generate(request({ workspace: { dir: ws, mode: 'read' } }))).rejects.toMatchObject({ category: 'policy_violation', message: expect.stringMatching(/can’t review code/) });
    await expect(transport.generate(request({ workspace: { dir: ws } }))).rejects.toMatchObject({ category: 'policy_violation', message: expect.stringMatching(/can’t edit code/) });
    expect(existsSync(path.join(dir, 'record.json'))).toBe(false);
    expect(existsSync(path.join(dir, 'catalog-env.json'))).toBe(false);
  });

  it('refuses every call while the login home has a global AGENTS.md (REQ-25), reading only its existence', async () => {
    const { cliPath, dir, home } = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), answer);
    writeFileSync(path.join(home, 'AGENTS.md'), 'CANARY');
    await expect(new CodexCliTransport({ cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request())).rejects.toMatchObject({
      category: 'policy_violation',
      message: expect.stringMatching(/AGENTS\.md/),
    });
    expect(existsSync(path.join(dir, 'record.json'))).toBe(false);
  });

  it('raises rate_limited on the usage-limit signal with the server’s window and reset, marked limited (AC-35, REAL-1)', async () => {
    const { cliPath, dir, home } = fakeCodex('exit-1', fixture('codex-cli-synthetic-usage-limit.jsonl'), null);
    const reset = Math.round(Date.now() / 1000) + 5400;
    writeFileSync(
      path.join(dir, 'appserver.json'),
      JSON.stringify({ id: 2, result: { rateLimits: { primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset }, secondary: { usedPercent: 61, windowDurationMins: 10080, resetsAt: reset + 86_400 }, rateLimitReachedType: 'rate_limit_reached' } } }),
    );
    const { sink, seen } = collector();
    const envSource = { PATH: process.env.PATH, CODEX_HOME: home };
    const error = (await new CodexCliTransport({ cliPath, envSource, onWindows: sink, rateLimitReader: new CodexRateLimitReader({ cliPath, envSource }) })
      .generate(request())
      .catch((caught: unknown) => caught)) as TransportError;
    expect(error).toMatchObject({ category: 'rate_limited', rateLimit: { provider: 'openai', window: 'five_hour', resetsAt: new Date(reset * 1000), limitType: 'rate_limit_reached' } });
    // Codex reports no cost; this stream reported no usage either.
    expect(error.costUsd ?? null).toBeNull();
    expect(seen.flat().find((o) => o.window === 'five_hour')).toMatchObject({ limited: true, source: 'error', utilization: 1, resetsAt: new Date(reset * 1000) });
    expect(seen.flat().find((o) => o.window === 'seven_day')).toMatchObject({ limited: false, source: 'account', utilization: 0.61 });
  });

  it('marks the fullest window limited when Codex refused the call but the server shows none at 100% (REAL-1)', async () => {
    const { cliPath, dir, home } = fakeCodex('exit-1', fixture('codex-cli-synthetic-usage-limit.jsonl'), null);
    const reset = Math.round(Date.now() / 1000) + 600;
    writeFileSync(
      path.join(dir, 'appserver.json'),
      JSON.stringify({ id: 2, result: { rateLimits: { primary: { usedPercent: 98, windowDurationMins: 300, resetsAt: reset }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: reset + 86_400 }, rateLimitReachedType: null } } }),
    );
    const { sink, seen } = collector();
    const envSource = { PATH: process.env.PATH, CODEX_HOME: home };
    const error = (await new CodexCliTransport({ cliPath, envSource, onWindows: sink, rateLimitReader: new CodexRateLimitReader({ cliPath, envSource }) }).generate(request()).catch((caught: unknown) => caught)) as TransportError;
    expect(error.rateLimit).toMatchObject({ window: 'five_hour', resetsAt: new Date(reset * 1000) });
    expect(seen.flat().find((o) => o.window === 'five_hour')).toMatchObject({ limited: true, source: 'error', utilization: 0.98 });
    // Without an account read the window stays unknown (the deferral uses the no-reset delay) and nothing is stored.
    const bare = fakeCodex('exit-1', fixture('codex-cli-synthetic-usage-limit.jsonl'), null);
    const quiet = collector();
    const unknown = (await new CodexCliTransport({ cliPath: bare.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: bare.home }, onWindows: quiet.sink }).generate(request()).catch((caught: unknown) => caught)) as TransportError;
    expect(unknown.rateLimit).toEqual({ provider: 'openai', window: null, resetsAt: null, limitType: null });
    expect(quiet.seen).toEqual([]);
  });

  it('turns an unknown model into a model_error (AC-15)', async () => {
    const { cliPath, home } = fakeCodex('exit-1', fixture('codex-cli-synthetic-unknown-model.jsonl'), null);
    await expect(new CodexCliTransport({ cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request())).rejects.toMatchObject({
      category: 'model_error',
      retryable: true,
    });
  });

  it('turns a missing -o answer or an unparsable one into a model_error (AC-15)', async () => {
    const missing = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), null);
    await expect(new CodexCliTransport({ cliPath: missing.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: missing.home } }).generate(request())).rejects.toMatchObject({
      category: 'model_error',
      message: expect.stringMatching(/no structured output/),
    });
    const garbage = fakeCodex('ok', fixture('codex-cli-0.154.0-exec-success.jsonl'), 'not json');
    await expect(new CodexCliTransport({ cliPath: garbage.cliPath, envSource: { PATH: process.env.PATH, CODEX_HOME: garbage.home } }).generate(request())).rejects.toMatchObject({
      category: 'model_error',
    });
  });

  it('reports a missing executable as a non-retryable model_error naming the Codex CLI (REQ-23, REQ-29)', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'aico-codex-home-'));
    await expect(new CodexCliTransport({ cliPath: '/nonexistent/codex', envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request())).rejects.toMatchObject({
      category: 'model_error',
      retryable: false,
      message: 'The Codex CLI was not found on the worker host.',
    });
  });

  it('kills the whole process group on abort: no grandchild survives (REQ-22, AC-16)', async () => {
    const { cliPath, dir, home } = fakeCodex('fork-hang', '', null);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 500);
    await expect(
      new CodexCliTransport({ cliPath, killGraceMs: 200, envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request({ signal: controller.signal })),
    ).rejects.toMatchObject({ category: 'aborted' });
    const pid = Number(readFileSync(path.join(dir, 'grandchild.pid'), 'utf8'));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('times out with SIGTERM to the group', async () => {
    const { cliPath, dir, home } = fakeCodex('hang', '', null);
    await expect(
      new CodexCliTransport({ cliPath, killGraceMs: 200, envSource: { PATH: process.env.PATH, CODEX_HOME: home } }).generate(request({ timeoutMs: 600 })),
    ).rejects.toMatchObject({ category: 'timeout' });
    expect(existsSync(path.join(dir, 'sigterm.txt'))).toBe(true);
  });
});
