-- A same-named repository that AI Company did not create is never adopted (security review S-L5): its own failure detail.
ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_phase4_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable',
    'repository_not_adopted'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));

ALTER TABLE "Repository" DROP CONSTRAINT "Repository_values_check";
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_values_check" CHECK (
  "templateVersion" >= 1 AND length("name") BETWEEN 1 AND 200 AND length("defaultBranch") BETWEEN 1 AND 100
  AND ("mainSha" IS NULL OR "mainSha" ~ '^[0-9a-f]{40}$')
  AND ("failureDetail" IS NULL OR "failureDetail" IN ('provider_unavailable', 'provider_refused', 'provider_not_found',
    'branch_protection_unavailable', 'sandbox_unavailable', 'repository_not_adopted'))
  AND (("mergeLeaseToken" IS NULL) = ("mergeLeaseExpiresAt" IS NULL)));
