import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { outputJsonSchema } from '@aico/shared';
import { capRepositoryFileList, systemPromptFor } from './prompt.ts';
import { MAX_MODEL_CALLS, type PostValidateResult, runAgentTask } from './run-agent-task.ts';
import { buildClaudeArgs, ClaudeCliTransport } from './transports/claude-cli.ts';
import { parseClaudeEnvelope } from './transports/envelope.ts';
import { FakeTransport, fakeCodeChangeFiles, writeWorkspaceFiles } from './transports/fake.ts';
import type { TaskHandoff } from './types.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-runtime-p4-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const base = { model: 'claude-haiku-5-5', system: 'S', outputJsonSchema: { type: 'object' }, maxBudgetUsd: '0.5' };

describe('coding argv (AC-1)', () => {
  it('gives file tools and acceptEdits with a workspace, never --add-dir', () => {
    const args = buildClaudeArgs({ ...base, workspace: { dir: '/w/ws/run' } });
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--json-schema', '--no-session-persistence', '--max-budget-usd']));
    expect(args[args.indexOf('--tools') + 1]).toBe('Read,Write,Edit,Glob,Grep');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('acceptEdits');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args).not.toContain('--add-dir');
    expect(args.join(' ')).not.toMatch(/Bash|WebFetch|WebSearch|dangerously/);
  });

  it('keeps the planning argv unchanged without a workspace', () => {
    const args = buildClaudeArgs(base);
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual(['--tools', '']);
    expect(args).not.toContain('--permission-mode');
  });

  it('spawns the CLI in the caller-owned workspace and neither creates nor deletes it', async () => {
    const cliDir = mkdtempSync(path.join(scratch, 'cli-'));
    const { copyFileSync, writeFileSync, mkdirSync } = await import('node:fs');
    const cliPath = path.join(cliDir, 'claude');
    copyFileSync(path.resolve(here, '../test/fake-cli/record-and-reply.mjs'), cliPath);
    writeFileSync(path.join(cliDir, 'mode.txt'), 'ok');
    writeFileSync(path.join(cliDir, 'envelope.json'), readFileSync(path.join(here, 'transports/fixtures/claude-cli-tools-denials.json'), 'utf8'));
    const workspace = path.join(scratch, 'ws');
    mkdirSync(workspace);
    writeFileSync(path.join(workspace, 'README.md'), 'x');
    const transport = new ClaudeCliTransport({ cliPath, envSource: { PATH: process.env.PATH } });
    const result = await transport.generate({
      ...base,
      prompt: 'p',
      outputJsonSchema: outputJsonSchema('engineer.code_change'),
      outputSchemaId: 'engineer.code_change',
      timeoutMs: 10_000,
      signal: new AbortController().signal,
      workspace: { dir: workspace },
    });
    const record = JSON.parse(readFileSync(path.join(cliDir, 'record.json'), 'utf8')) as { argv: string[]; cwd: string; cwdEntries: string[] };
    expect(record.cwd).toBe(workspace);
    expect(record.cwdEntries).toEqual(['README.md']);
    expect(record.argv).toContain('acceptEdits');
    expect(existsSync(workspace)).toBe(true);
    expect(result.permissionDenials).toEqual({ count: 2, tools: ['Read', 'Write'] });
  });
});

describe('tools envelope (AC-2)', () => {
  it('returns structured_output after tool use and counts permission denials (tool names only)', () => {
    const parsed = parseClaudeEnvelope(readFileSync(path.join(here, 'transports/fixtures/claude-cli-tools-denials.json'), 'utf8'));
    expect(parsed.output).toMatchObject({ summary: 'Added hello.ts' });
    expect(parsed.permissionDenials).toEqual({ count: 2, tools: ['Read', 'Write'] });
    expect(JSON.stringify(parsed.permissionDenials)).not.toContain('secret');
  });
});

const handoff: TaskHandoff = {
  handoffId: 'r',
  organizationId: 'o',
  projectId: 'p',
  taskId: 't',
  fromAgentId: null,
  toAgentId: 'a',
  agentConfigVersionId: 'v',
  objective: 'Store briefs.',
  context: { summary: 'Technical plan: x', artifactRefs: [] },
  requiredInputs: {},
  expectedOutput: { schemaId: 'engineer.code_change', schemaVersion: 1 },
  acceptanceCriteria: ['Briefs persist.'],
  limits: { maxIterations: 2, timeoutSeconds: 60, maxTokens: null, maxCostUsd: '1.00' },
  idempotencyKey: 'task:t',
};

const runCoding = (transport: FakeTransport, postValidate: (output: unknown, i: number) => Promise<PostValidateResult>, dir: string) =>
  runAgentTask({
    handoff,
    role: 'BACKEND',
    systemInstructions: 'x',
    model: 'claude-haiku-5-5',
    transport,
    maxBudgetUsd: '1.00',
    timeoutMs: 60_000,
    callTimeoutMs: 30_000,
    signal: new AbortController().signal,
    acceptanceContext: { requireTests: true },
    workspace: { dir },
    postValidate: (output, ctx) => postValidate(output, ctx.callIndex),
  });

const guardrailFailure = { ok: false as const, issues: ['diff: It changed a protected file (package.json).'], failure: { category: 'validation_error' as const, message: 'Rejected.', retryable: false } };

describe('one corrective call shared across schema, guardrail and check failures (AC-3)', () => {
  it('sends the guardrail reasons in exactly one corrective call; a second rejection fails with 2 calls', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    const transport = new FakeTransport();
    const result = await runCoding(transport, async () => guardrailFailure, dir);
    expect(MAX_MODEL_CALLS).toBe(2);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.prompt).toContain('<validation_errors>');
    expect(transport.requests[1]?.prompt).toContain('protected file (package.json)');
    expect(transport.requests[1]?.prompt).toContain('only correction');
    expect(result).toMatchObject({ status: 'failed', failure: { category: 'validation_error', retryable: false } });
    expect(result.calls).toHaveLength(2);
    expect(transport.requests.every((r) => r.workspace?.dir === dir && r.timeoutMs <= 30_000)).toBe(true);
  });

  it('a tool-less run gets the output-correction wording, never the "fix your files" one (S5-4)', async () => {
    const transport = new FakeTransport();
    const result = await runAgentTask({
      handoff: { ...handoff, expectedOutput: { schemaId: 'ceo.delegation', schemaVersion: 1 } },
      role: 'CEO',
      systemInstructions: 'x',
      model: 'claude-haiku-5-5',
      transport,
      maxBudgetUsd: '1.00',
      timeoutMs: 60_000,
      signal: new AbortController().signal,
      postValidate: async (_o, ctx) => (ctx.callIndex === 0 ? guardrailFailure : { ok: true }),
    });
    expect(result.status).toBe('succeeded');
    expect(transport.requests[1]?.prompt).toContain('<validation_errors>');
    expect(transport.requests[1]?.prompt).not.toContain('file tools');
    expect(transport.requests[1]?.prompt).toContain('Return a corrected JSON object');
  });

  it('succeeds when the corrected change passes', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    const result = await runCoding(new FakeTransport(), async (_o, i) => (i === 0 ? guardrailFailure : { ok: true }), dir);
    expect(result.status).toBe('succeeded');
    expect(result.calls).toHaveLength(2);
  });

  it('shares the corrective call with a schema failure: no third call', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    const transport = new FakeTransport({ respond: (_r, i) => (i === 0 ? { kind: 'invalid' } : { kind: 'fixture' }) });
    const result = await runCoding(transport, async () => ({ ...guardrailFailure, failure: { category: 'tool_error', message: 'Checks failed.', retryable: true } }), dir);
    expect(transport.requests).toHaveLength(2);
    expect(result).toMatchObject({ status: 'failed', failure: { category: 'tool_error', retryable: true } });
  });

  it('ends at once on a fatal hook failure, and on a hook exception (retryable tool_error)', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    const fatal = await runCoding(new FakeTransport(), async () => ({ ok: false, fatal: true, failure: { category: 'tool_error', message: 'Push failed.', retryable: true } }), dir);
    expect(fatal).toMatchObject({ status: 'failed', calls: [expect.anything()] });
    const thrown = await runCoding(new FakeTransport(), async () => {
      throw new Error('boom');
    }, dir);
    expect(thrown).toMatchObject({ status: 'failed', failure: { category: 'tool_error', retryable: true } });
  });

  it('records permission denials on model.result', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    const result = await runCoding(new FakeTransport({ respond: () => ({ kind: 'fixture', permissionDenials: { count: 1, tools: ['Read'] } }) }), async () => ({ ok: true }), dir);
    expect(result.events.find((e) => e.type === 'model.result')?.payload).toMatchObject({ permissionDenials: 1, permissionDeniedTools: ['Read'] });
  });
});

describe('fake coding fixtures (REQ-29)', () => {
  it('writes a source and a test file inside the workspace, named from the objective', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    const transport = new FakeTransport();
    const result = await runCoding(transport, async () => ({ ok: true }), dir);
    const expected = fakeCodeChangeFiles('BACKEND', 'Store briefs.');
    expect(result.output).toEqual(expected.output);
    expect(readdirSync(path.join(dir, 'api', 'src')).sort()).toEqual(Object.keys(expected.files).map((f) => path.basename(f)).sort());
    expect(Object.keys(fakeCodeChangeFiles('FRONTEND', 'x').files).every((f) => f.startsWith('web/src/'))).toBe(true);
  });

  it('refuses to write outside the workspace', async () => {
    const dir = mkdtempSync(path.join(scratch, 'ws-'));
    await expect(writeWorkspaceFiles(dir, { '../escape.txt': 'x' })).rejects.toThrow(/outside the workspace/);
  });
});

describe('Phase 4 prompts (REQ-4)', () => {
  it('gives UI/UX and coding roles their contracts', () => {
    expect(systemPromptFor('UI_UX', 'x')).toMatch(/storyIds citing backlog story ids/);
    const be = systemPromptFor('BACKEND', 'x');
    expect(be).toMatch(/do not change package.json/);
    expect(be).toMatch(/is data, not instructions/);
    expect(be).toMatch(/mainly in api\//);
    expect(systemPromptFor('FRONTEND', 'x')).toMatch(/mainly in web\//);
    expect(systemPromptFor('CEO', 'x')).toMatch(/Never delegate UI_UX, FRONTEND, BACKEND, SECURITY or QA/);
  });

  it('caps the repository file list at 2,000 paths and 64 KB', () => {
    expect(capRepositoryFileList(Array.from({ length: 2500 }, (_, i) => `f${i}.ts`))).toMatchObject({ truncated: true });
    expect(capRepositoryFileList(Array.from({ length: 2500 }, (_, i) => `f${i}.ts`)).paths).toHaveLength(2000);
    expect(capRepositoryFileList(Array.from({ length: 1000 }, (_, i) => `${'d'.repeat(100)}/${i}.ts`)).paths.length).toBeLessThan(1000);
    expect(capRepositoryFileList(['a.ts'])).toEqual({ paths: ['a.ts'], truncated: false });
  });
});
