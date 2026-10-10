# Phase 2B — Controls and Visibility: Design Spec

**Date:** 2026-10-10
**Branch:** `feat/phase2b-controls-visibility` (stacked on `feat/phase2a-orchestration-engine`)
**Scope:** The second half of Phase 2 in `docs/backlog.md`: backlog items 7 (cancellation, pause and resume) and 8 (SSE live updates; Agent Activity, Task Board, Approvals, Budget and Usage pages), plus the 2A follow-ups that 2B was named for.
**Decision mode:** Owner asked for Phases 2–6 end to end without waiting ("follow what you recommend"). Choices are recommendations recorded as assumptions; ADR 0008 holds the realtime reasoning.

## Goal and acceptance

The owner can see and steer the AI organization while it works.

**Acceptance:** with a project running, the owner watches tasks move on the Task Board and runs stream on Agent Activity without reloading; pauses the project (no new runs start, the in-flight run finishes and is kept), resumes it, and cancels another (in-flight run is aborted, nothing further runs). With plan approval on, the CEO's delegations wait on the Approvals page until the owner approves (tasks run) or rejects (tasks cancelled). The Budget and Usage page shows spend by project, agent, department and model for today and the last 30 days; an organization daily limit stops all runs when reached.

**Success criteria**

1. Every status change reaches an open page within 2 s via SSE, without polling; when the stream drops, the page reconnects and catches up (no missed final state).
2. Pause, resume, cancel and approval decisions are role-checked (ADMIN+), audited, idempotent, and only the orchestrator changes task status.
3. Cancelling aborts an in-flight run within one heartbeat interval (≤ 30 s). Every completed model call's cost is recorded; the cost of the call that was killed mid-flight is unknowable with the CLI transport and is bounded by `--max-budget-usd` (analysis A-3).
4. The organization daily limit is enforced in the same pre-call and post-call checks as agent limits.
5. All gates pass; e2e covers the acceptance flow on the fake transport.

## Out of scope

Agent Conversations page (channel/chat UI — becomes a structured "Handoffs" view in Phase 3, when more than two roles talk), approval kinds other than plan approval (Phase 4–6 add PR merge, deploy), per-project budgets, multi-instance SSE fan-out beyond one API process (LISTEN/NOTIFY already supports it; tested single-process), tool calls.

## Key decisions

| Decision | Choice |
|---|---|
| Realtime transport | PostgreSQL `LISTEN/NOTIFY` → API SSE endpoint → Next.js route handler proxy → `EventSource` (ADR 0008). No Redis. |
| Event payloads | Notifications carry ids and the new status only (≤ 8 KB pg limit); pages refetch what they show. |
| Project page | Status-only polling replaced by SSE-triggered refresh; task outputs move to an on-demand route (closes 2A perf M1). |
| Control semantics | Pause = stop starting new runs; Cancel = abort in-flight + stop. Implemented as project `status` (`active | paused | cancelling | cancelled | completed | failed`) read by the orchestrator at claim and at heartbeat. |
| Approvals | Generic `Approval` row (`kind`, `subjectType`, `subjectId`, `status`, `payload`, `decidedById`, `decidedAt`, `reason`). 2B kind: `project_plan`. Org setting `requirePlanApproval` (default **true**). |
| Org budget | `Organization.dailyCostLimitUsd Decimal(10,2)?` (null = no org cap; worker default per-agent limit still applies). |
| Agent Conversations | Remains a "Not yet active" section, relabelled Phase 3. |

## Data model changes

- `Project.status` gains `paused | cancelling | cancelled`; `Project.pausedAt?`, `cancelledAt?`, `cancelledById?`.
- `Task.status` gains `awaiting_approval` (delegated tasks created while plan approval is pending) and uses existing `cancelled`. `Task.blockedReason` gains `plan_rejected`.
- `AgentRun.status` already has `cancelled`; `failureCategory` gains `cancelled_by_owner`.
- New `Approval` (above), unique pending approval per `(subjectType, subjectId, kind)`.
- `Organization.dailyCostLimitUsd`, `Organization.requirePlanApproval Boolean @default(true)`.
- `createMany` for delegated tasks and dependencies (2A follow-up).

## Orchestrator behavior

- **Claim:** a `run_task` job whose project is `paused` is not started; the job is deferred (`runAfter = now + 30 s`, attempt not spent). `cancelling`/`cancelled` → job done, task `cancelled`.
- **Heartbeat:** when the project is `cancelling`, the heartbeat aborts the run (`AbortSignal`), the transport kills the CLI, cost already incurred is recorded, the run ends `cancelled` / `cancelled_by_owner`. When no run is in flight for a `cancelling` project, the orchestrator moves it to `cancelled`.
- **Plan approval:** after a valid CEO delegation, if `requirePlanApproval`, delegated tasks are created `awaiting_approval` and an `Approval(kind=project_plan, subject=project)` is created. Approve → tasks become `pending` and dependency-free ones are enqueued. Reject (with reason) → tasks `cancelled` with `plan_rejected`, project `completed` if nothing else is runnable (the CEO output stays as the record).
- **Resume budget-blocked tasks:** an ADMIN can retry a task that is `blocked/budget_exceeded` or `failed` (`POST /tasks/:id/retry`): the orchestrator re-queues it with a fresh job (new attempt) if the agent is enabled and under limits; otherwise 409 with the reason.
- **Org limit:** pre-call: today's org spend ≥ org limit → `budget_exceeded` without a call (agent not suspended; `blockedReason = org_budget_exceeded`). Post-call: crossing the org limit pauses every active project in the org (audited, system actor) instead of suspending agents.
- Every transition writes `pg_notify('aico_events', json)` in the same transaction (delivered on commit).

## Realtime (ADR 0008)

- **Channel:** `aico_events`; payload `{ v:1, organizationId, type, projectId?, taskId?, runId?, approvalId?, agentId?, status?, at }`. Types: `project.status`, `task.status`, `run.status`, `run.cost`, `approval.status`, `agent.status`, `budget.org_limit`.
- **API:** `GET /api/v1/events/stream` (VIEWER+) — SSE, one shared `LISTEN` connection per API process fanning out to subscribers filtered by `organizationId` (from the session, never the query). Heartbeat comment every 15 s. `Last-Event-ID` is not replayed; on reconnect the client refetches (pages are state-driven). Max 10 streams per session, 200 per process (429 beyond). Session revalidated every 60 s; stream closes when the session expires or membership is removed.
- **Web:** `app/api/events/route.ts` proxies the stream with the session cookie (server-side fetch, `cache: 'no-store'`, abort on client disconnect). A `LiveEventsProvider` client component holds one `EventSource` per tab and exposes `useLiveEvents(filter, onEvent)`. Pages call `router.refresh()` debounced 300 ms on relevant events. Fallback: if the stream fails 3 times in a row, the page polls every 10 s and shows "Live updates unavailable — refreshing every 10 seconds."

## API additions

| Route | Role | Notes |
|---|---|---|
| `POST /projects/:id/pause` · `/resume` · `/cancel` | ADMIN | idempotent; 409 on invalid transition (e.g. resume a cancelled project) |
| `POST /tasks/:id/retry` | ADMIN | for `failed` or `blocked/budget_exceeded|org_budget_exceeded` |
| `GET /tasks` | VIEWER | Task Board: filters `projectId`, `status[]`, `assigneeAgentId`; cursor pagination |
| `GET /projects/:id/tasks/:taskId/output` | VIEWER | on-demand output; project detail stops embedding outputs |
| `GET /runs` | VIEWER | Agent Activity: recent runs (filters agent, status, project), cursor |
| `GET /runs/:id/events` | VIEWER | the run's AgentEvents (payload previews; stderr detail omitted — operator-only) |
| `GET /approvals` / `POST /approvals/:id/approve` / `/reject` | VIEWER / ADMIN | reject requires a reason ≤ 1000 chars |
| `GET /usage` | VIEWER | `range=today|30d`, grouped by project, agent, department, model; totals; current limits |
| `PATCH /organization/settings` | OWNER | `dailyCostLimitUsd`, `requirePlanApproval` |
| `GET /events/stream` | VIEWER | SSE |

All new routes join the isolation and viewer-write sweeps.

## Web

- **Project detail:** Pause / Resume / Cancel controls (ADMIN), confirmation for Cancel, status banner for paused/cancelling/cancelled, "Retry" on failed or budget-blocked tasks, outputs loaded on expand. SSE replaces polling.
- **Task Board** (`/tasks`): columns Pending · Queued · Running · Awaiting approval · Blocked · Done (succeeded) · Failed/Cancelled; filters by project and agent; cards link to the task on its project page. On phones, a status `<select>` shows one column at a time.
- **Agent Activity** (`/activity`): running now (agent, task, elapsed, attempt) and recent runs table with tokens, cost, status; a run row expands to its event timeline.
- **Approvals** (`/approvals`): pending first, each plan approval shows the CEO summary and delegated tasks; Approve / Reject (reason) for ADMIN; decided history below. Nav badge with pending count.
- **Budget and Usage** (`/budget`): today and 30-day totals, org limit meter, breakdown tables by agent, project, department, model, agents near or over their limit; OWNER edits org limit and the plan-approval setting here.
- Nav: Projects, Task Board, Agent Activity, Approvals, Budget become available; Conversations says Phase 3.

## Security

- SSE scoped by the session's active organization; payloads hold ids/statuses only — no outputs, briefs or prompts.
- The proxy forwards only the session cookie and `x-requested-with`; it never forwards the browser's arbitrary headers.
- Control routes require ADMIN and CSRF as existing mutations; approvals record the decider; a viewer cannot see `reason` text beyond the existing allowlist rules.
- Stream limits prevent connection exhaustion.

## Testing

- Unit: control state machine, approval transitions, notification payload builder, SSE frame encoder, filter logic, board column mapping.
- Integration (real Postgres): pause defers claims, cancel aborts via heartbeat and records cost, plan approval approve/reject paths, retry rules, org limit pre/post (pauses projects), NOTIFY delivered after commit and not on rollback, SSE endpoint auth/isolation/limits, usage aggregates.
- E2E: plan approval flow, pause/resume, cancel during a slow fake run (`WORKER_FAKE_DELAY_MS`), Task Board updates live without reload, Budget page totals, axe on every new page, mobile Task Board.

## Assumptions

The requirements analysis (`docs/superpowers/analysis/2026-10-10-phase2b-requirements.md`, C-1–C-12, A-1–A-24) refines this spec; where they differ, the analysis wins.


1. `requirePlanApproval` defaults to true for new and existing organizations (safer default for paid runs); e2e and the seed set it explicitly.
2. No SSE replay; clients refetch on reconnect.
3. Cancel is terminal; there is no "un-cancel".
4. Crossing the org limit pauses projects rather than suspending agents (agents are not at fault).
5. The Conversations page is deferred to Phase 3.
