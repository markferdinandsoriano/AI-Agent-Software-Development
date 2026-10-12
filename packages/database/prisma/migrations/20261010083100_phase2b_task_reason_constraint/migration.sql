-- A reason is required exactly when a task is blocked, except that a task cancelled by a plan rejection records
-- `plan_rejected` (Phase 2B). Separate migration: new enum values are usable only after the migration that adds
-- them has committed.
ALTER TABLE "Task" DROP CONSTRAINT "Task_blocked_reason_check";
ALTER TABLE "Task" ADD CONSTRAINT "Task_blocked_reason_check" CHECK (
  CASE "status"
    WHEN 'blocked' THEN "blockedReason" IS NOT NULL AND "blockedReason" <> 'plan_rejected'
    WHEN 'cancelled' THEN "blockedReason" IS NULL OR "blockedReason" = 'plan_rejected'
    ELSE "blockedReason" IS NULL
  END
);
