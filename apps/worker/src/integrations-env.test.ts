import { testCredentialEnv } from '@aico/credentials/testing';
import { describe, expect, it } from 'vitest';
import { loadWorkerEnv, mcpOAuthRedirectUri } from './env.ts';

const base = { DATABASE_URL: 'postgresql://localhost/x' };
const production = { ...base, NODE_ENV: 'production', WORKER_MODEL_TRANSPORT: 'claude-cli', WEB_ORIGIN: 'https://app.example.com' };

describe('integrations settings (ADR 0019)', () => {
  it('defaults: the integrations queue, two jobs at once, loopback refused, no key outside production', () => {
    const env = loadWorkerEnv({ ...base, NODE_ENV: 'test' });
    expect(env).toMatchObject({ WORKER_INTEGRATIONS_QUEUE: 'integrations', WORKER_INTEGRATIONS_CONCURRENCY: 2, WORKER_MCP_ALLOW_LOOPBACK: false });
    expect(env.integrationCredentialKeys).toBeNull();
    expect(mcpOAuthRedirectUri(env)).toBe('http://localhost:3000/mcp/oauth/callback');
    expect(mcpOAuthRedirectUri({ WEB_ORIGIN: 'http://localhost:3100' })).toBe('http://localhost:3100/mcp/oauth/callback');
  });

  it('loads the credential key and its older versions', () => {
    const env = loadWorkerEnv({ ...base, ...testCredentialEnv() });
    expect(env.integrationCredentialKeys?.current.version).toBe(1);
    const rotated = loadWorkerEnv({ ...base, INTEGRATION_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString('base64'), INTEGRATION_CREDENTIALS_KEY_VERSION: '2', INTEGRATION_CREDENTIALS_KEY_V1: testCredentialEnv().INTEGRATION_CREDENTIALS_KEY });
    expect([...(rotated.integrationCredentialKeys?.byVersion.keys() ?? [])].sort()).toEqual([1, 2]);
  });

  it('requires the key in production and names the variable, never a value (REQ-41)', () => {
    expect(() => loadWorkerEnv(production)).toThrow(/INTEGRATION_CREDENTIALS_KEY is required in production/);
    expect(loadWorkerEnv({ ...production, ...testCredentialEnv() }).integrationCredentialKeys).not.toBeNull();
    const bad = 'not-a-valid-key-value';
    let message = '';
    try {
      loadWorkerEnv({ ...base, INTEGRATION_CREDENTIALS_KEY: bad });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/Invalid worker configuration[\s\S]*32 bytes[\s\S]*INTEGRATION_CREDENTIALS_KEY/);
    expect(message).not.toContain(bad);
  });

  it('requires an https WEB_ORIGIN in production when the key is set', () => {
    const { WEB_ORIGIN: _omit, ...withoutOrigin } = production;
    expect(() => loadWorkerEnv({ ...withoutOrigin, ...testCredentialEnv() })).toThrow(/WEB_ORIGIN is required in production/);
    expect(() => loadWorkerEnv({ ...production, ...testCredentialEnv(), WEB_ORIGIN: 'http://app.example.com' })).toThrow(/WEB_ORIGIN/);
  });

  it('refuses the loopback flag in production (REQ-38, AC-45) and validates the lane settings', () => {
    expect(() => loadWorkerEnv({ ...production, ...testCredentialEnv(), WORKER_MCP_ALLOW_LOOPBACK: 'true' })).toThrow(/WORKER_MCP_ALLOW_LOOPBACK/);
    expect(loadWorkerEnv({ ...base, WORKER_MCP_ALLOW_LOOPBACK: 'true' }).WORKER_MCP_ALLOW_LOOPBACK).toBe(true);
    expect(() => loadWorkerEnv({ ...base, WORKER_MCP_ALLOW_LOOPBACK: 'yes' })).toThrow(/WORKER_MCP_ALLOW_LOOPBACK/);
    expect(() => loadWorkerEnv({ ...base, WORKER_INTEGRATIONS_CONCURRENCY: '5' })).toThrow(/WORKER_INTEGRATIONS_CONCURRENCY/);
    expect(() => loadWorkerEnv({ ...base, WORKER_INTEGRATIONS_QUEUE: 'Bad Queue' })).toThrow(/WORKER_INTEGRATIONS_QUEUE/);
  });
});
