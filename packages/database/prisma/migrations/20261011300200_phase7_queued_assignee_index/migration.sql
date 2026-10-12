-- Phase 7 (P1): the fair claim's exhausted-provider filter (queue.ts exhaustedProviderFilter) collects the queued tasks
-- of agents on an exhausted provider. Without this index it scans every task; measured with an exhausted provider at
-- 12,000 queued and 100,000 historical tasks: 61 ms per claim without it, 26 ms with it. Declared in schema.prisma
-- (partialIndexes), so `prisma migrate diff` shows no drift.

-- CreateIndex
CREATE INDEX "Task_queued_assignee_idx" ON "Task"("assigneeAgentId") WHERE (status = 'queued'::"TaskStatus");
