# Phase 2A — Orchestration Engine: Design Spec

**Date:** 2026-10-10
**Branch:** `feat/phase2a-orchestration-engine` (stacked on `develop`)
**Scope:** The first half of Phase 2 in `docs/backlog.md`. Phase 2B (controls and visibility) builds on this branch.
**Decision mode:** The owner asked for Phases 2–6 to be built end to end without waiting for decisions ("follow what you recommend"). Every choice below is a recommendation recorded as an assumption; ADRs 0005–0007 hold the reasoning.

## Goal and acceptance

Agents stop being registry entries and do real work under orchestrator control.

**Acceptance (backlog item 9):** the owner submits a project brief; the orchestrator gives it to the CEO agent; the CEO returns a structured delegation; the orchestrator, not the CEO, creates a task for the Business Analyst; the BA's structured result is validated, stored, and shown on the project page with per-run tokens and cost.

**Success criteria**

1. The acceptance flow passes end to end in Playwright against the fake transport, and manually against the real `claude` CLI transport.
2. A run whose output fails schema validation never completes its task.
3. A run is never started when the agent's daily cost limit is already spent; a run that pushes the agent over a limit ends `budget_exceeded` and suspends the agent.
4. A worker crash mid-run does not lose the job: its lease expires and it is retried with the same idempotency key, up to the attempt limit.
5. All gates pass: `pnpm typecheck`, `lint`, `test`, `build`, `e2e`.

## Out of scope (Phase 2B)

Pause / resume / cancel controls, approvals, Task Board, Agent Activity, Agent Conversations and Budget and Usage pages, SSE live updates, organization-level budget policies, tool calling (no tools exist until Phase 3/4).

## Key decisions

| Decision | Choice | ADR |
|---|---|---|
| Durable workflow engine | PostgreSQL job table with leases (`FOR UPDATE SKIP LOCKED`), no Temporal | 0005 |
| Agent loop | Thin in-house runtime over a `ModelTransport` interface; structured output only in 2A, tool loop added when tools exist | 0006 |
| Model transport | `claude-cli` (local `claude -p` headless, owner's login, no API key), `fake` (tests), `anthropic-api` reserved | 0007 |
| Live updates | 2A: the project page polls every 3 s while work is active. SSE (LISTEN/NOTIFY) in 2B | — |

`AgentConfigVersion.provider` stays `anthropic`: the transport is worker deployment configuration, not agent data, so stored configurations are unchanged (ADR 0002 holds).

## Architecture

```text
apps/web ──(Server Actions)──► apps/api ──► PostgreSQL ◄── apps/worker
                                 │  enqueue job                │ claim job (lease)
                                 │  read projects/tasks/runs   │ packages/orchestration (decides)
                                                               │ packages/agent-runtime (runs one task)
                                                               │   └─ ModelTransport: claude-cli | fake
```

New units, each with one job:

| Unit | Responsibility | Depends on |
|---|---|---|
| `packages/shared` (extend) | Zod contract for projects, tasks, runs; agent output schemas per role (`ceoDelegationOutput`, `businessAnalystRequirementsOutput`); run status enums | — |
| `packages/database` (extend) | New models and migration; `Agent.archivedAt` | — |
| `packages/observability` | Pino logger factory with `organizationId`/`runId`/`traceId` bindings; trace id generation. OpenTelemetry export is a no-op until a collector exists | — |
| `packages/agent-runtime` | `runAgentTask(handoff, transport, budget) → AgentRunResult`. Builds the prompt, calls the transport once with the output JSON schema, validates the output with Zod, computes usage. Never writes to the database | shared, observability |
| `packages/orchestration` | Job queue (enqueue, claim with lease, heartbeat, complete, fail with backoff), workflow steps for the `project_kickoff` workflow, budget checks, task state machine. The only writer of task and run status | database, shared, agent-runtime |
| `apps/worker` | Process entry: env, poll loop with concurrency N, graceful shutdown, transport selection | orchestration, observability |
| `apps/api` (extend) | `projects` module: create project (enqueues kickoff), list, detail with tasks and runs. Agents: archive instead of delete | — |
| `apps/web` (extend) | Projects list, new project form, project detail | — |

## Data model (new)

All rows carry `organizationId`; all ids UUIDv7; all timestamps `timestamptz(3)`.

- **Project** — `name`, `brief` (text, ≤ 20 000 chars), `status` (`active | completed | failed`), `createdById`.
- **Task** — `projectId`, `parentTaskId?`, `title`, `objective`, `acceptanceCriteria String[]`, `assigneeAgentId`, `createdByAgentId?` (null when created by the orchestrator from the brief), `status` (`pending | queued | running | succeeded | failed | blocked | cancelled`), `output Json?` (validated result), `outputSchemaId`, `attempts`, `maxAttempts` (default 3).
- **TaskDependency** — `taskId`, `dependsOnTaskId`; unique pair; cycle check at insert (reuse the Phase 1 tree cycle-detection approach).
- **AgentRun** — `taskId`, `agentId`, `agentConfigVersionId` (the exact version used — invariant 6), `attempt`, `status` (`queued | running | succeeded | failed | timed_out | budget_exceeded | cancelled`), `idempotencyKey`, `traceId`, `startedAt`, `finishedAt`, `failureCategory?`, `failureMessage?`, `retryable?`.
- **AgentEvent** — append-only (UPDATE/DELETE rejected by trigger, like `AuditLog`): `runId`, `type` (`run.started | model.call | model.result | output.validated | output.rejected | budget.blocked | run.finished`), `payload Json` (size-capped at 16 KB; prompts and outputs are stored truncated with a sha256 of the full text).
- **CostRecord** — append-only: `runId`, `agentId`, `model`, `transport`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `costUsd Decimal(12,6)`, `costSource` (`price_table | transport_reported`).
- **Job** — `queue` (`orchestration`), `kind` (`run_task`; `kickoff_project` was dropped, A-7), `payload Json`, `status` (`queued | leased | done | dead`), `runAfter`, `leaseExpiresAt?`, `attempts`, `maxAttempts`, `lastError?`, `idempotencyKey` unique.
- **Agent.archivedAt** — archived agents are hidden from lists, cannot receive tasks, and keep their config versions so historical runs stay reproducible. `DELETE /agents/:id` becomes archive (audited `agent.archived`). Required by the backlog before Phase 2 ships.
- **Agent.suspendedAt / suspendedReason** — set by budget enforcement; cleared by an admin re-enabling the agent (existing PATCH `enabled`).

## Workflow: `project_kickoff`

1. **API** `POST /projects` (ADMIN+): validates brief; in one transaction creates the Project, a root Task assigned to the enabled, non-archived, non-suspended CEO agent (409 `NO_CEO_AGENT` if none), a `run_task` Job, and an audit entry.
2. **Worker** claims the job (`SELECT … FOR UPDATE SKIP LOCKED`, lease 120 s, heartbeat every 30 s).
3. **Orchestration** builds the `TaskHandoff` (contract in `docs/architecture/agent-execution-contract.md`), pinning the agent's current config version, and runs the **pre-call budget check**: today's (UTC) `CostRecord` sum for the agent ≥ `dailyCostLimitUsd` → run ends `budget_exceeded` without a model call.
4. **Agent runtime** calls the transport with the role's system instructions + the handoff, the output JSON schema (from the role's Zod schema), `maxTokens` from the config, and a timeout. It validates the output with Zod.
5. **Post-call:** a CostRecord is written in the same transaction as the run's terminal status. If the run's tokens exceed `maxTokensPerRun` or the day's total now exceeds the limit, the run is `budget_exceeded` and the agent is suspended (audited `agent.suspended`, actor null = system).
6. **Acceptance:** valid output → task `succeeded`, output stored. Invalid output → run `failed` (`validation_error`, retryable once with the validation errors appended to the prompt).
7. **Delegation:** the CEO output schema is `{ summary, delegations: [{ role, title, objective, acceptanceCriteria[], dependsOn: key[] }] }`. The orchestrator — not the CEO — creates child tasks for roles that have an enabled agent (2A: only `BUSINESS_ANALYST` is runnable; delegations to other roles are stored as `blocked` with reason `role_not_runnable_until_phase_3`), wires dependencies, and enqueues tasks whose dependencies are done.
8. **Completion:** when all runnable tasks are terminal, the project becomes `completed` (or `failed` if any runnable task failed after retries or was blocked for a reason other than `role_not_runnable_until_phase_3`, A-15). Where this spec and the requirements analysis (`docs/superpowers/analysis/2026-10-10-phase2a-requirements.md`, C1–C7 and A-1–A-17) differ, the analysis wins.

Retries: job-level backoff `min(2^attempt × 5 s, 5 min)`; a job whose lease expires is reclaimable; after `maxAttempts` the job is `dead` and its task `failed`. Every attempt of a task shares `idempotencyKey = "task:<taskId>"`; completing a task that is already terminal is a no-op, so a duplicate completion after a reclaimed lease changes nothing.

## Model transports (ADR 0007)

```ts
interface ModelTransport {
  readonly name: 'claude-cli' | 'fake' | 'anthropic-api';
  generate(req: { model: string; system: string; prompt: string; outputJsonSchema: object;
                  maxOutputTokens?: number; timeoutMs: number; signal: AbortSignal }): Promise<{
    output: unknown; rawText: string; usage: Usage; costUsd?: string; stopReason: string }>;
}
```

- **claude-cli** spawns `claude -p` with `--output-format json --model <id> --system-prompt <role> --json-schema <schema> --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --max-budget-usd <remaining budget>` in an empty per-run temp directory, prompt on stdin, `AbortSignal` → SIGTERM then SIGKILL. No tools, no MCP, no settings, no CLAUDE.md: the agent can read nothing and do nothing beyond answering. Uses `structured_output`, `usage` and `total_cost_usd` from the JSON envelope (`costSource: transport_reported`). Executable path from `CLAUDE_CLI_PATH`.
- **fake** returns deterministic, schema-valid outputs per role from fixtures, with configurable failure injection (invalid output, timeout, high usage) for tests.
- **anthropic-api** is declared but not implemented; selecting it fails fast at worker start.

`WORKER_MODEL_TRANSPORT` selects one (`fake` default in test and e2e, `claude-cli` in dev).

## API (extends the shared contract)

| Route | Role | Notes |
|---|---|---|
| `POST /projects` | ADMIN | body `{ name, brief }` → 201 project; 409 `NO_CEO_AGENT` |
| `GET /projects` | VIEWER | cursor pagination, newest first |
| `GET /projects/:id` | VIEWER | project + tasks (with dependencies, assignee, status, output) + runs (status, attempt, tokens, cost, failure) + totals |
| `DELETE /agents/:id` | ADMIN | now archives; 204 |

Cross-organization ids return 404 (existing isolation sweep extended to every new route; viewer write sweep extended to `POST /projects`).

## Web

- `/projects` — list (name, status, created, total cost) and a "New project" action (hidden for viewers).
- `/projects/new` — name + brief form (shared Zod schema, Server Action).
- `/projects/[id]` — brief, status, task tree (CEO root → delegated tasks, blocked tasks show why), each task's structured output rendered as readable sections, run history with attempts, tokens and cost. Polls every 3 s while any task is non-terminal (`router.refresh`), stops when terminal, and announces status changes through a polite live region.
- Navigation: Projects becomes available; the other Phase 2 sections now say "Available in Phase 2B" (`availableInPhase` widened to accept a label).
- Agent detail: "Delete" becomes "Archive"; suspended agents show a suspended badge with the reason.

## Error handling

| Failure | Category | Result |
|---|---|---|
| CLI exits non-zero / network | `model_error` | retryable |
| Timeout | `timeout` | run `timed_out`, retryable |
| Output fails Zod | `validation_error` | retry once with errors fed back, then fail |
| Budget | — | `budget_exceeded`, not retried, agent suspended |
| Unknown role / archived agent | `policy_violation` | not retried, task `blocked` |
| Worker crash | — | lease expiry → reclaimed |

## Security

- The worker is the only process that runs the transport. The API never spawns processes.
- The CLI runs with no tools, no MCP, no settings and an empty cwd; prompts go on stdin (no shell interpolation; `spawn` with an argument array).
- Brief and agent outputs are untrusted text: rendered as text in the web (no HTML), never interpolated into shell or SQL, size-capped. Delegations are validated against the role enum and the organization's own agents; an agent cannot target another organization or create tasks directly.
- Budget enforcement lives in orchestration, independent of agent output; `--max-budget-usd` is a second, transport-level cap.

## Testing

- **Unit:** state machine transitions, backoff, budget arithmetic (Decimal), CEO delegation → task graph (incl. cycle rejection), CLI envelope parsing (fixtures), prompt assembly.
- **Integration (real Postgres):** job claim with concurrent workers (no double claim), lease expiry reclaim, idempotent completion, budget pre/post checks and suspension, archive semantics, project routes incl. isolation and viewer sweeps.
- **Worker end to end (fake transport):** kickoff → CEO → BA → project completed.
- **E2E (Playwright + axe):** sign up → create agents via seed → submit brief → see CEO and BA results with costs. The e2e stack starts the worker with `fake`.
- **Manual:** one real run with `claude-cli` on `claude-haiku-5-5`, cost reported in the final report.

## Assumptions (owner may override later)

1. PostgreSQL job table instead of Temporal (no Docker on this machine; one fewer service).
2. The local `claude` CLI is the model transport; runs bill to the owner's Claude login.
3. Day boundaries for daily limits are UTC.
4. Only the CEO and Business Analyst roles are runnable in 2A.
5. Polling, not SSE, for the 2A project page.
