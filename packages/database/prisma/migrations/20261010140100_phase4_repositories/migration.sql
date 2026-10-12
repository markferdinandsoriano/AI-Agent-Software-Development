-- Phase 4: repositories, pull requests and check runs (ADR 0010, 0011).

-- CreateEnum
CREATE TYPE "RepositoryProvider" AS ENUM ('local', 'github');

-- CreateEnum
CREATE TYPE "RepositoryStatus" AS ENUM ('provisioning', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "PullRequestStatus" AS ENUM ('open', 'merged', 'closed');

-- CreateEnum
CREATE TYPE "CheckStep" AS ENUM ('install', 'build', 'test');

-- CreateEnum
CREATE TYPE "CheckRunStatus" AS ENUM ('passed', 'failed', 'timed_out', 'error');

-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN     "failureDetail" TEXT,
ADD COLUMN     "guardrailReasons" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "runTimeoutSeconds" INTEGER;

-- CreateTable
CREATE TABLE "Repository" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "provider" "RepositoryProvider" NOT NULL,
    "name" TEXT NOT NULL,
    "defaultBranch" TEXT NOT NULL DEFAULT 'main',
    "externalUrl" TEXT,
    "status" "RepositoryStatus" NOT NULL DEFAULT 'provisioning',
    "failureDetail" TEXT,
    "provisioningTaskId" UUID,
    "templateVersion" INTEGER NOT NULL,
    "mainSha" TEXT,
    "mergeLeaseToken" UUID,
    "mergeLeaseExpiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Repository_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PullRequest" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "repositoryId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "attempt" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "branch" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "PullRequestStatus" NOT NULL DEFAULT 'open',
    "closedReason" TEXT,
    "phase" TEXT,
    "headSha" TEXT NOT NULL,
    "baseSha" TEXT NOT NULL,
    "mergedSha" TEXT,
    "externalUrl" TEXT,
    "body" TEXT NOT NULL,
    "codeChange" JSONB NOT NULL,
    "diffStats" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "mergedAt" TIMESTAMPTZ(3),
    "closedAt" TIMESTAMPTZ(3),

    CONSTRAINT "PullRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckRun" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "pullRequestId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "headSha" TEXT NOT NULL,
    "step" "CheckStep" NOT NULL,
    "status" "CheckRunStatus" NOT NULL,
    "trigger" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "exitCode" INTEGER,
    "timeoutSeconds" INTEGER NOT NULL,
    "logKey" TEXT NOT NULL,
    "logSha256" TEXT NOT NULL,
    "logSizeBytes" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CheckRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Repository_projectId_key" ON "Repository"("projectId");

-- CreateIndex
CREATE INDEX "Repository_organizationId_id_idx" ON "Repository"("organizationId", "id");

-- CreateIndex
CREATE INDEX "PullRequest_organizationId_id_idx" ON "PullRequest"("organizationId", "id");

-- CreateIndex
CREATE INDEX "PullRequest_repositoryId_id_idx" ON "PullRequest"("repositoryId", "id");

-- CreateIndex
CREATE INDEX "PullRequest_taskId_idx" ON "PullRequest"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "PullRequest_repositoryId_number_key" ON "PullRequest"("repositoryId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "CheckRun_logKey_key" ON "CheckRun"("logKey");

-- CreateIndex
CREATE INDEX "CheckRun_pullRequestId_id_idx" ON "CheckRun"("pullRequestId", "id");

-- CreateIndex
CREATE INDEX "CheckRun_organizationId_id_idx" ON "CheckRun"("organizationId", "id");

-- AddForeignKey
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_pullRequestId_fkey" FOREIGN KEY ("pullRequestId") REFERENCES "PullRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity the database can enforce.
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));

ALTER TABLE "Repository" ADD CONSTRAINT "Repository_values_check" CHECK (
  "templateVersion" >= 1 AND length("name") BETWEEN 1 AND 200 AND length("defaultBranch") BETWEEN 1 AND 100
  AND ("mainSha" IS NULL OR "mainSha" ~ '^[0-9a-f]{40}$')
  AND ("failureDetail" IS NULL OR "failureDetail" IN ('provider_unavailable', 'provider_refused', 'provider_not_found',
    'branch_protection_unavailable', 'sandbox_unavailable'))
  AND (("mergeLeaseToken" IS NULL) = ("mergeLeaseExpiresAt" IS NULL)));

ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_values_check" CHECK (
  "number" >= 1 AND "attempt" >= 1 AND length("branch") BETWEEN 1 AND 200 AND length("body") <= 16384
  AND "headSha" ~ '^[0-9a-f]{40}$' AND "baseSha" ~ '^[0-9a-f]{40}$'
  AND jsonb_typeof("diffStats") = 'array' AND jsonb_array_length("diffStats") <= 60
  AND jsonb_typeof("codeChange") = 'object'
  AND ("phase" IS NULL OR "phase" IN ('checks_running', 'fixing', 'waiting_for_dependencies', 'waiting_for_merge', 'rebasing', 'rerunning_checks'))
  AND ("closedReason" IS NULL OR "closedReason" IN ('conflict', 'checks_failed', 'cancelled', 'superseded', 'run_failed'))
  AND CASE "status"
    WHEN 'open' THEN "closedReason" IS NULL AND "mergedSha" IS NULL AND "mergedAt" IS NULL AND "closedAt" IS NULL
    WHEN 'merged' THEN "mergedSha" ~ '^[0-9a-f]{40}$' AND "mergedAt" IS NOT NULL AND "closedReason" IS NULL AND "phase" IS NULL
    WHEN 'closed' THEN "closedReason" IS NOT NULL AND "closedAt" IS NOT NULL AND "mergedSha" IS NULL AND "phase" IS NULL
  END);

ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_values_check" CHECK (
  "headSha" ~ '^[0-9a-f]{40}$' AND "durationMs" >= 0 AND "timeoutSeconds" > 0
  AND "trigger" IN ('initial', 'corrected', 'rebased')
  AND "logSha256" ~ '^[0-9a-f]{64}$' AND "logSizeBytes" BETWEEN 0 AND 262144 AND length("summary") <= 500
  AND "logKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/check-log/[0-9a-f-]{36}\.log$');

-- A merged pull request never changes again; a closed one may only become merged (a merge that completed before a
-- concurrent close is recorded as truth, REQ-24).
CREATE OR REPLACE FUNCTION aico_pull_request_status_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'merged' AND (NEW.status <> 'merged' OR NEW."mergedSha" IS DISTINCT FROM OLD."mergedSha") THEN
    RAISE EXCEPTION 'A merged pull request cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'closed' AND NEW.status = 'open' THEN
    RAISE EXCEPTION 'A closed pull request cannot reopen' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER pull_request_status_guard BEFORE UPDATE OF status, "mergedSha" ON "PullRequest"
  FOR EACH ROW EXECUTE FUNCTION aico_pull_request_status_guard();

-- Check runs are append-only, like Artifact (function from the phase2a migration).
CREATE TRIGGER check_run_append_only
BEFORE UPDATE OR DELETE ON "CheckRun"
FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER check_run_no_truncate
BEFORE TRUNCATE ON "CheckRun"
FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- Live updates (ADR 0008): ids and statuses only.
CREATE OR REPLACE FUNCTION aico_repository_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'repository.status', 'projectId', NEW."projectId",
      'repositoryId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER repository_status_notify AFTER INSERT OR UPDATE OF status ON "Repository"
  FOR EACH ROW EXECUTE FUNCTION aico_repository_status_notify();

-- Status and (open) phase changes both notify: the merge state shown in the UI follows the phase.
CREATE OR REPLACE FUNCTION aico_pull_request_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.phase IS DISTINCT FROM NEW.phase THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'pull_request.status', 'projectId', NEW."projectId",
      'repositoryId', NEW."repositoryId", 'pullRequestId', NEW.id, 'taskId', NEW."taskId", 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER pull_request_status_notify AFTER INSERT OR UPDATE OF status, phase ON "PullRequest"
  FOR EACH ROW EXECUTE FUNCTION aico_pull_request_status_notify();

CREATE OR REPLACE FUNCTION aico_check_run_created_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pr RECORD;
BEGIN
  SELECT "repositoryId", "taskId" INTO pr FROM "PullRequest" WHERE id = NEW."pullRequestId";
  PERFORM aico_notify_event(jsonb_build_object(
    'organizationId', NEW."organizationId", 'type', 'check_run.created', 'projectId', NEW."projectId",
    'repositoryId', pr."repositoryId", 'pullRequestId', NEW."pullRequestId", 'taskId', pr."taskId",
    'checkRunId', NEW.id, 'status', NEW.status));
  RETURN NULL;
END;
$$;
CREATE TRIGGER check_run_created_notify AFTER INSERT ON "CheckRun"
  FOR EACH ROW EXECUTE FUNCTION aico_check_run_created_notify();

-- The agent event vocabulary gains the engineering run phases.
ALTER TABLE "AgentEvent" DROP CONSTRAINT "AgentEvent_type_check";
ALTER TABLE "AgentEvent" ADD CONSTRAINT "AgentEvent_type_check" CHECK ("type" IN (
  'run.started', 'model.call', 'model.result', 'output.validated', 'output.rejected', 'budget.blocked', 'run.finished',
  'artifact.created', 'workspace.prepared', 'diff.rejected', 'commit.created', 'check.finished', 'pr.opened',
  'merge.finished', 'merge.conflict'));
