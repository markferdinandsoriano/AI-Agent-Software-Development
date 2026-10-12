-- Phase 6 fix pass (performance review F8, F9, F12).

-- F8: the fair claim ranks due jobs with a window over COALESCE("projectId", id), which this index cannot order; the
-- planner reads the claim index ("Job_queue_status_runAfter_idx") with or without it (EXPLAIN ANALYZE, 1,200 queued
-- jobs: 1.3 ms both ways). Dropped: it only cost writes. A per-project LATERAL rewrite is in docs/backlog.md.
DROP INDEX "Job_fair_claim_idx";

-- F9: final release reports. finalReportAt is set with the final ReleaseReport row; attempts order the retries.
ALTER TABLE "Release" ADD COLUMN     "finalReportAt" TIMESTAMPTZ(3),
ADD COLUMN     "finalReportAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "finalReportFailedAt" TIMESTAMPTZ(3);

UPDATE "Release" r SET "finalReportAt" = rr."createdAt"
FROM (SELECT "releaseId", min("createdAt") AS "createdAt" FROM "ReleaseReport" WHERE stage = 'final' GROUP BY "releaseId") rr
WHERE rr."releaseId" = r.id;

-- F12: a release's deployments and the ones that started from it.
CREATE INDEX "Deployment_releaseId_idx" ON "Deployment"("releaseId");
CREATE INDEX "Deployment_fromReleaseId_idx" ON "Deployment"("fromReleaseId");

-- F9: terminal releases still waiting for their final report, in the order the worker takes them.
CREATE INDEX "Release_pending_final_report_idx" ON "Release"("finalReportAttempts", "updatedAt", "id") WHERE (("finalReportAt" IS NULL) AND (status = ANY (ARRAY['build_failed'::"ReleaseStatus", 'verification_failed'::"ReleaseStatus", 'released'::"ReleaseStatus", 'rejected'::"ReleaseStatus", 'superseded'::"ReleaseStatus", 'cancelled'::"ReleaseStatus", 'abandoned'::"ReleaseStatus"])));
