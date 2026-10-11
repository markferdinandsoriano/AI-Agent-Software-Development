-- Live updates (ADR 0008): every committed status change emits one notification on the `aico_events` channel.
-- NOTIFY is transactional, so a rolled-back change emits nothing. Payloads carry ids and statuses only (no briefs,
-- outputs, prompts or reasons) and stay far below PostgreSQL's 8000-byte limit.

-- Builds and sends one event. `fields` holds organizationId, type and the ids; nulls are stripped.
CREATE OR REPLACE FUNCTION aico_notify_event(fields jsonb) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify(
    'aico_events',
    jsonb_strip_nulls(
      jsonb_build_object('v', 1, 'at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) || fields
    )::text
  );
END;
$$;

CREATE OR REPLACE FUNCTION aico_project_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'project.status', 'projectId', NEW.id, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER project_status_notify AFTER INSERT OR UPDATE OF status ON "Project"
  FOR EACH ROW EXECUTE FUNCTION aico_project_status_notify();

CREATE OR REPLACE FUNCTION aico_task_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'task.status', 'projectId', NEW."projectId", 'taskId', NEW.id,
      'agentId', NEW."assigneeAgentId", 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER task_status_notify AFTER INSERT OR UPDATE OF status ON "Task"
  FOR EACH ROW EXECUTE FUNCTION aico_task_status_notify();

CREATE OR REPLACE FUNCTION aico_run_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'run.status', 'projectId', NEW."projectId", 'taskId', NEW."taskId",
      'runId', NEW.id, 'agentId', NEW."agentId", 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER run_status_notify AFTER INSERT OR UPDATE OF status ON "AgentRun"
  FOR EACH ROW EXECUTE FUNCTION aico_run_status_notify();

CREATE OR REPLACE FUNCTION aico_approval_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'approval.status', 'approvalId', NEW.id,
      'projectId', CASE WHEN NEW."subjectType" = 'project' THEN NEW."subjectId" END, 'status', NEW.status));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER approval_status_notify AFTER INSERT OR UPDATE OF status ON "Approval"
  FOR EACH ROW EXECUTE FUNCTION aico_approval_status_notify();

CREATE OR REPLACE FUNCTION aico_cost_record_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM aico_notify_event(jsonb_build_object(
    'organizationId', NEW."organizationId", 'type', 'run.cost', 'projectId', NEW."projectId", 'taskId', NEW."taskId",
    'runId', NEW."runId", 'agentId', NEW."agentId"));
  RETURN NULL;
END;
$$;
CREATE TRIGGER cost_record_notify AFTER INSERT ON "CostRecord"
  FOR EACH ROW EXECUTE FUNCTION aico_cost_record_notify();

-- Agent availability: enabled, suspended or archived changed. The status names the effective state.
CREATE OR REPLACE FUNCTION aico_agent_status_notify() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.enabled IS DISTINCT FROM NEW.enabled
     OR OLD."suspendedAt" IS DISTINCT FROM NEW."suspendedAt"
     OR OLD."archivedAt" IS DISTINCT FROM NEW."archivedAt" THEN
    PERFORM aico_notify_event(jsonb_build_object(
      'organizationId', NEW."organizationId", 'type', 'agent.status', 'agentId', NEW.id,
      'status', CASE
        WHEN NEW."archivedAt" IS NOT NULL THEN 'archived'
        WHEN NEW."suspendedAt" IS NOT NULL THEN 'suspended'
        WHEN NOT NEW.enabled THEN 'disabled'
        ELSE 'enabled'
      END));
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER agent_status_notify AFTER UPDATE OF enabled, "suspendedAt", "archivedAt" ON "Agent"
  FOR EACH ROW EXECUTE FUNCTION aico_agent_status_notify();
