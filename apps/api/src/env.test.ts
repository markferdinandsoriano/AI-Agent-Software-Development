import { describe, expect, it } from 'vitest';
import { TEST_CREDENTIAL_KEY, testCredentialEnv } from '@aico/credentials/testing';
import { INTEGRATIONS_QUEUE } from '@aico/shared';
import { loadEnv } from './env.ts';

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
      WORKER_DEFAULT_DAILY_LIMIT_USD: '5.00',
    });
  });

  it('reads the worker default daily limit it reports (A-7) and validates it', () => {
    expect(loadEnv({ ...minimal, WORKER_DEFAULT_DAILY_LIMIT_USD: '2.50' }).WORKER_DEFAULT_DAILY_LIMIT_USD).toBe('2.50');
    expect(() => loadEnv({ ...minimal, WORKER_DEFAULT_DAILY_LIMIT_USD: 'lots' })).toThrow(/WORKER_DEFAULT_DAILY_LIMIT_USD/);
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
