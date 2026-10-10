-- Phase 3 enum values. Separate migration: PostgreSQL makes a value added by ALTER TYPE ... ADD VALUE usable only
-- after the transaction that adds it commits, so nothing in this migration may use them (pattern of
-- 20261010083100_phase2b_task_reason_constraint).

-- UI/UX, frontend and backend tasks wait for Phase 4; security and QA for Phase 5 (`_phase_3` stays for old rows).
ALTER TYPE "TaskBlockedReason" ADD VALUE 'role_not_runnable_until_phase_4';
ALTER TYPE "TaskBlockedReason" ADD VALUE 'role_not_runnable_until_phase_5';

-- An input artifact failed its integrity check or could not be read, or an output could not be stored.
ALTER TYPE "RunFailureCategory" ADD VALUE 'storage_error';
