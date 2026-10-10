-- Phase 5: quality gate tables, columns, constraints and triggers (ADRs 0012–0014).

-- DropIndex
DROP INDEX "AgentRun_taskId_attempt_key";

-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN     "parentRunId" UUID,
ADD COLUMN     "purpose" "AgentRunPurpose" NOT NULL DEFAULT 'task',
ADD COLUMN     "round" INTEGER NOT NULL DEFAULT 0;

-- AlterTable: the approval's project (A-13), backfilled from subjectId for project subjects (the only kind so far).
ALTER TABLE "Approval" ADD COLUMN     "projectId" UUID;
UPDATE "Approval" SET "projectId" = "subjectId" WHERE "subjectType" = 'project';
ALTER TABLE "Approval" ALTER COLUMN "projectId" SET NOT NULL;

-- AlterTable
ALTER TABLE "CheckRun" ALTER COLUMN "timeoutSeconds" DROP NOT NULL,
ALTER COLUMN "stepLimitSeconds" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "qualityPolicy" JSONB NOT NULL DEFAULT '{"v": 1, "lint": true, "audit": true, "qaReview": true, "blockSeverity": "high", "securityReview": true, "maxRemediationRounds": 2}';

-- AlterTable
ALTER TABLE "PullRequest" ADD COLUMN     "gatePolicy" JSONB,
ADD COLUMN     "remediationRounds" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reviewedHeadSha" TEXT;

-- CreateTable
CREATE TABLE "PullRequestReview" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "pullRequestId" UUID NOT NULL,
    "runId" UUID,
    "parentRunId" UUID NOT NULL,
    "kind" "ReviewKind" NOT NULL,
    "round" INTEGER NOT NULL,
    "headSha" TEXT NOT NULL,
    "verdict" "ReviewVerdict" NOT NULL,
    "counts" JSONB NOT NULL,
    "documentKey" TEXT,
    "documentSha256" TEXT,
    "documentSizeBytes" INTEGER,
    "summary" TEXT NOT NULL,
    "skipReason" "ReviewSkipReason",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PullRequestReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Defect" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "repositoryId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "pullRequestId" UUID,
    "runId" UUID NOT NULL,
    "reviewId" UUID,
    "source" "DefectSource" NOT NULL,
    "severity" "DefectSeverity" NOT NULL,
    "category" TEXT NOT NULL,
    "cwe" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "recommendation" TEXT NOT NULL,
    "path" TEXT,
    "line" INTEGER,
    "fingerprint" TEXT NOT NULL,
    "blocking" BOOLEAN NOT NULL,
    "remediable" BOOLEAN NOT NULL,
    "status" "DefectStatus" NOT NULL DEFAULT 'open',
    "round" INTEGER NOT NULL DEFAULT 0,
    "findingId" TEXT,
    "ruleId" TEXT,
    "preview" TEXT,
    "advisoryUrl" TEXT,
    "resolvedAt" TIMESTAMPTZ(3),
    "resolvedById" UUID,
    "resolvedByRunId" UUID,
    "resolutionReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Defect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DependencyAudit" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "repositoryId" UUID NOT NULL,
    "lockfileSha256" TEXT NOT NULL,
    "status" "DependencyAuditStatus" NOT NULL,
    "advisories" JSONB NOT NULL,
    "counts" JSONB NOT NULL,
    "logKey" TEXT NOT NULL,
    "logSha256" TEXT NOT NULL,
    "logSizeBytes" INTEGER NOT NULL,
    "ranAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DependencyAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PullRequestReview_documentKey_key" ON "PullRequestReview"("documentKey");

-- CreateIndex
CREATE INDEX "PullRequestReview_organizationId_id_idx" ON "PullRequestReview"("organizationId", "id");

-- CreateIndex
CREATE INDEX "PullRequestReview_pullRequestId_id_idx" ON "PullRequestReview"("pullRequestId", "id");

-- CreateIndex
CREATE INDEX "Defect_organizationId_projectId_status_id_idx" ON "Defect"("organizationId", "projectId", "status", "id");

-- CreateIndex
CREATE INDEX "Defect_organizationId_id_idx" ON "Defect"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Defect_pullRequestId_status_idx" ON "Defect"("pullRequestId", "status");

-- CreateIndex
CREATE INDEX "Defect_taskId_idx" ON "Defect"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "Defect_audit_fingerprint_key" ON "Defect"("repositoryId", "fingerprint") WHERE (source = 'audit'::"DefectSource");

-- CreateIndex
CREATE UNIQUE INDEX "DependencyAudit_logKey_key" ON "DependencyAudit"("logKey");

-- CreateIndex
CREATE INDEX "DependencyAudit_repositoryId_lockfileSha256_ranAt_idx" ON "DependencyAudit"("repositoryId", "lockfileSha256", "ranAt" DESC);

-- CreateIndex
CREATE INDEX "DependencyAudit_organizationId_id_idx" ON "DependencyAudit"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_taskId_attempt_key" ON "AgentRun"("taskId", "attempt") WHERE ("parentRunId" IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_parentRunId_purpose_round_key" ON "AgentRun"("parentRunId", "purpose", "round");

-- CreateIndex
CREATE INDEX "Approval_projectId_status_idx" ON "Approval"("projectId", "status");

-- AddForeignKey
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_parentRunId_fkey" FOREIGN KEY ("parentRunId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequestReview" ADD CONSTRAINT "PullRequestReview_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequestReview" ADD CONSTRAINT "PullRequestReview_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequestReview" ADD CONSTRAINT "PullRequestReview_pullRequestId_fkey" FOREIGN KEY ("pullRequestId") REFERENCES "PullRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequestReview" ADD CONSTRAINT "PullRequestReview_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PullRequestReview" ADD CONSTRAINT "PullRequestReview_parentRunId_fkey" FOREIGN KEY ("parentRunId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_pullRequestId_fkey" FOREIGN KEY ("pullRequestId") REFERENCES "PullRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_reviewId_fkey" FOREIGN KEY ("reviewId") REFERENCES "PullRequestReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_resolvedByRunId_fkey" FOREIGN KEY ("resolvedByRunId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DependencyAudit" ADD CONSTRAINT "DependencyAudit_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DependencyAudit" ADD CONSTRAINT "DependencyAudit_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------------
-- Integrity the database can enforce (Phase 5).

-- A review run has a parent; a top-level run never does (ADR 0013).
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase5_check" CHECK (
  ("purpose" = 'task') = ("parentRunId" IS NULL) AND "round" >= 0 AND ("parentRunId" IS NULL OR "parentRunId" <> "id"));

ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_phase4_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable',
    'repository_not_adopted', 'provider_mismatch', 'review_unavailable', 'review_invalid', 'gate_rejected'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));

ALTER TABLE "Organization" ADD CONSTRAINT "Organization_quality_policy_check" CHECK (jsonb_typeof("qualityPolicy") = 'object');

ALTER TABLE "PullRequest" DROP CONSTRAINT "PullRequest_values_check";
ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_values_check" CHECK (
  "number" >= 1 AND "attempt" >= 1 AND length("branch") BETWEEN 1 AND 200 AND length("body") <= 16384
  AND "headSha" ~ '^[0-9a-f]{40}$' AND "baseSha" ~ '^[0-9a-f]{40}$'
  AND jsonb_typeof("diffStats") = 'array' AND jsonb_array_length("diffStats") <= 60
  AND jsonb_typeof("codeChange") = 'object'
  AND ("gatePolicy" IS NULL OR jsonb_typeof("gatePolicy") = 'object')
  AND "remediationRounds" BETWEEN 0 AND 3
  AND ("reviewedHeadSha" IS NULL OR "reviewedHeadSha" ~ '^[0-9a-f]{40}$')
  AND ("phase" IS NULL OR "phase" IN ('checks_running', 'fixing', 'waiting_for_dependencies', 'waiting_for_merge', 'rebasing',
    'rerunning_checks', 'scanning', 'reviewing', 'remediating', 'awaiting_decision'))
  AND ("closedReason" IS NULL OR "closedReason" IN ('conflict', 'checks_failed', 'cancelled', 'superseded', 'run_failed', 'gate_rejected'))
  AND CASE "status"
    WHEN 'open' THEN "closedReason" IS NULL AND "mergedSha" IS NULL AND "mergedAt" IS NULL AND "closedAt" IS NULL
    WHEN 'merged' THEN "mergedSha" ~ '^[0-9a-f]{40}$' AND "mergedAt" IS NOT NULL AND "closedReason" IS NULL AND "phase" IS NULL
    WHEN 'closed' THEN "closedReason" IS NOT NULL AND "closedAt" IS NOT NULL AND "mergedSha" IS NULL AND "phase" IS NULL
  END);

-- The orchestrator-run secrets step and skipped steps have no timeouts; sandbox steps keep both (A-28: every check run
-- has a check-log object).
ALTER TABLE "CheckRun" DROP CONSTRAINT "CheckRun_values_check";
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_values_check" CHECK (
  "headSha" ~ '^[0-9a-f]{40}$' AND "durationMs" >= 0 AND ("timeoutSeconds" IS NULL OR "timeoutSeconds" > 0)
  AND "trigger" IN ('initial', 'corrected', 'rebased', 'remediation', 'resumed')
  AND "logSha256" ~ '^[0-9a-f]{64}$' AND "logSizeBytes" BETWEEN 0 AND 262144 AND length("summary") <= 500
  AND "logKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/check-log/[0-9a-f-]{36}\.log$');
ALTER TABLE "CheckRun" DROP CONSTRAINT "CheckRun_step_limit_check";
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_step_limit_check" CHECK (
  ("timeoutSeconds" IS NULL) = ("stepLimitSeconds" IS NULL)
  AND ("stepLimitSeconds" IS NULL OR ("stepLimitSeconds" > 0 AND "timeoutSeconds" <= "stepLimitSeconds")));

ALTER TABLE "PullRequestReview" ADD CONSTRAINT "PullRequestReview_values_check" CHECK (
  "headSha" ~ '^[0-9a-f]{40}$' AND "round" >= 0 AND length("summary") <= 500 AND jsonb_typeof("counts") = 'object'
  AND ("verdict" = 'skipped') = ("runId" IS NULL)
  AND ("verdict" = 'skipped') = ("skipReason" IS NOT NULL)
  AND ("verdict" IN ('skipped', 'error')) = ("documentKey" IS NULL)
  AND ("documentKey" IS NULL) = ("documentSha256" IS NULL) AND ("documentKey" IS NULL) = ("documentSizeBytes" IS NULL)
  AND ("documentSha256" IS NULL OR "documentSha256" ~ '^[0-9a-f]{64}$')
  AND ("documentSizeBytes" IS NULL OR "documentSizeBytes" BETWEEN 0 AND 262144)
  AND ("documentKey" IS NULL OR "documentKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/review/[0-9a-f-]{36}\.json$')
  AND ("runId" IS NULL OR "runId" <> "parentRunId"));

ALTER TABLE "Defect" ADD CONSTRAINT "Defect_values_check" CHECK (
  ("cwe" IS NULL OR "cwe" ~ '^CWE-[0-9]{1,5}$') AND "fingerprint" ~ '^[0-9a-f]{64}$'
  AND ("line" IS NULL OR "line" >= 1) AND "round" >= 0
  AND length("category") BETWEEN 1 AND 100 AND length("title") BETWEEN 1 AND 200
  AND length("description") <= 2000 AND length("recommendation") <= 2000
  AND ("path" IS NULL OR length("path") BETWEEN 1 AND 500)
  AND ("resolutionReason" IS NULL OR length("resolutionReason") <= 1000)
  AND ("preview" IS NULL OR length("preview") <= 100) AND ("ruleId" IS NULL OR length("ruleId") <= 64)
  AND ("findingId" IS NULL OR length("findingId") <= 64)
  AND ("advisoryUrl" IS NULL OR "advisoryUrl" ~ '^https://')
  AND ("status" = 'open') = ("resolvedAt" IS NULL)
  AND ("source" <> 'audit' OR NOT "remediable"));

ALTER TABLE "DependencyAudit" ADD CONSTRAINT "DependencyAudit_values_check" CHECK (
  "lockfileSha256" ~ '^[0-9a-f]{64}$' AND jsonb_typeof("advisories") = 'array' AND jsonb_array_length("advisories") <= 200
  AND jsonb_typeof("counts") = 'object' AND "logSha256" ~ '^[0-9a-f]{64}$' AND "logSizeBytes" BETWEEN 0 AND 262144
  AND "logKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/audit/[0-9a-f-]{36}\.json$');

-- Reviews and audit results are append-only, like CheckRun (function from the phase2a migration).
CREATE TRIGGER pull_request_review_append_only BEFORE UPDATE OR DELETE ON "PullRequestReview"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER pull_request_review_no_truncate BEFORE TRUNCATE ON "PullRequestReview"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER dependency_audit_append_only BEFORE UPDATE OR DELETE ON "DependencyAudit"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER dependency_audit_no_truncate BEFORE TRUNCATE ON "DependencyAudit"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- Every defect status but `open` is terminal (REQ-43): any other change of status is refused.
CREATE OR REPLACE FUNCTION aico_defect_status_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'A resolved defect cannot change status' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER defect_status_guard BEFORE UPDATE OF status ON "Defect"
  FOR EACH ROW EXECUTE FUNCTION aico_defect_status_guard();
CREATE TRIGGER defect_no_delete BEFORE DELETE OR TRUNCATE ON "Defect"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- A pull request closed without merging (any reason) makes its open defects obsolete, except audit defects, which are
-- repository-scoped (REQ-43, A-5). In the closing transaction, wherever the close happens (worker, control, cancel).
CREATE OR REPLACE FUNCTION aico_pull_request_closed_obsoletes_defects() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
    UPDATE "Defect" SET status = 'obsolete', "resolvedAt" = now(), "updatedAt" = now()
    WHERE "pullRequestId" = NEW.id AND status = 'open' AND source <> 'audit';
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER pull_request_closed_obsoletes_defects AFTER UPDATE OF status ON "PullRequest"
  FOR EACH ROW EXECUTE FUNCTION aico_pull_request_closed_obsoletes_defects();

-- Live updates (ADR 0008, REQ-65): ids and statuses only.
CREATE OR REPLACE FUNCTION aico_defect_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'defect.status', 'projectId', NEW."projectId",
      'pullRequestId', NEW."pullRequestId", 'taskId', NEW."taskId", 'defectId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER defect_status_notify AFTER INSERT OR UPDATE OF status ON "Defect"
  FOR EACH ROW EXECUTE FUNCTION aico_defect_status_notify();

CREATE OR REPLACE FUNCTION aico_review_created_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pr RECORD;
BEGIN
  SELECT "taskId" INTO pr FROM "PullRequest" WHERE id = NEW."pullRequestId";
  PERFORM aico_notify_event(jsonb_build_object(
    'organizationId', NEW."organizationId", 'type', 'review.created', 'projectId', NEW."projectId",
    'pullRequestId', NEW."pullRequestId", 'taskId', pr."taskId", 'reviewId', NEW.id, 'status', NEW.verdict));
  RETURN NULL;
END;
$$;
CREATE TRIGGER review_created_notify AFTER INSERT ON "PullRequestReview"
  FOR EACH ROW EXECUTE FUNCTION aico_review_created_notify();

-- Approvals of every subject type now name their project.
CREATE OR REPLACE FUNCTION aico_approval_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'approval.status', 'approvalId', NEW.id,
      'projectId', NEW."projectId", 'taskId', CASE WHEN NEW."subjectType" = 'task' THEN NEW."subjectId" END, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;

-- The agent event vocabulary gains the quality-gate steps.
ALTER TABLE "AgentEvent" DROP CONSTRAINT "AgentEvent_type_check";
ALTER TABLE "AgentEvent" ADD CONSTRAINT "AgentEvent_type_check" CHECK ("type" IN (
  'run.started', 'model.call', 'model.result', 'output.validated', 'output.rejected', 'budget.blocked', 'run.finished',
  'artifact.created', 'workspace.prepared', 'diff.rejected', 'commit.created', 'check.finished', 'pr.opened',
  'merge.finished', 'merge.conflict', 'secrets.scanned', 'audit.finished', 'review.started', 'review.finished',
  'defects.recorded', 'remediation.started', 'gate.decided'));
