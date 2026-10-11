-- GitHub connection, linked repositories and target branches (ADR 0018; analysis section 8, C-6, C-7, C-17, C-27).

-- ---------------------------------------------------------------------------------------------------------------------
-- Columns.

ALTER TABLE "AgentRun" ADD COLUMN "failurePermission" TEXT,
ADD COLUMN "failureReason" TEXT;

ALTER TABLE "PullRequest" ADD COLUMN "baseBranch" TEXT;

ALTER TABLE "Repository" ADD COLUMN "checkCapabilities" JSONB,
ADD COLUMN "createdTargetBranch" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "githubOwner" TEXT,
ADD COLUMN "githubRepositoryId" BIGINT,
ADD COLUMN "incompatibleReason" TEXT,
ADD COLUMN "origin" "RepositoryOrigin" NOT NULL DEFAULT 'created',
ADD COLUMN "pendingTargetBranch" TEXT,
ADD COLUMN "retargetFailedAt" TIMESTAMPTZ(3),
ADD COLUMN "retargetFailedBranch" TEXT,
ADD COLUMN "retargetFailureDetail" TEXT,
ADD COLUMN "targetBranch" TEXT NOT NULL DEFAULT 'main',
ALTER COLUMN "templateVersion" DROP NOT NULL;

-- CreateTable
CREATE TABLE "GitHubConnection" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "ownerLogin" TEXT NOT NULL,
    "ownerType" "GitHubOwnerType" NOT NULL,
    "tokenCiphertext" BYTEA NOT NULL,
    "tokenIv" BYTEA NOT NULL,
    "tokenTag" BYTEA NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "tokenLast4" TEXT NOT NULL,
    "tokenExpiresAt" TIMESTAMPTZ(3),
    "status" "GitHubConnectionStatus" NOT NULL DEFAULT 'active',
    "statusDetail" TEXT,
    "verifiedAt" TIMESTAMPTZ(3) NOT NULL,
    "connectedById" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "GitHubConnection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GitHubConnection_organizationId_key" ON "GitHubConnection"("organizationId");

-- CreateIndex (A-14): a GitHub repository is linked at most once per organization; decides concurrent links.
CREATE UNIQUE INDEX "Repository_organizationId_githubRepositoryId_key" ON "Repository"("organizationId", "githubRepositoryId");

-- AddForeignKey
ALTER TABLE "GitHubConnection" ADD CONSTRAINT "GitHubConnection_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitHubConnection" ADD CONSTRAINT "GitHubConnection_connectedById_fkey" FOREIGN KEY ("connectedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------------
-- Backfills (REQ-38): existing repositories are created ones targeting their default branch; GitHub rows get their owner
-- from the external URL (C-17); pull requests get the branch they targeted (C-27).
UPDATE "Repository" SET "targetBranch" = "defaultBranch";
UPDATE "Repository" SET "githubOwner" = substring("externalUrl" from '^https://github\.com/([^/]+)/')
WHERE "provider" = 'github' AND "githubOwner" IS NULL AND "externalUrl" IS NOT NULL;
UPDATE "PullRequest" p SET "baseBranch" = r."defaultBranch" FROM "Repository" r WHERE p."repositoryId" = r.id AND p."baseBranch" IS NULL;

-- ---------------------------------------------------------------------------------------------------------------------
-- Constraints the database can enforce.

ALTER TABLE "GitHubConnection" ADD CONSTRAINT "GitHubConnection_values_check" CHECK (
  length("tokenLast4") = 4
  AND octet_length("tokenIv") = 12
  AND octet_length("tokenTag") = 16
  AND octet_length("tokenCiphertext") BETWEEN 1 AND 1024
  AND "keyVersion" >= 1
  AND "ownerLogin" ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$'
  AND (("status" = 'active') = ("statusDetail" IS NULL))
  AND ("statusDetail" IS NULL OR "statusDetail" IN ('token_rejected', 'owner_not_found', 'key_unavailable')
    OR "statusDetail" ~ '^permission_missing:(administration|contents|pull_requests|statuses)$'));

ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_phase4_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable',
    'repository_not_adopted', 'provider_mismatch', 'review_unavailable', 'review_invalid', 'gate_rejected',
    'release_build_failed', 'verification_failed', 'release_rejected', 'production_deploy_failed', 'deploy_infrastructure',
    'release_image_missing', 'github_not_connected', 'github_connection_invalid', 'github_permission_missing',
    'target_branch_missing', 'link_incompatible'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));

ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_github_reason_check" CHECK (
  ("failureReason" IS NULL OR ("failureReason" = 'branch_exists' AND "failureDetail" = 'provider_refused'))
  AND ("failurePermission" IS NULL OR ("failurePermission" IN ('administration', 'contents', 'pull_requests', 'statuses')
    AND "failureDetail" = 'github_permission_missing')));

ALTER TABLE "PullRequest" ADD CONSTRAINT "PullRequest_base_branch_check" CHECK ("baseBranch" IS NULL OR length("baseBranch") BETWEEN 1 AND 255);

ALTER TABLE "Repository" DROP CONSTRAINT "Repository_values_check";
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_values_check" CHECK (
  ("templateVersion" IS NULL OR "templateVersion" >= 1)
  AND length("name") BETWEEN 1 AND 200
  AND length("defaultBranch") BETWEEN 1 AND 255
  AND length("targetBranch") BETWEEN 1 AND 200
  AND ("pendingTargetBranch" IS NULL OR length("pendingTargetBranch") BETWEEN 1 AND 200)
  AND ("mainSha" IS NULL OR "mainSha" ~ '^[0-9a-f]{40}$')
  AND ("failureDetail" IS NULL OR "failureDetail" IN ('provider_unavailable', 'provider_refused', 'provider_not_found',
    'branch_protection_unavailable', 'sandbox_unavailable', 'repository_not_adopted', 'provider_mismatch',
    'github_not_connected', 'github_connection_invalid', 'github_permission_missing', 'target_branch_missing', 'link_incompatible'))
  AND (COALESCE("failureDetail" = 'link_incompatible', false) = ("incompatibleReason" IS NOT NULL))
  AND ("incompatibleReason" IS NULL OR "incompatibleReason" IN ('no_package_json', 'package_json_invalid', 'no_lockfile', 'not_npm',
    'missing_script_build', 'missing_script_test'))
  AND ("retargetFailureDetail" IS NULL OR "retargetFailureDetail" IN ('provider_unavailable', 'provider_refused', 'provider_not_found',
    'branch_protection_unavailable', 'github_not_connected', 'github_connection_invalid', 'github_permission_missing',
    'target_branch_missing', 'target_branch_busy', 'target_branch_protected'))
  AND (("retargetFailureDetail" IS NULL) = ("retargetFailedBranch" IS NULL))
  AND (("retargetFailureDetail" IS NULL) = ("retargetFailedAt" IS NULL))
  AND ("retargetFailedBranch" IS NULL OR length("retargetFailedBranch") BETWEEN 1 AND 200)
  AND (("mergeLeaseToken" IS NULL) = ("mergeLeaseExpiresAt" IS NULL))
  AND ("checkCapabilities" IS NULL OR jsonb_typeof("checkCapabilities") = 'object')
  AND ("githubRepositoryId" IS NULL OR "githubRepositoryId" > 0)
  AND ("githubOwner" IS NULL OR "githubOwner" ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$')
  -- Branches, retargeting and linking are GitHub-only (C-9).
  AND ("provider" <> 'local' OR ("origin" = 'created' AND "targetBranch" = 'main' AND "pendingTargetBranch" IS NULL
    AND "githubRepositoryId" IS NULL AND "githubOwner" IS NULL))
  AND ("origin" <> 'created' OR ("templateVersion" IS NOT NULL AND NOT "createdTargetBranch"))
  AND ("origin" <> 'linked' OR ("provider" = 'github' AND "githubRepositoryId" IS NOT NULL AND "githubOwner" IS NOT NULL
    AND "templateVersion" IS NULL)));
