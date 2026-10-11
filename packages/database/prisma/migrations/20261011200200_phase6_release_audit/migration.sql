-- Phase 6 (REQ-65): the fingerprints of the advisories this release's dependency audit reported, so the production
-- approval rule can tell which accepted advisories are still present (exact for pipeline and manual deploys alike).
ALTER TABLE "Release" ADD COLUMN "auditFingerprints" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Release" ADD CONSTRAINT "Release_audit_fingerprints_check" CHECK (
  jsonb_typeof("auditFingerprints") = 'array' AND jsonb_array_length("auditFingerprints") <= 200);
