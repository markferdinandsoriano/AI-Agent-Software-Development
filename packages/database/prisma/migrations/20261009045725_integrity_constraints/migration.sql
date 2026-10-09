-- Audit log is append-only: reject row-level UPDATE and DELETE.
CREATE FUNCTION audit_log_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER audit_log_append_only
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION audit_log_reject_mutation();

-- Emails are stored normalised (the API lowercases them before writing).
ALTER TABLE "User" ADD CONSTRAINT "User_email_lowercase" CHECK ("email" = lower("email"));
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_email_lowercase" CHECK ("email" = lower("email"));

-- A department cannot be its own parent (deeper cycles are rejected by the API).
ALTER TABLE "Department" ADD CONSTRAINT "Department_not_own_parent" CHECK ("parentDepartmentId" IS NULL OR "parentDepartmentId" <> "id");
