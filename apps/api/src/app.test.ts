import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { Prisma, type PrismaClient } from '@aico/database';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@aico/shared';
import { AppError } from './lib/errors.ts';
import { CLIENT_HEADERS, createTestApp, WEB_ORIGIN } from '../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp(
    {},
    {
      configure: (instance) => {
        instance.post('/t/validate', { schema: { body: z.object({ name: z.string() }) } }, async () => ({ ok: true }));
        instance.post('/t/app-error', async () => {
          throw new AppError(409, 'CONFLICT', 'Already there.', { field: 'x' });
        });
        instance.post('/t/unique', async () => {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed on secret@example.com', {
            code: 'P2002',
            clientVersion: 'test',
          });
        });
        instance.post('/t/boom', async () => {
          throw new Error('secret internal detail');
        });
        instance.post('/t/echo', async (request) => ({
          received: request.body,
        }));
      },
    },
  );
});
afterAll(() => app.close());

describe('app shell', () => {
  it('reports healthy when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', database: 'ok' });
  });

  it('returns the standard error body for unknown routes', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/does-not-exist',
    });
    expect(res.statusCode).toBe(404);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('NOT_FOUND');
  });

  it('rejects mutations without the client header', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/does-not-exist',
    });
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

  it('sends Cache-Control: no-store', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

describe('error handling', () => {
  const post = (url: string, extra: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url, headers: CLIENT_HEADERS, ...extra });

  it('maps Zod validation failures to 400 with a details array', async () => {
    const res = await post('/t/validate', { payload: { name: 5 } });
    expect(res.statusCode).toBe(400);
    const { error } = errorResponseSchema.parse(res.json());
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(Array.isArray(error.details)).toBe(true);
  });

  it('maps AppError to its status, code and details', async () => {
    const res = await post('/t/app-error');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({
      error: {
        code: 'CONFLICT',
        message: 'Already there.',
        details: { field: 'x' },
      },
    });
  });

  it('maps Prisma unique violations to 409 without leaking the message', async () => {
    const res = await post('/t/unique');
    expect(res.statusCode).toBe(409);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('CONFLICT');
    expect(res.body).not.toContain('secret@example.com');
  });

  it('hides unexpected error messages behind a generic 500', async () => {
    const res = await post('/t/boom');
    expect(res.statusCode).toBe(500);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('INTERNAL');
    expect(res.body).not.toContain('secret internal detail');
  });

  it('returns 413 BAD_REQUEST for oversized bodies', async () => {
    const res = await post('/t/echo', {
      payload: { data: 'x'.repeat(300 * 1024) },
    });
    expect(res.statusCode).toBe(413);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('BAD_REQUEST');
  });

  it('rejects non-JSON bodies with 415', async () => {
    const res = await post('/t/echo', {
      payload: 'hello',
      headers: { ...CLIENT_HEADERS, 'content-type': 'text/plain' },
    });
    expect(res.statusCode).toBe(415);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('BAD_REQUEST');
  });

  it('uses a static 404 message that does not echo the URL', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/nope?token=abc123',
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.message).toBe('Route not found.');
    expect(res.body).not.toContain('abc123');
  });
});

describe('health with an unreachable database', () => {
  it('returns 503', async () => {
    const failing = {
      $queryRaw: () => Promise.reject(new Error('connection refused')),
    } as unknown as PrismaClient;
    const degraded = await createTestApp({}, { prisma: failing });
    try {
      const res = await degraded.inject({
        method: 'GET',
        url: '/api/v1/health',
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({
        status: 'degraded',
        database: 'unreachable',
      });
    } finally {
      await degraded.close();
    }
  });
});
