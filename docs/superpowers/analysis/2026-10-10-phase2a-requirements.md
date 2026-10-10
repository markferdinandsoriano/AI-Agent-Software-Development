# Requirements analysis: Phase 2A Orchestration Engine

## 0. Status: READY WITH ASSUMPTIONS

The owner's decisions (2A/2B split, PostgreSQL job table, `claude` CLI transport plus a fake transport, only CEO and BA runnable, polling) are taken as fixed. I found 14 gaps or contradictions between the spec and the code. Each one is resolved below with a labelled assumption (A-n), and none of them blocks the work.

## 1. Goal

- **OBJ-1:** So that the Owner/Admin can submit a project brief and see the CEO delegate real work to the Business Analyst, with validated structured results and per-run tokens and cost, without agents being inert registry entries. This is backlog item 9 (`docs/backlog.md:41`).
- **OBJ-2:** Spend is bounded and auditable. Budgets are enforced before and after each call, and an agent that overspends is suspended.
- **OBJ-3:** The work survives a crash. Leases, retries and idempotent completion mean no job is lost and none completes twice.
- **OBJ-4:** History stays reproducible. Agents are archived rather than deleted (`docs/backlog.md:16`), and every run pins its config version.

## 2. Evidence: current behaviour that the spec changes

| # | Current code | Gap |
|---|---|---|
| E1 | `DELETE /agents/:id` hard-deletes the agent, cascading to its config versions (`apps/api/src/modules/agents/service.ts:148-167`, `routes.ts:45-48`). | Must become an archive. |
| E2 | Tests assert the hard delete: `agents.test.ts:194-203` ("deletes an agent and its versions", expects GET 404 and 0 versions) and `agents.test.ts:339-348` (expects `agent.deleted`). | Rewrite both. |
| E3 | The single-CEO check counts every CEO row (`service.ts:71-77`). | Once archive exists, an archived CEO would block registering a new one. Add `archivedAt: null`. |
| E4 | `updateAgent` skips the write when `enabled` is unchanged (`service.ts:130-132`). | The spec says re-enabling clears a suspension. That only works if suspension also sets `enabled=false` (A-4). |
| E5 | `ERROR_CODES` has no `NO_CEO_AGENT` (`packages/shared/src/schemas/common.ts:3-17`). The web parses errors against that enum and turns unknown codes into INTERNAL (`apps/web/src/lib/api/request.ts:60-73`). | Must add the code. |
| E6 | `AUDIT_ACTIONS` and `AUDIT_TARGET_TYPES` (`packages/shared/src/schemas/audit.ts:3-33`) lack `agent.archived`, `agent.suspended`, `project.created` and the `project` target. `describeAuditEntry` (`apps/web/src/lib/format.ts:57`) and the viewer metadata allowlist (`apps/api/src/lib/audit.ts:36-49`) need the matching entries. | Add them. |
| E7 | `agentSchema` (`packages/shared/src/schemas/agents.ts`) has no `archivedAt`, `suspendedAt` or `suspendedReason`. | Add them. |
| E8 | The overview counts every agent (`apps/api/src/modules/overview/routes.ts:14-15`). Department `agentCount` and the delete-blocking check also count every agent (`departments/service.ts:9,161-163`), and so does the web's `blockedReasonFor` (`apps/web/src/lib/org-tree.ts`). The FK `Agent.departmentId` is `onDelete: Restrict` (`schema.prisma:140`). | Archived agents will permanently block deleting their department (A-9). |
| E9 | Navigation: `availableInPhase: number \| null` (`apps/web/src/lib/navigation.ts:22`), Projects marked phase 2 (`:29`). `NotYetActive` takes `phase: number` (`not-yet-active.tsx:4,13`). The sidebar renders "Phase N" (`sidebar-nav.tsx:29-32`). The overview "Agent execution" panel is hard-coded to `phase={2}` (`app/(app)/page.tsx:68`). | Must change for the "2B" label. |
| E10 | Tests pin "Projects = Phase 2": `navigation.test.ts:20-28`, `sidebar-nav.test.tsx:13` (`/^Projects, available in Phase 2$/`), and `e2e/shell.spec.ts:14` (clicks Projects and expects "Available in Phase 2"). | Must move to Task Board / "Phase 2B". |
| E11 | UI copy says limits are not enforced: `agent-config-fields.tsx:5` (BUDGET_HINT), `config-summary.tsx:54`, and README "Known limitations" ("not enforced until Phase 2"). | After 2A this copy is false. |
| E12 | The web delete flow: `DeleteAgentDialog` (`components/agents/delete-agent-dialog.tsx`, "cannot be undone"), `deleteAgentAction` (`lib/actions/agents.ts:97-105`), notice `agent-deleted` (`lib/notices.ts:4`), `actions/agents.test.ts:116-121`, and the agent page (`organization/agents/[agentId]/page.tsx:61`). | Rename to archive. |
| E13 | E2E stack: `playwright.config.ts` starts only the API (:4100) and web (:3100). The `apps/web/package.json` e2e script builds only the API and web. Root `dev` filters only api and web (`package.json`). | No worker anywhere; the spec's "create agents via seed" does not fit (A-11). |
| E14 | The seed (`apps/api/scripts/seed.ts:26-42`) creates a CEO on `claude-opus-5-5` and a BA on sonnet, both with `maxTokensPerRun: null` and `dailyCostLimitUsd: null`. | With the claude-cli transport, a manual run would have no cap and use the most expensive model (A-6, A-12). |
| E15 | `dailyCostLimitUsd` is `Decimal(10,2)` and nullable (`schema.prisma:159`), serialized with `toFixed(2)` (`agents/mappers.ts:24`). `maxTokensPerRun` is nullable. | The spec never says what happens when either is null (A-6). |
| E16 | `toPage` assumes ascending id order (`lib/pagination.ts`, used as `id gt cursor`). | Projects are "newest first", so they need `id lt cursor` with `orderBy id desc` (UUIDv7 ids are time-ordered). |
| E17 | Isolation and viewer sweeps are hand-listed (`apps/api/src/isolation.test.ts:61-73,181-194`). | New routes must be added explicitly. |

### Contradictions inside the documents (each resolved by an assumption)

- **C1 (cost source).** The execution contract says `costUsd` is "computed from a versioned price table, not reported by the agent" (`agent-execution-contract.md:64`). The spec uses `costSource: transport_reported` (spec `:69,98`). Resolution (A-5): the CLI envelope is transport-reported, not agent-reported, which is allowed. The fake transport also reports its cost. `price_table` stays reserved for `anthropic-api`. No price table is invented in 2A.
- **C2 (corrective retry).** ADR 0006 puts the corrective retry inside one run ("plus at most one corrective retry"). The spec says the run fails with `validation_error`, "retryable once" (spec `:81`). Resolution (A-3): the corrective call happens inside the same AgentRun. Each model call gets its own `model.call` event and CostRecord. If the output is still invalid, the run fails with `validation_error` and `retryable=false`.
- **C3 (job kinds).** `Job.kind` includes `kickoff_project` (spec `:70`), but step 1 enqueues `run_task` (spec `:76`). Resolution (A-7): only `run_task` exists in 2A. Drop `kickoff_project` rather than ship a dead enum value.
- **C4 (delegation keys).** The CEO delegation schema has `dependsOn: key[]` but no `key` field (spec `:82`). Resolution: each delegation gets `key` (slug, unique within the output).
- **C5 (blocked reason).** Blocked tasks must "show why" (spec `:119`), but `Task` has no reason column (spec `:65`). Resolution: add `Task.blockedReason` (enum).
- **C6 (seeded agents in e2e).** E2E "create agents via seed" (spec `:146`) does not work: the seed targets the fixed `owner@example.com` org, while e2e signs up fresh users. Resolution (A-11): e2e registers the CEO and BA through the existing UI.
- **C7 (overview panel).** The overview "Agent execution" panel (`app/(app)/page.tsx:68`) is not mentioned in the spec. Resolution (A-10): keep it as not-yet-active, relabelled "2B".

## 3. Lens findings

- **Business analyst.**
  - Actors: Owner, Admin (create projects, archive and re-enable agents); Viewer (read only); the orchestrator (the only writer of tasks and runs); CEO and BA agents (propose output only); the worker (system actor, audit `actorUserId=null`).
  - The process changes from "register agents" to "submit brief → CEO plans → orchestrator delegates → BA specifies → owner reads results and cost."
- **Business consultant.**
  - The value is proof that the AI organization does real, controlled, priced work.
  - Smallest valuable scope: one workflow, two roles, a read-only project view.
  - A better result than the literal ask: make delegations to non-runnable roles visible as blocked tasks, so the owner sees the CEO's full plan and what Phase 3 will unlock. No simulation is involved.
- **Data analyst.**
  - **Per run:** input, output, cache-read and cache-write tokens are the sum of the run's CostRecords. `costUsd` is the sum of CostRecord `costUsd` (Decimal, shown as a string with 6 decimal places).
  - **Per project:** the sum over all runs of all tasks in the project, including failed runs and runs whose task was already terminal. Every model call costs money and must be recorded.
  - **Daily agent spend:** the sum of the agent's CostRecords (across all config versions) with `createdAt >= date_trunc('day', now() AT TIME ZONE 'UTC')`, using database time, not worker time (A-2).
  - **Display:** zero shows as `$0.000000`, not "—". Totals must equal the sum of the run rows shown.
- **Data scientist.** Not applicable: no ranking or prediction. The model output drives task creation only after schema validation and orchestrator policy checks.
- **Data engineer.**
  - Every new row carries `organizationId`, including Job.
  - Denormalize `projectId` and `taskId` onto CostRecord, and `projectId` onto AgentRun, so project totals and daily sums are index-only. Indexes:
    - `CostRecord(organizationId, agentId, createdAt)`
    - `CostRecord(projectId)`
    - `Job(queue, status, runAfter)`
    - `Task(projectId)`
    - `AgentRun(taskId)`
    - `Project(organizationId, id)`
  - Append-only triggers (UPDATE, DELETE and TRUNCATE rejected) on AgentEvent and CostRecord, like the AuditLog migration (`migrations/20261009045725_integrity_constraints`, `20261009050034_audit_log_block_truncate`).
  - FKs from Task, AgentRun and CostRecord to Agent and AgentConfigVersion are `Restrict`.
  - One migration covers the new models, `Agent.archivedAt`, `suspendedAt` and `suspendedReason`, and the triggers. No backfill is needed: existing agents get `archivedAt` and `suspendedAt` null.
  - Transactions:
    - Claim is its own short transaction.
    - The model call happens outside any transaction (never hold a Prisma interactive transaction across a CLI call; default timeout 5 s, `docs/backlog.md:27`).
    - Completion is one transaction: CostRecord(s), run terminal status, task status, child tasks, next jobs, project status, and any suspension plus its audit row.
  - Web revalidation: `revalidatePath('/projects')` after create. The detail page refreshes by polling.
- **Solutions architect.**
  - Fits the module table in `docs/architecture/overview.md:27-40` and the dependency rules at `:42-47`. Only `apps/worker` spawns the CLI. The API enqueues and reads.
  - Reuse: `lockAgent`, `lockOrganization` (`apps/api/src/lib/locks.ts`) as patterns in orchestration; `recordAudit` (needs moving or duplicating, because `packages/orchestration` cannot import from `apps/api`, `overview.md:46`); department cycle detection (`apps/api/src/modules/departments/tree.ts`) as the pattern for the delegation graph.
  - Recommended direction: the audit-writing helper used by orchestration lives in `packages/orchestration` (or a small shared DB helper), not imported from `apps/api`.

## 4. Actors and permissions (enforced in the API with `requireOrg`, `apps/api/src/plugins/auth.ts:349-360`)

| Action | Owner | Admin | Viewer | Other org |
|---|---|---|---|---|
| `GET /projects`, `GET /projects/:id` | ✓ | ✓ | ✓ | 404 / empty |
| `POST /projects` | ✓ | ✓ | 403 | n/a |
| `DELETE /agents/:id` (archive) | ✓ | ✓ | 403 | 404 |
| `PATCH /agents/:id {enabled:true}` (clears suspension) | ✓ | ✓ | 403 | 404 |
| Worker / orchestrator | system: claims jobs across all orgs; every row it writes uses the job's `organizationId` | | | |

## 5. Requirements

**Data and contract**

- **REQ-1 (MUST, spec `:60-72` + C4/C5):** Prisma models Project, Task (+`blockedReason`), TaskDependency, AgentRun (+`projectId`), AgentEvent, CostRecord (+`projectId`, `taskId`), Job, and Agent `archivedAt`/`suspendedAt`/`suspendedReason`. One migration, UUIDv7 ids, `timestamptz(3)`, `organizationId` on every row.
- **REQ-2 (MUST, spec `:68-69`):** AgentEvent and CostRecord reject UPDATE, DELETE and TRUNCATE at the database level.
- **REQ-3 (MUST, spec `:51`):** The shared contract includes:
  - project, task, run and totals schemas; create-project body; list and detail responses;
  - `ceoDelegationOutput` (`{summary, delegations ≤10: {key, role ≠ CEO, title, objective, acceptanceCriteria 1..20, dependsOn: key[]}}`);
  - `businessAnalystRequirementsOutput` (A-8);
  - run, task and project status enums, `ERROR_CODES += NO_CEO_AGENT`, the new audit actions and the `project` target;
  - `agentSchema += archivedAt, suspendedAt, suspendedReason`.
- **REQ-4 (MUST):** Output schemas convert to JSON Schema (Zod 4 `z.toJSONSchema`) in a form the CLI's `--json-schema` accepts. No refinements that cannot be expressed in JSON Schema; size caps go in `maxLength`/`maxItems`.

**Agents: archive and suspend**

- **REQ-5 (MUST, spec `:71,111`):** `DELETE /agents/:id` sets `archivedAt` and writes an `agent.archived` audit entry in the same transaction, returning 204. Config versions are kept. A repeat call on an archived agent returns 204 without a second audit row (A-13).
- **REQ-6 (MUST):** Archived agents are excluded from `GET /agents`, from overview counts and from the department `agentCount`. `GET /agents/:id` still returns them, with `archivedAt` set. PATCH and POST config-versions on an archived agent return 409 CONFLICT.
- **REQ-7 (MUST, E3):** The single-CEO rule ignores archived agents.
- **REQ-8 (MUST, spec `:72` + A-4):** Suspension sets `enabled=false`, `suspendedAt` and `suspendedReason`, and writes `agent.suspended` (actor null). `PATCH {enabled:true}` clears `suspendedAt` and `suspendedReason`, audited as `agent.updated` with `changedFields` including `suspended`.

**Projects API**

- **REQ-9 (MUST, spec `:76,108`):** `POST /projects` (ADMIN+):
  - body: `name` (`nameSchema(120)`, A-14) and `brief` (trimmed, 1..20 000 characters, no NUL);
  - one transaction: lock the organization → find the CEO (enabled, not archived, not suspended) → create the Project, the root Task (title = project name, objective = brief, `createdByAgentId` null), a `run_task` Job with idempotency key `task:<taskId>`, and a `project.created` audit row;
  - returns 201;
  - returns 409 `NO_CEO_AGENT` if there is no such CEO.
- **REQ-10 (MUST, spec `:109`):** `GET /projects` (VIEWER) returns name, status, createdAt and totalCostUsd, newest first, with cursor pagination (`paginationQuerySchema`).
- **REQ-11 (MUST, spec `:110`):** `GET /projects/:id` returns the project, tasks (parent, dependencies, assignee `{id, name, role, archived}`, status, blockedReason, attempts, output), runs (attempt, status, timestamps, tokens, costUsd, failureCategory, user-safe failureMessage), and project totals. Cross-org ids return 404.

**Worker and orchestration**

- **REQ-12 (MUST, ADR 0005):**
  - claim with `FOR UPDATE SKIP LOCKED`;
  - lease 120 s, heartbeat every 30 s;
  - backoff `min(2^attempt × 5 s, 300 s)`;
  - an expired lease is reclaimable, and the stale `running` AgentRun is closed as `failed` (category `timeout`, message "lease expired");
  - after `maxAttempts` (3) the job is `dead` and its task `failed`.
- **REQ-13 (MUST, invariant 6):** Each AgentRun records the `agentConfigVersionId` that was current at that run's start (A-1). The handoff's model, system instructions and limits come from that version.
- **REQ-14 (MUST, spec `:78`):** Pre-call budget check. If today's (UTC) spend is at or above `dailyCostLimitUsd`, the run ends `budget_exceeded` with a `budget.blocked` event and no transport call, and the agent is suspended. The comparison uses Decimal, never JS numbers.
- **REQ-15 (MUST, spec `:80`):** Post-call: the run is `budget_exceeded` and the agent suspended if either of these holds:
  - run tokens (input + output) exceed `maxTokensPerRun`;
  - day spend including this run is above the limit.

  The CostRecord(s) are written in the same transaction. The output of a `budget_exceeded` run is not accepted (A-15).
- **REQ-16 (MUST, spec `:81`, A-3):** A task succeeds only when its output passes the role's Zod schema. An invalid output gets one corrective call inside the same run. If it is still invalid, the run is `failed` with `validation_error`, not retried.
- **REQ-17 (MUST, spec `:82`):**
  - CEO delegations are turned into child tasks by the orchestrator (`parentTaskId` = root, `createdByAgentId` = CEO);
  - dependencies are wired by key;
  - an unknown key or a cycle is a validation failure (REQ-16);
  - the BA role is assigned to the oldest eligible BA agent (id asc; enabled, not archived, not suspended);
  - other roles become `blocked/role_not_runnable_until_phase_3`;
  - a BA with no eligible agent becomes `blocked/no_eligible_agent`;
  - tasks whose dependencies all succeeded are enqueued; a task that depends on a blocked or failed task becomes `blocked/dependency_not_satisfiable`.
- **REQ-18 (MUST, spec `:83`, A-15):** Project status:
  - `completed` when every task is terminal (succeeded, failed, blocked, cancelled) and every runnable task succeeded (`role_not_runnable_until_phase_3` blocks don't count against it);
  - `failed` when every task is terminal and any other task is failed or blocked;
  - otherwise `active`.
- **REQ-19 (MUST, spec `:85`):** Completing a task that is already terminal is a no-op for task, project and job state. Cost and events from that duplicate run are still recorded.
- **REQ-20 (MUST, spec `:131`):**
  - an assignee archived, disabled or suspended at claim time → run `failed` with `policy_violation`, not retried, task `blocked/agent_unavailable`;
  - an unknown role → `blocked`.
- **REQ-21 (MUST, spec `:68`):** AgentEvents (`run.started`, `model.call`, `model.result`, `output.validated`, `output.rejected`, `budget.blocked`, `run.finished`):
  - each carries organizationId, runId and traceId;
  - payload capped at 16 KB;
  - prompt and output text truncated, with a sha256 of the full text.

**Transports**

- **REQ-22 (MUST, ADR 0007):** The `claude-cli` transport:
  - `spawn` with an argument array, no shell, prompt on stdin, in an empty per-run `mkdtemp` directory that is deleted afterwards;
  - flags exactly as in spec `:98`;
  - `--max-budget-usd` = remaining daily budget, or `WORKER_DEFAULT_RUN_BUDGET_USD` when the agent has no daily limit (A-6);
  - on abort or timeout: SIGTERM, then SIGKILL after a grace period;
  - parses `structured_output`, `usage` and `total_cost_usd`; a malformed envelope is a `model_error`;
  - the child gets an allowlisted environment (no `DATABASE_URL` or other secrets; A-16);
  - path from `CLAUDE_CLI_PATH`.
- **REQ-23 (MUST):** The `fake` transport returns deterministic, schema-valid outputs per role from fixtures (non-zero usage and cost, `transport='fake'`), with injectable invalid output, timeout, high usage and error. The worker refuses `fake` and `anthropic-api` when `NODE_ENV=production`. `anthropic-api` always fails at worker start.
- **REQ-24 (MUST):** Worker:
  - env validated with Zod: `DATABASE_URL`, `WORKER_MODEL_TRANSPORT`, `WORKER_CONCURRENCY` (default 2), `WORKER_POLL_INTERVAL_MS` (default 1000), `CLAUDE_CLI_PATH`, `WORKER_DEFAULT_RUN_BUDGET_USD`, `LOG_LEVEL`;
  - graceful shutdown on SIGINT/SIGTERM: stop claiming, abort in-flight runs, release leases or let them expire;
  - readiness detectable by the e2e harness (A-11).
- **REQ-25 (MUST):** `packages/observability` provides a pino logger factory with organizationId, runId and traceId bindings. Logs never contain prompt text, brief text or full outputs at any level above debug.

**Web**

- **REQ-26 (MUST, spec `:117`):** `/projects` lists projects (name, status, created in UTC, total cost). It has an empty state. "New project" is shown only to Admin+.
- **REQ-27 (MUST, spec `:118`):** `/projects/new` is a name + brief form (shared Zod schema, Server Action, field errors). Viewers get the "Not allowed" alert, following the `organization/agents/new/page.tsx` pattern. `NO_CEO_AGENT` shows an actionable message linking to "Register agent".
- **REQ-28 (MUST, spec `:119`):** `/projects/[id]`:
  - brief (as text), status, task tree (CEO root → children), blocked reasons in plain language;
  - each output rendered as readable sections per schema (text only, no HTML or markdown rendering);
  - run history with attempt, status, tokens and cost;
  - project totals.
- **REQ-29 (MUST, spec `:119`):** While the project is `active`, the page calls `router.refresh()` every 3 s. It stops when the project is terminal or the page unmounts, and SHOULD pause while `document.hidden`. A polite live region announces only actual project or task status changes.
- **REQ-30 (MUST, spec `:120`):**
  - Projects becomes available;
  - Task Board, Agent Activity, Conversations, Approvals and Budget show "Available in Phase 2B";
  - Repositories and Artifacts keep 4 and 3;
  - `availableInPhase` accepts a label (`number | string | null`, or a `phaseLabel` string);
  - `NotYetActive`, the sidebar and the `[section]` page use the label.
- **REQ-31 (MUST, spec `:121`):**
  - "Delete" becomes "Archive" (dialog copy explains that history is kept and it can't be undone in 2A; notice `agent-archived`);
  - archived agents show an "Archived" badge and no Edit, Toggle or Archive controls;
  - the edit page for an archived agent shows "Not allowed" or read-only;
  - suspended agents show a "Suspended" badge with the reason, and the enable toggle reads "Re-enable".
- **REQ-32 (MUST, E11):** Copy that says limits are "not enforced until Phase 2" is updated to say they are enforced per run (`agent-config-fields.tsx:5`, `config-summary.tsx:54`). The README update is the master's.
- **REQ-33 (MUST, E6):** `describeAuditEntry` handles `agent.archived`, `agent.suspended` ("System suspended agent “X”: daily cost limit reached") and `project.created`. `reason` is added to the viewer-visible metadata keys.
- **REQ-34 (SHOULD, A-9):** Department `agentCount` excludes archived agents. The department delete conflict reports `archivedAgentCount` and explains it. The web `blockedReasonFor` accounts for it.
- **REQ-35 (SHOULD, A-10):** The overview "Agent execution" panel becomes a "2B" not-yet-active panel with updated copy. No figures are fabricated.
- **REQ-36 (SHOULD, A-12):** The seed uses `claude-haiku-5-5` and `dailyCostLimitUsd "1.00"` for the CEO and BA, so a dev run is cheap and capped. Existing dev agents are unaffected because the seed skips them.

**Gates and tooling**

- **REQ-37 (MUST):** `pnpm dev` also runs the worker. `pnpm e2e` builds and starts the worker with `fake` against `ai_company_e2e`. `pnpm test` covers the new packages, with DB-backed tests using the shared `resetDatabase` global setup.
- **REQ-38 (WON'T in 2A):** pause, resume, cancel, approvals, Task Board, Activity, Conversations, Budget pages, SSE, org budget policies, tools, object-storage artifacts (`artifactRefs` stays `[]`).

## 6. Business rules

**Task eligibility at claim**

| Assignee state | Run | Task |
|---|---|---|
| enabled, not archived, not suspended | proceeds | running |
| disabled | `failed` / `policy_violation` | `blocked` / `agent_unavailable` |
| archived | `failed` / `policy_violation` | `blocked` / `agent_unavailable` |
| suspended | `failed` / `policy_violation` | `blocked` / `agent_unavailable` |
| budget spent (pre-check) | `budget_exceeded` | `blocked` / `budget_exceeded`; agent re-suspended |

**Failure → retry**

| Category | Retried? | Result after the limit |
|---|---|---|
| `model_error` (non-zero exit, bad envelope) | yes, backoff | task `failed` |
| `timeout` | yes | task `failed` |
| `validation_error` (after the in-run corrective call) | no | task `failed` |
| budget | no | task `blocked/budget_exceeded`, agent suspended |
| `policy_violation` | no | task `blocked` |

**Delegation**

| Delegated role | Eligible agent? | Task status |
|---|---|---|
| BUSINESS_ANALYST | yes | pending → queued once dependencies succeed |
| BUSINESS_ANALYST | no | `blocked/no_eligible_agent` |
| other non-CEO role | any | `blocked/role_not_runnable_until_phase_3` |
| CEO | n/a | output fails schema validation |

## 7. Flow and state

**Flow:**

1. The Admin opens `/projects`, then `/projects/new`, submits, and is redirected to `/projects/[id]` with status active (polling).
2. The worker runs the CEO; its task succeeds and child tasks appear.
3. The BA runs and succeeds; the project becomes `completed` and polling stops.

**Entry points:** sidebar "Projects", the `/projects` list, deep links to `/projects/[id]`.

**State machines:**

- **Task:** `pending → queued → running → succeeded | failed | blocked`. `failed`/`blocked` are terminal in 2A. `cancelled` is unused until 2B.
- **Run:** `running → succeeded | failed | timed_out | budget_exceeded` (`queued` may be unused).
- **Job:** `queued → leased → done | queued (backoff) | dead`.
- **Project:** `active → completed | failed`.

**Page states:** loading, empty list, populated, API error, no organization, active (polling), completed, failed, blocked tasks, viewer (no create), not found (cross-org or invalid uuid → 404).

## 8–9. Data and non-functional requirements (beyond REQs)

- **Performance:**
  - claim query uses the `Job(queue, status, runAfter)` index;
  - `GET /projects/:id` runs ≤ 5 queries with bounded size: ≤ 11 tasks, ≤ 33 runs, outputs ≤ 64 KB each (A-8 caps);
  - the list is paginated, max 100;
  - polling adds 1 request per 3 s per open active page.
- **Reliability:** never hold a transaction across a model call; heartbeat failure aborts the run; at most one completion takes effect.
- **Security:** see the security brief.
- **Accessibility:** WCAG 2.2 AA (`docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113`). Axe scans run on all three new pages.
- **Cost:** two caps, orchestration and CLI `--max-budget-usd`. Overspend from concurrent runs of the same agent is bounded by `(WORKER_CONCURRENCY − 1) × per-run cap` (A-17).
- **Observability:** every failure leaves a run `failureCategory` and message, AgentEvents and a structured log line with runId and traceId.

## 10. Edge cases

1. A CEO that is archived, disabled or suspended at POST time → 409 `NO_CEO_AGENT`.
2. The CEO is archived after the project is created but before the claim → `blocked/agent_unavailable`, and the project becomes `failed`.
3. An agent is archived during its own run → the in-flight run finishes and its output is accepted. Later tasks for that agent are blocked.
4. A config version is edited between attempts → each run pins its own version (A-1).
5. The CEO returns 0 delegations → the project completes after the root task.
6. The CEO delegates only to non-runnable roles → the project is `completed` (A-15).
7. A delegation depends on a non-runnable task → `dependency_not_satisfiable`.
8. Duplicate keys, an unknown `dependsOn` key, a dependency cycle, a CEO role, more than 10 delegations or oversize strings → validation failure, then the corrective call.
9. Two BA agents → the oldest eligible one is assigned.
10. Two workers claim the same job concurrently → exactly one wins.
11. The worker is killed mid-run → lease expiry, the job is reclaimed, the stale run is closed and the attempt increments.
12. A duplicate completion after a reclaim → task no-op, but cost is still recorded.
13. `dailyCostLimitUsd` null → no daily pre-check, and the CLI gets the default per-run cap. `maxTokensPerRun` null → no token post-check.
14. The day's spend lands exactly on the limit → the next pre-check blocks (`>=`).
15. Day rollover at 00:00 UTC → budget resets, but the agent stays suspended until an admin re-enables it.
16. A brief containing NUL, more than 20 000 characters, only whitespace, or HTML/script → rejected, or rendered as text.
17. A CLI that is missing or not logged in → `model_error`, retried, then failed. The message is user-safe, with no stderr dump.
18. A CLI that prints non-JSON or omits `structured_output` → `model_error`.
19. Another org's project id → 404, and the list never leaks it.
20. A viewer opens `/projects/new` → "Not allowed".
21. The page is open when the project completes → polling stops and one announcement is made.
22. Back navigation or refresh mid-polling → resumes cleanly.
23. Double-submitting the create form → two projects (no idempotency in 2A; the SubmitButton pending state prevents most cases). Risk accepted.
24. Historical `agent.deleted` audit rows still render.

## 11. Acceptance criteria (Given / When / Then, condensed)

| AC | REQ | Criterion |
|---|---|---|
| AC-1 | 1,2 | Given a migrated DB, when you UPDATE, DELETE or TRUNCATE AgentEvent or CostRecord, then the DB raises. |
| AC-2 | 5,6 | Given an agent, when an Admin DELETEs it, then 204; GET `/agents` omits it; GET `/agents/:id` returns 200 with `archivedAt`; its config versions are still present; exactly one `agent.archived` audit row exists; a second DELETE returns 204 and adds no row. |
| AC-3 | 6 | Given an archived agent, PATCH and POST config-versions return 409. Overview `agents` and department `agentCount` exclude it. |
| AC-4 | 7 | Given an archived CEO, when a new CEO is created, then 201. The concurrent single-CEO test still yields `[201, 409, 409]`. |
| AC-5 | 5 | A Viewer's DELETE returns 403. Another org's DELETE returns 404. |
| AC-6 | 9 | An Admin POSTs a valid brief → 201. Project, root task (CEO, `queued`), one `run_task` job with key `task:<id>`, and a `project.created` audit row exist in the DB. |
| AC-7 | 9 | No eligible CEO (none, disabled, archived or suspended) → 409 `NO_CEO_AGENT`, and nothing is written. |
| AC-8 | 9 | Viewer POST → 403. An over-length, empty or NUL brief → 400 `VALIDATION_FAILED`. |
| AC-9 | 10,11 | Org B: GET `/projects/:A` → 404; the list contains no A ids. Pagination is newest-first, and the cursor reaches all items with no duplicates. |
| AC-10 | 12 | N concurrent claimers on 1 job → exactly 1 lease. |
| AC-11 | 12 | A leased job with an expired lease → reclaimed; the stale run becomes `failed/timeout`; `attempt` increments. |
| AC-12 | 12 | A job that fails 3 times → `dead`; task `failed`; project `failed`. Backoff values match the formula. |
| AC-13 | 13 | Edit the config between creation and claim → the run's `agentConfigVersionId` equals the version current at run start. |
| AC-14 | 14 | Today's spend ≥ limit → run `budget_exceeded`, 0 transport calls, a `budget.blocked` event, agent suspended plus one `agent.suspended` audit row (actor null). |
| AC-15 | 15 | Fake high usage (tokens > `maxTokensPerRun`, or spend crossing the limit) → run `budget_exceeded`; CostRecord written; output not accepted; agent suspended (`enabled=false`). |
| AC-16 | 8 | A suspended agent with PATCH `{enabled:true}` → `suspendedAt` and `suspendedReason` null, and an audited change. |
| AC-17 | 16 | Fake invalid output once → one corrective call → task succeeds; 2 `model.call` events; 2 CostRecords. Invalid twice → run `failed/validation_error`; task `failed`; no job retry. |
| AC-18 | 17 | CEO fixture with a BA plus PM delegation where the BA depends on nothing → BA task `queued` then `succeeded`; PM task `blocked/role_not_runnable_until_phase_3`; project `completed`. |
| AC-19 | 17 | CEO output with a cycle, an unknown key or a CEO role → treated as invalid (AC-17 path). |
| AC-20 | 19 | Complete an already-terminal task → task, project and jobs unchanged; CostRecord added. |
| AC-21 | 20 | Assignee disabled or archived before the claim → run `policy_violation`; task `blocked/agent_unavailable`; no transport call. |
| AC-22 | 21 | Every event has organizationId, runId and traceId; payload ≤ 16 KB; a long prompt is truncated with a sha256. |
| AC-23 | 22 | CLI transport unit tests (spawn mocked or a fixture script):
  - the argv has exactly the spec flags plus `--max-budget-usd` = remaining budget;
  - no shell; stdin carries the prompt; cwd is an empty temp dir, removed afterwards;
  - the env excludes `DATABASE_URL`;
  - abort sends SIGTERM, then SIGKILL;
  - recorded envelope fixtures parse; a malformed one → `model_error`. |
| AC-24 | 23,24 | Worker start with `anthropic-api` → exits non-zero with a clear message. `fake` with `NODE_ENV=production` → exits non-zero. |
| AC-25 | 12–18 | Worker end-to-end against the real DB with fake: create project → worker loop → project `completed`; 2 succeeded tasks; runs and costs present. |
| AC-26 | 26–29 | Playwright: sign up → register CEO and BA via the UI → `/projects/new` → submit → detail shows the CEO and BA outputs, run tokens and cost, then "Completed". Polling stops. Axe passes on `/projects`, `/projects/new` and `/projects/[id]` in light and dark. |
| AC-27 | 26,27 | A Viewer sees no "New project"; `/projects/new` shows "Not allowed". Submitting with no CEO shows the `NO_CEO_AGENT` message with a link. |
| AC-28 | 29 | Component test with fake timers: refresh every 3 s while active, stops when terminal, the live region announces only changes. |
| AC-29 | 30 | Nav: Projects has no phase badge. Task Board reads "Task Board, available in Phase 2B". The shell e2e uses Task Board. |
| AC-30 | 31 | The agent page shows "Archive"; confirming redirects to `/organization` with "Agent archived." An archived agent's page shows the badge and no controls. A suspended agent shows the badge plus reason and "Re-enable". |
| AC-31 | 32,33 | Limit copy says "enforced". The audit log renders the three new actions; viewers see `reason`. |
| AC-32 | 34 | A department holding only archived agents → delete returns 409 with `archivedAgentCount`; the UI explains why. |
| AC-33 | 37 | `pnpm typecheck`, `lint`, `test`, `build` and `e2e` all exit 0. |
| AC-34 | 22 | Manual run with `claude-cli` on `claude-haiku-5-5`: completes, and the cost is reported (master). |

**Test scenarios:**

- TS-1…TS-5 → AC-1…AC-5: API integration; negative and permission cases included.
- TS-6…TS-9 → AC-6…AC-9: API integration, including the isolation sweep and the viewer sweep (`isolation.test.ts`).
- TS-10…TS-22 → AC-10…AC-22: orchestration integration (real `ai_company_test`) plus unit tests (backoff, budget Decimal maths, delegation graph, state machine).
- TS-23, TS-24 → AC-23, AC-24: unit (transport, worker env).
- TS-25 → AC-25: worker end-to-end integration.
- TS-26, TS-27, TS-29, TS-30 → AC-26, AC-27, AC-29, AC-30: e2e plus web component tests.
- TS-28 → AC-28: web component test.
- TS-31 → AC-31: unit (`format.test.ts`) plus web component test.
- TS-32 → AC-32: API integration plus `org-tree.test`.
- TS-33 → AC-33: gates.
- TS-34 → AC-34: manual.

**Traceability:**

| OBJ | REQ | AC |
|---|---|---|
| OBJ-1 | 3, 4, 9–11, 16–18, 22–30, 33, 35, 37 | 6–9, 17–19, 23–29, 31, 33, 34 |
| OBJ-2 | 8, 14, 15, 22, 36 | 14–16, 23 |
| OBJ-3 | 12, 19, 21, 24 | 10–12, 20, 22, 24, 25 |
| OBJ-4 | 1, 2, 5–7, 13, 31, 34 | 1–5, 13, 30, 32 |

## 12. API inventory

| Route | Handler | Contract | Status | Tests |
|---|---|---|---|---|
| `POST /api/v1/projects` | new `apps/api/src/modules/projects/routes.ts` | new `packages/shared/src/schemas/projects.ts` | missing | add, plus viewer sweep |
| `GET /api/v1/projects` | same | same | missing | add, plus listing-leak sweep |
| `GET /api/v1/projects/:id` | same | same | missing | add, plus isolation sweep |
| `DELETE /api/v1/agents/:id` | `agents/routes.ts:45` | n/a | exists, semantics change | rewrite `agents.test.ts:194-203,339-348`; sweeps already include it |
| `PATCH /api/v1/agents/:id` | `agents/routes.ts:39` | `updateAgentBodySchema` | exists, lacks suspension-clear and archived 409 | add |
| `POST /api/v1/agents/:id/config-versions` | `routes.ts:56` | n/a | exists, lacks archived 409 | add |
| `GET /api/v1/agents`, `GET /api/v1/agents/:id` | `routes.ts:27,35` | `agentSchema` lacks 3 fields | exists | add archived filter and fields |
| `POST /api/v1/agents` | `service.ts:71-77` | n/a | CEO rule must ignore archived | add |
| `GET /api/v1/overview` | `overview/routes.ts:14-15` | n/a | counts must exclude archived | add |
| `DELETE /api/v1/departments/:id`, `GET /departments` | `departments/service.ts:9,161` | `departmentSchema` lacks `archivedAgentCount` (A-9) | change | add |

## 14. Success measures

- The acceptance e2e is green.
- The manual CLI run completes for under $0.05 on haiku.
- Zero tasks are accepted with invalid output; enforced by test.
- Budget-blocked runs make zero model calls; enforced by test.
- All gates exit 0.

## 15. Dependencies, conflicts, change impact

**Dependencies:**

| Dependency | Status |
|---|---|
| Local `claude` CLI | `/home/lighthouse/.local/bin/claude`, ready |
| Embedded PostgreSQL | ready |
| Playwright 1.64 `webServer` readiness for a non-HTTP process | verify |
| Zod 4 `toJSONSchema` | ready |

**Conflicts:** C1–C7 above.

**Change impact:**

- the agent delete flow (API, web dialog, action, notice, tests);
- navigation tests and the shell e2e;
- overview counts and panel;
- department counts and delete blocking;
- limit copy;
- the audit log renderer;
- the seed;
- `pnpm dev` and `pnpm e2e` scripts;
- the README (env vars, commands, status, known limitations, security model: master).

## 16. Glossary

| Term | Meaning (code / UI name) |
|---|---|
| Project | An owner's brief plus its tasks (`Project` / "Project"). |
| Brief | The owner's free-text request (`brief` / "Brief"). |
| Task | A unit of delegated work (`Task`). Root task = the CEO's task from the brief. |
| Delegation | A CEO-proposed child task (`delegations[]`). |
| Run | One attempt to execute a task (`AgentRun` / "Run", "Attempt N"). |
| Job | A durable queue entry (`Job`, never shown in the UI). |
| Transport | How the worker reaches the model (`claude-cli`, `fake`). |
| Archived | Agent retired, history kept (`archivedAt` / "Archived"). |
| Suspended | Disabled by budget enforcement (`suspendedAt` / "Suspended"). |
| Blocked | Task can't run, with a reason (`blockedReason`). |
| Cost | USD from the transport, stored as a 6-decimal-place string. |

## 17. Risks and assumptions

| # | Assumption |
|---|---|
| A-1 | The config version is pinned per AgentRun at run start; retries may use a newer version. Each run records its own. |
| A-2 | UTC day computed from DB `now()` (spec `:153`). |
| A-3 | Corrective retry happens inside the run (ADR 0006 wins over spec `:81`). |
| A-4 | Suspension sets `enabled=false`, so the existing toggle re-enables and clears it. |
| A-5 | Cost is transport-reported, including fake fixture costs. No price table in 2A. |
| A-6 | Null daily limit → no daily pre-check, and the CLI cap is `WORKER_DEFAULT_RUN_BUDGET_USD` (default `0.50`). Null `maxTokensPerRun` → no token check. Default prompt `timeoutSeconds` 300. |
| A-7 | `kickoff_project` is dropped. |
| A-8 | BA output shape: `{summary ≤4000, userStories ≤30 [{asA, iWant, soThat, acceptanceCriteria 1..10}], functionalRequirements ≤50 [{id, statement, priority: must\|should\|could\|wont}], nonFunctionalRequirements ≤30 [string], assumptions ≤20, openQuestions ≤20}`. Strings ≤ 2000. Total output ≤ 64 KB. schemaId `business_analyst.requirements` v1, `ceo.delegation` v1. |
| A-9 | Archived agents keep their department and still block its deletion (FK Restrict). This is surfaced through `archivedAgentCount`. |
| A-10 | Overview panel relabelled "2B". |
| A-11 | E2E registers agents through the UI. The worker is a Playwright `webServer` entry with `WORKER_MODEL_TRANSPORT=fake` and `WORKER_POLL_INTERVAL_MS=200`. Readiness comes from an optional `WORKER_HEALTH_PORT` HTTP `/health` (recommended), or Playwright `wait.stdout` if 1.64 supports it. |
| A-12 | Seed switched to haiku with a `1.00` limit. |
| A-13 | Archive is idempotent (204). |
| A-14 | Project name max 120. |
| A-15 | Budget → task `blocked/budget_exceeded` (resumable in 2B). Project failed/completed rules as in REQ-18. |
| A-16 | The CLI child env is an allowlist: `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR`, plus any `CLAUDE_*` and `ANTHROPIC_*` auth variables the CLI needs; verify which variables login requires. |
| A-17 | No budget reservation. Concurrent overspend is bounded and caught post-call. |

**Risks:**

- CLI flag or envelope drift (mitigated by fixtures and a clear error).
- The CLI runs as the owner's login, so it bills them; e2e must never use it (enforced by A-11 and REQ-23).
- The system prompt and JSON schema go in argv, so they are visible in `ps` and limited to about 128 KB per argument. Instructions are not secret (`README.md:117`), but keep the schema compact.
- Prompt injection from the brief into the CEO, and from the CEO into the BA (mitigated by validation and role-enum-only delegation).

## 18. Stages

| Stage | Run? | Reason |
|---|---|---|
| ux-ui-agent | run | 3 new pages, archive/suspended UI, nav labels, polling announcements |
| backend-agent | run | schema, migration, contract, 3 new routes, agent route changes, 3 new packages, worker |
| frontend-agent | run | pages, components, actions, nav, copy, e2e |
| accessibility-agent | run | new UI, live region, dialogs |
| security-agent | run (mandatory) | model-provider calls, process spawn, budget enforcement, new authz routes, prompt injection, secrets/env |
| performance-agent | run | job polling, SKIP LOCKED, lease and heartbeat, transaction scope, page polling, aggregate queries |
| seo-agent | skip | no public page or root metadata changes; all new routes are authenticated |
| qa-agent, code-reviewer | run (fixed) | with `REVIEW_BASE=develop` |

## 19. Agent briefs

---

Brief for: ux-ui-agent

**Goal:** Specify the behaviour and layout for `/projects`, `/projects/new` and `/projects/[id]`, the agent Archive and Suspended states, and the nav "Phase 2B" labels, at phone, tablet and desktop widths in light and dark themes.

**Requirements:** REQ-26–35. **Acceptance criteria:** AC-26–32.

**Files in scope (to read):**
- `apps/web/src/app/(app)/organization/agents/[agentId]/page.tsx`
- `apps/web/src/components/agents/delete-agent-dialog.tsx`
- `apps/web/src/components/states/*` (EmptyState, ApiErrorState, NotYetActive, PageHeader, StatCard)
- `apps/web/src/lib/navigation.ts`
- `apps/web/src/components/shell/sidebar-nav.tsx`
- `apps/web/src/app/(app)/page.tsx`
- `apps/web/src/components/agents/config-summary.tsx`
- `packages/ui`

**Decisions already made:**
- polling every 3 s, no SSE;
- only CEO and BA run;
- blocked tasks show their reason;
- outputs rendered as text sections (no HTML or markdown);
- "Delete" becomes "Archive";
- the other Phase 2 sections are labelled "Available in Phase 2B";
- A-4 (suspended = disabled plus reason; "Re-enable" clears it), A-10, A-15.

**Constraints:**
- WCAG 2.2 AA (Phase 1 spec `:113`);
- nothing simulated (`README.md:7`);
- role-aware UI (Phase 1 spec `:110`);
- dates in UTC via `formatDateTime`;
- states for loading, empty, error, API-unreachable and no-org (Phase 1 spec `:108`).

**Specify:**
- status vocabulary and badges for project, task and run statuses;
- plain-language text for each `blockedReason` (`role_not_runnable_until_phase_3`, `no_eligible_agent`, `dependency_not_satisfiable`, `agent_unavailable`, `budget_exceeded`) and each failure category;
- how the CEO output (summary plus delegations) and the BA output (A-8 sections) render;
- cost format (`$0.000312`, with totals reconciling to the rows);
- token number format;
- task tree semantics (a list or tree, not an interactive ARIA tree unless it is needed);
- what the live region announces, and when;
- empty project list;
- the `NO_CEO_AGENT` message with a link to register an agent;
- the viewer view;
- Archive dialog copy;
- the archived agent page;
- suspended badge and reason copy;
- the overview "2B" panel copy;
- updated limit copy ("enforced on every run").

**Watch for:**
- long briefs and outputs (20 000 characters) wrapping on a phone;
- not announcing on every poll;
- an archived assignee in run history (still linkable);
- a fake-transport cost looking real (only in e2e).

**Done when:** a written spec covers every page state and copy string above, ready to hand to frontend-agent.

---

Brief for: backend-agent

**Goal:** Implement the Phase 2A data model, contract, projects API, agent archive and suspend, and the orchestration engine (packages `observability`, `agent-runtime`, `orchestration`, plus `apps/worker`) with the claude-cli and fake transports, proven by integration tests against real PostgreSQL.

**Requirements:** REQ-1–25, 34, 36, 37 (API, worker and tests part). **Acceptance criteria:** AC-1–25, 32, 33.

**Files in scope:**
- `packages/database/prisma/schema.prisma` plus a new migration (models, indexes, append-only triggers modelled on `migrations/20261009045725_integrity_constraints` and `20261009050034_audit_log_block_truncate`);
- `packages/shared/src/schemas/{projects.ts (new), agents.ts, audit.ts, common.ts (NO_CEO_AGENT), departments.ts (archivedAgentCount), index.ts}`, plus agent output schemas (`ceoDelegationOutput`, `businessAnalystRequirementsOutput`) and status enums;
- `apps/api/src/modules/projects/*` (new) and `apps/api/src/app.ts` (register `/projects`);
- `apps/api/src/modules/agents/{service.ts, routes.ts, mappers.ts, agents.test.ts}`;
- `apps/api/src/modules/overview/routes.ts`;
- `apps/api/src/modules/departments/service.ts`;
- `apps/api/src/lib/audit.ts` (viewer keys `+reason`);
- `apps/api/src/isolation.test.ts`;
- `apps/api/scripts/seed.ts`;
- new `packages/observability`, `packages/agent-runtime`, `packages/orchestration`, `apps/worker` (package.json with dev, build, start, typecheck, lint and test; tsconfig; vitest config with `globalSetup` → `resetDatabase(TEST_DATABASE_URL)` for DB tests).

**Decisions already made:**
- spec `docs/superpowers/specs/2026-10-10-phase2a-orchestration-engine-design.md` and ADRs 0005–0007;
- PostgreSQL jobs with SKIP LOCKED;
- claude-cli and fake transports, no API key;
- `provider` stays `anthropic`;
- assumptions A-1 to A-17 (A-3: corrective call inside the run; A-4: suspension sets `enabled=false`; A-5: transport-reported cost; A-6: null limits plus `WORKER_DEFAULT_RUN_BUDGET_USD`; A-7: drop `kickoff_project`; A-8: BA schema; A-9; A-13: idempotent archive; A-15: project and task status rules; A-16: env allowlist).

**Constraints:**
- `requireOrg` on every route (`apps/api/src/plugins/auth.ts:349`);
- cross-org → 404 and state change plus audit in one transaction (`docs/architecture/overview.md:51-56`);
- lock order: organization, then agent (`apps/api/src/lib/locks.ts`);
- packages never import `apps/*` (`overview.md:46`), so audit writes from orchestration need their own helper;
- only the worker spawns the CLI (`overview.md:47`);
- `toPage` assumes ascending order, so use `id lt cursor` with descending order for newest-first;
- Decimal maths only (Prisma Decimal), with money serialized as strings;
- never hold an interactive transaction across a model call (`docs/backlog.md:27`);
- the contract handoff shape (`docs/architecture/agent-execution-contract.md:11-29`), with `artifactRefs: []`;
- land the `packages/shared` changes first and tell the master the exact schemas so frontend can start.

**Watch for:**
- updating the single-CEO check to `archivedAt: null` (`service.ts:71-77`);
- the `updateAgent` no-op path (`:130-132`) when clearing suspension;
- rewriting `agents.test.ts:194-203,339-348`;
- extending the isolation and viewer sweeps (`isolation.test.ts:61-73,181-194`) and the list leak check with project routes;
- the stale run on lease reclaim;
- duplicate completion still recording cost;
- the delegation graph (keys, cycles, CEO role, cap 10);
- JSON-schema compatibility of the output schemas;
- CLI: argv array, stdin prompt, `mkdtemp` cwd removed afterwards, env allowlist without `DATABASE_URL`, SIGTERM then SIGKILL, user-safe `failureMessage` (stderr only in truncated events and logs);
- the worker refusing `fake` and `anthropic-api` in production;
- a worker readiness signal (A-11, `WORKER_HEALTH_PORT` recommended);
- adding the worker to root `pnpm dev` (`package.json`), coordinating with the master since root tooling is master-owned;
- seed on haiku with a `1.00` limit.

**Done when:**
- AC-1–25 and AC-32 pass as API, orchestration and worker integration tests against `ai_company_test`;
- envelope-parsing tests use recorded CLI fixtures;
- `pnpm typecheck`, `lint`, `test` and `build` exit 0 (output shown).

---

Brief for: frontend-agent

**Goal:** Build the Projects pages, the polling project detail, archive and suspended agent UI, the nav "Phase 2B" labels and copy updates, and the Phase 2A e2e with the worker, against the contract that backend lands.

**Requirements:** REQ-26–35, 37 (e2e part). **Acceptance criteria:** AC-26–31, AC-33 (e2e).

**Files in scope:**
- new `apps/web/src/app/(app)/projects/{page.tsx, new/page.tsx, [projectId]/page.tsx}` (plus loading and not-found as needed);
- new components under `apps/web/src/components/projects/*` (form, task tree, output renderers, run table, polling client component with live region);
- `apps/web/src/lib/actions/projects.ts`;
- `apps/web/src/lib/navigation.ts` and `.test.ts`;
- `apps/web/src/components/shell/sidebar-nav.tsx` and `.test.tsx`;
- `apps/web/src/app/(app)/[section]/page.tsx`;
- `apps/web/src/components/states/not-yet-active.tsx`;
- `apps/web/src/app/(app)/page.tsx` (2B panel);
- `apps/web/src/app/(app)/organization/agents/[agentId]/{page.tsx, edit/page.tsx}`;
- `apps/web/src/components/agents/{delete-agent-dialog.tsx → archive, toggle-agent-form.tsx, config-summary.tsx, agent-config-fields.tsx}`;
- `apps/web/src/lib/actions/agents.ts` and `.test.ts`;
- `apps/web/src/lib/notices.ts`;
- `apps/web/src/lib/format.ts` and `.test.ts`;
- `apps/web/src/lib/org-tree.ts` (`archivedAgentCount`);
- `apps/web/e2e/{phase2a-projects.spec.ts (new), shell.spec.ts, helpers.ts}`;
- `apps/web/playwright.config.ts` (worker `webServer`: `WORKER_MODEL_TRANSPORT=fake`, `DATABASE_URL=E2E_DATABASE_URL`, fast poll);
- the `apps/web/package.json` e2e script (also build the worker).

**Decisions already made:** the ux-ui-agent spec; polling every 3 s via `router.refresh()` while project status is `active`; the shared Zod schemas from backend (never invent shapes; never change `packages/shared`); A-10, A-11 (register CEO and BA through the UI in e2e), A-15.

**Constraints:**
- `apps/web` never imports `@aico/database` except in the e2e reset (`overview.md:44`);
- Server Components fetch and Server Actions mutate, following `lib/actions/agents.ts`;
- the viewer pattern in `organization/agents/new/page.tsx`;
- user text rendered as text only;
- `expectAccessible` on every new page.

**Watch for:**
- the `[section]` `generateStaticParams` must no longer emit `projects`;
- `availableInPhase` type widening ripples into `NotYetActive` and the sidebar sr-only text ("available in Phase 2B");
- updating tests pinned to Projects/Phase 2 (`navigation.test.ts:20-28`, `sidebar-nav.test.tsx:13`, `e2e/shell.spec.ts:14`, switching to Task Board);
- polling must stop on terminal status and unmount, should pause when hidden, and should only announce on change;
- `NO_CEO_AGENT` error UX;
- archived agent pages with no controls;
- an e2e timeout long enough for the worker poll.

**Done when:** AC-26–31 pass in web component tests and Playwright (desktop, plus mobile for the project detail), and `pnpm typecheck`, `lint`, `test`, `build` and `e2e` exit 0.

---

Brief for: accessibility-agent

**Goal:** Verify WCAG 2.2 AA on `/projects`, `/projects/new`, `/projects/[id]`, the Archive dialog, the archived and suspended agent states, and the nav labels.

**Requirements:** REQ-26–31. **Acceptance criteria:** AC-26–30. `REVIEW_BASE=develop`.

**Constraints:** Phase 1 spec `:113`; `apps/web/e2e/helpers.ts` `expectAccessible`.

**Watch for:**
- the live region announcing changes only, politely, without stealing focus;
- `router.refresh` not resetting focus or scroll;
- heading order in task, output and run sections;
- tables or lists for runs, and status conveyed by more than colour;
- the sr-only "available in Phase 2B" text;
- dialog focus;
- long-text reflow at 320 px;
- contrast of the new badges in both themes.

**Done when:** a findings report in the orchestration shape, with axe and keyboard evidence.

---

Brief for: security-agent

**Goal:** Review the first model-provider integration, process spawning, budget enforcement, the new authorization routes and the prompt-injection surfaces.

**Requirements:** REQ-5–9, 14–17, 20–25. **Acceptance criteria:** AC-2, 5–9, 14–15, 19, 21, 23–24. `REVIEW_BASE=develop`. This review is mandatory (`.claude/orchestration.md` Security).

**Files:** `packages/agent-runtime/**`, `packages/orchestration/**`, `apps/worker/**`, `apps/api/src/modules/{projects,agents}/**`, `packages/shared/src/schemas/projects.ts` and the output schemas, `apps/api/src/isolation.test.ts`, the web project pages.

**Check:**
- CLI spawn: argument array with no shell, stdin prompt, empty temp cwd, `--tools ""`, `--strict-mcp-config`, `--setting-sources ""`, `--no-session-persistence`;
- the env allowlist (no `DATABASE_URL` or other secrets; A-16);
- argv exposure of instructions and schema;
- kill on timeout;
- stderr not reaching API responses or the UI;
- logs free of prompts and outputs;
- `fake`/`anthropic-api` refused in production;
- budget pre- and post-checks independent of agent output, with Decimal maths, plus the `--max-budget-usd` second cap and the null-limit default (A-6);
- delegations limited to the role enum and the org's own agents (no ids from the model), no CEO role, a count cap, size caps;
- outputs rendered as text;
- `POST /projects` ADMIN-only;
- cross-org 404 on `/projects/:id`, with no leak in the list;
- the worker writing rows with the job's `organizationId` only;
- viewer redaction for the new audit metadata;
- AgentEvent truncation and hashing.

**Done when:** a findings report in the orchestration shape.

---

Brief for: performance-agent

**Goal:** Assess queue throughput and correctness under load, transaction scope, and the query and polling cost of the project pages.

**Requirements:** REQ-10–12, 14–15, 19, 24, 29. **Acceptance criteria:** AC-9–12, 25, 28. `REVIEW_BASE=develop`.

**Files:** the orchestration queue and claim SQL, the worker loop, the migration indexes, `apps/api/src/modules/projects/service.ts`, the polling component.

**Watch for:**
- the SKIP LOCKED claim and its supporting index;
- idle poll interval versus DB load;
- heartbeat writes;
- no transaction held across the model call;
- Prisma pool size per process (`packages/database/src/index.ts`, max 10) times worker concurrency;
- the 5 s interactive-transaction default (`docs/backlog.md:27`);
- the daily-spend aggregate index;
- `GET /projects/:id` query count and payload size (64 KB output caps);
- list total-cost aggregation (N+1);
- client polling stopping on terminal status and pausing when hidden.

**Done when:** an evidence-based findings report.

---

Brief for: qa-agent

**Goal:** Verify every AC-1–34 with evidence and run all gates.

Use TS-1–34 as the starting point. `REVIEW_BASE=develop`. Gates need `pnpm db:start` running. AC-34 is the master's manual claude-cli run: confirm its reported cost is recorded.

**Watch for:**
- any route lacking isolation or viewer tests;
- e2e using `fake` only;
- nothing simulated outside test transports;
- nav and shell tests updated, not deleted.

**Done when:** PASS, PASS WITH RISK or FAIL, with exit codes.

---

Brief for: code-reviewer

**Goal:** Do an independent review of the full diff against `REVIEW_BASE=develop`, checked against the spec, ADRs 0005–0007, the execution contract invariants 1–6, the dependency rules in `overview.md:42-47`, and this analysis's A-1–A-17.

**Focus:**
- the orchestrator as sole writer of task and run status;
- schema validation before acceptance;
- Decimal handling;
- idempotent completion;
- archive semantics across API, web and tests;
- no `apps/*` imports from packages.

**Done when:** a verdict with findings.

---

## 20. Open questions

None are blocking. The owner may override A-6 (`WORKER_DEFAULT_RUN_BUDGET_USD` default 0.50), A-12 (seed on haiku with a $1.00 limit) and A-15 (budget-blocked task makes the project `failed`) later.

## 21. Scope

- **In scope:** REQ-1 to REQ-37.
- **Out of scope (deliberately not built):** pause, resume and cancel; approvals; SSE; the Task Board, Activity, Conversations and Budget pages; organization budget policies; tools; artifacts and object storage; price table; project create idempotency; un-archive.
- **Future work:**
  - 2B: resume `budget_exceeded` and blocked tasks, cancellation, SSE via LISTEN/NOTIFY, the Activity and Budget pages;
  - Phase 3: PM and Eng Lead runnable, artifacts;
  - deployment: the `anthropic-api` transport.

## 22. Sources read

- `.claude/agents/requirements-analyst.md`, `.claude/orchestration.md`
- `README.md`
- `docs/architecture/overview.md`, `docs/architecture/agent-execution-contract.md`
- `docs/backlog.md`
- the Phase 2A spec; ADRs 0005, 0006, 0007; Phase 1 spec `:100-135`
- `packages/database/prisma/schema.prisma` and all migrations; `packages/database/src/{index,testing}.ts`; `scripts/db-start.ts`
- `apps/api/src/{app,env,server,isolation.test}.ts`; `apps/api/src/plugins/auth.ts`; `apps/api/src/lib/*`; `apps/api/src/modules/agents/*`; the agent-count usages in `departments/service.ts` and `overview/routes.ts`
- `apps/api/test/*`; `apps/api/scripts/seed*.ts`
- `packages/shared/src/**`
- `apps/web/src/lib/{navigation,navigation.test,permissions,notices,agent-summary,format,data/*,actions/agents}.ts`
- the `[section]` page, overview page, agent detail, edit and new pages; `not-yet-active`, `sidebar-nav`, `delete-agent-dialog`, `config-summary`
- `apps/web/e2e/{helpers,reset-db,phase1-acceptance.spec,shell.spec}.ts`; `apps/web/playwright.config.ts`
- `apps/web/package.json`, root `package.json`, `turbo.json`, `pnpm-workspace.yaml`, `.env.example`
