-- CreateEnum
CREATE TYPE "ProjectPausedReason" AS ENUM ('owner', 'org_budget_exceeded');

-- CreateEnum
CREATE TYPE "ApprovalKind" AS ENUM ('project_plan');

-- CreateEnum
CREATE TYPE "ApprovalSubjectType" AS ENUM ('project');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('pending', 'approved', 'rejected', 'cancelled');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ProjectStatus" ADD VALUE 'paused';
ALTER TYPE "ProjectStatus" ADD VALUE 'cancelling';
ALTER TYPE "ProjectStatus" ADD VALUE 'cancelled';

-- AlterEnum
ALTER TYPE "RunFailureCategory" ADD VALUE 'cancelled_by_owner';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "TaskBlockedReason" ADD VALUE 'org_budget_exceeded';
ALTER TYPE "TaskBlockedReason" ADD VALUE 'plan_rejected';

-- AlterEnum
ALTER TYPE "TaskStatus" ADD VALUE 'awaiting_approval';

-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN     "costUnknown" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "dailyCostLimitUsd" DECIMAL(10,2),
ADD COLUMN     "requirePlanApproval" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "cancelledAt" TIMESTAMPTZ(3),
ADD COLUMN     "cancelledById" UUID,
ADD COLUMN     "pausedAt" TIMESTAMPTZ(3),
ADD COLUMN     "pausedById" UUID,
ADD COLUMN     "pausedReason" "ProjectPausedReason";

-- CreateTable
CREATE TABLE "Approval" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "kind" "ApprovalKind" NOT NULL,
    "subjectType" "ApprovalSubjectType" NOT NULL,
    "subjectId" UUID NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'pending',
    "payload" JSONB NOT NULL,
    "decidedById" UUID,
    "decidedAt" TIMESTAMPTZ(3),
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Approval_organizationId_status_id_idx" ON "Approval"("organizationId", "status", "id");

-- CreateIndex
CREATE INDEX "Approval_subjectType_subjectId_idx" ON "Approval"("subjectType", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_pending_subject_key" ON "Approval"("subjectType", "subjectId", "kind") WHERE (status = 'pending'::"ApprovalStatus");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_id_idx" ON "AgentRun"("organizationId", "id");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_status_idx" ON "AgentRun"("organizationId", "status");

-- CreateIndex
CREATE INDEX "CostRecord_organizationId_createdAt_idx" ON "CostRecord"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "Project_organizationId_status_idx" ON "Project"("organizationId", "status");

-- CreateIndex
CREATE INDEX "Task_organizationId_status_id_idx" ON "Task"("organizationId", "status", "id");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_pausedById_fkey" FOREIGN KEY ("pausedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
