import { TEST_CREDENTIAL_KEY_BASE64 } from '@aico/git-provider/testing';
import { describe, expect, it } from 'vitest';
import { TEST_CREDENTIAL_KEY, testCredentialEnv } from '@aico/credentials/testing';
import { INTEGRATIONS_QUEUE, REMOVED_DOLLAR_LIMIT_VARIABLES, removedDollarVariableWarning } from '@aico/shared';
import { loadEnv, removedEnvWarnings } from './env.ts';

const minimal = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  WEB_ORIGIN: 'http://localhost:4000',
};

describe('loadEnv', () => {
  it('applies defaults', () => {
    const env = loadEnv(minimal);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      API_PORT: 4001,
      SESSION_COOKIE_NAME: 'aico_session',
      TRUST_PROXY: false,
      AUTH_RATE_LIMIT_MAX: 10,
    });
    expect(env).not.toHaveProperty('WORKER_DEFAULT_DAILY_LIMIT_USD');
  });

  it('still starts with the removed dollar variable set, and warns once (Phase 7, REQ-3, AC-3)', () => {
    expect(() => loadEnv({ ...minimal, WORKER_DEFAULT_DAILY_LIMIT_USD: 'lots' })).not.toThrow();
    expect(removedEnvWarnings({ WORKER_DEFAULT_DAILY_LIMIT_USD: '5.00' })).toEqual([expect.stringMatching(/no longer used/)]);
    expect(removedEnvWarnings({})).toEqual([]);
  });

  it('warns for every removed dollar variable, the same set as the worker (QA-2)', () => {
    expect(() => loadEnv({ ...minimal, WORKER_DEFAULT_RUN_BUDGET_USD: '0.50' })).not.toThrow();
    expect(removedEnvWarnings({ WORKER_DEFAULT_RUN_BUDGET_USD: '0.50' })).toEqual([
      'WORKER_DEFAULT_RUN_BUDGET_USD is no longer used: dollar limits were removed (ADR 0018). Remove it from the environment.',
    ]);
    const both = removedEnvWarnings({ WORKER_DEFAULT_DAILY_LIMIT_USD: '5', WORKER_DEFAULT_RUN_BUDGET_USD: '0.50', OTHER: 'x' });
    expect(both).toHaveLength(REMOVED_DOLLAR_LIMIT_VARIABLES.length);
    // The worker warns from the same shared list (apps/worker deprecatedConfigWarnings).
    expect(both).toEqual(REMOVED_DOLLAR_LIMIT_VARIABLES.map(removedDollarVariableWarning));
    expect(removedEnvWarnings({ WORKER_DEFAULT_RUN_BUDGET_USD: '' })).toEqual([]);
  });

  it('parses booleans and numbers from strings', () => {
    const env = loadEnv({ ...minimal, TRUST_PROXY: 'true', API_PORT: '4100' });
    expect(env.TRUST_PROXY).toBe(true);
    expect(env.API_PORT).toBe(4100);
  });

  it('fails with a readable message when required values are missing', () => {
    expect(() => loadEnv({})).toThrow(/Invalid environment configuration[\s\S]*DATABASE_URL/);
  });
});

describe('loadEnv WEB_ORIGIN', () => {
  it.each(['file:///x', 'data:text/plain,hi', 'ftp://example.com'])('rejects %s', (origin) => {
    expect(() => loadEnv({ ...minimal, WEB_ORIGIN: origin })).toThrow(/WEB_ORIGIN/);
  });

  it('rejects http in production', () => {
    expect(() => loadEnv({ ...minimal, NODE_ENV: 'production' })).toThrow(/https/);
  });

  it('accepts https in production', () => {
    expect(
      loadEnv({
        ...minimal,
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://app.example.com',
        ...testCredentialEnv(),
      }).NODE_ENV,
    ).toBe('production');
  });
});

describe('loadEnv TRUST_PROXY', () => {
  it('accepts false', () => expect(loadEnv({ ...minimal, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false));
  it('accepts a hop count', () => expect(loadEnv({ ...minimal, TRUST_PROXY: '2' }).TRUST_PROXY).toBe(2));
  it('accepts keywords, IPs and CIDRs', () => {
    expect(loadEnv({ ...minimal, TRUST_PROXY: 'loopback' }).TRUST_PROXY).toEqual(['loopback']);
    expect(loadEnv({ ...minimal, TRUST_PROXY: '10.0.0.0/8, 127.0.0.1' }).TRUST_PROXY).toEqual([
      '10.0.0.0/8',
      '127.0.0.1',
    ]);
  });
  it('rejects zero hops and empty list entries', () => {
    expect(() => loadEnv({ ...minimal, TRUST_PROXY: '0' })).toThrow(/TRUST_PROXY/);
    expect(() => loadEnv({ ...minimal, TRUST_PROXY: 'loopback,' })).toThrow(/TRUST_PROXY/);
  });
});

describe('loadEnv malformed WEB_ORIGIN', () => {
  it.each(['not a url', ''])('reports %j as an invalid configuration', (origin) => {
    expect(() => loadEnv({ ...minimal, WEB_ORIGIN: origin })).toThrow(
      /Invalid environment configuration[\s\S]*WEB_ORIGIN/,
    );
  });
});

describe('loadEnv integrations (ADR 0019, REQ-41, C-14)', () => {
  const production = { ...minimal, NODE_ENV: 'production', WEB_ORIGIN: 'https://app.example.com' };

  it('runs without a credential key outside production and uses the default integrations queue', () => {
    const env = loadEnv(minimal);
    expect(env.integrationCredentialKeys).toBeNull();
    expect(env.WORKER_INTEGRATIONS_QUEUE).toBe(INTEGRATIONS_QUEUE);
    expect(loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: '' }).integrationCredentialKeys).toBeNull();
  });

  it('loads the key and its version, and keeps older keys for rotation', () => {
    const other = Buffer.alloc(32, 7).toString('base64');
    const env = loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: other, INTEGRATION_CREDENTIALS_KEY_VERSION: '2', INTEGRATION_CREDENTIALS_KEY_V1: TEST_CREDENTIAL_KEY });
    expect(env.integrationCredentialKeys?.current.version).toBe(2);
    expect([...(env.integrationCredentialKeys?.byVersion.keys() ?? [])].sort()).toEqual([1, 2]);
  });

  it('refuses to start in production without the key, naming the variable', () => {
    expect(() => loadEnv(production)).toThrow(/INTEGRATION_CREDENTIALS_KEY is required in production/);
    expect(loadEnv({ ...production, ...testCredentialEnv() }).integrationCredentialKeys).not.toBeNull();
  });

  it('rejects an invalid key without echoing its value', () => {
    const bad = 'not-a-valid-key-value-123';
    let message = '';
    try {
      loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: bad });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/Invalid environment configuration[\s\S]*INTEGRATION_CREDENTIALS_KEY/);
    expect(message).not.toContain(bad);
    expect(() => loadEnv({ ...minimal, ...testCredentialEnv(), INTEGRATION_CREDENTIALS_KEY_VERSION: 'x' })).toThrow(/INTEGRATION_CREDENTIALS_KEY_VERSION/);
  });

  it('validates the integrations queue name', () => {
    expect(loadEnv({ ...minimal, WORKER_INTEGRATIONS_QUEUE: 'integrations-e2e' }).WORKER_INTEGRATIONS_QUEUE).toBe('integrations-e2e');
    expect(() => loadEnv({ ...minimal, WORKER_INTEGRATIONS_QUEUE: 'Bad Queue' })).toThrow(/WORKER_INTEGRATIONS_QUEUE/);
  });
});

describe('loadEnv GitHub connection (ADR 0020, AC-12, AC-13)', () => {
  const key = Buffer.alloc(32, 9).toString('base64');
  it('reads the credentials key, its version and the repository queue', () => {
    expect(loadEnv(minimal)).toMatchObject({ INTEGRATION_CREDENTIALS_KEY_VERSION: 1, WORKER_REPOSITORY_QUEUE: 'repositories' });
    expect(loadEnv(minimal).INTEGRATION_CREDENTIALS_KEY).toBeUndefined();
    expect(loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: key, INTEGRATION_CREDENTIALS_KEY_VERSION: '3' })).toMatchObject({ INTEGRATION_CREDENTIALS_KEY: key, INTEGRATION_CREDENTIALS_KEY_VERSION: 3 });
    expect(loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: '' }).INTEGRATION_CREDENTIALS_KEY).toBeUndefined();
  });

  it('refuses a malformed key or version', () => {
    expect(() => loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/INTEGRATION_CREDENTIALS_KEY/);
    expect(() => loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: 'not base64!' })).toThrow(/INTEGRATION_CREDENTIALS_KEY/);
    expect(() => loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY_VERSION: '0' })).toThrow(/INTEGRATION_CREDENTIALS_KEY_VERSION/);
  });

  it('refuses the published test key in production, and checks the previous key pair (S4, S6)', () => {
    const prod = { ...minimal, NODE_ENV: 'production', WEB_ORIGIN: 'https://app.example.com' };
    expect(() => loadEnv({ ...prod, INTEGRATION_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY_BASE64 })).toThrow(/INTEGRATION_CREDENTIALS_KEY/);
    expect(() => loadEnv({ ...prod, INTEGRATION_CREDENTIALS_KEY: Buffer.alloc(32, 3).toString('base64'), INTEGRATION_CREDENTIALS_KEY_PREVIOUS: TEST_CREDENTIAL_KEY_BASE64, INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: '2' })).toThrow(/INTEGRATION_CREDENTIALS_KEY_PREVIOUS/);
    expect(loadEnv({ ...prod, INTEGRATION_CREDENTIALS_KEY: Buffer.alloc(32, 3).toString('base64') }).INTEGRATION_CREDENTIALS_KEY).toBeDefined();
    expect(loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY_BASE64 }).INTEGRATION_CREDENTIALS_KEY).toBe(TEST_CREDENTIAL_KEY_BASE64);
    expect(() => loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY_PREVIOUS: Buffer.alloc(32, 4).toString('base64') })).toThrow(/INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION/);
    expect(loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY: '', INTEGRATION_CREDENTIALS_KEY_VERSION: '', INTEGRATION_CREDENTIALS_KEY_PREVIOUS: '', INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: '' })).toMatchObject({
      INTEGRATION_CREDENTIALS_KEY: undefined,
      INTEGRATION_CREDENTIALS_KEY_VERSION: 1,
      INTEGRATION_CREDENTIALS_KEY_PREVIOUS: undefined,
      INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: undefined,
    });
    expect(() => loadEnv({ ...minimal, INTEGRATION_CREDENTIALS_KEY_PREVIOUS: Buffer.alloc(32, 4).toString('base64'), INTEGRATION_CREDENTIALS_KEY_PREVIOUS_VERSION: '1' })).toThrow(/must differ/i);
  });

  it('honours GITHUB_API_URL under NODE_ENV=test only', () => {
    expect(loadEnv({ ...minimal, NODE_ENV: 'test', GITHUB_API_URL: 'http://127.0.0.1:9' }).GITHUB_API_URL).toBe('http://127.0.0.1:9');
    expect(() => loadEnv({ ...minimal, GITHUB_API_URL: 'http://127.0.0.1:9' })).toThrow(/GITHUB_API_URL/);
    expect(() => loadEnv({ ...minimal, ...testCredentialEnv(), NODE_ENV: 'production', WEB_ORIGIN: 'https://app.example.com', GITHUB_API_URL: 'https://evil.example' })).toThrow(/GITHUB_API_URL/);
  });
});
