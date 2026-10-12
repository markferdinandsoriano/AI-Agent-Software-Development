# Agent Execution Contract

**Status:** Accepted, implemented in Phase 2A and extended in Phase 2B (2026-10-10: owner controls, plan approval, organization limit, live events), Phase 3 (2026-10-10: planning roles, artifacts in handoffs, cross-reference validation) and Phase 4 (2026-10-10: engineering roles, coding runs, pull requests and merges), and revised for Phase 7 (2026-10-11, ADR 0018: dollar budgets removed, subscription usage windows and deferral, the planning-only Codex transport). Types live in `packages/agent-runtime/src/types.ts`; the orchestrator that enforces the invariants is `packages/orchestration/src/orchestrator.ts`. Decisions: ADRs 0005, 0006, 0007 and 0018.

Agents never coordinate by free-form chat alone. Every unit of delegated work is a **handoff** with typed inputs and outputs, executed as an **agent run** owned by the orchestrator.

## Entities

```ts
/** Created by the orchestrator when work is delegated to an agent. Immutable once issued. */
interface TaskHandoff {
  handoffId: string;              // UUIDv7; in Phase 2A equal to the AgentRun id
  organizationId: string;
  projectId: string;
  taskId: string;
  fromAgentId: string | null;     // null when issued by the owner/orchestrator
  toAgentId: string;
  agentConfigVersionId: string;   // exact configuration the run must use
  objective: string;              // one-paragraph statement of the outcome
  context: {
    summary: string;              // orchestrator-curated context, size-bounded
    artifactRefs: ArtifactRef[];  // requirements, designs, prior outputs
  };
  requiredInputs: Record<string, unknown>;   // validated against the role's input schema
  expectedOutput: { schemaId: string; schemaVersion: number }; // 'ceo.delegation' v1 | 'business_analyst.requirements' v2
                                  // | 'product_manager.backlog' v1 | 'engineering_lead.technical_plan' v1
  acceptanceCriteria: string[];   // checked by verification, not by the producing agent
  limits: { maxIterations: number; timeoutSeconds: number; maxTokens: number | null };
                                  // maxIterations 2 (one call + one corrective call); maxTokens null = no per-run token limit.
                                  // Phase 7: no spend cap (dollar limits removed, ADR 0018)
  idempotencyKey: string;         // stable across retries of the same logical step: "task:<taskId>"
}

interface ArtifactRef {
  artifactId: string;
  kind: 'requirements' | 'backlog' | 'technical_plan' | 'design_spec' | 'architecture' | 'code_change' | 'test_report' | 'security_report' | 'release_report';
  version: number;
  // Phase 3: no storageKey on handoff refs; the orchestrator resolves keys itself and content is not in the DB row
  sha256: string;
}

interface AgentRunResult {
  runId: string;
  handoffId: string;
  status: 'succeeded' | 'failed' | 'needs_input' | 'cancelled' | 'timed_out' | 'budget_exceeded' | 'deferred';
                                  // 'deferred' (Phase 7): the provider's usage window ran out; see "Usage windows and deferral"
  output?: unknown;               // validated against expectedOutput before acceptance
  producedArtifacts: ArtifactRef[];
  proposedTasks?: ProposedTask[]; // proposals only; the orchestrator decides whether to create them
                                  // (Phase 2A: the CEO's `delegations` output plays this role)
  failure?: { category: 'model_error' | 'tool_error' | 'validation_error' | 'policy_violation' | 'timeout' | 'storage_error' | 'provider_rate_limited'; message: string; retryable: boolean };
  usage: UsageRecord[];
}

interface ProposedTask {
  title: string;
  assigneeRole: string;
  dependsOn: string[];            // task ids or proposed-task keys
  acceptanceCriteria: string[];
}

interface UsageRecord {
  provider: 'anthropic' | 'openai';   // Phase 7: the agent configuration's provider (claude-cli or codex-cli)
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: string | null;         // six-decimal string; never reported by the agent. Reported by the transport
                                  // (costSource 'transport_reported': the claude CLI's total_cost_usd), shown as
                                  // "API-equivalent cost" and never enforced (Phase 7). null when the transport reports
                                  // none (Codex), never 0. 'price_table' is reserved for the anthropic-api transport.
  recordedAt: string;
}
```

## Invariants

1. The orchestrator is the only writer of task status and ownership. An agent run can only return a result.
2. A result is accepted only after its `output` validates against the declared schema and required verification passes. A task is never completed because an agent says it is finished.
3. The per-run token limit (`maxTokensPerRun`) is checked before the first model call (estimated prompt) and after each call (actual tokens). Exceeding it ends the run with `budget_exceeded` and suspends the agent. There are no dollar limits (Phase 7, ADR 0018); an exhausted subscription usage window defers the run, never fails it.
4. Retries reuse the same `idempotencyKey`. External side effects (GitHub, deployments) are keyed by it and are safe to repeat.
5. Every model call, tool call and state transition emits an event with `organizationId`, `runId` and a trace id.
6. A run records the `agentConfigVersionId` it used, so historical runs can be reproduced and audited.

## Run lifecycle

```text
queued → running → (succeeded | failed | needs_input | cancelled | timed_out | budget_exceeded | deferred)
failed (retryable, attempts < max) → queued
deferred → (task queued again, attempt refunded; the job runs at the window's reset plus jitter)   (Phase 7)
needs_input → (run ends; a quality_gate approval decides; accept starts a new resume run of the task, reject fails it)   (Phase 5)
running → cancelled (owner cancel: aborted at the next heartbeat; failureCategory cancelled_by_owner)
```

## How Phase 2A enforces the invariants

1. Only `packages/orchestration` writes task, run and job status; every task change goes through a state-machine check and a conditional update. The API writes only the initial queued root task and its job when a project is created.
2. `runAgentTask` validates every output with the role's Zod schema (including the delegation graph: unique keys, known dependencies, no cycles, no CEO role) and a 64 KB size cap. An invalid output gets one corrective call inside the same run; if it is still invalid the run fails with `validation_error` and is not retried.
3. Phase 7 (ADR 0018) removed every dollar limit: no daily spend check, no `dailyCostLimitUsd`, no `WORKER_DEFAULT_DAILY_LIMIT_USD`, no `--max-budget-usd`. What remains is `maxTokensPerRun`. Before the first call, a prompt estimated over it ends the run `budget_exceeded` with no model call (see "Artifacts in handoffs"). After each call, tokens over it (input, output and cache) end the run `budget_exceeded`, the output is not accepted, and the agent is suspended (`enabled=false`, `suspendedReason = max_tokens_per_run`, audited `agent.suspended` with a system actor). The post-call check also runs when a run was cancelled by a worker shutdown or completed after losing its lease (then only the agent is suspended; the task belongs to the newer attempt).
   `maxTokensPerRun` is a post-call check only: the CLIs have no output-token cap flag, so the run that crosses the limit completes, ends `budget_exceeded` and suspends the agent.
4. All attempts share `task:<taskId>` (also the Job's unique key). A completion without the lease, or for a task already terminal, records cost and events only.
5. Events `run.started`, `model.call`, `model.result`, `output.validated`, `output.rejected`, `budget.blocked` and `run.finished` carry `organizationId`, `runId` and a W3C trace id; payloads are capped at 16 KB and prompt/output text is truncated with a sha256 of the full text.
6. Each AgentRun records the configuration version current at its start.

Run statuses used in Phase 2A: `running → succeeded | failed | timed_out | budget_exceeded | cancelled` (`cancelled` when the worker stops mid-run: the task is requeued and the job's attempt is refunded, so a shutdown does not count toward the retry limit; the task's attempt number keeps counting, since every run gets a unique `(taskId, attempt)`). `needs_input` is not used before Phase 5. From Phase 5 a coding run that reached its remediation limit with blocking defects (or that has too little time left for another review or fix round, `time_exhausted`) ends `needs_input`: the run does not resume; the task waits behind a `quality_gate` approval, and accepting it starts a new run of the task that merges the open pull request without a model call (ADR 0013).

## Phase 2B: owner controls, plan approval and live events

**Who writes status.** Invariant 1 still holds: only `packages/orchestration` writes task, run and job status. The API runs the owner's controls through `@aico/orchestration/control` (`pauseProject`, `resumeProject`, `cancelProject`, `retryTask`, `decideApproval`) inside its own transaction, then writes its audit row; that subpath imports no `@aico/agent-runtime` code (dependency rule in `docs/architecture/overview.md`, enforced by ESLint in `apps/api`). Lock order: organization → project → approval → agent in the API; job → organization (only when the organization has a daily limit) → project → agent in the worker; the worker never takes the organization lock after a project lock.

**Statuses.**

- Project: `active → paused → active`; `active | paused → cancelling → cancelled` (terminal); `active | paused → completed | failed` once every task is terminal (a paused project finalizes too); `completed | failed → active` only when an admin retries a task.
- Task: adds `awaiting_approval` (`→ pending | cancelled`), `failed → queued` and `blocked → queued` (retry), `blocked(dependency_not_satisfiable) → pending` (its dependency was retried). A task cancelled by a plan rejection records `blockedReason = plan_rejected`, which counts as complete for the project.
- Run: `cancelled` with `failureCategory = cancelled_by_owner` when the project was cancelled; `costUnknown = true` when a call was stopped mid-flight.

**Pause and cancel.** The worker reads the project status at claim and at every heartbeat (`WORKER_HEARTBEAT_MS`). At claim, a paused project's job is put back 30 s later with its attempt refunded (no run row); a cancelling or cancelled project's task is cancelled and its job done. A heartbeat that finds the project cancelling aborts the run; the transport kills the CLI. `completeRun` decides from the project status under its lock, not from why the run stopped: for a cancelling project the run ends `cancelled_by_owner`, the result is not accepted even if valid, the job is done, the agent's post-call token check still runs, and the project becomes `cancelled` once nothing runs. A worker shutdown with an active or paused project keeps the 2A requeue. The reaper finishes a cancel when the worker died.

**Cost of an aborted call.** Every completed call's cost is recorded. The call killed mid-flight reports no usage; its `model.result` event has `error.category = 'aborted'` and `costUnknown: true`, no cost record is invented, and the run's `costUnknown` is set. The run timeout bounds it (there is no spend cap since Phase 7).

**Plan approval.** With `Organization.requirePlanApproval` (default true), a valid CEO delegation that has at least one runnable task creates its runnable tasks `awaiting_approval` and one pending `Approval(kind = project_plan, subjectType = project)` whose payload snapshots the summary and every delegation (`runnable` marks the ones that will run). Approve → those tasks become `pending` and dependency-free ones are enqueued. Reject (reason 1–1000 characters) → they become `cancelled/plan_rejected`. Cancelling the project cancels a pending approval. At most one pending approval per subject (partial unique index).

**Retry.** `retryTask` accepts `failed` and `blocked` with `budget_exceeded`, `org_budget_exceeded` (legacy, Phase 2B–6) or `agent_unavailable`, when the agent is usable (enabled, not suspended, not archived). There is no spend check (Phase 7). It resets the task's existing job row (same `task:<taskId>` key, invariant 4; `attempts = 0`), grants `TASK_MAX_ATTEMPTS` more attempts, reopens transitive dependents and a finished project.

**Organization daily limit (removed in Phase 7).** `Organization.dailyCostLimitUsd`, the organization pre-call check, the `blocked/org_budget_exceeded` task state and the automatic project pause are gone (ADR 0018). Projects an older version paused with `pausedReason = org_budget_exceeded` stay paused until an owner or admin resumes them; tasks blocked with it retry like any other. `budget.org_limit` is no longer sent.

**Usage windows and deferral (Phase 7, ADR 0018).** Each `claude-cli` call parses the window report in its stream (`rate_limit_event`); after each `codex-cli` call (and once at worker start) the worker reads Codex's windows from `codex app-server` (`account/rateLimits/read`, no model call), since `codex exec --json` reports none. Each observation upserts one host-scoped `ProviderUsageWindow` row per (provider, window). A provider is exhausted while a window's reset is in the future and its utilization is at or above 100% or the provider refused calls. Then: (1) the fair claim skips jobs of non-release tasks whose assignee's current provider is exhausted (they stay queued, attempts untouched); (2) a job leased before the provider ran out is put back at start with no run row and its attempt refunded; (3) a call that fails with the provider's rate-limit signal raises `TransportError('rate_limited')`, the run ends `deferred` with `failureCategory = provider_rate_limited` (`deferralWindow`, `deferralResetsAt`, a `run.deferred` event), the task goes back to `queued` with its attempt refunded, and the job is requeued at the reset (or now + 15 min without one) plus 5–65 s of jitter, attempt refunded. A release reviewer's deferral moves the release to `waiting_for_usage_window` (with `waitingProvider`) and requeues the release run the same way. Every signal deferral increments the job's `deferrals`; claim exclusions and preflight exhaustion checks (no call made) never count. On coding and planning runs a completed model call resets it. On the release path the count is per reviews round: a round in which any reviewer hit the signal counts, whatever the other reviewer completed; the count resets only after a round with no signal that finished (the reviews passed, failed or moved on) or that waited for preflight exhaustion after at least one completed reviewer call. So a reviewer that always completes cannot keep a reviewer that always signals looping. At `USAGE_DEFERRAL.maxConsecutiveDeferrals` (10) the next signal deferral fails the run as a retryable `model_error` instead (a misclassified signal cannot loop forever), for coding and planning runs and release reviews alike.

**Codex transport (Phase 7, ADR 0018 amendment).** Agents whose configuration's provider is `openai` run through `codex exec --json` (`codex-cli`), with the same prompt contract, output validation, single correction, timeouts, process-group cancellation and failure categories as `claude-cli`. Until Codex's confinement is proven, Codex runs **plan only**: `--sandbox read-only` with the shell and exec tools disabled, `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, no host skills, plugins or project docs, and no API-key variables in its environment. Review and coding runs on Codex are refused before any model call (`policy_violation`, `provider_unsupported_for_purpose`, not retryable). Any tool item in the stream (a command, MCP tool call, file change, web search, plan update or unknown item) stops the call and fails the run `policy_violation`, not retryable; so does a Codex CLI version other than the verified one unless `WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true`. Codex reports no cost: its cost records have `costUsd = null`.

**Live events (ADR 0008).** Database triggers notify `aico_events` on every committed change of `Project.status`, `Task.status`, `AgentRun.status`, `Approval.status`, a `CostRecord` insert (`run.cost`) and an agent's enabled/suspended/archived state (`agent.status`); `budget.org_limit` was sent explicitly until Phase 7 removed the organization limit. Payload: `{ v: 1, organizationId, type, projectId?, taskId?, runId?, approvalId?, agentId?, status?, at }` — ids and statuses only. A rolled-back transaction notifies nothing.

## Phase 3: planning roles and artifacts

**Runnable roles.** CEO, BUSINESS_ANALYST, PRODUCT_MANAGER and ENGINEERING_LEAD. Each delegation to a runnable role gets the oldest eligible agent of that role (enabled, not archived or suspended), else it is blocked `no_eligible_agent` (the project fails). UI_UX, FRONTEND and BACKEND are blocked `role_not_runnable_until_phase_4`; SECURITY and QA `role_not_runnable_until_phase_5` (`_phase_3` remains only on Phase 2 rows). All three count as complete for the project.

**Plan rules (orchestrator, not the CEO schema).** The orchestrator merges precedence edges BA → PM → ENGINEERING_LEAD into the CEO's `dependsOn` (a PM delegation depends on every BA delegation; an Eng Lead one on every BA and PM delegation) and stores the merged edges as `TaskDependency` rows and in the approval payload. A CEO output is invalid (corrective call) when the merged graph is cyclic, a planning role is delegated more than once, or a PM or Eng Lead delegation has no BA delegation. Stored CEO outputs keep parsing: these are acceptance checks, not schema refinements.

**Outputs.** `business_analyst.requirements` v2 adds stable unique ids (`US-n`, `FR-n`, `NFR-n`; v1 stays readable through `parseAgentOutput`); `product_manager.backlog` v1 (epics `EP-n` with stories `ST-n`, MoSCoW priority, estimate, `requirementIds`, release plan); `engineering_lead.technical_plan` v1 (architecture, decisions, non-functional approaches, at most 40 `engineeringTasks` with roles, `traceIds`, estimates and an acyclic `dependsOn`). Size caps: 256 KB for planning outputs, 64 KB for the CEO.

**Artifacts in handoffs.** Inside the start transaction the orchestrator reads only references: the latest artifact version of each succeeded dependency, written to `Task.artifactInputIds` and `handoff.context.artifactRefs` (`{ artifactId, kind, version, sha256 }`, never put in the prompt; storage keys stay inside the orchestrator). After the commit the worker loads each object through the store, verifying its sha256 and refusing an object larger than expected, and passes `requiredInputs.artifacts[] = { artifactId, kind, version, title, sha256, ids, truncated, content }`: `ids` is the full stable-id index; `content` is the parsed document (serialized once, in the compact inert JSON of the prompt) when it fits, or else the canonical JSON text cut on a UTF-8 boundary and ending `…[truncated: <shown> of <total> bytes, sha256 <hex>]`. The caps, 48 KB per artifact and 128 KB in total in precedence order, apply to the emitted JSON of `content` (the marker is extra). Before the first call the orchestrator estimates the prompt at ceil(bytes ÷ 3) tokens (system prompt plus stdin); over the agent's `maxTokensPerRun`, the run ends `budget_exceeded` (`max_tokens_per_run`, `budget.blocked` with `phase: 'pre'` and `estimatedTokens`) with no model call, and the agent is suspended. A dependency with an artifact is no longer duplicated in `dependencyOutputs`. Storage keys and organization ids never reach the prompt. A missing, tampered or unreadable input fails the run `storage_error` (not retryable) before any model call.

**Cross-reference validation.** The orchestrator computes the ids a run may cite from the full input artifacts (PM: US, FR, NFR; Eng Lead: US, FR, NFR, ST) and passes them to `runAgentTask` as `acceptanceContext.referenceIds`; a PM or Eng Lead output checked without them is rejected (fail closed). `findOutputAcceptanceIssues` (plan rules and references) runs after Zod inside the two-call loop, so an unknown id becomes a corrective-prompt issue like a schema error. Before accepting a "succeeded" result the orchestrator re-runs Zod, the size cap and the acceptance checks; a mismatch is `validation_error`, not retryable.

**Completion and write ordering.** For a valid planning output the worker writes the object first (key `org/<orgId>/project/<projectId>/artifact/<artifactId>.json`, `artifactId` a UUIDv7 made in the app; write-once via temp file, fsync and `link()`), then the completion transaction inserts the append-only `Artifact` row (`version = max + 1` under the project lock), writes `Task.output` (kept for every role), emits the `artifact.created` AgentEvent (`{ artifactId, kind, version, sizeBytes, sha256 }`) and completes the task; the row's insert trigger notifies the `artifact.created` live event (ids only). A run that is not accepted (lost lease, cancelled project, budget) writes no row and leaves an orphan object for `pnpm artifacts:gc`. A failed store write fails the run `storage_error` (retryable) and its paid calls are still recorded.

**Engineering tasks.** An accepted Eng Lead output creates its `engineeringTasks` in the same transaction with one `createMany` (plus one for their dependency edges): children of the Eng Lead task, created by the Eng Lead agent, `delegationKey` = key, `traceIds` and `estimate` copied. In Phase 3 they were blocked with the phase 4/5 reason; Phase 4 below replaces that for new rows.

## Phase 4: engineering runs

**Roles and outputs.** UI_UX (`ui_ux.design_spec` v1: screens `SC-n` whose `storyIds` must exist in the input backlog, checked fail-closed like Phase 3 references), FRONTEND and BACKEND (`engineer.code_change` v1: summary, approach, `testsAdded`, follow-ups) are runnable. The CEO may not delegate them (plan rule; a corrective call): engineering tasks come only from the technical plan. SECURITY and QA stay blocked `role_not_runnable_until_phase_5`; a pending task whose dependency waits for a later phase becomes blocked `dependency_not_runnable_until_phase_5`, which counts as complete for the project.

**Technical-plan approval.** On Eng Lead success, each UI_UX/FRONTEND/BACKEND task gets the oldest eligible agent of its role and its output schema (else `blocked no_eligible_agent`, which fails the project). With `requirePlanApproval` and at least one runnable task, the runnable tasks wait `awaiting_approval` behind one `Approval(kind = technical_plan)` whose payload snapshots the summary, the technical_plan artifact id, the Eng Lead and every task (`runnable`, `agentName`); otherwise they are `pending`. `decideApproval` moves only the tasks its own payload lists (approve → `pending`, reject → `cancelled plan_rejected`).

**Inputs.** Engineering runs also receive the parent Eng Lead task's latest `technical_plan` artifact (summary label "Technical plan: …"), UI/UX the project's latest `backlog`, FRONTEND/BACKEND their dependencies' `design_spec` and `code_change` artifacts, within the Phase 3 caps. Coding runs also get `requiredInputs.repositoryFiles` (tracked paths only, at most 2,000 paths or 64 KB). Engineering Lead and coding runs get `requiredInputs.projectTemplate`: the project template's files, workspaces, scripts and dependencies and the protected paths, derived from the template directory and the guardrail rules (`describeTemplate` in `@aico/git-provider`), so the Eng Lead plans no scaffolding the template already provides.

**Coding run (FRONTEND, BACKEND; `engineering.ts`).** One run, one deadline (`WORKER_CODING_RUN_TIMEOUT_SECONDS`, each model call capped by `WORKER_CODING_CALL_TIMEOUT_SECONDS`):

1. The project's repository is provisioned on first use (row unique per project, provisioning serialized by the repository lease, idempotent when a bare repository or GitHub repository already exists).
2. A workspace `ws/<runId>` with its git dir `git/<runId>` outside it is checked out at the current `main` on branch `task/<delegationKey>-<attempt>`; an earlier open pull request of the task is closed `superseded`. If the task's trailer is already on `main` (or GitHub reports its pull request merged), the merge is recorded and the run succeeds without a model call.
3. The model call runs with the workspace (CLI file tools, `acceptEdits`, cwd = workspace, no `--add-dir`); `permission_denials` are counted in `model.result`.
4. `postValidate` (the runtime hook) checks the diff from git: protected paths, symlinks and submodules, a file over 1 MB, more than 60 files or 400 KB, an empty diff, invalid paths, and `testsAdded` not among the changed files; then, when the task has acceptance criteria, `testsAdded` must name a test unless every changed path is documentation (`*.md`, a README, or a text document or image under `docs/` (`.txt`, `.rst`, `.adoc`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.svg`, `.webp`): `isDocumentationPath` in `@aico/shared`; code files, under `docs/` too and JSDoc-only edits included, always need a test). A rejection uses the run's **single corrective call** (shared with schema and check failures: at most 2 model calls, A-6); a second rejection fails `validation_error` (`failureDetail guardrail_rejected`, `guardrailReasons`).
5. The orchestrator commits as AI Company Bot, pushes the branch, opens (or updates) the pull request, resets the workspace to exactly that commit, and runs install, build and test in the sandbox; each step's capped log goes to the store and its `CheckRun` row is appended. A failed or timed-out step gets the corrective call with the log tail (8 KB, inert); a second failure fails `tool_error`, retryable (`checks_failed`). A step that cannot run is `check_infrastructure` (retryable, no corrective call).
6. Merge: with the repository's merge lease (DB columns, renewed while held, expiry recovers a crashed holder), fetch `main`; if it moved, merge in memory — a conflict closes the pull request `conflict` and fails the attempt `tool_error` retryable (`merge_conflict`, A-15); otherwise the rebased head reruns install, build and test. The squash commit carries `AICO-Task: <taskId>`; `main` moves by compare-and-swap (local) or the merge API with the head sha (GitHub). The merge is then recorded as truth.
7. Completion stores the `code_change` artifact (the agent's output plus `delivery`: pull request number, branch, merged sha, diff stats) and marks the task `succeeded` (= merged). A merged run is accepted even if the project was cancelled meanwhile (a merge is never undone). Failures close the open pull request (`checks_failed`, `conflict`, `cancelled` on an owner cancel, else `run_failed`). The workspace is always deleted.

Run events add `workspace.prepared`, `diff.rejected`, `commit.created`, `check.finished`, `pr.opened`, `merge.finished`, `merge.conflict` (ids, shas, counts, reason codes). Runs record `failureDetail`, `guardrailReasons` and `runTimeoutSeconds`. Cancel aborts the CLI or the container (`podman kill`, `rm -f`) at the next heartbeat; pause lets an in-flight run finish, including its merge.

**Live events.** Triggers notify `repository.status`, `pull_request.status` (also on a phase change) and `check_run.created`, with `projectId`, `repositoryId`, `pullRequestId`, `taskId`, `checkRunId` and the status only.

## Decisions (formerly open)

- **Durable workflow engine:** a PostgreSQL job table with leases (`FOR UPDATE SKIP LOCKED`), no Temporal and no separate outbox — [ADR 0005](../decisions/0005-postgres-job-table-for-durable-workflows.md).
- **Agent loop implementation:** a thin in-house runtime over a `ModelTransport` interface; structured output only until tools exist — [ADR 0006](../decisions/0006-in-house-agent-runtime.md).
- **Model transport:** the local `claude` CLI (`claude-cli`), a deterministic `fake` for tests, `anthropic-api` reserved — [ADR 0007](../decisions/0007-claude-cli-model-transport.md).
- **Real-time updates:** SSE backed by PostgreSQL `LISTEN/NOTIFY` (Phase 2B) — [ADR 0008](../decisions/0008-sse-over-postgres-listen-notify.md).
- **Artifact storage:** a content-addressed, write-once store behind an interface, filesystem first (Phase 3) — [ADR 0009](../decisions/0009-artifact-object-store.md).
