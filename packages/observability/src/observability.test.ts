import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  capEventPayload,
  createLogger,
  EVENT_PAYLOAD_MAX_BYTES,
  newTraceId,
  runLogger,
  summarizeText,
  withSpan,
} from './index.ts';

function capture(): { stream: Writable; lines: () => Record<string, unknown>[] } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  return {
    stream,
    lines: () =>
      chunks
        .join('')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

describe('newTraceId', () => {
  it('returns a W3C trace id (32 lowercase hex, not all zero)', () => {
    const id = newTraceId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).not.toBe('0'.repeat(32));
    expect(newTraceId()).not.toBe(id);
  });
});

describe('createLogger / runLogger', () => {
  it('binds organizationId, runId and traceId to every line', () => {
    const out = capture();
    const logger = createLogger({ name: 'worker', level: 'info', destination: out.stream });
    runLogger(logger, { organizationId: 'org', runId: 'run', traceId: 'trace' }).info('hello');
    expect(out.lines()[0]).toMatchObject({ name: 'worker', organizationId: 'org', runId: 'run', traceId: 'trace', msg: 'hello' });
  });

  it('redacts prompt, brief and output fields', () => {
    const out = capture();
    const logger = createLogger({ name: 'worker', level: 'info', destination: out.stream });
    logger.info({ prompt: 'secret plan', brief: 'b', output: { a: 1 }, system: 's', nested: { prompt: 'p' } }, 'x');
    const line = JSON.stringify(out.lines()[0]);
    expect(line).not.toContain('secret plan');
    expect(out.lines()[0]).toMatchObject({ prompt: '[redacted]', brief: '[redacted]', output: '[redacted]' });
  });

  it('redacts MCP and OAuth credential fields, top level and one level down, but keeps codes and states (C-15)', () => {
    const out = capture();
    const logger = createLogger({ name: 'worker', level: 'info', destination: out.stream });
    const secrets = { token: 'tok-1', accessToken: 'acc-2', refreshToken: 'ref-3', clientSecret: 'cs-4', authorization: 'Bearer auth-5', verifier: 'ver-6', oauthCode: 'code-7' };
    logger.info({ ...secrets, headers: { authorization: 'Bearer nested-8' }, secret: { accessToken: 'nested-9' }, code: 'auth_rejected', state: 'connected' }, 'x');
    const line = JSON.stringify(out.lines()[0]);
    for (const value of [...Object.values(secrets), 'nested-8', 'nested-9']) expect(line).not.toContain(value);
    expect(out.lines()[0]).toMatchObject({ code: 'auth_rejected', state: 'connected', token: '[redacted]' });
  });
});

describe('credential redaction (S5)', () => {
  it('redacts snake_case and camelCase OAuth fields, secrets and bearer tokens at the root, one and two levels down', () => {
    const out = capture();
    const logger = createLogger({ name: 'worker', level: 'info', destination: out.stream });
    const fields = {
      secret: 's-1',
      bearer: 'b-2',
      client_secret: 'cs-3',
      access_token: 'at-4',
      refresh_token: 'rt-5',
      code_verifier: 'cv-6',
      clientSecret: 'cs-7',
      accessToken: 'at-8',
      refreshToken: 'rt-9',
      codeVerifier: 'cv-10',
    };
    const suffixed = (suffix: string) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, `${value}-${suffix}`]));
    logger.info(
      {
        ...fields,
        body: suffixed('nested'),
        response: { json: suffixed('deep') },
        req: { method: 'POST', headers: { authorization: 'Bearer req-header-11', accept: 'application/json' } },
        code: 'auth_rejected',
        state: 'connected',
      },
      'x',
    );
    const line = JSON.stringify(out.lines()[0]);
    for (const value of Object.values(fields)) {
      expect(line).not.toContain(`"${value}"`);
      expect(line).not.toContain(`${value}-nested`);
      expect(line).not.toContain(`${value}-deep`);
    }
    expect(line).not.toContain('req-header-11');
    expect(out.lines()[0]).toMatchObject({ code: 'auth_rejected', state: 'connected', req: { method: 'POST', headers: { accept: 'application/json', authorization: '[redacted]' } } });
  });
});

describe('summarizeText', () => {
  it('keeps short text whole and hashes it', () => {
    expect(summarizeText('abc', 10)).toEqual({
      text: 'abc',
      truncated: false,
      length: 3,
      sha256: createHash('sha256').update('abc').digest('hex'),
    });
  });

  it('truncates long text but hashes the full text', () => {
    const long = 'x'.repeat(5000);
    const summary = summarizeText(long, 100);
    expect(summary.text).toHaveLength(100);
    expect(summary.truncated).toBe(true);
    expect(summary.length).toBe(5000);
    expect(summary.sha256).toBe(createHash('sha256').update(long).digest('hex'));
  });
});

describe('capEventPayload', () => {
  it('passes small payloads through', () => {
    expect(capEventPayload({ a: 1 })).toEqual({ a: 1 });
  });

  it('replaces oversize payloads with a bounded summary', () => {
    const capped = capEventPayload({ big: 'y'.repeat(EVENT_PAYLOAD_MAX_BYTES * 2) });
    expect(Buffer.byteLength(JSON.stringify(capped))).toBeLessThanOrEqual(EVENT_PAYLOAD_MAX_BYTES);
    expect(capped).toMatchObject({ truncated: true });
    expect(capped.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('withSpan', () => {
  it('runs the function and returns its result (no-op tracer until a collector exists)', async () => {
    await expect(withSpan('step', { runId: 'r' }, async () => 42)).resolves.toBe(42);
  });
});
