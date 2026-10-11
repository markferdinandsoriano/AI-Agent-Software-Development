-- CreateIndex
CREATE INDEX "Task_organizationId_assigneeRole_status_idx" ON "Task"("organizationId", "assigneeRole", "status");
