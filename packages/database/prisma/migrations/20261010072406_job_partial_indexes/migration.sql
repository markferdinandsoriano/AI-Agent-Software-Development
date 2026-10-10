-- DropIndex
DROP INDEX "Job_queue_status_leaseExpiresAt_idx";

-- DropIndex
DROP INDEX "Job_queue_status_runAfter_idx";

-- CreateIndex
CREATE INDEX "Job_queue_status_runAfter_idx" ON "Job"("queue", "status", "runAfter") WHERE (status IN ('queued', 'leased'));

-- CreateIndex
CREATE INDEX "Job_queue_status_leaseExpiresAt_idx" ON "Job"("queue", "status", "leaseExpiresAt") WHERE (status = 'leased');
