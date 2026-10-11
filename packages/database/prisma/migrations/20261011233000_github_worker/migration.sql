-- GitHub connection, slice 2 (ADR 0019): the worker records a created GitHub repository's owner (C-17) and a linked
-- repository's root scripts for the agents' description (REQ-32).

ALTER TABLE "Repository" ADD COLUMN "linkedScripts" JSONB;

ALTER TABLE "Repository" ADD CONSTRAINT "Repository_linked_scripts_check" CHECK (
  "linkedScripts" IS NULL OR ("origin" = 'linked' AND jsonb_typeof("linkedScripts") = 'object' AND octet_length("linkedScripts"::text) <= 65536));

-- Backfill (REQ-38): GitHub rows written since the first backfill get their owner from the external URL, then from the
-- organization's connection (a provisioning that never reached GitHub creates under it now).
UPDATE "Repository" SET "githubOwner" = substring("externalUrl" from '^https://github\.com/([^/]+)/')
WHERE "provider" = 'github' AND "githubOwner" IS NULL AND "externalUrl" ~ '^https://github\.com/[A-Za-z0-9-]+/';
UPDATE "Repository" r SET "githubOwner" = c."ownerLogin"
FROM "GitHubConnection" c
WHERE r."provider" = 'github' AND r."githubOwner" IS NULL AND c."organizationId" = r."organizationId";

-- C-7, C-17: a ready GitHub repository always knows its owner (it decides which connection's token is used). A
-- provisioning or failed row created before owners were recorded may still lack it (the deprecated env configuration
-- created it); the worker records it when provisioning succeeds.
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_github_owner_check" CHECK (
  "provider" <> 'github' OR "githubOwner" IS NOT NULL OR "status" <> 'ready');

-- Runs record the finer cause of two GitHub failures for the UI: the compatibility rule of a `link_incompatible` run and
-- the connection's status detail of a `github_connection_invalid` run.
ALTER TABLE "AgentRun" ADD COLUMN "failureIncompatibleReason" TEXT,
ADD COLUMN "failureStatusDetail" TEXT;

ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_github_cause_check" CHECK (
  ("failureIncompatibleReason" IS NULL OR ("failureDetail" = 'link_incompatible' AND "failureIncompatibleReason" IN ('no_package_json',
    'package_json_invalid', 'no_lockfile', 'not_npm', 'missing_script_build', 'missing_script_test')))
  AND ("failureStatusDetail" IS NULL OR ("failureDetail" = 'github_connection_invalid' AND ("failureStatusDetail" IN ('token_rejected',
    'owner_not_found', 'key_unavailable') OR "failureStatusDetail" ~ '^permission_missing:(administration|contents|pull_requests|statuses)$'))));
