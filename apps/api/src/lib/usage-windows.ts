import type { Prisma, PrismaClient } from '@aico/database';
import { type ModelProvider, providerExhaustion, type RunDeferral, type UsageWindow, type WaitingFor } from '@aico/shared';

export type Exhaustion = ReadonlyMap<ModelProvider, { window: UsageWindow; resetsAt: Date }>;

/**
 * Phase 7 (REQ-51, REQ-53): the providers exhausted now by the database clock (R1), in one query over the host's window
 * rows (at most four). Read paths call it once per request, and only when something could be waiting.
 */
export async function loadExhaustion(db: PrismaClient | Prisma.TransactionClient): Promise<Exhaustion> {
  const rows = await db.$queryRaw<{ provider: ModelProvider; window: UsageWindow; utilization: string; resetsAt: Date; limited: boolean; now: Date }[]>`
    SELECT provider::text AS provider, "window", utilization::text AS utilization, "resetsAt", limited, now() AS now
    FROM "ProviderUsageWindow" WHERE "resetsAt" > now() AND (utilization >= 1 OR limited)`;
  const map = new Map<ModelProvider, { window: UsageWindow; resetsAt: Date }>();
  // CR-8: every row carries the database clock; with no row nothing is exhausted (no other clock is ever used).
  const now = rows[0]?.now;
  if (!now) return map;
  for (const provider of new Set(rows.map((r) => r.provider))) {
    const found = providerExhaustion(
      rows.filter((r) => r.provider === provider).map((r) => ({ window: r.window, utilization: Number(r.utilization), resetsAt: r.resetsAt, limited: r.limited })),
      now,
    );
    if (found) map.set(provider, found);
  }
  return map;
}

/** What a queued task waits for: its assignee's current provider, when exhausted (never for release tasks). */
export function taskWaitingFor(
  task: { status: string; kind: string },
  provider: ModelProvider | null | undefined,
  exhaustion: Exhaustion | null,
): WaitingFor | null {
  if (!exhaustion || task.status !== 'queued' || task.kind === 'release' || !provider) return null;
  const found = exhaustion.get(provider);
  return found ? { provider, window: found.window, resetsAt: found.resetsAt.toISOString() } : null;
}

/** REQ-47: what a release waiting in `waiting_for_usage_window` waits for, while its provider is still exhausted. */
export function releaseWaitingFor(release: { phase: string | null; waitingProvider: ModelProvider | null }, exhaustion: Exhaustion | null): WaitingFor | null {
  if (!exhaustion || release.phase !== 'waiting_for_usage_window' || !release.waitingProvider) return null;
  const found = exhaustion.get(release.waitingProvider);
  return found ? { provider: release.waitingProvider, window: found.window, resetsAt: found.resetsAt.toISOString() } : null;
}

/** A deferred run's deferral (REQ-45); null for every other run. */
export function runDeferral(run: { status: string; provider: ModelProvider; deferralWindow: string | null; deferralResetsAt: Date | null }): RunDeferral | null {
  if (run.status !== 'deferred') return null;
  return {
    provider: run.provider,
    window: run.deferralWindow === 'five_hour' || run.deferralWindow === 'seven_day' ? run.deferralWindow : null,
    resetsAt: run.deferralResetsAt?.toISOString() ?? null,
  };
}

/**
 * REQ-37 / UX Q-4: API-equivalent cost from a group of calls: the sum of reported costs, null when none reported one,
 * partial when only some did.
 */
export function costView(sum: Prisma.Decimal | null | undefined, calls: number, reportedCalls: number): { costUsd: string | null; costPartial: boolean } {
  if (reportedCalls === 0) return { costUsd: null, costPartial: false };
  return { costUsd: (sum ?? 0).toFixed(6), costPartial: reportedCalls < calls };
}
