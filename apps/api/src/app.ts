import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PrismaClient } from '@aico/database';
import type { Env } from './env.ts';
import { registerErrorHandling } from './lib/error-handler.ts';
import { AppError } from './lib/errors.ts';
import { healthRoutes } from './modules/health/routes.ts';
import { registerCsrfProtection } from './plugins/csrf.ts';

export interface AppDependencies {
  prisma: PrismaClient;
  env: Env;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDependencies;
  }
}

const routes: { plugin: FastifyPluginAsyncZod; prefix: string }[] = [{ plugin: healthRoutes, prefix: '' }];

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.env.LOG_LEVEL,
      redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
        censor: '[redacted]',
      },
    },
    trustProxy: deps.env.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });

  app.decorate('deps', deps);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  await app.register(helmet);
  await app.register(cors, { origin: [new URL(deps.env.WEB_ORIGIN).origin], credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${context.after}.`),
  });
  registerCsrfProtection(app, deps.env.WEB_ORIGIN);

  await app.register(
    async (api) => {
      for (const route of routes) await api.register(route.plugin, { prefix: route.prefix });
    },
    { prefix: '/api/v1' },
  );

  return app;
}
