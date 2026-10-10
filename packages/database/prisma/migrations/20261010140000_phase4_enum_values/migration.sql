-- Phase 4 enum values. Separate migration: a value added by ALTER TYPE ... ADD VALUE is usable only after the
-- transaction that adds it commits, so nothing in this migration may use them (pattern of the Phase 3 migration).

-- A task that depends on a task which runs in a later phase (A-4); counts as complete for the project.
ALTER TYPE "TaskBlockedReason" ADD VALUE 'dependency_not_runnable_until_phase_5';

-- UI/UX design specifications and frontend/backend code changes.
ALTER TYPE "ArtifactKind" ADD VALUE 'design_spec';
ALTER TYPE "ArtifactKind" ADD VALUE 'code_change';

-- The Engineering Lead's engineering tasks wait for this approval (REQ-9).
ALTER TYPE "ApprovalKind" ADD VALUE 'technical_plan';
