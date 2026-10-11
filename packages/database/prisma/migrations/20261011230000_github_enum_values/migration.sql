-- GitHub connection enum values and types (ADR 0018). Separate migration: a value added by ALTER TYPE ... ADD VALUE is
-- usable only after the transaction that adds it commits, so nothing here uses them (pattern of Phases 3–6).

-- CreateEnum
CREATE TYPE "RepositoryOrigin" AS ENUM ('created', 'linked');

-- CreateEnum
CREATE TYPE "GitHubConnectionStatus" AS ENUM ('active', 'invalid');

-- CreateEnum
CREATE TYPE "GitHubOwnerType" AS ENUM ('User', 'Organization');

-- AlterEnum (C-3): link and retarget jobs on the `repositories` queue.
ALTER TYPE "JobKind" ADD VALUE 'repository';

-- AlterEnum (C-20): the release task of a project whose repository is linked.
ALTER TYPE "TaskBlockedReason" ADD VALUE 'release_needs_template_repository';
