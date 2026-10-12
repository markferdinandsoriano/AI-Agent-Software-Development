-- ADR 0020 meets Phase 7 (ADR 0018): both 20261011230100_github_connection and 20261011300100_phase7_subscription_usage
-- rewrite AgentRun_phase4_check with their own failure-detail list, so whichever ran last dropped the other's values
-- (a fresh database lost the GitHub details; a database migrated with Phase 7 first lost provider_unsupported_for_purpose).
-- This runs after both and restores the union, matching RUN_FAILURE_DETAILS in @aico/shared.
ALTER TABLE "AgentRun" DROP CONSTRAINT "AgentRun_phase4_check";
ALTER TABLE "AgentRun" ADD CONSTRAINT "AgentRun_phase4_check" CHECK (
  ("failureDetail" IS NULL OR "failureDetail" IN ('guardrail_rejected', 'checks_failed', 'check_infrastructure', 'merge_conflict',
    'provider_unavailable', 'provider_refused', 'provider_not_found', 'branch_protection_unavailable', 'sandbox_unavailable',
    'repository_not_adopted', 'provider_mismatch', 'review_unavailable', 'review_invalid', 'gate_rejected',
    'release_build_failed', 'verification_failed', 'release_rejected', 'production_deploy_failed', 'deploy_infrastructure',
    'release_image_missing', 'github_not_connected', 'github_connection_invalid', 'github_permission_missing',
    'target_branch_missing', 'link_incompatible', 'provider_unsupported_for_purpose'))
  AND jsonb_typeof("guardrailReasons") = 'array'
  AND ("runTimeoutSeconds" IS NULL OR "runTimeoutSeconds" > 0));
