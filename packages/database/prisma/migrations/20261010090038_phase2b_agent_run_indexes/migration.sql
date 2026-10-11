-- CreateIndex
CREATE INDEX "AgentRun_organizationId_agentId_id_idx" ON "AgentRun"("organizationId", "agentId", "id");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_projectId_id_idx" ON "AgentRun"("organizationId", "projectId", "id");

-- CreateIndex
CREATE INDEX "AgentRun_organizationId_createdAt_idx" ON "AgentRun"("organizationId", "createdAt");
