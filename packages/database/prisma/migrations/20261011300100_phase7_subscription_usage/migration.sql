-- Phase 7 (ADR 0018): subscription usage windows, the Codex provider, deferral on exhausted windows, and the removal of
-- every dollar limit. Historical migrations are not edited.

-- ---------------------------------------------------------------------------------------------------------------------
-- Dollar limits removed (REQ-2, REQ-7). Agents suspended for the daily cost limit are re-enabled, each with one
-- `agent.updated` audit entry (actor null, reason `dollar_limits_removed`) in this same transaction. The audit id is a
-- UUIDv7 built from the clock, like the application's ids, so audit pages keep their order. An archived agent is never
-- re-enabled (S3): only its suspension fields are cleared (the enum value goes away), with no audit row.

INSERT INTO "AuditLog" ("id", "organizationId", "actorUserId", "action", "targetType", "targetId", "metadata", "createdAt")
SELECT
  encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
    PLACING substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6),
    52, 1), 53, 1), 'hex')::uuid,
  a."organizationId",
  NULL,
  'agent.updated',
  'agent',
  a."id",
  jsonb_build_object('name', a."name", 'role', a."role"::text, 'changedFields', jsonb_build_array('enabled', 'suspended'),
    'enabled', true, 'reason', 'dollar_limits_removed'),
  CURRENT_TIMESTAMP
FROM "Agent" a
WHERE a."suspendedReason" = 'daily_cost_limit' AND a."archivedAt" IS NULL;

UPDATE "Agent" SET "enabled" = true, "suspendedAt" = NULL, "suspendedReason" = NULL
WHERE "suspendedReason" = 'daily_cost_limit' AND "archivedAt" IS NULL;

UPDATE "Agent" SET "suspendedAt" = NULL, "suspendedReason" = NULL
WHERE "suspendedReason" = 'daily_cost_limit' AND "archivedAt" IS NOT NULL;

-- AlterEnum: recreate without daily_cost_limit (no row uses it any more).
ALTER TYPE "AgentSuspendedReason" RENAME TO "AgentSuspendedReason_old";
CREATE TYPE "AgentSuspendedReason" AS ENUM ('max_tokens_per_run');
ALTER TABLE "Agent" ALTER COLUMN "suspendedReason" TYPE "AgentSuspendedReason" USING ("suspendedReason"::text::"AgentSuspendedReason");
DROP TYPE "AgentSuspendedReason_old";

-- Projects paused by the old organization limit stay paused (Q4); `org_budget_exceeded` stays as a legacy value.

-- AlterTable
ALTER TABLE "Organization" DROP COLUMN "dailyCostLimitUsd";

-- AlterTable
ALTER TABLE "AgentConfigVersion" DROP COLUMN "dailyCostLimitUsd";

-- ---------------------------------------------------------------------------------------------------------------------
-- Provider on runs and cost records (REQ-16). ADD COLUMN ... DEFAULT is DDL: the append-only CostRecord triggers never
-- fire and no UPDATE runs. CostRecord.costUsd becomes nullable: Codex reports no cost (null, never 0).

-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN "provider" "ModelProvider" NOT NULL DEFAULT 'anthropic',
ADD COLUMN "deferralWindow" TEXT,
ADD COLUMN "deferralResetsAt" TIMESTAMPTZ(3);

-- AlterTable
ALTER TABLE "CostRecord" ADD COLUMN "provider" "ModelProvider" NOT NULL DEFAULT 'anthropic',
ALTER COLUMN "costUsd" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Job" ADD COLUMN "deferrals" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Release" ADD COLUMN "waitingProvider" "ModelProvider";

-- CreateTable
CREATE TABLE "ProviderUsageWindow" (
    "id" UUID NOT NULL,
    "provider" "ModelProvider" NOT NULL,
    "window" TEXT NOT NULL,
    "utilization" DECIMAL(6,4) NOT NULL,
    "resetsAt" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT,
    "limited" BOOLEAN NOT NULL DEFAULT false,
    "limitType" TEXT,
    "source" TEXT NOT NULL,
    "observedAt" TIMESTAMPTZ(3) NOT NULL,
    "cliVersion" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProviderUsageWindow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProviderUsageWindow_provider_window_key" ON "ProviderUsageWindow"("provider", "window");

-- ---------------------------------------------------------------------------------------------------------------------
-- Integrity the database can enforce.

-- REQ-31, REQ-56: only the two windows, a sane utilization, short labels (never account data).
ALTER TABLE "ProviderUsageWindow" ADD CONSTRAINT "ProviderUsageWindow_values_check" CHECK (
  "window" IN ('five_hour', 'seven_day')
  AND "utilization" >= 0
  AND "source" IN ('event', 'error')
  AND ("status" IS NULL OR length("status") <= 40)
  AND ("limitType" IS NULL OR length("limitType") <= 40)
  AND ("cliVersion" IS NULL OR length("cliVersion") <= 40));

ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_transport_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_transport_check" CHECK ("transport" IN ('claude-cli', 'fake', 'anthropic-api', 'codex-cli'));
ALTER TABLE "CostRecord" DROP CONSTRAINT "CostRecord_transport_check";
ALTER TABLE "CostRecord" ADD CONSTRAINT "CostRecord_transport_check" CHECK ("transport" IN ('claude-cli', 'fake', 'anthropic-api', 'codex-cli'));

-- A null cost is "not reported"; a reported cost is still never negative.
ALTER TABLE "CostRecord" DROP CONSTRAINT "CostRecord_nonnegative";
ALTER TABLE "CostRecord" ADD CONSTRAINT "CostRecord_nonnegative" CHECK (
  ("costUsd" IS NULL OR "costUsd" >= 0) AND "inputTokens" >= 0 AND "outputTokens" >= 0 AND "cacheReadTokens" >= 0
  AND "cacheWriteTokens" >= 0);

-- A deferred run says why (REQ-45): category provider_rate_limited and, only on deferred runs, the window and reset.
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase7_check" CHECK (
  ("status" = 'deferred') = ("failureCategory" IS NOT DISTINCT FROM 'provider_rate_limited')
  AND ("deferralWindow" IS NULL OR ("status" = 'deferred' AND "deferralWindow" IN ('five_hour', 'seven_day')))
  AND ("deferralResetsAt" IS NULL OR "status" = 'deferred'));

ALTER TABLE "Job" ADD CONSTRAINT "Job_deferrals_check" CHECK ("deferrals" >= 0);

ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_phase4_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable',
    'repository_not_adopted', 'provider_mismatch', 'review_unavailable', 'review_invalid', 'gate_rejected',
    'release_build_failed', 'verification_failed', 'release_rejected', 'production_deploy_failed', 'deploy_infrastructure',
    'release_image_missing', 'provider_unsupported_for_purpose'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));

ALTER TABLE "AgentEvent" DROP CONSTRAINT "AgentEvent_type_check";
ALTER TABLE "AgentEvent" ADD CONSTRAINT "AgentEvent_type_check" CHECK ("type" IN (
  'run.started', 'model.call', 'model.result', 'output.validated', 'output.rejected', 'budget.blocked', 'run.finished',
  'artifact.created', 'workspace.prepared', 'diff.rejected', 'commit.created', 'check.finished', 'pr.opened',
  'merge.finished', 'merge.conflict', 'secrets.scanned', 'audit.finished', 'review.started', 'review.finished',
  'defects.recorded', 'remediation.started', 'gate.decided',
  'release.cut', 'release.checks_finished', 'release.packaged', 'deployment.started', 'deployment.switched',
  'deployment.finished', 'release.verified', 'release.fix_round', 'release.released', 'release.skipped',
  'run.deferred'));

ALTER TABLE "Release" DROP CONSTRAINT "Release_values_check";
ALTER TABLE "Release" ADD CONSTRAINT "Release_values_check" CHECK (
  "version" ~ '^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$'
  AND "candidate" >= 1 AND "fixRound" BETWEEN 0 AND 2
  AND "tag" = 'v' || "version" || '-rc.' || "candidate"
  AND ("finalTag" IS NULL OR "finalTag" = 'v' || "version")
  AND "commitSha" ~ '^[0-9a-f]{40}$'
  AND ("imageId" IS NULL OR "imageId" ~ '^sha256:[0-9a-f]{64}$')
  AND ("imageRef" IS NULL OR length("imageRef") <= 300)
  AND ("imageSizeBytes" IS NULL OR "imageSizeBytes" BETWEEN 0 AND 1073741824)
  AND jsonb_typeof("policy") = 'object'
  AND jsonb_typeof("changelog") = 'object' AND jsonb_typeof("changelog"->'entries') = 'array'
  AND jsonb_array_length("changelog"->'entries') <= 200
  AND (("status" = 'released') = ("releasedAt" IS NOT NULL))
  AND ("status" <> 'released' OR "finalTag" IS NOT NULL)
  AND (("manifestKey" IS NULL) = ("manifestSha256" IS NULL)) AND (("manifestKey" IS NULL) = ("manifestSizeBytes" IS NULL))
  AND ("manifestSha256" IS NULL OR "manifestSha256" ~ '^[0-9a-f]{64}$')
  AND ("manifestKey" IS NULL OR "manifestKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/release-manifest/[0-9a-f-]{36}\.json$')
  AND ("verdict" IS NULL OR "verdict" IN ('passed', 'failed', 'risk'))
  AND ("phase" IS NULL OR "phase" IN ('checks', 'packaging', 'deploying_staging', 'smoke', 'reviewing', 'fixing',
    'awaiting_approval', 'waiting_for_window', 'waiting_for_capacity', 'waiting_for_usage_window', 'deploying_production',
    'finalizing'))
  AND ("failureDetail" IS NULL OR "failureDetail" IN ('release_build_failed', 'verification_failed', 'release_rejected',
    'production_deploy_failed', 'deploy_infrastructure', 'release_image_missing'))
  AND ("baseReleaseId" IS NULL OR "baseReleaseId" <> "id")
  AND ("waitingProvider" IS NULL OR "phase" = 'waiting_for_usage_window'));

-- Q-3 (master decision): a deferred run spends no attempt, so the next run of the task reuses its attempt number.
DROP INDEX "AgentRun_taskId_attempt_key";
CREATE UNIQUE INDEX "AgentRun_taskId_attempt_key" ON "AgentRun"("taskId", "attempt") WHERE (("parentRunId" IS NULL) AND (status <> 'deferred'::"AgentRunStatus"));

-- REQ-47: the provider a release waits for is meaningful only in `waiting_for_usage_window`; any other phase clears it,
-- whichever code moves the release on.
CREATE OR REPLACE FUNCTION aico_release_waiting_provider() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.phase IS DISTINCT FROM 'waiting_for_usage_window' THEN
    NEW."waitingProvider" := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER release_waiting_provider BEFORE INSERT OR UPDATE ON "Release"
  FOR EACH ROW EXECUTE FUNCTION aico_release_waiting_provider();
