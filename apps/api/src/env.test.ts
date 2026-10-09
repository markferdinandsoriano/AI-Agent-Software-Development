import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.ts';

const minimal = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', WEB_ORIGIN: 'http://localhost:3000' };

describe('loadEnv', () => {
  it('applies defaults', () => {
    const env = loadEnv(minimal);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      API_PORT: 4000,
      SESSION_COOKIE_NAME: 'aico_session',
      TRUST_PROXY: false,
      AUTH_RATE_LIMIT_MAX: 10,
    });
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
