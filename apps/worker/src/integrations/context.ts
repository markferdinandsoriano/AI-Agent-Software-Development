import type { CredentialKeys } from '@aico/credentials';
import type { PrismaClient } from '@aico/database';
import type { LookupFn } from '@aico/mcp-client';
import type { Logger } from '@aico/observability';
import type { ClaimedIntegrationJob } from '@aico/orchestration';
import type { BoardAdapterRegistry } from '../boards/types.ts';

/** What every integration job handler needs (ADR 0019). */
export interface IntegrationsContext {
  prisma: PrismaClient;
  keys: CredentialKeys;
  logger: Logger;
  /** The integrations queue (follow-up jobs go here). */
  queue: string;
  /** WORKER_MCP_ALLOW_LOOPBACK (development and e2e). */
  allowLoopback: boolean;
  /** `${WEB_ORIGIN}/mcp/oauth/callback`. */
  redirectUri: string;
  registry: BoardAdapterRegistry;
  /** DNS resolution for the outbound guard (tests stub it). */
  lookup?: LookupFn;
  /** Session timeouts (tests shorten them). */
  session?: { connectTimeoutMs?: number; callTimeoutMs?: number };
  /** OAuth refresh budgets (tests shorten them): the serialising transaction's timeout and its advisory-lock wait. */
  refresh?: { txTimeoutMs?: number; lockWaitMs?: number };
}

/** One claimed job and its deadline: when `signal` aborts, the handler must not write any more (the lane moved on). */
export interface JobRun {
  claimed: ClaimedIntegrationJob;
  signal: AbortSignal;
  /** The connection's credential revision when the handler read it (set by the handler; A-11). */
  revision: number | null;
}

/** A finished job: an outcome word for the log, and counts (never names, URLs, text or secrets). */
export interface JobResult {
  outcome: string;
  counts?: Record<string, number>;
}

/** Interactive transactions of the lane: explicit, shorter than the lease (C-27). */
export const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
