import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Writable } from 'node:stream';
import type { ArtifactReader } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import type { Env } from './env.ts';
import { registerErrorHandling } from './lib/error-handler.ts';
import { AppError } from './lib/errors.ts';
import { createGitHubAccess, type GitHubAccessOptions, registerGitHub } from './lib/github.ts';
import { githubRoutes } from './modules/github/routes.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { agentRoutes } from './modules/agents/routes.ts';
import { departmentRoutes } from './modules/departments/routes.ts';
import { healthRoutes } from './modules/health/routes.ts';
import { invitationRoutes } from './modules/invitations/routes.ts';
import { memberRoutes } from './modules/members/routes.ts';
import { auditRoutes } from './modules/audit/routes.ts';
import { overviewRoutes } from './modules/overview/routes.ts';
import { projectRoutes } from './modules/projects/routes.ts';
import { approvalRoutes } from './modules/approvals/routes.ts';
import { artifactRoutes } from './modules/artifacts/routes.ts';
import { checkRunRoutes, pullRequestRoutes, repositoryRoutes } from './modules/repositories/routes.ts';
import { defectRoutes } from './modules/defects/routes.ts';
import { reviewRoutes } from './modules/reviews/routes.ts';
import { organizationRoutes } from './modules/organization/routes.ts';
import { runRoutes } from './modules/runs/routes.ts';
import { taskRoutes } from './modules/tasks/routes.ts';
import { usageRoutes } from './modules/usage/routes.ts';
import { eventRoutes } from './modules/events/routes.ts';
import { deploymentRoutes } from './modules/deployments/routes.ts';
import { environmentRoutes } from './modules/environments/routes.ts';
import { releaseReviewRoutes } from './modules/release-reviews/routes.ts';
import { releaseRoutes } from './modules/releases/routes.ts';
import { externalBoardRoutes, importRoutes, mcpConnectionRoutes } from './modules/integrations/routes.ts';
import type { EventHub } from './modules/events/hub.ts';
import { registerAuth } from './plugins/auth.ts';
import { registerCsrfProtection } from './plugins/csrf.ts';

export interface AppDependencies {
  prisma: PrismaClient;
  env: Env;
  /** Verified, read-only access to stored artifacts (ADR 0009). The worker writes them. */
  artifactStore: ArtifactReader;
  /** Live updates (ADR 0008). Without it, GET /events/stream answers 503. */
  events?: EventHub;
  /** ADR 0020: GitHub access options (tests inject a fake GitHub at the fetch layer). */
  github?: GitHubAccessOptions;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDependencies;
  }
}

const routes: { plugin: FastifyPluginAsyncZod; prefix: string }[] = [
  { plugin: healthRoutes, prefix: '' },
  { plugin: authRoutes, prefix: '/auth' },
  { plugin: departmentRoutes, prefix: '/departments' },
  { plugin: agentRoutes, prefix: '/agents' },
  { plugin: memberRoutes, prefix: '/members' },
  { plugin: invitationRoutes, prefix: '/invitations' },
  { plugin: overviewRoutes, prefix: '/overview' },
  { plugin: auditRoutes, prefix: '/audit-logs' },
  { plugin: projectRoutes, prefix: '/projects' },
  { plugin: taskRoutes, prefix: '/tasks' },
  { plugin: runRoutes, prefix: '/runs' },
  { plugin: approvalRoutes, prefix: '/approvals' },
  { plugin: artifactRoutes, prefix: '/artifacts' },
  { plugin: repositoryRoutes, prefix: '/repositories' },
  { plugin: pullRequestRoutes, prefix: '/pull-requests' },
  { plugin: checkRunRoutes, prefix: '/check-runs' },
  { plugin: defectRoutes, prefix: '/defects' },
  { plugin: reviewRoutes, prefix: '/reviews' },
  { plugin: usageRoutes, prefix: '/usage' },
  { plugin: organizationRoutes, prefix: '/organization' },
  { plugin: eventRoutes, prefix: '/events' },
  // Phase 6 (ADRs 0015-0017).
  { plugin: releaseRoutes, prefix: '/releases' },
  { plugin: releaseReviewRoutes, prefix: '/release-reviews' },
  { plugin: environmentRoutes, prefix: '/environments' },
  { plugin: deploymentRoutes, prefix: '/deployments' },
  // ADR 0019: MCP connections and task board import.
  { plugin: mcpConnectionRoutes, prefix: '/mcp-connections' },
  { plugin: externalBoardRoutes, prefix: '/external-boards' },
  { plugin: importRoutes, prefix: '/imports' },
  // ADR 0020.
  { plugin: githubRoutes, prefix: '/github' },
];

/** Fastify's types reject a bare hop count, so express it as the equivalent trust function. */
function toTrustProxy(value: Env['TRUST_PROXY']): boolean | string[] | ((address: string, hop: number) => boolean) {
  return typeof value === 'number' ? (_address, hop) => hop < value : value;
}

/** Request URLs are logged, so strip query strings and bearer-style invitation tokens from them. */
export function sanitizeLoggedUrl(url: string): string {
  const path = url.split('?')[0] ?? '';
  return path.replace(/(\/invitations\/lookup\/)[^/]+/, '$1[redacted]');
}

export async function buildApp(deps: AppDependencies, options: { logStream?: Writable } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.env.LOG_LEVEL,
      redact: {
        // ADR 0020 (REQ-8): a GitHub token is never logged, whatever logs a body or a connection row.
        paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]', 'req.body.token', 'body.token', '*.token', '*.tokenCiphertext'],
        censor: '[redacted]',
      },
      serializers: {
        req: (request) => ({
          method: request.method,
          url: sanitizeLoggedUrl(request.url),
          host: request.host,
          remoteAddress: request.ip,
          remotePort: request.socket?.remotePort,
        }),
      },
      ...(options.logStream ? { stream: options.logStream } : {}),
    },
    trustProxy: toTrustProxy(deps.env.TRUST_PROXY),
    bodyLimit: 256 * 1024,
  });

  app.decorate('deps', deps);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);
  // Only JSON bodies are accepted; anything else (including text/plain) gets 415.
  app.removeContentTypeParser('text/plain');
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
  });

  await app.register(helmet);
  await app.register(cors, {
    origin: [new URL(deps.env.WEB_ORIGIN).origin],
    credentials: true,
  });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${context.after}.`),
  });
  registerCsrfProtection(app, deps.env.WEB_ORIGIN);
  registerGitHub(app, createGitHubAccess(deps.env, deps.github));
  // Open SSE streams would hold server.close() until the forced exit: end them first.
  app.addHook('preClose', async () => {
    deps.events?.closeAll('server_shutdown');
  });
  registerAuth(app);

  await app.register(
    async (api) => {
      for (const route of routes) await api.register(route.plugin, { prefix: route.prefix });
    },
    { prefix: '/api/v1' },
  );

  return app;
}
