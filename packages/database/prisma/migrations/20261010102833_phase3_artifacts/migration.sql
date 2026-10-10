-- CreateEnum
CREATE TYPE "ArtifactKind" AS ENUM ('requirements', 'backlog', 'technical_plan');

-- AlterTable
ALTER TABLE "Task" ADD COLUMN     "artifactInputIds" UUID[] DEFAULT ARRAY[]::UUID[],
ADD COLUMN     "estimate" TEXT,
ADD COLUMN     "traceIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Artifact" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "kind" "ArtifactKind" NOT NULL,
    "schemaId" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'application/json',
    "createdByAgentId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Artifact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Artifact_storageKey_key" ON "Artifact"("storageKey");

-- CreateIndex
CREATE INDEX "Artifact_organizationId_projectId_kind_id_idx" ON "Artifact"("organizationId", "projectId", "kind", "id");

-- CreateIndex
CREATE INDEX "Artifact_organizationId_kind_id_idx" ON "Artifact"("organizationId", "kind", "id");

-- CreateIndex
CREATE INDEX "Artifact_organizationId_id_idx" ON "Artifact"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Artifact_taskId_version_key" ON "Artifact"("taskId", "version");

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "Task"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_createdByAgentId_fkey" FOREIGN KEY ("createdByAgentId") REFERENCES "Agent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity the database can enforce.
ALTER TABLE "Artifact" ADD CONSTRAINT "Artifact_values_check" CHECK (
  "version" >= 1 AND "schemaVersion" >= 1 AND "sizeBytes" >= 0 AND "sha256" ~ '^[0-9a-f]{64}$'
  AND "contentType" = 'application/json');
ALTER TABLE "Task" ADD CONSTRAINT "Task_estimate_check" CHECK ("estimate" IS NULL OR "estimate" IN ('xs', 's', 'm', 'l', 'xl'));

-- Artifacts are append-only, like AgentEvent and CostRecord (function from the phase2a migration).
CREATE TRIGGER artifact_append_only
BEFORE UPDATE OR DELETE ON "Artifact"
FOR EACH ROW EXECUTE FUNCTION append_only_reject_mutation();
CREATE TRIGGER artifact_no_truncate
BEFORE TRUNCATE ON "Artifact"
FOR EACH STATEMENT EXECUTE FUNCTION append_only_reject_mutation();

-- Live updates (ADR 0008): every committed artifact insert notifies `artifact.created` with ids only.
CREATE OR REPLACE FUNCTION aico_artifact_created_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM aico_notify_event(jsonb_build_object(
    'organizationId', NEW."organizationId", 'type', 'artifact.created', 'projectId', NEW."projectId",
    'taskId', NEW."taskId", 'artifactId', NEW.id));
  RETURN NULL;
END;
$$;
CREATE TRIGGER artifact_created_notify AFTER INSERT ON "Artifact"
  FOR EACH ROW EXECUTE FUNCTION aico_artifact_created_notify();

-- The agent event vocabulary gains `artifact.created` (REQ-15).
ALTER TABLE "AgentEvent" DROP CONSTRAINT "AgentEvent_type_check";
ALTER TABLE "AgentEvent" ADD CONSTRAINT "AgentEvent_type_check" CHECK ("type" IN (
  'run.started', 'model.call', 'model.result', 'output.validated', 'output.rejected', 'budget.blocked', 'run.finished',
  'artifact.created'));
