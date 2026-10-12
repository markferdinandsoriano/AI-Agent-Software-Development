-- Phase 5 review fixes (security S5-3, S5-6; performance P-9).

-- S5-3: an advisory that reappears after its defect was fixed (or made obsolete) blocks again as a new open defect.
-- Only an open, accepted or won't-fix defect holds the fingerprint; accepted and won't-fix ones suppress it.
DROP INDEX "Defect_audit_fingerprint_key";
CREATE UNIQUE INDEX "Defect_audit_fingerprint_key" ON "Defect"("repositoryId", "fingerprint")
  WHERE (source = 'audit'::"DefectSource" AND status IN ('open'::"DefectStatus", 'accepted'::"DefectStatus", 'wont_fix'::"DefectStatus"));

-- S5-6: the per-repository key of the secret fingerprints (HMAC-SHA256, 12 hex shown). 256 bits from two random
-- UUIDs (gen_random_uuid uses the server's strong random source), hashed to 64 hex. Never returned by the API.
ALTER TABLE "Repository" ADD COLUMN "secretSalt" TEXT NOT NULL
  DEFAULT encode(sha256((gen_random_uuid()::text || gen_random_uuid()::text)::bytea), 'hex');
ALTER TABLE "Repository" ADD CONSTRAINT "Repository_secret_salt_check" CHECK ("secretSalt" ~ '^[0-9a-f]{64}$');

-- P-9: defect.status is notified once per statement and distinct (pull request, status), not once per row: a review
-- or an approval that changes many defects sends a handful of events. defectId is set only when one row changed.
-- Transition tables need one event per trigger and no column list, so INSERT and UPDATE have a trigger each.
DROP TRIGGER defect_status_notify ON "Defect";
DROP FUNCTION aico_defect_status_notify();

CREATE OR REPLACE FUNCTION aico_defect_status_notify_inserted() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN
    SELECT "organizationId", "projectId", "pullRequestId", "taskId", status, count(*) AS n, min(id::text) AS one
    FROM new_rows GROUP BY "organizationId", "projectId", "pullRequestId", "taskId", status
  LOOP
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', g."organizationId", 'type', 'defect.status', 'projectId', g."projectId",
      'pullRequestId', g."pullRequestId", 'taskId', g."taskId", 'defectId', CASE WHEN g.n = 1 THEN g.one END, 'status', g.status));
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER defect_status_notify_insert AFTER INSERT ON "Defect"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION aico_defect_status_notify_inserted();

CREATE OR REPLACE FUNCTION aico_defect_status_notify_updated() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  g RECORD;
BEGIN
  FOR g IN
    SELECT n."organizationId", n."projectId", n."pullRequestId", n."taskId", n.status, count(*) AS n, min(n.id::text) AS one
    FROM new_rows n JOIN old_rows o ON o.id = n.id
    WHERE o.status IS DISTINCT FROM n.status
    GROUP BY n."organizationId", n."projectId", n."pullRequestId", n."taskId", n.status
  LOOP
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', g."organizationId", 'type', 'defect.status', 'projectId', g."projectId",
      'pullRequestId', g."pullRequestId", 'taskId', g."taskId", 'defectId', CASE WHEN g.n = 1 THEN g.one END, 'status', g.status));
  END LOOP;
  RETURN NULL;
END;
$$;
CREATE TRIGGER defect_status_notify_update AFTER UPDATE ON "Defect"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION aico_defect_status_notify_updated();
