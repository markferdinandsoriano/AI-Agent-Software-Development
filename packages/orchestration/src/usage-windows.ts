import type { WindowObservation } from '@aico/agent-runtime';
import { uuidv7 } from '@aico/artifact-store';
import type { Prisma, PrismaClient } from '@aico/database';
import { type ModelProvider, providerExhaustion, type UsageWindow } from '@aico/shared';

/**
 * Phase 7 (ADR 0018): the host's subscription windows. Rows are host-scoped (no organization), written only here, by
 * the worker, from what its own CLI calls observed, and read by the claim, the run start and the API.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export interface ProviderExhaustion {
  window: UsageWindow;
  resetsAt: Date;
}

interface WindowRow {
  provider: ModelProvider;
  window: UsageWindow;
  utilization: string;
  resetsAt: Date;
  limited: boolean;
}

/**
 * The providers exhausted now (R1, REQ-41), by the database clock: a window whose reset is in the future and whose
 * utilization is at or above 100% or which the provider refused. At most four rows exist.
 */
export async function exhaustedProviders(db: Db): Promise<Map<ModelProvider, ProviderExhaustion>> {
  const rows = await db.$queryRaw<(WindowRow & { now: Date })[]>`
    SELECT provider::text AS provider, "window", utilization::text AS utilization, "resetsAt", limited, now() AS now
    FROM "ProviderUsageWindow"
    WHERE "resetsAt" > now() AND (utilization >= 1 OR limited)`;
  const out = new Map<ModelProvider, ProviderExhaustion>();
  const now = rows[0]?.now ?? new Date();
  for (const provider of new Set(rows.map((r) => r.provider))) {
    const exhaustion = providerExhaustion(
      rows.filter((r) => r.provider === provider).map((r) => ({ window: r.window, utilization: Number(r.utilization), resetsAt: r.resetsAt, limited: r.limited })),
      now,
    );
    if (exhaustion) out.set(provider, exhaustion);
  }
  return out;
}

/** REQ-31 bounds: utilization is stored with four decimals (numeric(6,4)); labels are at most 40 characters. */
function storedUtilization(value: number): string {
  return Math.min(Math.max(value, 0), 99).toFixed(4);
}
const label = (value: string | null) => (value === null ? null : value.slice(0, 40));

/**
 * Upserts window observations (REQ-35): one row per (provider, window); a row changes only when the new observation is
 * at least as new as the stored one, so calls that finish out of order keep the newest figure (edge 1). Unknown CLI
 * fields never reach this point (the transports' strict schemas), and no account data is stored (REQ-56).
 */
export async function recordWindowObservations(db: Db, observations: readonly WindowObservation[]): Promise<number> {
  let written = 0;
  for (const o of observations) {
    written += await db.$executeRaw`
      INSERT INTO "ProviderUsageWindow" (id, provider, "window", utilization, "resetsAt", status, limited, "limitType", source, "observedAt", "cliVersion", "updatedAt")
      VALUES (${uuidv7()}::uuid, ${o.provider}::"ModelProvider", ${o.window}, ${storedUtilization(o.utilization)}::numeric, ${o.resetsAt}, ${label(o.status)}, ${o.limited},
              ${label(o.limitType)}, ${o.source}, ${o.observedAt}, ${label(o.cliVersion)}, now())
      ON CONFLICT (provider, "window") DO UPDATE SET
        utilization = EXCLUDED.utilization, "resetsAt" = EXCLUDED."resetsAt", status = EXCLUDED.status, limited = EXCLUDED.limited,
        "limitType" = EXCLUDED."limitType", source = EXCLUDED.source, "observedAt" = EXCLUDED."observedAt",
        "cliVersion" = EXCLUDED."cliVersion", "updatedAt" = now()
      WHERE EXCLUDED."observedAt" >= "ProviderUsageWindow"."observedAt"`;
  }
  return written;
}
