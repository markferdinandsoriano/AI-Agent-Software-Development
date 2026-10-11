-- AlterTable
ALTER TABLE "AgentConfigVersion" ADD COLUMN     "skills" TEXT[] DEFAULT ARRAY[]::TEXT[];
