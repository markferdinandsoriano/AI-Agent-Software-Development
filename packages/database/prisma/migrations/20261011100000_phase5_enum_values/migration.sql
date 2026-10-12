-- Phase 5 enum values and types (ADRs 0012–0014). Separate migration: a value added by ALTER TYPE ... ADD VALUE is
-- usable only after the transaction that adds it commits, so nothing here uses them (pattern of Phases 3 and 4).

-- A coding run that ended waiting for an owner decision on its quality gate.
ALTER TYPE "AgentRunStatus" ADD VALUE 'needs_input';

-- The QA test plan; the quality-gate approval and its task subject.
ALTER TYPE "ArtifactKind" ADD VALUE 'test_plan' AFTER 'technical_plan';
ALTER TYPE "ApprovalKind" ADD VALUE 'quality_gate';
ALTER TYPE "ApprovalSubjectType" ADD VALUE 'task';

-- New check steps (lint in the sandbox; audit and secrets by the orchestrator) and the skipped status.
ALTER TYPE "CheckStep" ADD VALUE 'lint' AFTER 'build';
ALTER TYPE "CheckStep" ADD VALUE 'audit';
ALTER TYPE "CheckStep" ADD VALUE 'secrets';
ALTER TYPE "CheckRunStatus" ADD VALUE 'skipped';

CREATE TYPE "AgentRunPurpose" AS ENUM ('task', 'security_review', 'qa_review');
CREATE TYPE "ReviewKind" AS ENUM ('security', 'qa');
CREATE TYPE "ReviewVerdict" AS ENUM ('passed', 'changes_requested', 'skipped', 'error');
CREATE TYPE "ReviewSkipReason" AS ENUM ('docs_only', 'policy_off');
CREATE TYPE "DefectSource" AS ENUM ('security_review', 'qa_review', 'secrets', 'audit');
CREATE TYPE "DefectSeverity" AS ENUM ('critical', 'high', 'medium', 'low');
CREATE TYPE "DefectStatus" AS ENUM ('open', 'fixed', 'accepted', 'wont_fix', 'obsolete');
CREATE TYPE "DependencyAuditStatus" AS ENUM ('passed', 'failed', 'error');
