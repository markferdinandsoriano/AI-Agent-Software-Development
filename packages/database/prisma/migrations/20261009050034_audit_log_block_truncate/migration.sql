-- TRUNCATE bypasses row-level triggers, so block it with a statement-level trigger.
CREATE TRIGGER audit_log_no_truncate
BEFORE TRUNCATE ON "AuditLog"
FOR EACH STATEMENT EXECUTE FUNCTION audit_log_reject_mutation();
