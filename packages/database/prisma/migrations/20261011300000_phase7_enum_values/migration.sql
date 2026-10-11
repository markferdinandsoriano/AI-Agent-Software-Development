-- Phase 7 enum values (ADR 0018). Separate migration: a value added by ALTER TYPE ... ADD VALUE is usable only after the
-- transaction that adds it commits, so nothing here uses them (pattern of Phases 3–6).

-- AlterEnum
ALTER TYPE "ModelProvider" ADD VALUE 'openai';

-- AlterEnum
ALTER TYPE "AgentRunStatus" ADD VALUE 'deferred';

-- AlterEnum
ALTER TYPE "RunFailureCategory" ADD VALUE 'provider_rate_limited';
