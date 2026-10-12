-- Phase 6 enum values and types (ADRs 0015–0017). Separate migration: a value added by ALTER TYPE ... ADD VALUE is
-- usable only after the transaction that adds it commits, so nothing here uses them (pattern of Phases 3–5).

-- CreateEnum
CREATE TYPE "TaskKind" AS ENUM ('work', 'release');

-- CreateEnum
CREATE TYPE "ReleaseStatus" AS ENUM ('building', 'build_failed', 'verifying', 'verification_failed', 'verified', 'released', 'rejected', 'superseded', 'cancelled', 'abandoned');

-- CreateEnum
CREATE TYPE "EnvironmentName" AS ENUM ('staging', 'production');

-- CreateEnum
CREATE TYPE "DeploymentAction" AS ENUM ('deploy', 'rollback', 'stop', 'start');

-- CreateEnum
CREATE TYPE "DeploymentStatus" AS ENUM ('awaiting_approval', 'waiting', 'queued', 'running', 'succeeded', 'failed', 'rolled_back', 'cancelled', 'rejected');

-- CreateEnum
CREATE TYPE "ReleaseReviewKind" AS ENUM ('security_readiness', 'qa_verification');

-- AlterEnum
ALTER TYPE "AgentRunPurpose" ADD VALUE 'release_security_review';
ALTER TYPE "AgentRunPurpose" ADD VALUE 'release_qa_verification';

-- AlterEnum
ALTER TYPE "ApprovalKind" ADD VALUE 'production_release';

-- AlterEnum
ALTER TYPE "ApprovalSubjectType" ADD VALUE 'deployment';

-- AlterEnum
ALTER TYPE "CheckStep" ADD VALUE 'package';
ALTER TYPE "CheckStep" ADD VALUE 'smoke';

-- AlterEnum
ALTER TYPE "DefectSource" ADD VALUE 'release_security_review';
ALTER TYPE "DefectSource" ADD VALUE 'release_qa_verification';
ALTER TYPE "DefectSource" ADD VALUE 'smoke';

-- AlterEnum
ALTER TYPE "JobKind" ADD VALUE 'deploy';
