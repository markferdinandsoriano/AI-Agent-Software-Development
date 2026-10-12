# Requirements analysis: Phase 2B, Controls and Visibility

## 0. Status: READY WITH ASSUMPTIONS

The spec (`docs/superpowers/specs/2026-10-10-phase2b-controls-visibility-design.md`, below "spec") is buildable. It contradicts the shipped 2A code and the architecture rules in 12 places (C-1 to C-12). Each one is resolved by a labelled assumption (A-1 to A-24). Following the owner's standing instruction, there are no blocking questions.

## 1. Goal

- **OBJ-1:** So that the owner can steer running AI work (pause, resume, cancel, retry) without losing paid results or overspending.
- **OBJ-2:** So that the owner approves a CEO plan before paid delegated work runs.
- **OBJ-3:** So that the owner sees tasks, runs, approvals and spend change live, without reloading and without the 2A 3 s poll that carried every output.
- **OBJ-4:** So that one organization-wide daily cap stops all spending when it is reached.

## 2. Evidence: shipped 2A behaviour the spec changes

| # | Current code | Gap |
|---|---|---|
| E1 | `ProjectStatus` is `active\|completed\|failed` (`schema.prisma:38-42`, `shared/src/orchestration.ts:5`). | Add `paused`, `cancelling`, `cancelled`. Every exhaustive map breaks at compile time: `web/src/lib/projects/format.ts:9,15,25,74` and `announce.ts:7,16`. |
| E2 | `TaskStatus` has no `awaiting_approval`. `TASK_TRANSITIONS` makes `failed`, `blocked` and `cancelled` terminal with no exits (`orchestration/src/state-machine.ts:4-13`). | Retry needs `failed→queued` and `blocked→queued`. Reopening dependents needs `blocked→pending`. Approval needs `awaiting_approval→pending\|cancelled`. |
| E3 | `TaskBlockedReason` (`schema.prisma:54-60`, `orchestration.ts:17-23`) and `RunFailureCategory` (`:72-78`, `:29-35`) lack the values the spec adds. | Add `plan_rejected`, `org_budget_exceeded` and `cancelled_by_owner`. |
| E4 | `resolveProject` only finalizes `where status:'active'` (`workflow.ts:206-210`). `deriveProjectStatus` counts only `succeeded` and `blocked/role_not_runnable_until_phase_3` as OK (`project-status.ts:9-12`). | A paused project whose last run finishes would stay `paused` forever. A rejected plan (tasks `cancelled`) would derive `failed`, but the spec says `completed`. |
| E5 | `renewLease` is a plain UPDATE that returns a boolean (`queue.ts:70-76`). `HeartbeatPolicy` knows only `held\|lost\|error` (`heartbeat.ts:1`). `process()` aborts through one controller shared with shutdown (`orchestrator.ts:154-168`). | The heartbeat never reads project status, and an abort has no reason. |
| E6 | `completeRun` treats any `result.status==='cancelled'` as a worker shutdown: the task is requeued and the attempt refunded (`orchestrator.ts:475-481`). | An owner cancel would be requeued and run again. |
| E7 | An aborted transport call produces no usage or cost. claude-cli is killed before the envelope arrives (`claude-cli.ts:110-118,166-167`). The fake's `sleep` rejects without usage (`fake.ts:80-91`). The runtime records cost only when the error carries usage (`run-agent-task.ts:142-151`). | Spec success criterion 3 ("its cost is still recorded") cannot hold for the call that was killed (C-3). |
| E8 | `Job.idempotencyKey` is unique `task:<taskId>` (`schema.prisma` Job, `orchestration.ts:65`). `enqueueTaskJob` always creates a new row (`workflow.ts:106-117`). | The spec's "fresh job" for a retry would violate the unique key (C-4). |
| E9 | The reaper fails or requeues stale runs, but never looks at project status (`orchestrator.ts:526-568`). | A worker crash during cancel would leave the project `cancelling` forever. |
| E10 | The dependency rule says `apps/api` may use only `@aico/shared` and `@aico/database` (`docs/architecture/overview.md` "Dependency rules"). Invariant: the orchestrator is the sole writer of task status (`agent-execution-contract.md:76,93`). | The spec's control routes change task status from the API (C-1). |
| E11 | Lock order: the API takes organization then agent (`api/src/lib/locks.ts:5-12`, `projects/service.ts:105`). The worker takes job, then project, then agent (`queue.ts:99`). | The spec's "post-call crossing pauses every active project" inside `completeRun` (which holds a project lock) would take further project locks, so it can deadlock with API controls (C-6). |
| E12 | `MAX_ACTIVE_PROJECTS_PER_ORGANIZATION` counts only `status:'active'` (`projects/service.ts:113`). | Pausing a project would get around the cap of 5. |
| E13 | `GET /projects/:id` embeds every output (`shared/src/schemas/projects.ts:83`). `ProjectLiveUpdates` polls every 3 s while `active` (`components/projects/project-live-updates.tsx:7,46-67`). The page shows "Updates automatically every 3 seconds" and "…no longer updates" (`projects/[projectId]/page.tsx:74-80`). e2e `helpers.ts:131` waits for that copy. | Replace the poll and the copy. Keep the single live region, mounted first in every branch. |
| E14 | `apps/web/src/proxy.ts` redirects any path without a cookie to `/login`, including `/api/*`. `performApiRequest` hard-codes `AbortSignal.timeout(10_000)` (`lib/api/request.ts`). | An SSE proxy can't reuse `performApiRequest`. A cookieless EventSource gets an HTML redirect. |
| E15 | `resolveSession` slides expiry and writes `lastUsedAt` (`auth/session-service.ts:58-66`). | If the stream revalidated every 60 s through this path, an open tab would keep its session alive forever. |
| E16 | Copy promising 2B: `task-tree.tsx:55`, `blocked-note.tsx:36,63,80`, `(app)/page.tsx:70-71`. Nav: Task Board, Activity, Conversations, Approvals and Budget are `'2B'` (`navigation.ts:30-36`). The Activity summary promises "tool calls, logs" (`:31`). Tests pin "Task Board, available in Phase 2B" (`e2e/shell.spec.ts:13-15`, `sidebar-nav.test.tsx:14`). | Update all of them. Pinned tests move to Conversations ("Phase 3"). |
| E17 | The worker cannot configure the heartbeat (30 s fixed, `orchestrator.ts:64`; `apps/worker/src/env.ts`). e2e fake delay is 2500 ms (`playwright.config.ts:48`). | An e2e "cancel during a slow run" needs a short heartbeat. |
| E18 | `@aico/database` exports only `createPrismaClient` (`packages/database/src/index.ts`). `apps/api` already depends on `pg@8.23.1`. `AppDependencies` is `{prisma, env}` (`app.ts:24`). Shutdown calls `app.close()` with a 10 s kill (`server.ts:23-40`). | No LISTEN client exists. Open SSE sockets would block `close()` until the forced exit. |
| E19 | Agent limits fall back to `WORKER_DEFAULT_DAILY_LIMIT_USD` (default 5.00), which is worker env only (`worker/src/env.ts:23`, `budget.ts:29`). | The API can't show an agent's effective limit on the Budget page (C-9). |
| E20 | `CostRecord` is indexed only on `(organizationId, agentId, createdAt)`. `Task` and `AgentRun` have no `(organizationId, …)` list indexes. | Org-wide spend, the Task Board and Activity queries need new indexes. |

## 3. Lens findings

- **Business analyst.** Actors are Owner, Admin, Viewer, the orchestrator (system actor, `actorUserId:null`), and the CEO and BA agents.
  - New process: brief → CEO → (approval: approve or reject) → BA. Pause, resume, cancel and retry can happen at any point.
  - Governing rules are in the decision tables in §6.
- **Business consultant.** The value is cost control and trust: nothing paid runs without consent (plan approval on by default), and spend stops at a cap.
  - Smallest valuable scope: controls, approval, org cap, SSE on the project page, plus the four read pages. Task Board and Activity can be cut first if time runs short.
  - A better outcome than the literal ask: resume returns 409 while the organization is over its limit (A-14), instead of letting every queued task immediately block.
- **Data analyst.** "Today" is the UTC day by the database clock (2A A-2). "30d" means the 30 UTC days including today.
  - Usage groupings must reconcile exactly to the total, using Decimal strings with 6 decimals.
  - Department is attributed to the agent's current department, because `CostRecord` has no `departmentId` (A-16).
  - Cost is transport-reported, never computed (2A A-5).
  - An aborted call's cost is unknown and is shown as such, never estimated (A-3).
- **Data scientist.** Not applicable: nothing ranks, predicts or scores.
- **Data engineer.**
  - Migration: new enum values, `Project.pausedAt`, `cancelledAt` and `cancelledById`, the `Approval` model, and two `Organization` columns (existing rows get `requirePlanApproval=true`).
  - Indexes per REQ-41.
  - Every new row carries `organizationId`.
  - Control, approval and retry writes are transactional with their audit row and their NOTIFY.
  - Serialization: lock the project (and the approval row) in the order org → project → approval/agent.
  - `createMany` for delegations (2A follow-up) means `createManyAndReturn`, or ids generated up front, to map `delegationKey` to id.
- **Solutions architect.** Recommended directions (backend owns the final design):
  1. **Control functions** live in `packages/orchestration` under a new subpath export `@aico/orchestration/control` that imports no `agent-runtime` runtime code. `apps/api` depends on that subpath only. The master updates the overview dependency rule (A-1).
  2. **NOTIFY** is emitted by PostgreSQL triggers on the status columns and on CostRecord insert, so no write path can forget it, plus an explicit `pg_notify` for `budget.org_limit` (A-5).
  3. **LISTEN** uses a `createNotificationListener()` exported by `@aico/database` (one place for pg config), injected into `AppDependencies` (A-6).

## 4. Actors and permissions (`requireOrg(request, role)`, `apps/api/src/plugins/auth.ts:33`)

| Action | VIEWER | ADMIN | OWNER | System (orchestrator) |
|---|---|---|---|---|
| Read the stream and pages (`/tasks`, `/activity`, `/approvals`, `/budget`, run events, task output) | ✓ | ✓ | ✓ | n/a |
| Pause, resume or cancel a project; retry a task | 403 | ✓ | ✓ | pause on org cap |
| Approve or reject a plan | 403 | ✓ | ✓ | cancels approval on project cancel |
| `PATCH /organization/settings` | 403 | 403 | ✓ | — |

Web: controls are hidden for Viewers (`canManage`, `lib/permissions.ts:8`). Settings are editable only for the Owner (`isOwner`, `:9`).

## 5. Requirements (M = MUST, S = SHOULD, C = COULD)

**Data and contract**
- **REQ-1 (M, spec :40-44):** Add the enum values and columns in E1–E3 and spec :40-44.
  - `Approval {id, organizationId, kind: project_plan, subjectType: project, subjectId, status: pending|approved|rejected|cancelled, payload Json, createdAt, decidedById?, decidedAt?, reason?}`.
  - Partial unique index on `(subjectType, subjectId, kind) WHERE status='pending'`.
  - `cancelled` is assumed (A-8).
- **REQ-2 (M):** The shared contract mirrors every enum.
  - Extend `ERROR_CODES` with the codes in REQ-12 to REQ-15.
  - Extend `AUDIT_ACTIONS`: `project.paused`, `project.resumed`, `project.cancelled`, `task.retried`, `approval.approved`, `approval.rejected`, `organization.settings_updated`.
  - Extend `AUDIT_TARGET_TYPES`: `task`, `approval`.
  - Update the viewer metadata allowlist (`api/src/lib/audit.ts`) so `reason` text is never shown to Viewers.
  - Update `describeAuditEntry` (`web/src/lib/format.ts`).
- **REQ-3 (M, spec :45, backlog :35):** Create delegated tasks and dependencies in bulk, at most 2 statements in place of N inserts.

**Orchestrator**
- **REQ-4 (M, spec :49):** At claim, a job whose project is `paused` starts no run.
  - The job is requeued with `runAfter=now()+30 s` and its attempt refunded.
  - `Task.attempts` is unchanged and no AgentRun row is written.
- **REQ-5 (M, spec :49):** At claim, if the project is `cancelling` or `cancelled`, the task goes `queued→cancelled` and the job becomes `done`. REQ-9 then runs.
- **REQ-6 (M, spec :50, E5):** Each heartbeat also reads the run's project status.
  - `cancelling` aborts the run with reason `owner_cancel`.
  - Worst case is one heartbeat interval plus the transport kill grace (`killGraceMs` 5 s).
  - Add `WORKER_HEARTBEAT_MS` (1000–30000, default 30000; lease stays 120 s). e2e uses 500.
- **REQ-7 (M, E6):** `completeRun` re-reads the project under its lock and acts on the status it finds, not on the abort reason. Precedence:
  1. Late or not held: unchanged.
  2. Project `cancelling` or `cancelled`: run `cancelled` with `failureCategory=cancelled_by_owner`, output not accepted (even if the result succeeded, A-9), task `running→cancelled`, job `done`. The post-call budget suspension still runs. Then REQ-9.
  3. Agent budget: unchanged.
  4. Shutdown cancel: requeue, unchanged (claim defers it if paused).
  5. Success and failure: unchanged, plus REQ-10.
- **REQ-8 (M, C-3):** Every completed call's cost is recorded on cancel. The aborted in-flight call has no transport-reported cost.
  - Its `model.result` event carries `error.category:'aborted'` and `costUnknown:true`.
  - No CostRecord is fabricated.
  - The README "Known limitations" documents this, along with `--max-budget-usd` as the bound.
- **REQ-9 (M, spec :50):** A `cancelling` project with no `running` task becomes `cancelled` in the same transaction. This happens wherever that becomes true: API cancel, claim, completeRun or reaper.
  - On cancel, every `pending`, `queued` or `awaiting_approval` task becomes `cancelled`, and a pending approval becomes `cancelled`.
- **REQ-10 (M, spec :51):** A valid CEO delegation in an org with `requirePlanApproval=true` creates its runnable delegations as `awaiting_approval`. Blocked ones stay blocked.
  - It also creates one `Approval(project_plan)` whose payload is `{summary, tasks:[{taskId, key, title, role, objective, acceptanceCriteria, dependsOn}]}`, at most 64 KB.
  - If no delegation is runnable, no approval is created (A-10).
  - With `requirePlanApproval=false`, the 2A behaviour holds.
- **REQ-11 (M, E4):** `resolveProject` changes:
  - It finalizes `active` or `paused` projects to `completed` or `failed` (A-11).
  - It counts `cancelled/plan_rejected` as OK.
  - It enqueues dependency-free `pending` tasks even when the project is paused (claim defers them), but never when it is `cancelling` or `cancelled`.
  - It never overwrites `cancelling` or `cancelled`.
  - The reaper applies REQ-5 and REQ-9 for cancelling projects (E9).

**Controls (API)**
- **REQ-12 (M, spec :66):** `POST /projects/:id/pause|resume|cancel` require ADMIN and CSRF. Each writes one audit row and one notification. Idempotent repeats return 200 with no second audit row. Transitions follow §6. An invalid transition returns 409 `CONFLICT` with `details.reason`.
- **REQ-13 (M, A-14):** Resume returns 409 `ORG_BUDGET_EXCEEDED` while today's org spend is at or over the org limit.
  - Resume and retry-reopen return 409 `TOO_MANY_ACTIVE_PROJECTS` if they would exceed the cap.
  - The cap counts `active`, `paused` and `cancelling` (E12, A-13).
- **REQ-14 (M, spec :52):** `POST /tasks/:id/retry` (ADMIN) is allowed for `failed` and for `blocked` with reason `budget_exceeded`, `org_budget_exceeded` or `agent_unavailable` (A-12). On success:
  - Under the project lock, it resets the existing Job row: `queued`, `attempts=0`, `runAfter=now()`, `lastError=null`, same key (C-4).
  - The task goes to `queued` with `blockedReason=null` and `finishedAt=null`.
  - `Task.maxAttempts` becomes `attempts + TASK_MAX_ATTEMPTS`, so "attempt n of max" stays coherent (commit 0a6406f).
  - Dependents blocked with `dependency_not_satisfiable` that depend on this task, directly or transitively, go back to `pending` (A-15).
  - A `completed` or `failed` project reopens to `active` with `completedAt=null`.
- **REQ-14 refusals:** each returns 409 with `details.reason`:
  - `TASK_NOT_RETRYABLE`, with reason `status` or `blocked_reason`;
  - `AGENT_UNAVAILABLE`, when the agent is disabled, archived, suspended or missing;
  - `AGENT_BUDGET_EXCEEDED`, when spend is at or over the effective limit;
  - `ORG_BUDGET_EXCEEDED`;
  - `PROJECT_CANCELLED`;
  - `TOO_MANY_ACTIVE_PROJECTS`.
  - A retry on a task that is already `queued`, `running` or `pending` because of an earlier retry returns 200 and changes nothing.
- **REQ-15 (M, spec :72):** `GET /approvals` (VIEWER) lists pending approvals first, then decided ones newest first, with a cursor, and returns `pendingCount`.
  - `POST /approvals/:id/approve|reject` (ADMIN). Reject requires a `reason` of 1–1000 characters after trim, NFC normalized, NUL rejected.
  - Approve: tasks `awaiting_approval→pending`, then `resolveProject` (enqueues; jobs defer if paused).
  - Reject: those tasks become `cancelled/plan_rejected`, then `resolveProject` (project → `completed` when nothing else is runnable).
  - Repeating the same decision returns 200. The opposite decision, or deciding a `cancelled` approval, returns 409 `APPROVAL_ALREADY_DECIDED`.
  - Both record the decider and the time.

**Budget**
- **REQ-16 (M, spec :53):** Pre-call: if today's org spend is at or over `dailyCostLimitUsd`, the run ends `budget_exceeded` with no call, the task becomes `blocked/org_budget_exceeded`, the agent is not suspended, and the event is `budget.blocked{scope:'organization'}`.
- **REQ-17 (M, C-6):** Post-call, when the org spend crosses the limit:
  - The run's output is still accepted (A-17).
  - After the `completeRun` commit, a separate transaction locks the Organization row and then the org's `active` projects in id order, sets them `paused` with `pausedAt`, writes a `project.paused` audit row for each (actor null, `metadata.reason:'org_daily_limit'`), and notifies `budget.org_limit`.
  - If the worker crashes between the two transactions, REQ-16 still contains spend.
- **REQ-18 (M):** The transport cap `--max-budget-usd` is the minimum of the agent's remaining budget and the org's remaining budget. Without the org term, a run overshoots the org cap by up to the agent's whole remaining budget.
- **REQ-19 (M, spec :74):** `PATCH /organization/settings` (OWNER):
  - `dailyCostLimitUsd` is a string `^\d{1,8}(\.\d{1,2})?$` or `null`; `requirePlanApproval` is boolean; at least one field must be present.
  - Writes an audit row with before and after values.
  - Changing `requirePlanApproval` does not affect approvals that already exist.
  - Lowering the limit below today's spend does not pause anything immediately (A-18).

**Read routes (all VIEWER, org-scoped, cursor ≤ 100, cross-org id → 404; cross-org filter ids → empty list, per `isolation.test.ts:177`)**
- **REQ-20 (M):** `GET /tasks`:
  - Filters: `projectId`, repeatable `status`, `assigneeAgentId`.
  - Newest first.
  - Each item carries project name, assignee and blocked reason, never the output.
  - Returns `counts` per status for the same non-status filters.
- **REQ-21 (M):** `GET /projects/:id` drops `output` and adds `hasOutput:boolean` (closes backlog :34). `GET /projects/:id/tasks/:taskId/output` returns `{outputSchemaId, output}`. A task from another project or org returns 404.
- **REQ-22 (M):** `GET /runs`:
  - Filters: `agentId`, `status`, `projectId`.
  - Each row has agent, task, project, attempt, start and finish times, status, tokens and cost.
  - A `running` filter or sub-list is available for "running now".
- **REQ-23 (M):** `GET /runs/:id/events` returns the run's events in order, at most 200. It strips `payload.error.detail` and any stderr (`run-agent-task.ts:155`).
- **REQ-24 (M):** `GET /usage?range=today|30d` returns:
  - totals (cost, input and output tokens, runs);
  - breakdowns `byProject`, `byAgent`, `byDepartment` and `byModel`, each reconciling to the total;
  - `limits`: org limit, org spend today, `requirePlanApproval`, and per agent `{limitUsd, limitSource: agent|worker_default, spentTodayUsd, state: ok|near|over|suspended}`.
  - `near` means at least 80% of the limit (A-19).

**Realtime**
- **REQ-25 (M, ADR 0008):** Every committed change emits exactly one notification on `aico_events`. Covered changes: `Project.status`, `Task.status`, `AgentRun.status`, `Approval.status`, CostRecord insert (`run.cost`), and `Agent.enabled` or `suspendedAt` (`agent.status`). The org-limit crossing also emits one.
  - A rolled-back transaction emits nothing.
  - The payload follows spec :58 and is at most 1 KB: ids and status only.
- **REQ-26 (M):** The API keeps one dedicated LISTEN connection per process.
  - It reconnects with backoff from 1 s to 30 s.
  - After reconnecting, it sends every open stream `event: resync` (missed notifications are unknowable).
  - While disconnected, new stream requests get 503.
  - On `app.close()`, all streams end and the client disconnects, well inside the 10 s shutdown.
- **REQ-27 (M, spec :59):** `GET /events/stream` (VIEWER):
  - The org comes from the session only; query parameters are ignored.
  - Headers: `text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`.
  - Sends `retry: 3000`. Each frame is `id`, `event: <type>`, `data: <json>`. A comment frame every 15 s.
  - Limits: 10 streams per session and 200 per process; beyond that, 429 `RATE_LIMITED`. Counters decrement on any socket close.
- **REQ-28 (M, E15):** Every 60 s the stream re-checks the session read-only, without sliding expiry. It sends `event: close` and ends when any of these is true: the session is revoked or expired, its absolute lifetime has passed, the membership is gone, or the session's active organization has changed.
- **REQ-29 (M, spec :60, E14):** The web route handler `app/api/events/route.ts`:
  - Runs on Node.js runtime and is force-dynamic.
  - Forwards only `<SESSION_COOKIE_NAME>=<token>` and `x-requested-with`.
  - Has no fetch timeout and aborts upstream on `request.signal`.
  - Passes the stream body through with the REQ-27 headers. An upstream non-200 is returned as the same status with a JSON body.
  - `proxy.ts` returns 401 JSON, not a redirect, for `/api/*` without a cookie (S).
- **REQ-30 (M):** `LiveEventsProvider` is mounted once in `(app)/layout.tsx` and holds one EventSource per tab. It exposes `useLiveEvents(filter, onEvent)`.
  - Pages call `router.refresh()` debounced to 300 ms trailing (maximum wait 2 s) on relevant events and on `resync` or reconnect.
  - Hidden tabs mark themselves dirty and refresh on `visibilitychange`.
  - After 3 consecutive failures without an `open`, the page polls every 10 s, shows "Live updates unavailable — refreshing every 10 seconds.", and retries SSE every 60 s (A-20).

**Web**
- **REQ-31 (M):** Project detail:
  - The single live region from 2A is kept, mounted first in every branch.
  - Polling is replaced by REQ-30.
  - New statuses are announced: Project paused, Project resumed, Cancelling, Project cancelled, plan waiting for approval.
  - Copy from E13 and E16 is replaced.
  - Pause, Resume and Cancel are shown to ADMIN+. Cancel needs a confirmation dialog.
  - A status banner (not a live region, `role="note"`) for `paused`, `cancelling` and `cancelled`.
  - Retry on eligible tasks.
  - Outputs load on expand (disclosure with `aria-expanded`, plus loading and error states).
- **REQ-32 (M):** `/tasks`:
  - 7 columns: Pending · Queued · Running · Awaiting approval · Blocked · Done · Failed/Cancelled. Each shows at most 50 newest cards and its count.
  - Filters: project and agent.
  - Cards link to `/projects/<id>#task-<id>`.
  - Below the `md` breakpoint, a `<select>` shows one column.
- **REQ-33 (M):** `/activity`: "Running now" (agent, task, elapsed, attempt) and recent runs. A row expands to its event timeline. Elapsed time is not a live region.
- **REQ-34 (M):** `/approvals`: pending first. Each shows the CEO summary and delegated tasks from `payload`. Approve and Reject (reason) for ADMIN+. Decided history below. The nav item shows `pendingCount`.
- **REQ-35 (M):** `/budget`:
  - Today and 30-day totals.
  - An org limit meter with a text equivalent.
  - The four breakdown tables.
  - Agents near or over their limit.
  - OWNER edits the org limit and the approval toggle; everyone else sees them read-only.
- **REQ-36 (M):** Nav:
  - Task Board, Agent Activity, Approvals and Budget are available.
  - Conversations is `'3'`, and its summary drops "channels" claims.
  - The Agent Activity summary drops "tool calls, logs".
  - The overview "Agent execution" panel links to Activity, Approvals and Budget, and shows today's spend and the pending approvals count (S; no new overview API).
- **REQ-37 (M):** Every new mutation uses a Server Action with the shared Zod schema and revalidates the affected paths. Error codes map to plain wording, following the `createErrorState` pattern in `lib/actions/projects.ts`.

**Non-functional**
- **REQ-38 (M):** Latency from commit to SSE frame is at most 1 s (integration). Latency from status change to visible page change is at most 2 s on localhost (spec :16).
- **REQ-39 (M):** WCAG 2.1 AA, with axe passing on every new page in light and dark at 320/375 px, tablet and desktop. 24 px targets.
- **REQ-40 (M):** Nothing simulated: no fabricated cost (REQ-8), no tool-call UI, Conversations is labelled Phase 3.
- **REQ-41 (M):** Indexes:
  - `CostRecord(organizationId, createdAt)`;
  - `Task(organizationId, status, id)`;
  - `AgentRun(organizationId, id)` and `(organizationId, status)`;
  - `Approval(organizationId, status, id)`.
- **REQ-42 (M):** Seed and e2e set `requirePlanApproval` explicitly. 2A tests that expect CEO → BA run unattended set it to false (A-21).

## 6. Business rules

**Project transitions (API control, plus orchestrator where noted)**

| From \ action | pause | resume | cancel | system |
|---|---|---|---|---|
| active | → paused | 200 no-op | → cancelling, then cancelled if nothing is running | → completed/failed (derived); → paused (org cap) |
| paused | 200 no-op | → active (409 if over org cap or project cap) | → cancelling or cancelled | → completed/failed when all tasks are terminal (A-11) |
| cancelling | 409 | 409 | 200 no-op | → cancelled when nothing is running |
| cancelled | 409 | 409 | 200 no-op | terminal (A-2) |
| completed / failed | 409 | 409 | 409 | → active only via task retry |

On resume, the project's queued jobs get `runAfter=now()`, so a deferred task starts within one poll interval rather than up to 30 s later.

**Task transitions added:**
- `awaiting_approval → pending | cancelled`;
- `failed → queued`, by retry;
- `blocked → queued`, by retry for eligible reasons;
- `blocked(dependency_not_satisfiable) → pending`, when a dependency is retried.

**Claim with project status:**

| Project status | Result |
|---|---|
| active | 2A path |
| paused | defer 30 s, refund attempt |
| cancelling or cancelled | task cancelled, job done |

**Approval × project status:**

| Approval | active | paused | cancelling or cancelled |
|---|---|---|---|
| approve | tasks pending, then enqueued | tasks pending, jobs defer until resume | 409 (approval already cancelled) |
| reject | tasks cancelled/plan_rejected, project completed if nothing is runnable | same; the project finalizes from paused | 409 |

**Retry eligibility:**

| Status / reason | Retry? |
|---|---|
| failed | yes |
| blocked: budget_exceeded, org_budget_exceeded, agent_unavailable | yes (if the agent is usable and under budget) |
| blocked: no_eligible_agent, role_not_runnable_until_phase_3 | no |
| blocked: dependency_not_satisfiable | no; reopens when its dependency is retried |
| cancelled (any reason) | no |

## 7. Flow and state

1. The Admin creates a project. The CEO runs.
2. The CEO's delegations become `awaiting_approval`, an Approval is created, and the nav badge reads 1.
3. The Admin opens `/approvals` (or the project banner link) and approves. BA tasks are queued and the board moves live.
4. The Admin can pause at any time: the in-flight run finishes, nothing new starts. Resume continues.
5. Cancel: the dialog is confirmed, the project shows "Cancelling…", the heartbeat aborts the run, and the project becomes `cancelled`.

Entry points: sidebar, project banner → Approvals, Task Board card → project task anchor, Activity row → project.

## 10. Edge cases

1. **Pause during plan approval:** the approval stays decidable. Approve leaves the tasks pending and their jobs deferred.
2. **Cancel during `awaiting_approval`:** the approval becomes `cancelled`, the tasks become `cancelled`, and the project becomes `cancelled` immediately.
3. **Cancel while the CEO is running:** abort happens at the next heartbeat. No delegations and no approval are created (REQ-7).
4. **Cancel, then the worker crashes:** the reaper finishes the cancel (REQ-11).
5. **Cancel races a shutdown abort:** `completeRun` decides from the project status, so the run is `cancelled_by_owner` and is not requeued.
6. **Result succeeds after cancel was requested:** the output is not accepted and its cost is recorded (A-9).
7. **Retry after the agent was archived, disabled or suspended:** 409 `AGENT_UNAVAILABLE`.
8. **Retry while the project is paused:** the task is queued and the job deferred.
9. **Retry in a cancelled project:** 409 `PROJECT_CANCELLED`.
10. **Retry in a completed project when 5 projects are already open:** 409 `TOO_MANY_ACTIVE_PROJECTS`.
11. **Double-click on Retry, Approve or Pause:** idempotent 200, one audit row.
12. **Org limit crossed by two concurrent runs:** both are paid. Pausing is idempotent because the update is conditional on `status='active'`.
13. **Org limit reset at UTC midnight:** paused projects stay paused; there is no auto-resume (A-18).
14. **Owner sets the limit below today's spend:** the next claims block tasks with `org_budget_exceeded`, and resume is refused.
15. **Stream with an expired or revoked session, a removed member, or an org switch in another tab:** the stream closes within 60 s. The reconnect gets 401, so EventSource stops. After 3 failures the fallback refresh hits the layout gate and redirects to `/login`.
16. **11th tab:** 429, so that tab falls back to polling.
17. **LISTEN connection drops:** streams get `resync` and pages refetch. If the outage lasts, new streams get 503 and fall back.
18. **API restart:** EventSource reconnects with a 3 s retry, and the page refetches on open.
19. **Notification for a project the page isn't showing:** filtered client-side by `projectId`; a debounced refresh at most.
20. **Event storm** (bulk cancel of 11 tasks): one refresh per 300 ms window.
21. **Approval payload contains model text:** rendered as text only, capped.
22. **Task Board deep link with a cross-org `projectId`:** empty board, no leak.
23. **Historical data:** existing orgs get `requirePlanApproval=true`. Existing 2A `active` projects are unaffected until their next delegation.
24. **Output expand on a task with no output, or a blocked task:** the disclosure is not rendered.

## 11. Acceptance criteria (condensed Given / When / Then)

- **AC-1 (REQ-4):** Given a paused project with a queued task, when the worker polls for 5 s, then no AgentRun exists, `Job.attempts` is unchanged after the refund, and the task stays `queued`.
- **AC-2 (REQ-12, 13):** Given paused, when an ADMIN resumes, then the status is `active`, there is one `project.resumed` audit row, and the task starts within 2 s (e2e poll 200 ms).
- **AC-3 (REQ-6, 7, 9):** Given a running fake run (delay 2500 ms, heartbeat 500 ms), when the project is cancelled, then within 1.5 s:
  - the run is `cancelled/cancelled_by_owner`;
  - the task is `cancelled`, the job `done`, the project `cancelled`;
  - no further run is created.
- **AC-4 (REQ-8):** Given a cancel after the first (invalid-output) call has completed, then that call's CostRecord exists. The aborted call has a `model.result` event with `costUnknown:true` and no CostRecord.
- **AC-5 (REQ-7):** Given a worker shutdown abort while the project is active, then the 2A behaviour is unchanged (requeued, refunded).
- **AC-6 (REQ-10):** Given `requirePlanApproval=true`, when the CEO succeeds with 1 BA and 1 PM delegation, then:
  - the BA task is `awaiting_approval` and the PM task `blocked/role_not_runnable_until_phase_3`;
  - one pending Approval exists;
  - no BA job exists.
- **AC-7 (REQ-15):** When approved, then the BA task is queued and runs, the approval is `approved` with `decidedById`, and the project completes.
- **AC-8 (REQ-15):** When rejected with a reason, then the tasks are `cancelled/plan_rejected` and the project is `completed`. A reason that is empty or longer than 1000 characters returns 400. A Viewer gets 403.
- **AC-9 (REQ-15):** Approve, then reject, returns 409. Approve twice returns 200 with one audit row.
- **AC-10 (REQ-9, edge 2):** Given a pending approval, when the project is cancelled, then the approval is `cancelled` and approving it returns 409.
- **AC-11 (REQ-14):** A failed task retried returns 200: the same Job row is `queued` with attempts 0, the task is queued, `maxAttempts` is updated, the project is reopened, and dependents are reopened.
- **AC-12 (REQ-14):** Each refusal (archived agent, suspended agent, cancelled project, over org cap, ineligible status) returns 409 with its code and reason.
- **AC-13 (REQ-16):** Given org spend at or over the limit, when a task is claimed, then the run is `budget_exceeded` with no transport call, the task is `blocked/org_budget_exceeded`, and the agent is still enabled.
- **AC-14 (REQ-17):** Given a run that pushes org spend over the limit, then its output is accepted, every other active project in the org is `paused` with an audit row (actor null), and a `budget.org_limit` notification is sent.
- **AC-15 (REQ-18):** The transport request's `maxBudgetUsd` is at most the org's remaining budget.
- **AC-16 (REQ-19):** OWNER PATCH returns 200 with an audit row. ADMIN gets 403. An invalid amount returns 400.
- **AC-17 (REQ-20 to 24):** Each read route returns org-scoped data. A cross-org id returns 404 and a cross-org filter returns an empty list. Usage breakdowns sum exactly to the total. Run events contain no `detail` or stderr. The project detail has no `output` field.
- **AC-18 (REQ-25):** A committed transition delivers a notification. A rolled-back transaction delivers none. The payload contains no brief, output or reason.
- **AC-19 (REQ-27):** No session returns 401. An org-A session never receives org-B events. The 11th stream for a session returns 429. A comment frame arrives within 16 s.
- **AC-20 (REQ-28):** A revoked session, removed membership or org switch closes the stream within 61 s (test clock).
- **AC-21 (REQ-26):** After the LISTEN connection is killed and restored, subscribers receive `resync`. `app.close()` resolves in under 2 s with 5 open streams.
- **AC-22 (REQ-29):** The web route proxies the frames. Upstream 401 is passed on as 401. A client abort closes the upstream within 1 s.
- **AC-23 (REQ-30, 31, 38):** The Task Board and project page update without reload within 2 s of a status change. No request repeats every 3 s while idle.
- **AC-24 (REQ-30):** With the stream endpoint failing 3 times, the banner appears and the page refreshes every 10 s.
- **AC-25 (REQ-31):** The live region announces "Project paused." and similar exactly once, with no re-announcement on refresh. The Cancel dialog traps focus and returns it to the trigger.
- **AC-26 (REQ-32):** Phone width shows the column `<select>`, with no horizontal page scroll at 320 px.
- **AC-27 (REQ-34 to 36):** The nav shows the new pages as available, Conversations as "Phase 3", and the pending badge count.
- **AC-28 (REQ-39):** axe passes on `/tasks`, `/activity`, `/approvals` and `/budget`, and on project detail in every new state.
- **AC-29 (REQ-13, E12):** With 5 projects open, one of them paused, project creation returns 409.
- **AC-30 (REQ-3):** A 10-delegation output inserts tasks in one statement (query count in test).

**Test scenarios.** Level: U = unit, I = API or worker integration on real Postgres, C = web component, E = e2e.

| TS | Checks | Level |
|---|---|---|
| TS-1 | AC-1, AC-5 | I |
| TS-2 | AC-2 | I, E |
| TS-3 | AC-3 | I, E |
| TS-4 | AC-4 | I |
| TS-5 | AC-6, AC-7, AC-8, AC-9 | I; E for approve |
| TS-6 | AC-10 | I |
| TS-7 | AC-11, AC-12 (each refusal is a negative case) | I |
| TS-8 | AC-13, AC-14, AC-15 | I |
| TS-9 | AC-16 (role cases) | I |
| TS-10 | AC-17: isolation sweep plus viewer-write sweep for every new route | I |
| TS-11 | AC-18 | I |
| TS-12 | AC-19, AC-20, AC-21 | I |
| TS-13 | AC-22 | web route-handler unit/C |
| TS-14 | AC-23 | E |
| TS-15 | AC-24 | C |
| TS-16 | AC-25 | C |
| TS-17 | AC-26 | E mobile |
| TS-18 | AC-27 | C, E |
| TS-19 | AC-28 | E |
| TS-20 | AC-29 | I |
| TS-21 | AC-30 | I |
| TS-22 | State machines, approval transitions, payload builder, SSE frame encoder, board column mapping, `describeStatusChanges` | U |

**Traceability:**

| OBJ | REQ | AC | TS |
|---|---|---|---|
| OBJ-1 | 4–9, 11–14, 18 | 1–5, 11, 12, 15, 29 | 1–4, 7, 20 |
| OBJ-2 | 10, 15 | 6–10 | 5, 6 |
| OBJ-3 | 20–38 | 17–28 | 10–19 |
| OBJ-4 | 16–19 | 13–16 | 8, 9 |
| (all) | 1–3, 39–42 | 30 | 21, 22 |

## 12. API inventory

All routes are under `/api/v1`. All are **missing** unless noted, and all need the isolation and viewer-write sweeps (`apps/api/src/isolation.test.ts:29,195`).

| Route | Handler | Status |
|---|---|---|
| POST /projects/:id/pause, resume, cancel | modules/projects/routes.ts | missing |
| POST /tasks/:id/retry; GET /tasks | new modules/tasks | missing |
| GET /projects/:id | projects/routes.ts:25 | exists; change: drop output (REQ-21); tests in projects.test.ts |
| GET /projects/:id/tasks/:taskId/output | projects | missing |
| GET /runs; GET /runs/:id/events | new modules/runs | missing |
| GET /approvals; POST /approvals/:id/approve, reject | new modules/approvals | missing |
| GET /usage | new modules/usage | missing |
| PATCH /organization/settings | new modules/organization | missing |
| GET /events/stream | new modules/events | missing (SSE; inject-based tests can't hold streams; use a listening server or `app.server` with an http client) |
| POST /projects | projects/service.ts:113 | exists; change: cap counts paused and cancelling |

## 15. Dependencies, conflicts and change impact

**Conflicts, each resolved by the assumption named:**
- **C-1** (E10): control routes would write task status from the API. Resolved by A-1.
- **C-2:** the spec's "Cancel aborts ≤ 30 s" ignores the kill grace. REQ-6 says one heartbeat plus 5 s grace.
- **C-3** (E7): cost of an aborted call. Resolved by A-3 and REQ-8.
- **C-4** (E8): "fresh job" vs unique key and invariant 4. Resolved by resetting the existing Job row.
- **C-5** (E4): a paused project never finalizes, and a rejected plan derives `failed`. Resolved by A-11 and REQ-11.
- **C-6** (E11): lock order on the org-cap pause. Resolved by REQ-17.
- **C-7:** the spec says "post-call crossing pauses projects" but is silent on the crossing run's output. Resolved by A-17.
- **C-8** (E15): sliding session on the stream. Resolved by REQ-28.
- **C-9** (E19): the effective agent limit is unknown to the API. Resolved by A-7.
- **C-10** (E12): the project cap bypass. Resolved by A-13.
- **C-11:** `requirePlanApproval` defaulting to true breaks the 2A e2e and orchestrator tests. Resolved by A-21 and REQ-42.
- **C-12:** Prisma `$queryRaw` cannot deserialize `void` from `SELECT pg_notify(...)`. Use triggers, or `$executeRaw`/`::text`. Verify with a test.

**Change impact:**
- Phase 2A orchestrator, worker and API tests: the approval default.
- Every web status map.
- The project page and its live region tests (`project-live-updates.test.tsx`, `announce.test.ts`, `task-tree.test.tsx`).
- Nav tests (`navigation.test.ts`, `sidebar-nav.test.tsx`, `e2e/shell.spec.ts:13-15`).
- `e2e/phase2a-projects.spec.ts` and `helpers.ts:131`: add the approval step and the new copy.
- Seed (`apps/api/scripts/seed.ts`).
- README known limitations.
- Overview doc dependency rule (master).
- Contract doc lifecycle (`agent-execution-contract.md:101,108`; master).

**Dependencies:** all are in this repository and ready. Nothing external.

## 16. Glossary

| Term | Meaning |
|---|---|
| pause | No new run starts; the in-flight run finishes and is kept. |
| cancel | Abort the in-flight run and stop everything; terminal. |
| cancelling | Cancel requested while a run is in flight. |
| plan approval | An `Approval` with kind `project_plan`, subject the project. |
| retry | Re-queue one failed or eligible blocked task, reusing the same job row and key. |
| org daily limit | `Organization.dailyCostLimitUsd`, compared against the UTC-day sum of CostRecord. |
| effective agent limit | The agent's own limit, or the worker default. |
| live update | A notification-triggered refresh; payloads are never data. |
| resync | Server-sent instruction to refetch everything shown. |

## 17. Assumptions (accepted per the owner's instruction) and risks

| # | Assumption |
|---|---|
| A-1 | Control, approval and retry logic live in `@aico/orchestration/control`, which has no agent-runtime runtime imports, enforced by an `apps/api` eslint `no-restricted-imports` for `@aico/orchestration` (root) and `@aico/agent-runtime`. The API calls it inside its own transaction. The master updates the overview dependency rule. Alternative rejected: API-enqueued control jobs (adds latency, and synchronous 409s are impossible). |
| A-2 | Cancel is terminal (spec A3). |
| A-3 | The aborted call's cost is not recorded (unknowable). Bounded by `--max-budget-usd`. Documented. |
| A-4 | No SSE replay (spec A2). |
| A-5 | DB triggers emit notifications for row status changes. An explicit `pg_notify` handles `budget.org_limit`. |
| A-6 | `@aico/database` exports `createNotificationListener(url)` built on `pg.Client` with the same TimeZone option. |
| A-7 | `DEFAULT_DAILY_LIMIT_USD` and `DEFAULT_RUN_BUDGET_USD` move to `@aico/shared`. The API reads optional `WORKER_DEFAULT_DAILY_LIMIT_USD` (same default; README says it must match the worker) to report `limitSource:'worker_default'`. |
| A-8 | Approval status includes `cancelled`. |
| A-9 | A result arriving for a cancelling project is not accepted, even if valid. |
| A-10 | No approval is created when no delegation is runnable. |
| A-11 | A paused project with every task terminal finalizes. |
| A-12 | `agent_unavailable` is retryable; `no_eligible_agent` is not. |
| A-13 | The project cap counts `active`, `paused` and `cancelling`. |
| A-14 | Resume is refused while over the org limit. |
| A-15 | Retry reopens transitive dependents that are blocked with `dependency_not_satisfiable`. |
| A-16 | Department attribution uses the agent's current department. |
| A-17 | The run that crosses the org cap keeps its output; other projects are paused. |
| A-18 | No auto-pause on PATCH and no auto-resume at midnight. |
| A-19 | "Near" means at least 80%. |
| A-20 | In fallback, SSE is retried every 60 s. |
| A-21 | Tests and the seed set `requirePlanApproval` explicitly. 2A flows use false, except new approval tests. |
| A-22 | Viewers can read approval reasons on `/approvals` (it is work content, like briefs). The audit metadata allowlist still excludes `reason`. |
| A-23 | The Task Board takes 50 cards per column plus counts. "Show more" is out of scope (use filters). |
| A-24 | The approval payload is a snapshot taken at creation. |

**Risks:**
- PostgreSQL serializes the commits of transactions that issued NOTIFY (global notify queue lock). Fine at this volume; the performance agent should confirm.
- Next.js `compress` buffering SSE is mitigated by `no-transform`; verify in e2e.
- claude-cli spend during an aborted call is invisible.
- One process-wide LISTEN is a single point of failure for live updates; `resync` and the fallback mitigate it.

## 18. Stages

| Stage | Run? | Reason |
|---|---|---|
| ux-ui-agent | run | 4 new pages, controls, dialogs, banners, approval UI, live-region rules, fallback copy, nav |
| backend-agent | run | schema, migration, triggers, contract, 10 routes, orchestrator, worker, SSE, listener |
| frontend-agent | run | pages, route handler proxy, provider, actions, copy, e2e |
| accessibility-agent | run | new UI, live region, dialog, meter, mobile select |
| security-agent | run (mandatory) | new authz routes, SSE auth and isolation, cookie-forwarding proxy, budget enforcement, audit, approval of model-generated plans, CSP and `proxy.ts` |
| performance-agent | run | LISTEN/NOTIFY, SSE fan-out and limits, refresh storms, new aggregate queries and indexes, claim deferral churn, lock order |
| qa-agent | run | fixed stage; the only stage that runs `pnpm e2e` |
| code-reviewer | run | fixed stage |
| seo-agent | skip | no public page or root metadata changes; all new routes are authenticated |

## 19. Agent briefs

Every reviewer uses `REVIEW_BASE=feat/phase2a-orchestration-engine`. Only `qa-agent` runs `pnpm e2e`. Pass A-1 to A-24 into every brief.

```
Brief for: ux-ui-agent
Goal: Specify the 2B screens and state changes so frontend can build without inventing behaviour, extending docs/superpowers/specs/2026-10-10-phase2a-ux.md conventions (§0 global rules, §2 status vocabulary, §3 reasons, §6.6 live region).
Requirements: REQ-30–37, 39, 40.
Acceptance criteria: AC-23–28.
Files in scope: write docs/superpowers/specs/2026-10-10-phase2b-ux.md. Read apps/web/src/app/(app)/projects/[projectId]/page.tsx, components/projects/*, lib/projects/{announce,format}.ts, lib/navigation.ts, (app)/page.tsx:68-71, packages/ui/src/components (dialog, select, table, alert, badge, switch).
Decisions already made: spec §Web; columns and labels per spec :82; Cancel needs confirmation; banner for paused, cancelling and cancelled is role="note" (not live); single polite live region stays mounted first; fallback copy is "Live updates unavailable — refreshing every 10 seconds."; outputs load on expand; Conversations shows "Phase 3"; nothing simulated (no tool calls, no estimated costs).
Constraints: WCAG 2.1 AA; 320 px reflow; tabular-nums; formatDateTime UTC; no new colours or animation (2A UX §0, craft notes :526-529).
Watch for:
- wording for every new status and reason: paused, cancelling, cancelled, awaiting_approval, plan_rejected, org_budget_exceeded, cancelled_by_owner, and "cost of the stopped call is unknown";
- every 409 reason from REQ-13–15 in plain words;
- replacing E16 copy that promised 2B;
- the announcement sentences for the new project and task statuses (one per change, no re-announce);
- elapsed timers on /activity that must not announce;
- empty, loading, error and Viewer states for each page;
- the meter's text equivalent;
- the mobile Task Board select;
- the approval card showing model-authored text as plain text;
- the pending badge's accessible name ("Approvals, 2 pending").
Done when: every page and state has structure, copy, role variants, breakpoint behaviour and announcement rules, traced to REQ ids.
```

```
Brief for: backend-agent
Goal: Implement 2B data, orchestration, API and realtime per the spec and this analysis, with integration tests on real Postgres.
Requirements: REQ-1–29, 38, 40–42.
Acceptance criteria: AC-1–22, 29, 30.
Files in scope:
- packages/database/prisma/schema.prisma, a new migration (enums, columns, Approval, partial unique, REQ-41 indexes, notify triggers), src/index.ts (createNotificationListener);
- packages/shared/src/orchestration.ts and schemas/{projects,common,audit}.ts, plus new schemas for tasks, runs, approvals, usage, organization and events (payload type);
- packages/orchestration/src: state-machine.ts, project-status.ts, workflow.ts (resolveProject, createDelegatedTasks → bulk, approval creation), queue.ts (renewLease returns project status, org spend query), heartbeat.ts, budget.ts (org checks, min cap), orchestrator.ts (claim deferral, completeRun precedence REQ-7, reaper), new control.ts plus package.json subpath "./control";
- packages/agent-runtime/src/run-agent-task.ts (costUnknown on aborted);
- apps/worker/src/env.ts and main.ts (WORKER_HEARTBEAT_MS);
- apps/api: src/app.ts (deps.events), server.ts (close streams), lib/audit.ts allowlist, modules/projects (controls, output route, cap), new modules tasks, runs, approvals, usage, organization and events, isolation.test.ts sweeps, scripts/seed.ts;
- apps/api/package.json: add @aico/orchestration and an eslint restriction to "./control".
Decisions already made: A-1 to A-24; control semantics and tables in §6; retry resets the existing Job row (same key); 409 codes and details.reason per REQ-12–15; payloads hold ids and status only; org from session only; stream limits 10 per session and 200 per process; 15 s comment; 60 s read-only revalidation.
Constraints: lock order org → project → approval/agent (api/src/lib/locks.ts, orchestration/src/queue.ts:99); never take Organization after a project lock in the same transaction; audit in the same transaction (overview invariants); Decimal-only money (budget.ts:4); TX_OPTIONS; contract invariant 1 (only control and orchestrator functions write task status); apps/web contract consumers depend on the shape you land first in packages/shared.
Watch for:
- completeRun deciding from the locked project status, not the abort reason;
- a reaper for cancelling projects;
- resolveProject never finalizing over cancelling or cancelled;
- the shutdown requeue staying intact;
- the post-call org pause in a separate transaction;
- prisma $queryRaw and void from pg_notify;
- Fastify hijack for SSE, decrementing counts on 'close', and app.close() ending streams;
- the LISTEN reconnect plus resync, and 503 while down;
- repeated `status` query params;
- stripping error.detail in /runs/:id/events;
- usage sums reconciling exactly;
- the spentToday SQL shared between worker and API;
- Task.maxAttempts on retry;
- dependents reopening;
- the project cap counting paused and cancelling;
- updating 2A tests for requirePlanApproval;
- the README known-limitations entry (cost of an aborted call; WORKER_DEFAULT_DAILY_LIMIT_USD must match).
Done when: every route has integration tests (happy path, 409s, Viewer 403, cross-org 404, sweeps), NOTIFY commit and rollback tests pass, worker cancel/pause/approval/org-cap tests pass, and typecheck, lint, test and build are green (pnpm db:start running).
```

```
Brief for: frontend-agent
Goal: Build the 2B web: SSE proxy and provider, project controls, Task Board, Agent Activity, Approvals, Budget, nav, and e2e specs (qa runs them).
Requirements: REQ-29–37, 39, 40, 42 (e2e).
Acceptance criteria: AC-22–28.
Files in scope:
- apps/web/src/app/api/events/route.ts (new), src/proxy.ts (401 JSON for /api/*);
- src/components/live/ (LiveEventsProvider, useLiveEvents), (app)/layout.tsx (mount provider, pending badge);
- components/projects/ (replace project-live-updates polling, controls, cancel dialog, banner, retry, output disclosure), lib/projects/{announce,format}.ts;
- new routes (app)/tasks, activity, approvals and budget, with components;
- lib/data/*, lib/actions/* (projects controls, retry, approvals, organization settings);
- lib/navigation.ts, (app)/page.tsx overview panel, the E16 copy, the tests listed in §15;
- e2e: phase2b-*.spec.ts, phase2a-projects.spec.ts and helpers.ts (approval step, new copy), shell.spec.ts, responsive.spec.ts (mobile board);
- playwright.config.ts worker env WORKER_HEARTBEAT_MS=500.
Decisions already made: the ux-ui spec (docs/superpowers/specs/2026-10-10-phase2b-ux.md); contract shapes from packages/shared as landed by backend (never change them); one EventSource per tab; 300 ms trailing debounce with 2 s max wait; fallback after 3 failures with 10 s polling and a 60 s SSE retry; outputs on expand; apps/web never imports @aico/database.
Constraints: the proxy must not use performApiRequest (10 s timeout, lib/api/request.ts); forward only the session cookie and x-requested-with; Node.js runtime, force-dynamic, Cache-Control no-cache, no-transform; abort upstream on request.signal; CSP connect-src 'self' already allows same-origin EventSource (next.config.ts); Server Actions follow lib/actions/projects.ts createErrorState.
Watch for:
- the live region must never remount, including in the error branch (page.tsx:29-41);
- hidden tabs refresh on visibility;
- an EventSource 401 is fatal (no reconnect loop);
- per-page event filters;
- no 3 s polling anywhere;
- exhaustive status maps;
- Viewer views with no controls;
- the e2e cancel test relies on fake delay 2500 ms and heartbeat 500 ms;
- e2e orgs default to requirePlanApproval=true.
Done when: the pages render all states, the component tests cover the provider, fallback, announcements and dialog, and typecheck, lint, test and build are green.
```

```
Brief for: accessibility-agent
Goal: Verify 2B UI meets WCAG 2.1 AA (REQ-39) and the 2A live-region rules.
Requirements: REQ-30–36, 39.
Acceptance criteria: AC-25, 26, 28.
Files in scope: apps/web changes since REVIEW_BASE=feat/phase2a-orchestration-engine; the ux spec docs/superpowers/specs/2026-10-10-phase2b-ux.md.
Decisions already made: one polite live region per project page; banners and notes are not live regions (2A UX §6.6 :261-272).
Constraints: WCAG 2.1 A/AA; 320 px reflow; 24 px targets.
Watch for:
- duplicate or late announcements on SSE refresh;
- the fallback banner announced once;
- the Cancel and Reject dialogs (focus trap and return, reason field errors);
- output disclosure aria-expanded and loading state;
- the board's mobile select labelling;
- the meter's text alternative;
- ticking elapsed time not announced;
- the nav badge accessible name;
- colour never the only status cue.
Done when: findings are reported in the orchestration Findings format, with axe results from qa's run cited.
```

```
Brief for: security-agent
Goal: Security review of 2B (mandatory: authz routes, SSE auth, cookie proxy, budget enforcement, audit, model-generated approval content).
Requirements: REQ-2, 12–19, 23, 25–29.
Acceptance criteria: AC-8, 12, 16–22.
Files in scope: diff vs REVIEW_BASE=feat/phase2a-orchestration-engine, especially apps/api/src/modules/{events,approvals,tasks,runs,usage,organization,projects}, lib/audit.ts, plugins, packages/database migration triggers, packages/orchestration control and budget, apps/web/src/app/api/events/route.ts, src/proxy.ts.
Decisions already made: org scope from session only; payloads ids and status only; ADMIN for controls, OWNER for settings; read-only 60 s revalidation; stream limits; proxy forwards only the session cookie and x-requested-with; A-1 (API imports only @aico/orchestration/control); A-22.
Constraints: overview invariants; README security model; OWASP ASVS V3/V4; OWASP LLM01 for approval payloads.
Watch for:
- cross-org leakage via LISTEN fan-out, filter params or cursors;
- a session or membership change not closing streams;
- the session sliding via the stream;
- stderr or error.detail in /runs/:id/events;
- reason text reaching Viewers via the audit allowlist;
- CSRF on new POST and PATCH routes;
- the proxy forwarding other cookies or headers, or open-proxying a path;
- cross-site EventSource (SameSite=Lax cookie, no CORS on web);
- connection exhaustion;
- org-cap bypass (transport cap REQ-18, concurrent runs);
- the API bundle pulling claude-cli spawn code (A-1 restriction);
- trigger SQL injection-free payload building.
Done when: findings are reported in the Findings format.
```

```
Brief for: performance-agent
Goal: Evidence-based review of realtime, query and locking costs in 2B.
Requirements: REQ-3, 4, 17, 20–27, 30, 38, 41.
Acceptance criteria: AC-3, 14, 17, 19, 21, 23, 30.
Files in scope: diff vs REVIEW_BASE=feat/phase2a-orchestration-engine: migration and indexes, orchestration queue.ts, orchestrator.ts, workflow.ts, api events module and listener, usage, tasks and runs services, web LiveEventsProvider and pages.
Decisions already made: LISTEN/NOTIFY (ADR 0008); 30 s claim deferral; 15 s comment; 300 ms debounce; 50 cards per column.
Constraints: pool sizes and the 5 s/15 s transaction timeouts (backlog :27, orchestrator.ts:70, worker env workerPoolSize); lock order.
Watch for:
- NOTIFY commit serialization;
- trigger cost on bulk updates;
- the LISTEN connection outside the pool;
- refresh storms (router.refresh re-renders the layout, plus the approvals count call);
- the Task Board doing 7 queries or one with counts;
- usage aggregates over 30 days without CostRecord(organizationId, createdAt);
- the "running now" query;
- the paused-job churn;
- the resume runAfter reset;
- the post-call org pause lock span;
- Next compress buffering SSE.
Done when: findings are reported in the Findings format with measurements or query plans.
```

```
Brief for: qa-agent
Goal: Verify every AC with evidence and run all gates, including pnpm e2e (only qa runs it).
Requirements: all REQ.
Acceptance criteria: AC-1–30 via TS-1–22.
Files in scope: the full diff vs REVIEW_BASE=feat/phase2a-orchestration-engine; e2e under apps/web/e2e; playwright.config.ts (worker WORKER_FAKE_DELAY_MS=2500, WORKER_HEARTBEAT_MS=500, transport fake).
Decisions already made: A-1 to A-24.
Constraints: gates are pnpm typecheck, lint, test (with pnpm db:start running), build and e2e; report real exit codes (`cmd; echo "exit=$?"`); e2e must never use claude-cli.
Watch for:
- the 2A acceptance e2e still passes with the approval step;
- the cancel e2e is not flaky (assert within 5 s);
- no 3 s polling;
- fallback verified at component level;
- isolation and viewer sweeps include every new route;
- the NOTIFY rollback case;
- the aborted-call cost behaviour (AC-4) matches the README;
- the mobile Task Board.
Done when: PASS, PASS WITH RISK, FAIL or BLOCKED, with a per-AC evidence table and gate outputs.
```

```
Brief for: code-reviewer
Goal: Independent review of the 2B diff against the spec, ADR 0008, this analysis and the rule sources.
Requirements: all REQ.
Acceptance criteria: all AC.
Files in scope: git diff from merge-base REVIEW_BASE=feat/phase2a-orchestration-engine to HEAD.
Decisions already made: A-1 to A-24; C-1 to C-12 resolutions.
Constraints: orchestration.md Findings format; contract invariants (agent-execution-contract.md:74-81); overview invariants and the updated dependency rule (A-1).
Watch for:
- any task, run or job status write outside packages/orchestration;
- completeRun precedence (REQ-7);
- the shutdown path regression;
- resolveProject over paused, cancelling and cancelled;
- the job key reuse on retry;
- lock-order inversions;
- notifications not emitted on some transition, or emitted on rollback;
- contract drift between shared and web;
- copy still promising "Phase 2B";
- simulated data;
- tests pinned to old copy;
- the README and contract docs being updated.
Done when: APPROVE or REQUEST CHANGES, with in-scope findings and consultations listed.
```

## 20. Open questions

None blocking. Every decision gap is resolved by A-1 to A-24, per the owner's instruction. Worth a later look from the owner: A-9 (discard a valid result arriving after cancel), A-14 (refuse resume while over the cap), and A-17 (keep the output of the run that crosses the cap).

## 21. Scope

- **In:** spec items, backlog 7 and 8, the 2A follow-ups for SSE, on-demand outputs and createMany.
- **Out:** Conversations page (Phase 3); approval kinds other than plan (Phases 4–6); per-project budgets; multi-instance SSE testing; tool calls; SSE replay; Task Board "show more" pagination UI.
- **Future:**
  - Job, AgentEvent and CostRecord retention (backlog :33; production hardening);
  - CLI re-probe (backlog :36; every upgrade);
  - nonce CSP (backlog :19);
  - a worker LISTEN for instant cancel instead of heartbeat (2B+);
  - a price-table estimate for aborted calls (anthropic-api transport).

## 22. Sources read

- `.claude/agents/requirements-analyst.md`, `.claude/orchestration.md`.
- The 2B spec, ADR 0008, `docs/backlog.md`, `docs/architecture/agent-execution-contract.md`, `docs/architecture/overview.md` (modules, dependency rules, invariants).
- 2A spec; 2A analysis §2, §6, §7, §17, §18; 2A UX headings plus §0 and §6.6.
- Code: `packages/database` (schema, index.ts, package.json); `packages/orchestration/src` (orchestrator, workflow, queue, budget, heartbeat, state-machine, project-status, delegation); `packages/agent-runtime` (run-agent-task, claude-cli abort, fake); `packages/shared` (orchestration.ts, common.ts, audit.ts, projects.ts); `apps/worker` (env, worker, main); `apps/api` (app.ts, server.ts, package.json, plugins/auth.ts, csrf.ts, lib/locks.ts, overview routes, projects routes and service, session-service, isolation.test.ts); `apps/web` (playwright.config, proxy.ts, next.config.ts, layout, project page, project-live-updates, announce, navigation, permissions, api client and request, actions/projects).
- Copy and test pins: grepped.
- README, ADRs 0005–0007 and the Phase 1 spec: not opened directly. Their rules came through the 2A docs that cite them.
