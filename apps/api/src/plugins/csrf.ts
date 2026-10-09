import type { FastifyInstance } from 'fastify';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { AppError } from '../lib/errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function registerCsrfProtection(app: FastifyInstance, webOrigin: string): void {
  const allowedOrigin = new URL(webOrigin).origin;
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    if (request.headers[CLIENT_HEADER_NAME] !== CLIENT_HEADER_VALUE) {
      throw new AppError(403, 'CSRF_REJECTED', 'Missing client header.');
    }
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== allowedOrigin) {
      throw new AppError(403, 'CSRF_REJECTED', 'Request origin is not allowed.');
    }
  });
}
