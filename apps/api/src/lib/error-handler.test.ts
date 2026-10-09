import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { Prisma } from '@aico/database';
import { registerErrorHandling } from './error-handler.ts';

async function respondWith(error: Error) {
  const app = Fastify({ logger: false });
  registerErrorHandling(app);
  app.get('/boom', () => {
    throw error;
  });
  const response = await app.inject({ method: 'GET', url: '/boom' });
  await app.close();
  return response;
}

describe('error handler lock conflicts', () => {
  it('maps P2034 to 409 CONFLICT asking to retry', async () => {
    const response = await respondWith(new Prisma.PrismaClientKnownRequestError('x', { code: 'P2034', clientVersion: 'test' }));
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'CONFLICT', message: 'The system is busy with a conflicting change. Please retry.' },
    });
  });

  it('maps SQLSTATE 40001 and 40P01 errors to 409 CONFLICT', async () => {
    for (const code of ['40001', '40P01']) {
      const response = await respondWith(Object.assign(new Error('db'), { code }));
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('CONFLICT');
    }
  });

  it('still returns 500 for other database errors', async () => {
    const response = await respondWith(new Prisma.PrismaClientKnownRequestError('x', { code: 'P2025', clientVersion: 'test' }));
    expect(response.statusCode).toBe(500);
  });
});
