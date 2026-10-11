-- Phase 6: releases, environments, deployments, the release policy and the fair claim (ADRs 0015–0017).

-- AlterTable
ALTER TABLE "CheckRun" ADD COLUMN     "releaseId" UUID,
ALTER COLUMN "pullRequestId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Defect" ADD COLUMN     "releaseId" UUID,
ADD COLUMN     "releaseReviewId" UUID;

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "projectId" UUID;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "maxConcurrentRuns" INTEGER,
ADD COLUMN     "maxConcurrentRunsPerProject" INTEGER NOT NULL DEFAULT 2,
ADD COLUMN     "releasePolicy" JSONB NOT NULL DEFAULT '{"v": 1, "freeze": {"active": false, "reason": null}, "enabled": true, "windows": [], "approverRole": "ADMIN", "maxFixRounds": 1, "qaVerification": true, "securityReview": true, "productionApproval": "risk_accepted", "separationOfDuties": false}';

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "kind" "TaskKind" NOT NULL DEFAULT 'work';

-- CreateTable
CREATE TABLE "Release" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "repositoryId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "version" TEXT NOT NULL,
    "candidate" INTEGER NOT NULL,
    "tag" TEXT NOT NULL,
    "finalTag" TEXT,
    "commitSha" TEXT NOT NULL,
    "baseReleaseId" UUID,
    "status" "ReleaseStatus" NOT NULL DEFAULT 'building',
    "phase" TEXT,
    "policy" JSONB NOT NULL,
    "changelog" JSONB NOT NULL,
    "imageId" TEXT,
    "imageRef" TEXT,
    "imageSizeBytes" INTEGER,
    "imageRemovedAt" TIMESTAMPTZ(3),
    "manifestKey" TEXT,
    "manifestSha256" TEXT,
    "manifestSizeBytes" INTEGER,
    "verdict" TEXT,
    "fixRound" INTEGER NOT NULL DEFAULT 0,
    "failureDetail" TEXT,
    "releasedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Release_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReleaseReview" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "releaseId" UUID NOT NULL,
    "runId" UUID,
    "parentRunId" UUID NOT NULL,
    "kind" "ReleaseReviewKind" NOT NULL,
    "candidate" INTEGER NOT NULL,
    "verdict" "ReviewVerdict" NOT NULL,
    "counts" JSONB NOT NULL,
    "documentKey" TEXT,
    "documentSha256" TEXT,
    "documentSizeBytes" INTEGER,
    "summary" TEXT NOT NULL,
    "skipReason" "ReviewSkipReason",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReleaseReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReleaseReport" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "releaseId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "documentKey" TEXT NOT NULL,
    "documentSha256" TEXT NOT NULL,
    "documentSizeBytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReleaseReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Environment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "name" "EnvironmentName" NOT NULL,
    "port" INTEGER,
    "networkName" TEXT NOT NULL,
    "desiredState" TEXT NOT NULL DEFAULT 'stopped',
    "status" TEXT NOT NULL DEFAULT 'empty',
    "health" TEXT NOT NULL DEFAULT 'unknown',
    "healthCheckedAt" TIMESTAMPTZ(3),
    "consecutiveHealthFailures" INTEGER NOT NULL DEFAULT 0,
    "currentReleaseId" UUID,
    "currentDeploymentId" UUID,
    "previousReleaseId" UUID,
    "previousDeploymentId" UUID,
    "leaseToken" UUID,
    "leaseExpiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Environment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Deployment" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "releaseId" UUID,
    "action" "DeploymentAction" NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" "DeploymentStatus" NOT NULL,
    "phase" TEXT,
    "requestedById" UUID,
    "approvalId" UUID,
    "reason" TEXT,
    "fromReleaseId" UUID,
    "podName" TEXT,
    "notBefore" TIMESTAMPTZ(3),
    "failureDetail" TEXT,
    "logKey" TEXT,
    "logSha256" TEXT,
    "logSizeBytes" INTEGER,
    "durationMs" INTEGER,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Deployment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Release_manifestKey_key" ON "Release"("manifestKey");

-- CreateIndex
CREATE INDEX "Release_organizationId_id_idx" ON "Release"("organizationId", "id");

-- CreateIndex
CREATE INDEX "Release_organizationId_projectId_id_idx" ON "Release"("organizationId", "projectId", "id");

-- CreateIndex
CREATE INDEX "Release_taskId_idx" ON "Release"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "Release_projectId_version_candidate_key" ON "Release"("projectId", "version", "candidate");

-- CreateIndex
CREATE UNIQUE INDEX "Release_repositoryId_tag_key" ON "Release"("repositoryId", "tag");

-- CreateIndex
CREATE UNIQUE INDEX "Release_released_version_key" ON "Release"("projectId", "version") WHERE (status = 'released'::"ReleaseStatus");

-- CreateIndex
CREATE UNIQUE INDEX "ReleaseReview_documentKey_key" ON "ReleaseReview"("documentKey");

-- CreateIndex
CREATE INDEX "ReleaseReview_releaseId_id_idx" ON "ReleaseReview"("releaseId", "id");

-- CreateIndex
CREATE INDEX "ReleaseReview_organizationId_id_idx" ON "ReleaseReview"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReleaseReport_documentKey_key" ON "ReleaseReport"("documentKey");

-- CreateIndex
CREATE INDEX "ReleaseReport_organizationId_id_idx" ON "ReleaseReport"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ReleaseReport_releaseId_version_key" ON "ReleaseReport"("releaseId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "Environment_port_key" ON "Environment"("port");

-- CreateIndex
CREATE UNIQUE INDEX "Environment_networkName_key" ON "Environment"("networkName");

-- CreateIndex
CREATE INDEX "Environment_organizationId_id_idx" ON "Environment"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Environment_projectId_name_key" ON "Environment"("projectId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Deployment_logKey_key" ON "Deployment"("logKey");

-- CreateIndex
CREATE INDEX "Deployment_environmentId_id_idx" ON "Deployment"("environmentId", "id" DESC);

-- CreateIndex
CREATE INDEX "Deployment_organizationId_id_idx" ON "Deployment"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Deployment_one_running_key" ON "Deployment"("environmentId") WHERE (status = 'running'::"DeploymentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "Deployment_one_pending_deploy_key" ON "Deployment"("environmentId") WHERE ((action = 'deploy'::"DeploymentAction") AND (status = ANY (ARRAY['awaiting_approval'::"DeploymentStatus", 'waiting'::"DeploymentStatus"])));

-- CreateIndex
CREATE INDEX "CheckRun_releaseId_id_idx" ON "CheckRun"("releaseId", "id");

-- CreateIndex
CREATE INDEX "Defect_releaseId_status_idx" ON "Defect"("releaseId", "status");

-- CreateIndex
CREATE INDEX "Job_fair_claim_idx" ON "Job"("queue", "projectId", "runAfter", "id") WHERE (status = 'queued'::"JobStatus");

-- CreateIndex
CREATE UNIQUE INDEX "Task_one_release_task_key" ON "Task"("projectId") WHERE (kind = 'release'::"TaskKind");

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_releaseReviewId_fkey" FOREIGN KEY ("releaseReviewId") REFERENCES "ReleaseReview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Release" ADD CONSTRAINT "Release_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Release" ADD CONSTRAINT "Release_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Release" ADD CONSTRAINT "Release_repositoryId_fkey" FOREIGN KEY ("repositoryId") REFERENCES "Repository"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Release" ADD CONSTRAINT "Release_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Release" ADD CONSTRAINT "Release_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Release" ADD CONSTRAINT "Release_baseReleaseId_fkey" FOREIGN KEY ("baseReleaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReview" ADD CONSTRAINT "ReleaseReview_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReview" ADD CONSTRAINT "ReleaseReview_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReview" ADD CONSTRAINT "ReleaseReview_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReview" ADD CONSTRAINT "ReleaseReview_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReview" ADD CONSTRAINT "ReleaseReview_parentRunId_fkey" FOREIGN KEY ("parentRunId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReport" ADD CONSTRAINT "ReleaseReport_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReport" ADD CONSTRAINT "ReleaseReport_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseReport" ADD CONSTRAINT "ReleaseReport_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Environment" ADD CONSTRAINT "Environment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Environment" ADD CONSTRAINT "Environment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Environment" ADD CONSTRAINT "Environment_currentReleaseId_fkey" FOREIGN KEY ("currentReleaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Environment" ADD CONSTRAINT "Environment_previousReleaseId_fkey" FOREIGN KEY ("previousReleaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_releaseId_fkey" FOREIGN KEY ("releaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_fromReleaseId_fkey" FOREIGN KEY ("fromReleaseId") REFERENCES "Release"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_approvalId_fkey" FOREIGN KEY ("approvalId") REFERENCES "Approval"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------------
-- Backfill (REQ-9): every existing job gets its task's project.
UPDATE "Job" j SET "projectId" = t."projectId"
FROM "Task" t
WHERE j."projectId" IS NULL AND (j.payload->>'taskId') ~ '^[0-9a-f-]{36}$' AND t.id = (j.payload->>'taskId')::uuid;

-- ---------------------------------------------------------------------------------------------------------------------
-- Constraint rewrites (REQ-10) and new integrity the database can enforce (REQ-5–REQ-8).

ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_phase4_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable',
    'repository_not_adopted', 'provider_mismatch', 'review_unavailable', 'review_invalid', 'gate_rejected',
    'release_build_failed', 'verification_failed', 'release_rejected', 'production_deploy_failed', 'deploy_infrastructure',
    'release_image_missing'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));

ALTER TABLE "AgentEvent" DROP CONSTRAINT "AgentEvent_type_check";
ALTER TABLE "AgentEvent" ADD CONSTRAINT "AgentEvent_type_check" CHECK ("type" IN (
  'run.started', 'model.call', 'model.result', 'output.validated', 'output.rejected', 'budget.blocked', 'run.finished',
  'artifact.created', 'workspace.prepared', 'diff.rejected', 'commit.created', 'check.finished', 'pr.opened',
  'merge.finished', 'merge.conflict', 'secrets.scanned', 'audit.finished', 'review.started', 'review.finished',
  'defects.recorded', 'remediation.started', 'gate.decided',
  'release.cut', 'release.checks_finished', 'release.packaged', 'deployment.started', 'deployment.switched',
  'deployment.finished', 'release.verified', 'release.fix_round', 'release.released', 'release.skipped'));

ALTER TABLE "CheckRun" DROP CONSTRAINT "CheckRun_values_check";
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_values_check" CHECK (
  "headSha" ~ '^[0-9a-f]{40}$' AND "durationMs" >= 0 AND ("timeoutSeconds" IS NULL OR "timeoutSeconds" > 0)
  AND "trigger" IN ('initial', 'corrected', 'rebased', 'remediation', 'resumed', 'release')
  AND "logSha256" ~ '^[0-9a-f]{64}$' AND "logSizeBytes" BETWEEN 0 AND 262144 AND length("summary") <= 500
  AND "logKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/check-log/[0-9a-f-]{36}\.log$');
-- Exactly one subject: a pull request (Phase 4/5) or a release (Phase 6, trigger `release`).
ALTER TABLE "CheckRun" ADD CONSTRAINT "CheckRun_subject_check" CHECK (
  ("pullRequestId" IS NULL) <> ("releaseId" IS NULL) AND (("releaseId" IS NOT NULL) = ("trigger" = 'release')));

ALTER TABLE "Organization" ADD CONSTRAINT "Organization_phase6_check" CHECK (
  jsonb_typeof("releasePolicy") = 'object'
  AND "maxConcurrentRunsPerProject" BETWEEN 1 AND 8
  AND ("maxConcurrentRuns" IS NULL OR "maxConcurrentRuns" BETWEEN 1 AND 8));

-- Release defects carry their release and no pull request; smoke defects have no review (REQ-8).
ALTER TABLE "Defect" ADD CONSTRAINT "Defect_release_check" CHECK (
  ("source" IN ('release_security_review', 'release_qa_verification', 'smoke')) = ("releaseId" IS NOT NULL)
  AND ("releaseId" IS NULL OR "pullRequestId" IS NULL)
  AND ("source" <> 'smoke' OR "releaseReviewId" IS NULL)
  AND ("releaseReviewId" IS NULL OR "source" IN ('release_security_review', 'release_qa_verification'))
  AND ("reviewId" IS NULL OR "releaseReviewId" IS NULL));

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
    'awaiting_approval', 'waiting_for_window', 'waiting_for_capacity', 'deploying_production', 'finalizing'))
  AND ("failureDetail" IS NULL OR "failureDetail" IN ('release_build_failed', 'verification_failed', 'release_rejected',
    'production_deploy_failed', 'deploy_infrastructure', 'release_image_missing'))
  AND ("baseReleaseId" IS NULL OR "baseReleaseId" <> "id"));

ALTER TABLE "ReleaseReview" ADD CONSTRAINT "ReleaseReview_values_check" CHECK (
  "candidate" >= 1 AND length("summary") <= 500 AND jsonb_typeof("counts") = 'object'
  AND ("verdict" = 'skipped') = ("runId" IS NULL)
  AND ("verdict" = 'skipped') = ("skipReason" IS NOT NULL)
  AND ("skipReason" IS NULL OR "skipReason" = 'policy_off')
  AND ("verdict" IN ('skipped', 'error')) = ("documentKey" IS NULL)
  AND ("documentKey" IS NULL) = ("documentSha256" IS NULL) AND ("documentKey" IS NULL) = ("documentSizeBytes" IS NULL)
  AND ("documentSha256" IS NULL OR "documentSha256" ~ '^[0-9a-f]{64}$')
  AND ("documentSizeBytes" IS NULL OR "documentSizeBytes" BETWEEN 0 AND 262144)
  AND ("documentKey" IS NULL OR "documentKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/release-review/[0-9a-f-]{36}\.json$')
  AND ("runId" IS NULL OR "runId" <> "parentRunId"));

ALTER TABLE "ReleaseReport" ADD CONSTRAINT "ReleaseReport_values_check" CHECK (
  "version" >= 1 AND "stage" IN ('verification', 'final')
  AND "documentSha256" ~ '^[0-9a-f]{64}$' AND "documentSizeBytes" BETWEEN 0 AND 1048576
  AND "documentKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/release-report/[0-9a-f-]{36}\.json$');

ALTER TABLE "Environment" ADD CONSTRAINT "Environment_values_check" CHECK (
  ("port" IS NULL OR "port" BETWEEN 1024 AND 32767)
  AND "networkName" = 'aico-env-' || "id"::text
  AND "desiredState" IN ('running', 'stopped')
  AND "status" IN ('empty', 'deploying', 'running', 'stopped', 'failed')
  AND "health" IN ('unknown', 'healthy', 'unhealthy')
  AND "consecutiveHealthFailures" >= 0
  AND ("leaseToken" IS NULL) = ("leaseExpiresAt" IS NULL)
  AND ("previousReleaseId" IS NULL OR "currentReleaseId" IS NULL OR "previousReleaseId" <> "currentReleaseId")
  AND ("currentReleaseId" IS NULL) = ("currentDeploymentId" IS NULL)
  AND ("previousReleaseId" IS NULL) = ("previousDeploymentId" IS NULL));

ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_values_check" CHECK (
  "trigger" IN ('release_pipeline', 'manual', 'reconcile')
  AND ("reason" IS NULL OR length("reason") BETWEEN 1 AND 1000)
  AND ("releaseId" IS NULL) = ("action" = 'stop')
  AND ("finishedAt" IS NOT NULL) = ("status" IN ('succeeded', 'failed', 'rolled_back', 'cancelled', 'rejected'))
  AND ("podName" IS NULL OR "podName" ~ '^aico-[0-9a-f-]{36}$')
  AND ("phase" IS NULL OR "phase" IN ('starting', 'health', 'probes', 'smoke', 'switching', 'draining'))
  AND ("failureDetail" IS NULL OR "failureDetail" IN ('interrupted', 'health_failed', 'probes_failed', 'smoke_failed',
    'post_switch_failed', 'release_image_missing', 'deploy_infrastructure', 'ports_exhausted', 'capacity'))
  AND ("logKey" IS NULL) = ("logSha256" IS NULL) AND ("logKey" IS NULL) = ("logSizeBytes" IS NULL)
  AND ("logSha256" IS NULL OR "logSha256" ~ '^[0-9a-f]{64}$')
  AND ("logSizeBytes" IS NULL OR "logSizeBytes" BETWEEN 0 AND 262144)
  AND ("logKey" IS NULL OR "logKey" ~ '^org/[0-9a-f-]{36}/project/[0-9a-f-]{36}/deployment-log/[0-9a-f-]{36}\.log$')
  AND ("durationMs" IS NULL OR "durationMs" >= 0)
  AND ("status" <> 'awaiting_approval' OR "approvalId" IS NOT NULL)
  AND ("trigger" <> 'manual' OR "requestedById" IS NOT NULL));

-- ---------------------------------------------------------------------------------------------------------------------
-- Triggers.

-- Release reviews and reports are append-only (function from the phase2a migration).
CREATE TRIGGER release_review_append_only BEFORE UPDATE OR DELETE ON "ReleaseReview"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER release_review_no_truncate BEFORE TRUNCATE ON "ReleaseReview"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER release_report_append_only BEFORE UPDATE OR DELETE ON "ReleaseReport"
  FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER release_report_no_truncate BEFORE TRUNCATE ON "ReleaseReport"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- A terminal deployment never changes (REQ-47); deployments are never deleted.
CREATE OR REPLACE FUNCTION aico_deployment_terminal_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('succeeded', 'failed', 'rolled_back', 'cancelled', 'rejected') THEN
    RAISE EXCEPTION 'A finished deployment cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER deployment_terminal_guard BEFORE UPDATE ON "Deployment"
  FOR EACH ROW EXECUTE FUNCTION aico_deployment_terminal_guard();
CREATE TRIGGER deployment_no_delete BEFORE DELETE OR TRUNCATE ON "Deployment"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- A terminal release status never changes (only its image record may: retention sets imageRemovedAt).
CREATE OR REPLACE FUNCTION aico_release_status_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('build_failed', 'verification_failed', 'released', 'rejected', 'superseded', 'cancelled', 'abandoned')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'A finished release cannot change status' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER release_status_guard BEFORE UPDATE OF status ON "Release"
  FOR EACH ROW EXECUTE FUNCTION aico_release_status_guard();
CREATE TRIGGER release_no_delete BEFORE DELETE OR TRUNCATE ON "Release"
  FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- A check run of a release has no pull request.
CREATE OR REPLACE FUNCTION aico_check_run_created_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pr RECORD;
BEGIN
  IF NEW."pullRequestId" IS NOT NULL THEN
    SELECT "repositoryId", "taskId" INTO pr FROM "PullRequest" WHERE id = NEW."pullRequestId";
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'check_run.created', 'projectId', NEW."projectId",
      'repositoryId', pr."repositoryId", 'pullRequestId', NEW."pullRequestId", 'taskId', pr."taskId",
      'checkRunId', NEW.id, 'status', NEW.status));
  ELSE
    SELECT "repositoryId", "taskId" INTO pr FROM "Release" WHERE id = NEW."releaseId";
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'check_run.created', 'projectId', NEW."projectId",
      'repositoryId', pr."repositoryId", 'releaseId', NEW."releaseId", 'taskId', pr."taskId",
      'checkRunId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;

-- Live updates (ADR 0008, REQ-113): ids and statuses only.
CREATE OR REPLACE FUNCTION aico_release_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.phase IS DISTINCT FROM NEW.phase THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'release.status', 'projectId', NEW."projectId",
      'releaseId', NEW.id, 'taskId', NEW."taskId", 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER release_status_notify AFTER INSERT OR UPDATE OF status, phase ON "Release"
  FOR EACH ROW EXECUTE FUNCTION aico_release_status_notify();

CREATE OR REPLACE FUNCTION aico_environment_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status OR OLD.health IS DISTINCT FROM NEW.health
     OR OLD."currentReleaseId" IS DISTINCT FROM NEW."currentReleaseId" OR OLD.port IS DISTINCT FROM NEW.port
     OR OLD."desiredState" IS DISTINCT FROM NEW."desiredState" THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'environment.status', 'projectId', NEW."projectId",
      'environmentId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER environment_status_notify AFTER INSERT OR UPDATE OF status, health, "currentReleaseId", port, "desiredState" ON "Environment"
  FOR EACH ROW EXECUTE FUNCTION aico_environment_status_notify();

CREATE OR REPLACE FUNCTION aico_deployment_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'deployment.status', 'projectId', NEW."projectId",
      'environmentId', NEW."environmentId", 'deploymentId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER deployment_status_notify AFTER INSERT OR UPDATE OF status ON "Deployment"
  FOR EACH ROW EXECUTE FUNCTION aico_deployment_status_notify();

CREATE OR REPLACE FUNCTION aico_release_review_created_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM aico_notify_event(jsonb_build_object(
    'organizationId', NEW."organizationId", 'type', 'release_review.created', 'projectId', NEW."projectId",
    'releaseId', NEW."releaseId", 'reviewId', NEW.id, 'status', NEW.verdict));
  RETURN NULL;
END;
$$;
CREATE TRIGGER release_review_created_notify AFTER INSERT ON "ReleaseReview"
  FOR EACH ROW EXECUTE FUNCTION aico_release_review_created_notify();
