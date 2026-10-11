-- Merge lease fairness (P2): a run records when it started waiting; the oldest waiter of a repository gets the lease.
ALTER TABLE "PullRequest" ADD COLUMN "mergeQueuedAt" TIMESTAMPTZ(3);

-- Unused (performance review): repository pages filter by organization and order by id, and counts use the unique
-- (repositoryId, number) index.
DROP INDEX "PullRequest_repositoryId_id_idx";
