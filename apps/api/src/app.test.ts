import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@aico/shared';
import { CLIENT_HEADERS, createTestApp, WEB_ORIGIN } from '../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

describe('app shell', () => {
  it('reports healthy when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', database: 'ok' });
  });

  it('returns the standard error body for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    expect(res.statusCode).toBe(404);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('NOT_FOUND');
  });

  it('rejects mutations without the client header', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/does-not-exist' });
    expect(res.statusCode).toBe(403);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('CSRF_REJECTED');
  });

  it('rejects mutations from a foreign Origin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/does-not-exist',
      headers: { ...CLIENT_HEADERS, origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('allows mutations from the web origin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/does-not-exist',
      headers: { ...CLIENT_HEADERS, origin: WEB_ORIGIN },
    });
    expect(res.statusCode).toBe(404);
  });

  it('sets security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
