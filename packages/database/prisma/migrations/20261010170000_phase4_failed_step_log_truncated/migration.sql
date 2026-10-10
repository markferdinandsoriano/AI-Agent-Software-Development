-- Phase 4 read model (frontend contract pass): the check step that ended a run, and whether a check log was capped.
ALTER TABLE "AgentRun" ADD COLUMN "failedStep" "CheckStep";
ALTER TABLE "CheckRun" ADD COLUMN "logTruncated" BOOLEAN NOT NULL DEFAULT false;
