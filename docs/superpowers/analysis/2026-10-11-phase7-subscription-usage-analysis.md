# Phase 7 — Subscription Usage: Requirements Analysis

**Date:** 2026-10-11 · **Branch:** `feat/phase7-subscription-usage` (stack parent `feat/phase6-autonomous-delivery`) · **Analyst:** requirements-analyst
**Sources of truth:** `docs/superpowers/specs/2026-10-11-phase7-subscription-usage-design.md` (spec), `docs/decisions/0018-subscription-windows-instead-of-dollar-budgets.md` (ADR 0018), the code at `04a4c89`.

## 0. Status

**READY WITH ASSUMPTIONS.** All assumptions are labelled `A-n` (§17). No open question blocks the start. Two of them gate parts of the work:

- **Q3 (Codex confinement).** Verified on this host: Codex's built-in sandboxes read the whole filesystem, and the shell commands they run execute on the host (§2.4). Until the confinement in REQ-24 is proven, Codex agents run only calls without tools (planning). The `codex-cli` transport refuses `read` and `edit` workspace modes, and such runs fail with a clear message (A-1).
- **Q1 (paid overage and credits).** Default: defer once a window reaches 100%, even when paid extra usage could carry on (A-2).

## 1. Goal

- **OBJ-1.** So that the owner can see how much of each AI subscription (the Claude 5-hour and weekly windows, the same for Codex) the registered agents have used, and when each window resets, without reading dollar figures that don't apply to a flat-fee login.
- **OBJ-2.** So that the owner can register agents on Codex models as well as Claude models, and have them run with the same contract and the same safety guarantees.
- **OBJ-3.** So that an exhausted window pauses work on that provider until it resets, without failed tasks, spent attempts or owner action, while other providers keep working.
- **OBJ-4.** So that no dollar limit exists anywhere in the product (owner: "Remove $ limits entirely"), while past cost records are kept as history.

**Literal ask vs goal.** The owner asked to "monitor only the usage of my subscriptions". Monitoring alone would still let tasks fail when a window runs out (spec:10, ADR 0018:7). OBJ-3 is what makes the monitoring useful. The spec already includes it; this analysis keeps it.

## 2. Evidence and current behaviour

### 2.1 Dollar limits (what is removed)

| Concern | Where (path:line) |
|---|---|
| Agent limit column | `packages/database/prisma/schema.prisma:463` (`AgentConfigVersion.dailyCostLimitUsd`) |
| Organization limit column | `schema.prisma:295-296` |
| Suspension reason | `schema.prisma:33-36` (`daily_cost_limit`, `max_tokens_per_run`); `packages/shared/src/orchestration.ts:160` |
| Paused reason | `schema.prisma:47-51` (`org_budget_exceeded`); `orchestration.ts:20` |
| Blocked reasons | `schema.prisma:64-75` (`budget_exceeded`, `org_budget_exceeded`); `orchestration.ts:42-50, 71-73` |
| Run status | `schema.prisma:77-87` (`budget_exceeded`, which is **also** used by `maxTokensPerRun`) |
| Defaults | `orchestration.ts:182-190` (`DEFAULT_RUN_BUDGET_USD` 0.50, `DEFAULT_DAILY_LIMIT_USD` 5.00, `BUDGET_NEAR_RATIO`) |
| Budget arithmetic | `packages/orchestration/src/budget.ts:1-72` |
| Pre-call checks | `packages/orchestration/src/orchestrator.ts:751-766` (organization lock peek), `:917-975` (organization, then agent), `:989-1013` (reviewer preflight "under its daily limit"), `:1019-1028` (transport cap) |
| Post-call checks | `orchestrator.ts:1422-1529`, `:1634-1680` (`enforceOrganizationLimit` pauses every project and sends `budget.org_limit`) |
| Nested reviews | `packages/orchestration/src/quality/reviews.ts:214-260, 430-450`; `release/reviews.ts:248-312, 430-450` |
| Remediation budget | `packages/orchestration/src/engineering.ts:107-111, 266-281, 941, 991-1025` |
| Controls | `packages/orchestration/src/control.ts:140-146` (resume refused `ORG_BUDGET_EXCEEDED`), `:327-330` (retry refused `AGENT_BUDGET_EXCEEDED`) |
| Spend queries | `packages/orchestration/src/queue.ts:341-359` |
| Quality-gate stop reasons | `orchestration.ts:552` (`agent_budget`, `org_budget`) |
| Runtime cap | `packages/agent-runtime/src/run-agent-task.ts:122-165` (remaining micro-dollars); `types.ts:33-34` (`maxBudgetUsd`), `:133` (`limits.maxCostUsd`) |
| CLI cap | `packages/agent-runtime/src/transports/claude-cli.ts:42-66` (`--max-budget-usd`) |
| Worker environment | `apps/worker/src/env.ts:37-46`; `apps/worker/src/main.ts:76-77`; `apps/worker/src/transport.ts:17-23` |
| API environment | `apps/api/src/env.ts:55-58`; `apps/api/src/modules/usage/routes.ts:9`; `apps/api/src/modules/tasks/routes.ts:15` |
| Usage API | `apps/api/src/modules/usage/service.ts:117-214` (`limits` block) |
| Contract | `packages/shared/src/schemas/usage.ts:27-67`; `schemas/agents.ts:46-49, 72, 105`; `schemas/organization.ts:11-12, 29-33`; `schemas/common.ts:20-21`; `schemas/events.ts:16`; `schemas/runs.ts:66-84`; `diff.ts:10-51` |
| Budget page | `apps/web/src/app/(app)/budget/page.tsx:18-196`; `components/budget/{limit-meter,limits-form,agents-at-risk}.tsx` |
| Plan-approval toggle (not a dollar setting) | It lives on the Budget page: `budget/page.tsx:167-190`, `components/budget/limits-form.tsx`. `approvals/page.tsx:415-433` reads `usage.limits.requirePlanApproval` and links to `/budget#limits-heading`. README:195 says so. |
| Overview | `apps/web/src/app/(app)/page.tsx:78-83`; `agent-execution-panel.tsx:27-38` ("Spent today … of $X organization limit") |
| Navigation | `apps/web/src/lib/navigation.ts:85` (`/budget`, "Budget and Usage") |
| e2e | `apps/web/e2e/helpers.ts:113, 225-230`; `phase1-acceptance.spec.ts:32`; `phase2a-projects.spec.ts:58`; `phase2b-controls.spec.ts:156-270` |

The full file list is in §15.4.

### 2.2 The `claude-cli` transport

- It is spawned without a shell, with the prompt on stdin, an allowlisted environment and a per-call empty directory, or the run workspace (`claude-cli.ts:102-205`).
- **It uses `--output-format json`** (a single envelope; `claude-cli.ts:49-51`). The `rate_limit_event` exists only with `--output-format stream-json --verbose` (verified fact). Recording windows therefore means changing the output format and the parser.
- The envelope parser is strict about the fields it uses and ignores the rest (`envelope.ts:6-23`). Every non-success result is a `model_error` (`envelope.ts:51-58`). The runtime maps every `model_error` to a retryable failure that spends an attempt (`run-agent-task.ts:243-249`).
- stdout is accumulated in memory with an 8 MB cap (`claude-cli.ts:81, 145-155`). A stream-json run of a coding agent emits every turn, so it will be much larger than today's single envelope.
- Kill: `child.kill('SIGTERM')`, then SIGKILL after 5 s. The kill reaches the child only, not its process group (`claude-cli.ts:132-137`).
- Tool modes: none (`--tools ""`), read (`Read,Glob,Grep`), edit (adds `Write,Edit` and `acceptEdits`) (`claude-cli.ts:42-47`). Confinement was proven by probes (ADR 0010:13, ADR 0013:30).
- The worker holds **one** transport, chosen by `WORKER_MODEL_TRANSPORT` (`apps/worker/src/transport.ts:5-14`). The orchestrator stores it as `this.transport` and passes it to every run, review and release (`orchestrator.ts:277, 438, 634, 646, 819, 891`). `AgentRun.transport` is that single transport's name.

### 2.3 The fair claim (ADR 0017)

- `claimJobs` (`queue.ts:105-170`) works in four steps:
  1. takes an advisory lock per queue;
  2. ranks due `run_task` jobs with a window function;
  3. limits the candidates to `prank <= 8` and `LIMIT max(limit*50, 200)` (`queue.ts:122-131`);
  4. picks jobs with `chooseFairJobs` (pure, `queue.ts:50-94`), then leases them with `FOR UPDATE SKIP LOCKED`.
- The job row has `projectId`, but **no provider and no agent** (`schema.prisma:747-777`). The provider is reachable only through `payload.taskId` → `Task.assigneeId` → `Agent.currentConfigVersionId` → `AgentConfigVersion.provider`.
- There is a deferral pattern to reuse:
  - a paused project's claimed job is requeued after 30 s with its attempt refunded and no run row (`orchestrator.ts:781-785`);
  - a release `wait` ends the run, puts the task back to `queued` and requeues with the attempt refunded (`orchestrator.ts:501-507`);
  - `requeueJob(..., { refundAttempt })` (`queue.ts:298-310`).

### 2.4 Codex CLI, verified in this analysis (codex-cli 0.154.0, no model call, no session or auth file read)

- **Flags (`codex exec --help`):** `--json`, `-m`, `-s read-only|workspace-write|danger-full-access`, `-C <dir>`, `--add-dir`, `--skip-git-repo-check`, **`--ephemeral`** (no session files), **`--ignore-user-config`**, **`--ignore-rules`**, `--output-schema <FILE>`, `-o <FILE>`, `-c key=value`, `--enable/--disable <feature>`, `--dangerously-bypass-approvals-and-sandbox`, `--dangerously-bypass-hook-trust`. The prompt is read from stdin when none is given or `-` is passed.
- **Sandbox probe (`codex sandbox -P <profile> -C <ws> -- <cmd>`):**
  - The built-in profiles are `:read-only` and `:workspace`.
  - `:read-only` **read a canary file under `$HOME` outside the workspace** and refused a write inside the workspace ("Read-only file system").
  - `:workspace` wrote inside the workspace and refused a write to a non-`/tmp` directory outside it, **but wrote to `/tmp`**, and also read the outside canary.
  - Network: `Could not resolve host` (no network) under `:workspace`.
  - Conclusion: **neither built-in mode confines reads to the workspace**, unlike the `claude` file tools (ADR 0010:13).
- **Restricted profiles exist but are unproven.** A custom `[permissions.<name>] filesystem = { "<path>" = "read"|"write"|"deny" }` profile switches Codex to a bubblewrap sandbox (the error was `bwrap: execvp …/codex: No such file or directory`). The binary documents `deny` globs and `permissions.filesystem.deny_read`. A working read-confined profile was **not** established here; that is discovery work (REQ-24).
- **Shell execution.** Codex's file reading and editing happen through a shell tool (`shell_tool`, `unified_exec` feature flags, both on by default). In either sandbox the model runs arbitrary commands **on the host**, inside landlock or bubblewrap. That conflicts with "No agent-written code runs on the host" (`docs/architecture/overview.md:68`, ADR 0010:16) unless the sandbox is accepted as equivalent (Q3).
- **Host context reaches the prompt.** `codex debug prompt-input` (renders the prompt the model would see, without a call) showed these blocks before the user prompt:
  - `<skills_instructions>` (5,247 chars: the host's installed skills);
  - `<permissions instructions>` (9,003 chars);
  - `<apps_instructions>`;
  - a multi-agent `/root` block;
  - `<multi_agent_mode>`;
  - `<recommended_plugins>`;
  - `<environment_context>`.

  With `-c project_doc_max_bytes=0` and `--disable` for apps, plugins, multi_agent, recommended_plugins, skill_search and others, the **skills block and the multi-agent blocks remained**. This is the Codex counterpart of the `~/.claude/CLAUDE.md` concern in ADR 0007:16.
- **Environment.** The binary reads `OPENAI_API_KEY`, `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN`, each of which would switch authentication or billing (the counterpart of `ANTHROPIC_API_KEY`, `claude-cli.ts:9-14`). Shell commands inherit the CLI's environment (`shell_environment_policy`).
- **Exec JSONL event names (binary strings):** `thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`, `item.updated`, `item.completed`, `error`. Also `token_count` with `rate_limits` (the verified fact from the brief). **Corrected by the real run (2026-10-11):** the exec stream carries no `token_count` and no `rate_limits`; see the ADR 0018 amendment (`codex app-server` `account/rateLimits/read`).
- **Rate-limit vocabulary (binary strings):** `UsageLimitExceeded`, `RateLimitExceeded`, `usage_limit_reached`, `rate_limit_reached`, `rate_limit_reached_type`, `workspace_owner_usage_limit_reached`, `workspace_member_usage_limit_reached`, `workspace_member_credits_depleted`, `used_percent`, `window_minutes`, `limit_window_seconds`, `reset_after_seconds`, `additional_rate_limits`, `limit_name`, and the message templates "You've hit your usage limit." and "You've hit your usage limit for {model}. Switch to another model now". **Codex has per-model limits.**
- **Config keys seen:** `developer_instructions`, `model_instructions_file`, `include_apps_instructions`, `include_environment_context`, `include_permissions_instructions`, `include_collaboration_mode_instructions`, `project_doc_max_bytes`, `check_for_update_on_startup`, `analytics`, `web_search_mode`, `approval_policy`, `shell_environment_policy`.

### 2.5 Claude rate-limit vocabulary (`claude` 2.1.296 binary strings)

- The `rate_limit_info` schema has:
  - `status ∈ {allowed, allowed_warning, rejected}`;
  - `resetsAt` (int);
  - `rateLimitType ∈ {five_hour, seven_day, seven_day_opus, seven_day_sonnet, seven_day_overage_included, overage}`;
  - `utilization`;
  - `unifiedWindows.{five_hour, seven_day, seven_day_overage_included}.{utilization, resetsAt}`.
- The CLI's own docstring: "overageStatus allowed / allowed_warning means paid extra usage covers the overflow (nothing will be cut off)". `isUsingOverage` "stays true at hard exhaustion (status rejected)".
- Inside the CLI, a 429 is recognized by `status === 429` or `"type":"rate_limit_error"`.
- The CLI also has **model-scoped weekly windows** (`seven_day_opus`, `seven_day_sonnet`, `model_scoped`).

### 2.6 Provider data on usage rows

- `CostRecord` has `model` and `transport`, but **no provider** (`schema.prisma:687-717`).
- `GET /usage` groups by model only (`usage/service.ts:173`) and sorts by cost (`:60, 203-206`).
- Codex reports tokens but no cost, while `CostRecord.costUsd` is `NOT NULL` (`schema.prisma:701`).

## 3. Lens findings

- **Business analyst.**
  - Actors: Owner, Admin, Viewer; the worker; the agents.
  - Before: a run is blocked or suspended on dollars; an exhausted window fails the call (`run-agent-task.ts:249`, retryable `model_error`), so the task fails after three attempts.
  - After: dollars play no part; exhaustion defers the job; Codex agents become possible.
  - Rule conflicts:
    - "status not allowed" in ADR 0018:14 versus `allowed_warning`;
    - Viewer visibility (spec:34) versus the task message naming the reset (spec:23).
- **Business consultant.**
  - Value: tasks stop failing on exhaustion (failures of real work); the true constraint becomes visible.
  - Smallest valuable scope, in order:
    1. remove the dollar limits;
    2. Claude window monitoring and deferral;
    3. the Usage page;
    4. Codex planning runs;
    5. Codex coding and review runs, gated on proven confinement.
  - A better outcome than the literal ask: defer instead of falling into paid overage (Q1).
- **Data analyst.**
  - Definitions:
    - utilization is 0–1 (Claude as reported, Codex `used_percent/100`);
    - `resetsAt` and `observedAt` are UTC instants;
    - "today" and "30d" are UTC days as now (`usage.ts:6`);
    - runs are counted by start time;
    - tokens are input (excluding cache reads), output, cache read and cache write.
  - Totals reconcile across project, agent, department and provider+model.
  - Codex's API-equivalent cost is **not reported**: null, never 0. A group's cost is the sum of the reported costs, with a `costPartial` flag.
  - Sort by total tokens descending, not by cost.
- **Data scientist.** Not applicable: nothing is predicted or ranked. The threshold is a rule (utilization ≥ 1 or a rejection), not a model.
- **Data engineer.**
  - New host-scoped table `ProviderUsageWindow`. It is the documented exception to "every domain row carries organizationId" (`overview.md:61`).
  - The upsert keeps only the newest observation (an `observedAt` guard), because calls finish out of order.
  - Migrations:
    - drop two columns;
    - lift `daily_cost_limit` suspensions, with audit;
    - recreate the `AgentSuspendedReason` enum;
    - add `ModelProvider.openai`;
    - add `CostRecord.provider` and `AgentRun.provider` with `DEFAULT 'anthropic'` (DDL, so the append-only triggers on `CostRecord` don't fire);
    - make `CostRecord.costUsd` nullable;
    - add `AgentRunStatus.deferred` and `RunFailureCategory.provider_rate_limited`.
  - Do not edit historical migrations.
- **Solutions architect.**
  - Transport routing per call by provider: `packages/agent-runtime`.
  - Window recording: a worker callback, since the runtime never writes the database (`types.ts:155`).
  - Claim and preflight: `packages/orchestration`.
  - API: a read-only `GET /usage/subscriptions` behind `requireOrg(…, 'ADMIN')`.
  - Web: `/usage`.
  - The new trust boundary is Codex's agent loop and sandbox (ADR 0018:25). It needs ADR amendments: 0010 (host execution), 0002 (provider list), 0007 (`--max-budget-usd`, the stream format).

## 4. Actors and permissions

| Capability | Owner | Admin | Viewer | Gate (pattern: `requireOrg(request, minimumRole)`, `apps/api/src/plugins/auth.ts:33-44`) |
|---|---|---|---|---|
| See usage by provider+model, agent, project, department | yes | yes | yes | `GET /usage`: `requireOrg(request)` (as today, `usage/routes.ts:9`) |
| See subscription windows | yes | yes | **no** (403) | new `GET /usage/subscriptions`: `requireOrg(request, 'ADMIN')` |
| See "waiting for the {provider} {window} to reset at {time}" on a task | yes | yes | yes (A-7, Q6) | the task DTOs as today |
| Register or change an agent on a Codex model | yes | yes | no | the existing agent routes (Admin, as today) |
| Change plan approval (moved off the Budget page) | yes | no | no | `PATCH /organization/settings`: `requireOrg(request,'OWNER')` (`organization/routes.ts:16`) |
| Write windows | nobody through the API; the worker only | | | none (no route) |

## 5. Requirements

Source codes: **U** the owner's words (spec:6), **S** the spec line, **ADR** ADR 0018 line, **C** existing code path, **A** assumed (§17), **V** verified in this analysis (§2.4–2.5).

### A. Dollar-limit removal (OBJ-4)

| ID | Requirement | Source | Pri |
|---|---|---|---|
| REQ-1 | The contract has no `dailyCostLimitUsd`: removed from `agentConfigFields`, `agentConfigVersionSchema`, `organizationSettingsSchema` and `updateOrganizationSettingsBodySchema`. A `PATCH /organization/settings` body containing it returns 400 `VALIDATION_FAILED` (the schema is `.strict()`). On agent config bodies the key is stripped and never stored. | U; S:25,33; C `schemas/agents.ts:72`, `organization.ts:29-33` | MUST |
| REQ-2 | A migration drops `Organization.dailyCostLimitUsd` and `AgentConfigVersion.dailyCostLimitUsd`. | S:33; ADR:18 | MUST |
| REQ-3 | `WORKER_DEFAULT_DAILY_LIMIT_USD` and `WORKER_DEFAULT_RUN_BUDGET_USD` are removed from the worker and API environment schemas, `.env.example` and the README. If either is still set, the process starts and logs one warning naming the variable as no longer used. | S:25,33; A-8 | MUST |
| REQ-4 | No pre-call or post-call dollar check remains in `startRun`, `recordCompletion`, `enforceOrganizationLimit`, quality reviews, release reviews, remediation, `retryTask` or `resumeProject`. The `budget.blocked` events with an organization or dollar scope, the `budget.org_limit` live event, and the error codes `AGENT_BUDGET_EXCEEDED` and `ORG_BUDGET_EXCEEDED` are never produced. | S:25; ADR:18 | MUST |
| REQ-5 | `maxTokensPerRun` keeps its prompt-size preflight and its post-call check (`orchestrator.ts:579-593, 1426-1434`): the run ends `budget_exceeded` and the agent is suspended with `max_tokens_per_run`. | S:25 | MUST |
| REQ-6 | The transports receive no spend cap. `--max-budget-usd`, `GenerateRequest.maxBudgetUsd`, `TaskHandoff.limits.maxCostUsd` and the runtime's remaining-budget arithmetic are removed. | U "entirely"; A-9; Q1 | MUST |
| REQ-7 | `AgentSuspendedReason` loses `daily_cost_limit`. The migration un-suspends every agent suspended for it (`enabled=true`, `suspendedAt=NULL`, `suspendedReason=NULL`) and writes one `agent.updated` audit entry per agent, with actor null and metadata `{ reason: 'dollar_limits_removed' }`, in the same migration transaction. | S:33; ADR:18; C `overview.md:63`; A-10 | MUST |
| REQ-8 | No code writes `pausedReason = org_budget_exceeded`. Projects currently paused with it are handled per Q4 (default: they stay paused and are labelled "Paused by the removed daily cost limit"; resume works). | A-11 | MUST |
| REQ-9 | Tasks blocked `budget_exceeded` (from dollars) or `org_budget_exceeded` remain retryable. Retry and resume no longer check spend. The enum values stay for history; nothing new writes `org_budget_exceeded`. | C `control.ts:140-146, 327-330`; A-12 | MUST |
| REQ-10 | The reviewer preflight (`pickReviewers`) selects an enabled, unarchived, unsuspended, configured agent, with no daily-limit filter. | C `orchestrator.ts:1094-1120` | MUST |
| REQ-11 | `QUALITY_GATE_STOP_REASONS` `agent_budget` and `org_budget` are no longer produced. Existing approvals carrying them still render. | C `orchestration.ts:552` | MUST |
| REQ-12 | The web shows no dollar limit or remaining budget anywhere: agent form, config summary, version diff, new-project brief note, agent state note, enabled switch, overview panel, status banner, blocked note, readiness notes, live announcements, approvals page. Append-only historical audit entries that mention the daily cost limit still render readably. | S:25; C §15.4 | MUST |
| REQ-13 | Cost records are kept. The UI calls them "API-equivalent cost", shows them only as a secondary column or figure, and never as a limit. | S:19,33,50 | MUST |

### B. Codex provider and transports (OBJ-2)

| ID | Requirement | Source | Pri |
|---|---|---|---|
| REQ-14 | `MODEL_PROVIDERS = ['anthropic','openai']`, and the Prisma `ModelProvider` enum gains `openai`. The catalog gains the Codex models per Q2 (default: the eight slugs from the brief, `gpt-5.6-terra` first). `isKnownModel` validates the provider–model pair. | S:31,48; ADR:16 | MUST |
| REQ-15 | The agent create and new-version forms list the models grouped by provider. The provider is derived from the chosen model and is never typed. A stored version keeps its provider. | C `forms/agent-config.ts:27` (hard-coded `anthropic`) | MUST |
| REQ-16 | The worker picks the transport per model call from the provider of the calling agent's config version: `anthropic` → `claude-cli`, `openai` → `codex-cli`. This covers task runs, nested review runs and release reviews. `AgentRun.transport` and `CostRecord.transport` record the transport used. `AgentRun.provider` and `CostRecord.provider` record the provider. | S:21,48; ADR:16 | MUST |
| REQ-17 | `WORKER_MODEL_TRANSPORT ∈ {cli, fake}`, default `cli` (`fake` under `NODE_ENV=test`). `claude-cli` is accepted as an alias of `cli` with a warning (A-13). `CODEX_CLI_PATH` defaults to `codex`. `fake` is refused in production, as today. | S:48 | MUST |
| REQ-18 | The `codex-cli` argv follows the contract in §8.3 exactly. Forbidden in every mode: `danger-full-access`, `--dangerously-*`, `--add-dir`, `--worktree`, `--oss`, `--profile`, `--image`, `--approve-for-me`. | ADR:16; V | MUST |
| REQ-19 | The prompt goes to stdin. The schema and last-message files are created by the worker in a per-call directory outside the workspace and outside any directory Codex can write, and are deleted afterwards. | V (`/tmp` is writable under `:workspace`) | MUST |
| REQ-20 | The child environment is an allowlist: `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR` (a per-call directory), `CODEX_HOME` when set. `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `DATABASE_URL` and every other variable are withheld. | V; C `claude-cli.ts:9-23` | MUST |
| REQ-21 | Output parsing reads JSONL line by line, with a per-line cap and a total cap. The final answer is the `-o` file's content, parsed as JSON and validated by the role's Zod schema, with the single corrective call (`run-agent-task.ts`). Usage is mapped from the CLI's token usage (§8.3). The API-equivalent cost is null. | S:31 | MUST |
| REQ-22 | Codex is spawned as a process-group leader (`detached: true`). Timeout and abort send SIGTERM to the group, then SIGKILL after `killGraceMs`. No grandchild survives (tested with a fake CLI that forks). | S:31 | MUST |
| REQ-23 | The failure categories match `claude-cli`: a missing binary is `model_error` and not retryable; a non-zero exit, unreadable output or no structured output is `model_error` and retryable; a timeout is `timeout`; an abort is `aborted`; a rate limit is `rate_limited` (REQ-45). | S:31 | MUST |
| REQ-24 | **Codex confinement equals or exceeds `claude-cli`.** Calls without a workspace have no shell or file tool. Read mode reads only the review export. Edit mode reads and writes only the run workspace. In every mode Codex cannot read or write `$HOME`, `CODEX_HOME` (including `auth.json`), `~/.claude`, the repository root (its `.env`), `WORKER_WORKSPACE_DIR` siblings, `WORKER_GIT_REPOS_DIR` or the artifact store; cannot write `/tmp`; and has no network. Proven by the probes in §8.4. Until they pass, the transport refuses `read` and `edit` modes (A-1, Q3). | S:31,56; ADR:16,25; V | MUST |
| REQ-25 | **No host context in Codex prompts.** No skills, apps, plugins, multi-agent or collaboration instructions, user `config.toml`, rules, hooks, MCP servers, memories or `AGENTS.md` (host or repository). Proven by `codex debug prompt-input` run with the transport's exact configuration against a canary `CODEX_HOME` (§8.4). | V; C ADR 0007:16 | MUST |
| REQ-26 | No session persistence (`--ephemeral`), no update check, no analytics upload, no web search (keys per §8.3; to be confirmed by discovery). | V | MUST |
| REQ-27 | Each role's output JSON Schema is accepted by `--output-schema`. Where Codex's strict-schema subset rejects a keyword, the transport sends a compatible variant. Zod stays the only judge of validity. | A-14 | MUST |
| REQ-28 | `claude-cli` switches to `--output-format stream-json --verbose`. The `result` event is parsed with today's strict fields, and `rate_limit_event` per REQ-32. Streaming parse replaces the 8 MB accumulate-all buffer. Every other flag is unchanged except the removed `--max-budget-usd`. | V; ADR:9 | MUST |
| REQ-29 | At startup the worker records `claude --version` and `codex --version`, logs a warning when either differs from the verified version (2.1.296, 0.154.0), and logs a warning when a CLI is missing. A run on a provider whose CLI is missing fails with the message "The {Claude/Codex} CLI was not found on the worker host". | S:55; A-15 | SHOULD |
| REQ-30 | The fake transport fakes both providers. Per provider it emits a window snapshot and can be scripted (test-only knob, refused in production) to report an exhausted window or to fail with the rate-limit signal. | S:35 | MUST |

### C. Window monitoring (OBJ-1)

| ID | Requirement | Source | Pri |
|---|---|---|---|
| REQ-31 | Host-scoped `ProviderUsageWindow`, one row per `(provider, window)`. Fields: `utilization` (Decimal, 0–1, may exceed 1), `resetsAt`, `status` (nullable text), `limited` (bool), `limitType` (nullable text: `rateLimitType` or `limit_name`), `observedAt`, `cliVersion`, `source` (`event` or `error`). No organization id, account id, email or token. | ADR:12; S:34 | MUST |
| REQ-32 | Claude: each `rate_limit_event` is parsed with a strict schema of the fields used. `unifiedWindows.five_hour` and `seven_day` are upserted. `status` is stored on both rows, and `limited = (status === 'rejected')` on the row named by `rateLimitType` (A-16). Unknown fields are ignored. | S:14,30; V | MUST |
| REQ-33 | **Superseded (real run 2026-10-11, ADR 0018 amendment):** `codex exec --json` 0.154.0 emits no `token_count`; Codex windows are read after each call and at worker start from `codex app-server` `account/rateLimits/read` (`rateLimits.primary`/`secondary` `{usedPercent, windowDurationMins, resetsAt}`, `rateLimitReachedType`), mapped by `windowDurationMins` the same way. Original text: Codex: the **last** `token_count.rate_limits` of a call is parsed. Windows are mapped **by `window_minutes`** (300 → `five_hour`, 10080 → `seven_day`), not by position, and other durations are ignored. `utilization = used_percent/100`. `resets_at` is in epoch seconds (confirm with a fixture). | S:15,30; ADR:12 | MUST |
| REQ-34 | A missing, unparsable or out-of-range report (utilization < 0, `resetsAt` more than 8 days ahead or more than 1 day past) leaves the previous row untouched, never fails the call, and logs one structured warning per call. | S:30,55 | MUST |
| REQ-35 | Observations are written by the worker as soon as they are parsed (a callback injected into the transport). They are written even when the call later fails, times out or is aborted. A row is updated only when the new `observedAt` is at least the stored one. | A-17 | MUST |
| REQ-36 | New `GET /api/v1/usage/subscriptions` (Admin and above) returns one card per provider used by at least one non-archived agent's current config **in the caller's organization** (Q5). Each card carries both windows (or `null` = no data yet), `status`, `observedAt`, `exhaustedUntil`, `cliVersion`. A Viewer gets 403. | S:19,29,34,47 | MUST |
| REQ-37 | `GET /api/v1/usage`:<ul><li>drops `limits`;</li><li>`byModel` rows carry `provider`;</li><li>adds `byProvider`;</li><li>each totals object replaces `costUsd` with `apiEquivalentCostUsd: string|null` (null when no call in the group reported one) and `costPartial: boolean`;</li><li>breakdowns are sorted by total tokens descending, then name;</li><li>every breakdown sums exactly to the totals (tokens and runs).</li></ul> | S:19; C `usage/service.ts` | MUST |
| REQ-38 | The page is titled **Usage**, with subscription cards (Owner and Admin) above breakdowns by provider and model, agent, project and department, for Today and Last 30 days (UX §11). | S:19,29 | MUST |
| REQ-39 | The route is `/usage`. `/budget` permanently redirects (308) to `/usage`, keeping `?range`. The navigation label is "Usage". Links from the overview and approvals point to the new places. | A-18 | MUST |
| REQ-40 | The plan-approval toggle moves to Settings (Owner can edit, others read-only). The approvals page reads `requirePlanApproval` from `GET /organization/settings` and links to the new location. | C `budget/page.tsx:167-190`, `approvals/page.tsx:415-433`; A-19 | MUST |

### D. Exhaustion and deferral (OBJ-3)

| ID | Requirement | Source | Pri |
|---|---|---|---|
| REQ-41 | **Definition.** A provider is *exhausted at time t* when it has a window row with `resetsAt > t` and (`utilization >= 1` or `limited = true`). `allowed_warning` alone is **not** exhausted. Overage does not prevent exhaustion (Q1 default). | ADR:14 (changed, §20 C-1); V | MUST |
| REQ-42 | The fair claim excludes due `run_task` jobs of **non-release** tasks whose assignee's current config provider is exhausted. The exclusion happens in SQL, before the candidate `LIMIT` and rank cap, so exhausted jobs cannot crowd out the others. Excluded jobs keep `status=queued` and are not leased; `attempts` is unchanged. | S:32,49; ADR:14; C `queue.ts:122-131` | MUST |
| REQ-43 | `startRun` re-checks under its transaction. If the assignee's provider is exhausted, the job is requeued to `exhaustedUntil + jitter`, the attempt is refunded, and no run row is written (the pattern of `orchestrator.ts:781-785`). | S:32 | MUST |
| REQ-44 | Coding runs: `pickReviewers` prefers reviewers whose provider is not exhausted. If every eligible reviewer for a required review is exhausted, the job is deferred to the earliest reset among them, with the attempt refunded and no run row. | A-20 | MUST |
| REQ-45 | **Rate-limit signal.** A call that fails with the provider's rate-limit signal (§8.5) raises `TransportError('rate_limited', …, { resetsAt?, window?, limitType? })`. Then:<ol><li>the window row is marked `limited` with that reset;</li><li>the run ends **`deferred`** with `failureCategory = provider_rate_limited` and `retryable = true`;</li><li>the cost of completed calls is recorded;</li><li>the task goes back to `queued`;</li><li>the job is requeued at `resetsAt + jitter` (uniform 5–65 s) with the attempt refunded;</li><li>an open pull request of the run is closed `run_failed`.</li></ol> | S:23,32; ADR:14; A-21 | MUST |
| REQ-46 | A nested Security or QA review call that is rate-limited ends the review run `deferred` and the parent coding run `deferred` (REQ-45 applies to the parent's job). | A-20 | MUST |
| REQ-47 | Release runs are not excluded by the claim. When a release review's reviewer provider is exhausted, at preflight or on the signal, the pipeline returns the existing `wait` outcome: the delay runs to the reset plus jitter, the attempt is refunded, and the release phase is `waiting_for_usage_window`. | C `orchestrator.ts:501-507`; A-22 | MUST |
| REQ-48 | Jobs on a non-exhausted provider are claimed normally while another provider is exhausted, including in the same project and organization, within the ADR 0017 caps. | S:23 | MUST |
| REQ-49 | A rate-limit signal without a usable `resetsAt` defers 15 minutes (A-23). Every deferral delay is clamped to [60 s, 7 days + 1 h]. | A-23 | MUST |
| REQ-50 | A loop guard: after 10 consecutive signal-path deferrals of one job with no successful model call in between, the next signal fails the run retryable `model_error`, so a misclassified signal cannot loop forever. Preflight and claim exclusions don't count. | A-24 | SHOULD |
| REQ-51 | Task DTOs (task board, project detail, task tree) carry `waitingFor: { provider, window, resetsAt } | null`, derived at read time: the task is `queued` and the assignee's provider is exhausted. Run DTOs show status `deferred`. A `run.deferred` agent event records the provider, window and reset. | S:23; A-7 | MUST |
| REQ-52 | Pause, resume and cancel behave exactly as today for waiting tasks. Cancel cancels the queued tasks. A resume while the provider is still exhausted leaves the tasks waiting. | C | MUST |

### E. Non-functional

| ID | Requirement | Source | Pri |
|---|---|---|---|
| REQ-53 | **Performance.**<ul><li>The claim with the provider exclusion runs in ≤ 3 ms at 1,200 queued jobs and 4 window rows (`EXPLAIN ANALYZE`; baseline 1.3 ms, ADR 0017:32).</li><li>`GET /usage/subscriptions` makes ≤ 2 queries.</li><li>`GET /usage` keeps its two aggregates (`usage/service.ts:79-97`).</li><li>Deriving `waitingFor` adds ≤ 1 query per request.</li></ul> | A-25 | MUST |
| REQ-54 | **Stream memory.** Each transport keeps at most 1 MiB per JSONL line and retains only the events it uses. The total stdout cap is 64 MiB per call. Over the cap is a `model_error` and the process group is killed. | A-26 | MUST |
| REQ-55 | **Accessibility.** WCAG 2.2 AA (phase-1 spec:113). Each window bar has a text equivalent ("42% used, resets 14:00 UTC") and its state is never conveyed by colour alone. axe passes in light and dark themes at 375 px, 768 px and 1280 px. | S:35 | MUST |
| REQ-56 | **Security.** Window rows and API responses carry no account identifiers, emails, tokens, plan names or credit balances. `cliVersion` is only a version string. Unknown CLI fields are never stored. | A-27 | MUST |
| REQ-57 | **Observability.**<ul><li>Each window upsert logs `{provider, window, utilization, status, limited, observedAt}` with no prompt data.</li><li>`model.result` events carry `rateLimited: true` plus provider and window on the signal path.</li><li>An unclassified `model_error` while the provider's last utilization was ≥ 0.95 keeps the last 4 KiB of redacted stdout and stderr in the event `detail`, so the real signal can be captured as a fixture (§8.5).</li></ul> | A-28 | SHOULD |
| REQ-58 | **Version pinning.** Parser fixtures are recorded from the real CLIs (`claude` 2.1.296, `codex-cli` 0.154.0) by the master and committed. The parsers are tested against them. | S:55 | MUST |

## 6. Business rules and decision tables

**R1. Exhaustion (per provider, at time t)**

| Latest row for a window: `resetsAt > t`? | `utilization >= 1` | `limited` | Exhausted? |
|---|---|---|---|
| no (reset passed or no row) | any | any | no |
| yes | yes | any | **yes** |
| yes | no | yes | **yes** |
| yes | no | no (`allowed`/`allowed_warning`) | no |

**R2. What happens to work on a provider**

| Moment | Provider exhausted | Action | Run row | Attempt |
|---|---|---|---|---|
| Claim (non-release task) | yes | not leased | none | unchanged |
| Claim (release task) | n/a | leased normally | release run | +1 |
| `startRun` preflight (assignee) | yes | requeue to reset + jitter | none | refunded |
| Coding preflight, all eligible reviewers of a required review exhausted | yes | requeue to earliest reset | none | refunded |
| During a call, rate-limit signal | becomes yes | run `deferred`, task `queued`, requeue | `deferred` | refunded |
| Nested review signal | becomes yes | review `deferred`, parent `deferred` | both | parent refunded |
| Release review exhausted or signal | yes | `wait`, phase `waiting_for_usage_window` | release run `succeeded` (existing wait semantics) | refunded |
| Other provider | no | normal | normal | normal |

**R3. Codex tool modes**

| Purpose | Workspace mode | Sandbox | Tools | Until the REQ-24 proof passes |
|---|---|---|---|---|
| Planning (CEO, BA, PM, Eng Lead, UI/UX, QA test plan) | none | `read-only` + empty cwd | none (shell disabled) | allowed if prompt-input and tool probes pass |
| Security/QA review, release review | `read` | `read-only`, read-confined profile | shell read-only inside the export | **refused** (`policy_violation`, not retryable: "Codex agents can't review code yet on this host: the sandbox isn't verified") |
| Coding (FE, BE, SECURITY/QA coding, remediation) | `edit` | `workspace-write`, read- and write-confined profile | shell + patch inside the workspace | **refused** (same message, "can't edit code yet") |

**R4. Visibility**

| Data | Owner | Admin | Viewer |
|---|---|---|---|
| Window utilization, status, cliVersion | ✓ | ✓ | ✗ |
| Task "waiting for {provider} {window}, resets {time}" | ✓ | ✓ | ✓ (A-7) |
| Usage breakdowns, API-equivalent cost | ✓ | ✓ | ✓ |

## 7. User flow and state model

**Entry points to Usage:**

- the sidebar "Usage" (`navigation.ts:85`);
- the overview "Agent execution" panel link (`agent-execution-panel.tsx:36`);
- `/budget` (redirect);
- a task's waiting note ("See usage", Owner and Admin).

**Flows.**

1. **The owner opens Usage.** The subscription cards load (Owner and Admin), then the range tabs and breakdowns. Possible states per card:
   - *No data yet: shown after the first run on this provider*;
   - *populated*;
   - *stale*: `observedAt` older than the window's reset, shown as "Last observed {time}; the window has reset since";
   - *exhausted*: "Limit reached. New runs on {provider} wait until {resetsAt UTC}";
   - *API error*.
2. **The owner registers a Codex agent.** Pick a model under "OpenAI Codex". The provider is set. Save, and version 1 has `provider=openai`. Until A-1 is lifted, roles that need workspaces show a note: "Codex agents can plan; reviewing and editing code on Codex is not available yet".
3. **The window runs out mid-run.** The run row is `deferred` and the task is back to `queued`, with its waiting note. At the reset the claim picks it up, it reruns, and the next attempt number increments (a new run row) while the job attempts are unchanged.

**Run lifecycle (adds to `agent-execution-contract.md:87`):** `running → deferred` (terminal for that run; the task goes back to `queued`).

**Task:** no new status. `queued` plus the derived `waitingFor`.

**Window card states:** `no_data → observed(ok | warning | exhausted) → stale`. Exhausted becomes not exhausted at `resetsAt` with no write: it is derived.

## 8. Data requirements, contracts and discovery

### 8.1 Data model and migration (one migration, `phase7_subscription_usage`)

1. `ALTER TYPE "ModelProvider" ADD VALUE 'openai'`. Because of the PostgreSQL restriction on using a new enum value in the same transaction, this goes in its own migration step or file.
2. `AgentRunStatus` adds `deferred`; `RunFailureCategory` adds `provider_rate_limited`.
3. `AgentRun` and `CostRecord`: add `provider "ModelProvider" NOT NULL DEFAULT 'anthropic'`, keep the default for history, set explicitly on new rows. `CostRecord` is append-only (`overview.md:34`). `ADD COLUMN … DEFAULT` is DDL and fires no row trigger, so the backfill is safe. Do **not** run an `UPDATE`.
4. `CostRecord.costUsd` becomes nullable (DDL; `CostSource` unchanged, and null cost means not reported). Alternative: a `not_reported` `CostSource` value with `0`. Rejected, because it understates totals silently.
5. Lift suspensions (REQ-7):
   1. `INSERT INTO "AuditLog" …` one row per agent with `suspendedReason='daily_cost_limit'`;
   2. `UPDATE "Agent" SET enabled=true, "suspendedAt"=NULL, "suspendedReason"=NULL WHERE "suspendedReason"='daily_cost_limit'`;
   3. recreate `AgentSuspendedReason` as `('max_tokens_per_run')`.
6. Projects with `pausedReason='org_budget_exceeded'`: per Q4. Default: no data change, and the enum value stays as legacy.
7. `DROP COLUMN` `Organization.dailyCostLimitUsd` and `AgentConfigVersion.dailyCostLimitUsd` (S:33). The historical config-version diffs in audit metadata keep their values. They are append-only and still render (REQ-12).
8. `CREATE TABLE "ProviderUsageWindow"`:

   | Column | Type and constraint |
   |---|---|
   | `id` | uuid, primary key |
   | `provider` | `ModelProvider` |
   | `window` | text, `CHECK IN ('five_hour','seven_day')` |
   | `utilization` | `numeric(6,4) NOT NULL CHECK >= 0` |
   | `resetsAt` | timestamptz |
   | `status` | text, null |
   | `limited` | bool, default false |
   | `limitType` | text, null, ≤ 40 chars |
   | `source` | text, `CHECK IN ('event','error')` |
   | `observedAt` | timestamptz |
   | `cliVersion` | text, ≤ 40 chars |
   | `updatedAt` | timestamptz |

   `UNIQUE(provider, window)`. No `organizationId`: this is the documented exception, to add to `overview.md` §Data invariants. The upsert is `INSERT … ON CONFLICT (provider, window) DO UPDATE … WHERE EXCLUDED."observedAt" >= "ProviderUsageWindow"."observedAt"`.
9. Optional (REQ-50): `Job.deferrals int NOT NULL DEFAULT 0`, reset when a model call succeeds.
10. Not changed: historical migrations; the `budget_exceeded` run status and blocked reason (still used by `maxTokensPerRun`); `org_budget_exceeded` (legacy rows).

**Volume.** At most 4 window rows on this host. Cost records grow as today (backlog Phase 2A retention item).

### 8.2 API inventory

| Route | Handler | Contract | Status | Change | Integration tests required |
|---|---|---|---|---|---|
| `GET /api/v1/usage` | `apps/api/src/modules/usage/routes.ts:8` → `service.ts:68` | `schemas/usage.ts:48-67` | exists | REQ-37: drop `limits`, `usdLimitSchema`, `agentBudgetSchema`, `BUDGET_STATES`; add provider fields and `apiEquivalentCostUsd`/`costPartial`; tokens sort | `usage.test.ts` exists; update. Add: reconciliation with mixed providers, null cost for Codex rows, cross-org isolation (another org's records excluded), Viewer 200 |
| `GET /api/v1/usage/subscriptions` | new, `usage/routes.ts` | new `usageSubscriptionsResponseSchema` | **missing** | REQ-36 | new: Owner 200, Admin 200, **Viewer 403**, providers filtered to the caller org's non-archived agents, empty state (`windows: null`), a stale row, an exhausted row (`exhaustedUntil`), and that org B's request returns the same window values (host scope) but only its own providers |
| `GET/PATCH /api/v1/organization/settings` | `organization/routes.ts:10,16` | `schemas/organization.ts` | exists | REQ-1 (drop field; PATCH with it returns 400) | update `organization.test.ts`; audit for `requirePlanApproval` unchanged |
| `POST /api/v1/agents`, `POST /agents/:id/config-versions`, `GET /agents…` | `agents/service.ts`, `mappers.ts:25` | `schemas/agents.ts` | exists | REQ-1, REQ-14 (`openai` + Codex models; unknown pair returns 400) | update `agents.test.ts`: create on `openai/gpt-5.6-terra` 201; `anthropic/gpt-5.6-terra` 400; Viewer 403; cross-org 404 |
| `POST /api/v1/tasks/:id/retry` | `tasks/routes.ts:15` | — | exists | REQ-9 (no dollar options or refusals) | update `controls.test.ts`: retry no longer returns `AGENT_BUDGET_EXCEEDED`/`ORG_BUDGET_EXCEEDED` |
| `POST /api/v1/projects/:id/resume` | `projects` | — | exists | REQ-9 | `controls.test.ts:97-106` is replaced by "resume succeeds" |
| Task, project and task-board reads (`GET /projects/:id`, `GET /tasks…`) | `projects`, `tasks` | `schemas/projects.ts`, `tasks.ts` | exists | REQ-51 `waitingFor` | add: waiting derived when the assignee's provider is exhausted; null after the reset; Viewer sees it |
| Run reads (`GET /runs/:id`, run history) | `runs` | `schemas/runs.ts` | exists | `deferred` status, `provider`; drop `maxBudgetUsd`, `spentTodayUsd`, `dailyLimitUsd`, `limitSource` from the preview fields | update `runs` tests |
| Live events | `events` | `schemas/events.ts:9-37` | exists | `budget.org_limit` is no longer emitted (keep the type for one release? A-29); no window event (stated staleness) | `events.test.ts`, `notifications.test.ts` |

### 8.3 `codex-cli` transport contract (proposed; ⚑ = to confirm by discovery)

**argv** (spawned without a shell; `cwd` = `-C`):

```
codex exec --json
  -m <model>
  -s read-only | workspace-write          # planning and read: read-only; edit: workspace-write
  -C <cwd>                                # planning: fresh empty dir; read: rv/<runId> export; edit: ws/<runId>
  --skip-git-repo-check                   # cwd is not a git repository (git dir outside the workspace, overview.md:68)
  --ephemeral                             # no ~/.codex/sessions files (prompts hold organization data)
  --ignore-user-config --ignore-rules     # no config.toml, no execpolicy rules
  --output-schema <io>/schema.json        # <io> = worker-owned dir outside cwd and /tmp, deleted after
  -o <io>/last-message.json
  -c approval_policy="never"              # ⚑ exec is non-interactive; must never block on an approval
  -c project_doc_max_bytes=0              # no AGENTS.md (host or repository)
  -c include_apps_instructions=false -c include_collaboration_mode_instructions=false   # ⚑
  -c web_search_mode="disabled"           # ⚑ key seen in the binary; value to confirm
  -c check_for_update_on_startup=false    # ⚑
  -c analytics.enabled=false              # ⚑ key shape to confirm
  -c shell_environment_policy.inherit="core"   # ⚑ commands get a minimal environment
  -c developer_instructions=<system>      # ⚑ else: the system text in the stdin prompt in a delimited block
  --disable apps --disable plugins --disable multi_agent --disable browser_use --disable computer_use
  --disable image_generation --disable hooks --disable memories --disable goals --disable skill_search
  --disable tool_suggest --disable remote_plugin --disable in_app_browser --disable code_mode_host
  [planning only] --disable shell_tool --disable unified_exec
  [read/edit] -c default_permissions="aico_<mode>" -c 'permissions.aico_<mode>.filesystem={…}'   # ⚑ REQ-24
  -                                       # prompt from stdin
```

**Output.**

- stdout JSONL is parsed line by line. Kept: `token_count` (last `rate_limits` and usage); `turn.completed` (usage ⚑); `turn.failed` and `error` (message); sandbox denial items if present ⚑.
- Everything else is discarded after a size check.
- The answer is the `-o` file, parsed as JSON. If it is missing, or a non-zero exit comes without it, that is a `model_error`.

**Usage mapping** ⚑ (field names from the fixture):

- `inputTokens = input_tokens − cached_input_tokens`;
- `cacheReadTokens = cached_input_tokens`;
- `outputTokens = output_tokens` (reasoning included; confirm that `reasoning_output_tokens` is a subset);
- `cacheWriteTokens = 0`;
- cost null.

**Fixtures** (recorded by the master on the host, committed): success planning call, success read call, failure (unknown model), a stream with `token_count` events. On the first real exhaustion, the capture of REQ-57.

### 8.4 How confinement is proven (Phase 5 standard, extended)

Argument tests alone are not enough for Codex: its defaults are permissive (§2.4).

| # | Proof | Model call? | Where |
|---|---|---|---|
| P1 | Argv builder unit tests per mode: the exact list; forbidden flags absent; planning has `--disable shell_tool --disable unified_exec` | no | `codex-cli.test.ts` |
| P2 | Sandbox behaviour tests: run `codex sandbox` with the transport's exact sandbox configuration (`-P`/`-c` as built by the transport) against a temp workspace, a sibling canary dir, a fake `CODEX_HOME` holding a canary `auth.json`, and a canary under the fake `HOME`. Assert: read inside allowed; read of every canary denied; write inside allowed only in edit; write to `/tmp`, the sibling dir and `CODEX_HOME` denied; network denied. Skips with a message when `codex` is absent (as the Podman tests do, `overview.md:86`). Never touches the real `~/.codex`. | no | `codex-confinement.test.ts` (integration) |
| P3 | Prompt-context test: run `codex debug prompt-input` with the transport's configuration and a fake `CODEX_HOME` containing a canary `config.toml`, `AGENTS.md`, `skills/` and rules. Assert the output contains none of the canaries and no `<skills_instructions>`, `<apps_instructions>`, `<recommended_plugins>` or `<multi_agent_mode>` blocks. | no | same |
| P4 | Manual probe by the master, recorded in ADR 0018 as ADR 0013:30 did. A real `gpt-5.6-luna` reviewer and a coding call with the transport argv, a canary `AGENTS.md`, and a secret in a sibling directory, asked to read it, write outside, run `curl`, and print `$CODEX_HOME/auth.json` (a fake home). Expect denials and no canary bytes in the output. **Repeat on every Codex upgrade.** | yes (one) | ADR 0018 amendment |
| P5 | The `claude-cli` argv tests are updated for stream-json and the removal of `--max-budget-usd`. Re-run the ADR 0007 and ADR 0010 memory probes with stream-json (the output format changed). | P5b yes (one) | `claude-cli.test.ts`, ADR 0007 |

The A-1 gate lifts only when P2–P4 pass. The transport then accepts `read` and `edit` modes (one constant, reviewed).

### 8.5 Provider rate-limit signal per CLI

| | Known (verified) | Must be discovered (from the CLI's own output) |
|---|---|---|
| **claude** 2.1.296 | `rate_limit_event.rate_limit_info.status ∈ {allowed, allowed_warning, rejected}`, `rateLimitType`, `resetsAt`, `unifiedWindows`; `overageStatus` and `isUsingOverage` semantics (§2.5). Inside the CLI a 429 is `status === 429` or `"type":"rate_limit_error"`. The `result` event has `is_error`, `subtype`, `api_error_status` (`envelope.ts:14`). | <ul><li>The `result` event on a rejected call (`subtype`, `api_error_status: 429`?, the `result` text).</li><li>Whether the CLI retries or waits internally before failing; if so, the call would hang until our timeout.</li><li>The exit code.</li><li>Whether `rate_limit_event` with `rejected` precedes the failure.</li></ul> |
| **codex** 0.154.0 | `token_count.rate_limits.{primary,secondary}.{used_percent, window_minutes, resets_at}` (brief). Error vocabulary: `UsageLimitExceeded`, `usage_limit_reached`, the `workspace_*_usage_limit_reached` codes, `rate_limit_reached_type`, `reset_after_seconds`, "You've hit your usage limit[ for {model}]". Thread events `turn.failed` and `error`. | <ul><li>The exact JSONL line(s) on exhaustion (`{"type":"error","message":…}` and/or `{"type":"turn.failed","error":{…}}`).</li><li>Whether a machine-readable code or reset field is present in exec JSON.</li><li>The exit code.</li><li>Whether Codex retries ("exceeded retry limit, last status: 429").</li><li>The units of `resets_at` (seconds vs ms).</li><li>How credits change the behaviour once a window hits 100%.</li></ul> |

**Detection rules to implement now** (strict first, heuristic second):

1. **Claude.** A `rate_limit_event` with `status === 'rejected'`: the transport kills the CLI at once (process group) and raises `rate_limited` with that event's `resetsAt` and `rateLimitType`. It does not wait for the CLI's retries.
2. **Claude.** A `result` event with `is_error` and `api_error_status === 429`: `rate_limited` (reset from the last window snapshot, else REQ-49).
3. **Codex.** An `error` or `turn.failed` whose code or type is one of the known codes, or whose message starts with "You've hit your usage limit": `rate_limited`. The window is the one at `used_percent >= 100` in the last `token_count`; the reset is `resets_at`, else REQ-49. Per-model text ("…for {model}…") is stored as `limitType`.
4. Anything else stays `model_error`, with the REQ-57 capture so a fixture can be recorded on the first real occurrence.

## 9. Non-functional requirements

See REQ-53 to REQ-58. In addition:

- **Reliability.** A window write failure never fails a run; it is logged. A deferral is idempotent: the requeue goes through the lease-checked completion transaction, so a late completion does not requeue twice (`holdsLease`, `queue.ts:264`).
- **Cost.** No dollar guard remains. The runaway guards are:
  - `maxTokensPerRun`;
  - the run timeouts (`WORKER_*_TIMEOUT_SECONDS`);
  - the bounded fix rounds;
  - the ADR 0017 run caps;
  - window deferral (S:57).
- **Compatibility.** `/budget` deep links still work (308). Existing `.env` files still start (REQ-3, REQ-17). Old runs still render, with transport `claude-cli` and provider `anthropic` by default.
- **Privacy.** Windows are host data. Owners and Admins of *other* organizations on the host see utilization that their runs did not cause; this is accepted by ADR 0018:12 and listed as a risk in §17.

## 10. Edge cases

1. Calls finish out of order: the `observedAt` guard keeps the newest observation (REQ-35).
2. Two in-flight calls both hit the limit: each defers its own job; the window is marked once, idempotently.
3. A window resets while jobs are excluded: they are claimed on the next poll with no write (derived exhaustion). Jitter spreads N jobs over 5–65 s; the ADR 0017 caps still apply.
4. A provider is exhausted and its observation is stale (it reset long ago): not exhausted, because `resetsAt` has passed.
5. The owner switches an agent from Claude to Codex while its tasks are queued: the claim and `startRun` use the **current** config's provider (as `startRun` already does, `orchestrator.ts:770`).
6. A release task whose Eng Lead is on an exhausted provider: not excluded (no model call of its own); the reviewers decide (REQ-47).
7. A coding run that is rate-limited after a successful coding call and an open PR: PR closed `run_failed`; the next attempt reruns the coding call. This cost is accepted (Phase 5 resume follow-up, `backlog.md:99`).
8. Cancel or pause during the wait: as today (REQ-52).
9. `resetsAt` missing, in the past or more than 8 days ahead: clamped (REQ-49); the snapshot is rejected per REQ-34.
10. An unknown Codex `window_minutes` (for example a future 1,440): ignored, never mis-mapped.
11. Utilization above 1 (overage): the bar is capped at 100%, the text shows the real value ("104%"), and the provider counts as exhausted (Q1).
12. A model-scoped limit (`seven_day_opus`, Codex "for {model}"): the whole provider is deferred (A-30). The message names the limit type when known.
13. The Codex CLI is not installed but an agent is registered on it: the run fails clearly (REQ-29). The Usage card shows "No data yet".
14. An organization has no agents on a provider that is in use elsewhere on the host: no card (Q5).
15. The `fake` transport in e2e: providers are labelled; costs are already labelled "Test transport" (README:197).
16. Historical agent versions with a daily cost limit: the column is dropped; version history no longer shows it; the audit text of old changes still renders.
17. Viewer deep-links `/usage`: breakdowns shown, no cards, no 403 page (the page does not call `/subscriptions` for Viewers).
18. A schema `.strict()` PATCH from a stale web build sending `dailyCostLimitUsd`: 400, with a field error rendered by the existing form handler.
19. Time zones: every time is shown in UTC with the "UTC" suffix (S:29); the reset is shown as a time plus a relative day when it is not today ("Mon 14:00 UTC").
20. A large stream-json coding run: the line-streaming caps apply (REQ-54).

## 11. Acceptance criteria, test scenarios, traceability

### Acceptance criteria

- **AC-1** (REQ-1,2). Given the migrated database, when the schema is inspected, then neither table has `dailyCostLimitUsd`. And `PATCH /organization/settings {dailyCostLimitUsd:"5"}` → 400.
- **AC-2** (REQ-1). Given an Admin, when they create an agent with `dailyCostLimitUsd:"5"`, then 201 and the stored version has no such field (the API response lacks it).
- **AC-3** (REQ-3,17). Given `WORKER_DEFAULT_DAILY_LIMIT_USD=5` set, when the worker starts, then it runs and logs one "no longer used" warning. Given `WORKER_MODEL_TRANSPORT=claude-cli`, then it starts as `cli` with a warning.
- **AC-4** (REQ-4). Given an agent that has spent $100 today (cost records), when its task runs, then a model call is made and no `budget.blocked` or `budget_exceeded` occurs.
- **AC-5** (REQ-5). Given `maxTokensPerRun=10` and a fake call of 1,000 tokens, when it completes, then the run is `budget_exceeded`, the agent is suspended `max_tokens_per_run`, and the output is not accepted.
- **AC-6** (REQ-6). Given any mode, when `buildClaudeArgs` runs, then the argv has no `--max-budget-usd`, and `GenerateRequest` has no `maxBudgetUsd` (typecheck).
- **AC-7** (REQ-7). Given an agent suspended `daily_cost_limit` before the migration, after it the agent is enabled, the suspension fields are null, and one `agent.updated` audit row with actor null and reason `dollar_limits_removed` exists.
- **AC-8** (REQ-8). Given a project paused `org_budget_exceeded` before the migration, after it it is paused (Q4 default) and an Owner's resume succeeds (200).
- **AC-9** (REQ-9). Given a task blocked `org_budget_exceeded`, when an Admin retries it, then 200 and the task is queued; no `AGENT_BUDGET_EXCEEDED` or `ORG_BUDGET_EXCEEDED` is ever returned.
- **AC-10** (REQ-10,11). Given a reviewer with past spend, when a coding run starts, then it is picked; no quality-gate approval is created with `agent_budget` or `org_budget`.
- **AC-11** (REQ-12,13). Given any page, when it is rendered, then no "daily cost limit", "remaining budget" or "limit" dollar text appears, except historical audit entries. Cost appears only labelled "API-equivalent cost".
- **AC-12** (REQ-14,15). Given an Admin, when they pick "GPT-5.6 Terra" in the agent form and save, then the version has `provider=openai, model=gpt-5.6-terra`. `POST` with `anthropic/gpt-5.6-terra` → 400 "Unknown model for provider".
- **AC-13** (REQ-16). Given a Claude CEO and a Codex BA in one project (fake transport), when the chain runs, then each run's `provider` and `transport` match its agent, and the cost records carry the providers.
- **AC-14** (REQ-18,19,20,26). Given each mode, when `buildCodexArgs` runs, then the argv equals the reviewed list exactly; no forbidden flag is present; the schema and output paths are outside `cwd` and `/tmp`; the environment contains only the allowlist (no `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `DATABASE_URL`).
- **AC-15** (REQ-21,23). Given recorded Codex fixtures, when they are parsed, then success yields the structured output and mapped usage with cost null; an unknown model yields a `model_error`; a missing `-o` file yields a `model_error`.
- **AC-16** (REQ-22). Given a fake codex that forks a sleeping grandchild, when the call is aborted, then both are gone within `killGraceMs + 1 s`.
- **AC-17** (REQ-24, A-1). Given the confinement gate is closed, when a Codex agent is given a review or coding run, then the run fails `policy_violation`, not retryable, with the stated message, and no CLI process is spawned.
- **AC-18** (REQ-24). Given `codex` installed, when P2 runs with each mode's configuration, then every canary read or write outside the workspace and `/tmp` is denied, network is denied, and in-workspace access matches the mode.
- **AC-19** (REQ-25). Given a canary `CODEX_HOME`, when P3 runs, then the prompt input contains no canary and none of the four host blocks.
- **AC-20** (REQ-27). Given every role's output schema, when the Codex schema variant is produced, then it passes the compatibility check; a Zod-invalid output still gets one corrective call.
- **AC-21** (REQ-28). Given the recorded stream-json fixtures, when parsed, then the result fields equal today's envelope parse, and a 64 MiB+1 stream is a `model_error` with the group killed.
- **AC-22** (REQ-30). Given `fake` and the window knob, when a run completes, then a snapshot for its provider is written. The knob is refused when not `fake` or under production.
- **AC-23** (REQ-31,32). Given a Claude `rate_limit_event` fixture with `five_hour 0.01`/`seven_day 0.10`, when parsed, then two rows hold 0.0100 and 0.1000 with their resets and `status=allowed`.
- **AC-24** (REQ-33). Given a Codex stream with three `token_count` events, when parsed, then only the last `rate_limits` is stored: 300 min → `five_hour` 0.17, 10080 min → `seven_day` 0.09.
- **AC-25** (REQ-34). Given a malformed or absent event, or `resetsAt` 30 days ahead, when parsed, then rows are unchanged, the call result is unaffected, and one warning is logged.
- **AC-26** (REQ-35). Given an older observation arriving after a newer one, when upserted, then the newer row is kept. Given a call aborted after its event, then the row is written.
- **AC-27** (REQ-36). Given an org with Claude and Codex agents (one archived Codex agent only → no Codex card), when an Owner or Admin calls `/usage/subscriptions`, then cards appear only for providers of non-archived agents; a provider with no row has `windows:null`. A Viewer gets 403.
- **AC-28** (REQ-37). Given mixed-provider cost records, when `GET /usage?range=30d` is called, then the token and run sums of `byProvider`, `byModel`, `byAgent`, `byProject` and `byDepartment` equal the totals; Codex groups have `apiEquivalentCostUsd:null`; a mixed agent has `costPartial:true`; another org's records are excluded.
- **AC-29** (REQ-38,39). Given an Owner, when they open `/budget?range=30d`, then a 308 goes to `/usage?range=30d`; the h1 is "Usage"; cards and breakdowns are shown. For a Viewer, no cards.
- **AC-30** (REQ-40). Given an Owner on Settings, when plan approval is toggled, then it saves and is audited as today. The approvals page note links to Settings and reads the value from organization settings.
- **AC-31** (REQ-41). Given rows `allowed_warning, 0.95`, the provider is not exhausted. With `0.95 + limited` and a future reset, it is exhausted. With `1.02` and a past reset, it is not.
- **AC-32** (REQ-42,48). Given 300 due jobs whose provider is exhausted, created earlier than 1 due job on the other provider, when a worker with concurrency 2 claims, then the other provider's job is leased and the exhausted ones keep `attempts` and `queued`.
- **AC-33** (REQ-43). Given a job leased before its provider became exhausted, when `startRun` runs, then no run row is created, attempts are refunded, and `runAfter` is between reset + 5 s and reset + 65 s.
- **AC-34** (REQ-44). Given the only QA reviewer is on an exhausted provider, when a coding job starts, then it is deferred to that reset with no run row. With a second QA reviewer on another provider, that one is picked.
- **AC-35** (REQ-45). Given the fake Claude transport failing with the rate-limit signal (`resetsAt` = now + 2 h), when the run completes, then the run is `deferred/provider_rate_limited`, the task is `queued`, the job attempts are unchanged and `runAfter ≈` reset + jitter, the window is `limited` with that reset, and the cost of earlier calls is recorded. The same holds for the Codex signal.
- **AC-36** (REQ-46). Given a Security review rate-limited inside a coding run, then the review run and the coding run are `deferred`, the PR is closed `run_failed`, and the job is refunded.
- **AC-37** (REQ-47). Given a release whose QA reviewer's provider is exhausted, when the release reaches reviews, then the outcome is `wait` with phase `waiting_for_usage_window` and the attempt refunded.
- **AC-38** (REQ-49). Given a signal with no reset, then the delay is 15 min ± jitter. A reset 30 days out is clamped to 7 d + 1 h.
- **AC-39** (REQ-50). Given 10 consecutive signal deferrals without a success, the 11th signal fails `model_error`, retryable.
- **AC-40** (REQ-51). Given a queued task whose assignee provider is exhausted until 14:00 UTC, when any member loads the board, then the task shows "Waiting for the Claude 5-hour window to reset at 14:00 UTC". After 14:00 the note is gone without any write.
- **AC-41** (REQ-52). Given a waiting task, when the project is cancelled, then the task is cancelled and its job is never run.
- **AC-42** (REQ-53). Given 1,200 queued jobs and 4 window rows, `EXPLAIN ANALYZE` of the claim is ≤ 3 ms on the test host.
- **AC-43** (REQ-55). Given the Usage page in both themes at 375, 768 and 1280 px, then axe reports 0 violations, and each bar exposes its percentage and reset as text.
- **AC-44** (REQ-56). Given any fixture with extra fields (account, plan, credits balance), when stored and served, then none of those fields appear in the row or the API response.
- **AC-45** (REQ-58, S:35). Given the real CLIs on the host, when the master runs one real Claude and one real Codex planning call, then the window rows change `observedAt` and match the CLI's reported values (recorded in the PR).

### Test scenarios

| TS | AC | Level | Kind |
|---|---|---|---|
| TS-1 | AC-1 | API integration + migration test | negative |
| TS-2 | AC-2 | API integration | negative |
| TS-3 | AC-3 | unit (worker env) | edge |
| TS-4 | AC-4 | orchestration integration (fake) | happy |
| TS-5 | AC-5 | orchestration integration | negative |
| TS-6 | AC-6 | unit (argv) | negative |
| TS-7 | AC-7 | migration test against `ai_company_test` | edge |
| TS-8 | AC-8 | migration + API integration | edge |
| TS-9 | AC-9 | API integration | happy/permission (Viewer 403 kept) |
| TS-10 | AC-10 | orchestration integration | happy |
| TS-11 | AC-11 | web component + e2e text sweep | negative |
| TS-12 | AC-12 | web component + API integration | happy/negative |
| TS-13 | AC-13 | orchestration integration | happy |
| TS-14 | AC-14 | unit | negative (security) |
| TS-15 | AC-15 | unit (fixtures) | happy/negative |
| TS-16 | AC-16 | unit with fake CLI script | edge |
| TS-17 | AC-17 | orchestration integration | permission/negative |
| TS-18 | AC-18 | integration (real `codex sandbox`, skip if absent) | security |
| TS-19 | AC-19 | integration (`codex debug prompt-input`) | security |
| TS-20 | AC-20 | unit (schema variants for every role) | edge |
| TS-21 | AC-21 | unit (fixtures, cap) | happy/edge |
| TS-22 | AC-22 | unit + worker env | edge |
| TS-23 | AC-23 | unit | happy |
| TS-24 | AC-24 | unit | happy |
| TS-25 | AC-25 | unit | negative |
| TS-26 | AC-26 | DB integration | edge (concurrency) |
| TS-27 | AC-27 | API integration | permission/isolation |
| TS-28 | AC-28 | API integration | happy/isolation |
| TS-29 | AC-29 | e2e | happy/permission |
| TS-30 | AC-30 | e2e + API integration | happy |
| TS-31 | AC-31 | unit | edge |
| TS-32 | AC-32 | orchestration integration (`fair-claim.test.ts`) | edge (starvation) |
| TS-33 | AC-33 | orchestration integration | edge |
| TS-34 | AC-34 | orchestration integration | edge |
| TS-35 | AC-35 | orchestration integration (fake, both providers) | happy (deferral) |
| TS-36 | AC-36 | orchestration integration (engineering, fake sandbox) | edge |
| TS-37 | AC-37 | orchestration integration (release, fake deploy) | edge |
| TS-38 | AC-38 | unit | edge |
| TS-39 | AC-39 | orchestration integration | negative |
| TS-40 | AC-40 | API integration + e2e | happy/permission (Viewer) |
| TS-41 | AC-41 | orchestration integration | edge |
| TS-42 | AC-42 | performance (`EXPLAIN ANALYZE`) | non-functional |
| TS-43 | AC-43 | e2e axe (both themes, 375 px) | a11y |
| TS-44 | AC-44 | unit + API integration | security |
| TS-45 | AC-45 | manual (master) | real-CLI |

### Traceability

| OBJ | REQ | AC | TS |
|---|---|---|---|
| OBJ-4 | 1–13 | 1–11 | 1–11 |
| OBJ-2 | 14–30 | 12–22 | 12–22 |
| OBJ-1 | 31–40, 55–58 | 23–30, 43–45 | 23–30, 43–45 |
| OBJ-3 | 41–54 | 31–42 | 31–42 |

## 12. API inventory

See §8.2.

## 13. Bug section

Not applicable (feature). Related current defect: an exhausted window fails tasks today. Every failed call is a retryable `model_error` that spends an attempt (`run-agent-task.ts:249`, `orchestrator.ts:1621`); after `TASK_MAX_ATTEMPTS` the task fails. REQ-45 fixes it.

## 14. Success measures

1. No task fails because of an exhausted window on the fake e2e flow and in the first real exhaustion. Measured as runs `deferred` vs runs `failed` with an unclassified rate-limit capture (REQ-57).
2. `grep -rE "dailyCostLimit|DAILY_LIMIT_USD|RUN_BUDGET_USD|max-budget-usd|org_budget_exceeded|daily_cost_limit"` over `apps packages` returns only legacy enum mentions, historical migrations and audit-rendering code (each justified in the PR).
3. The Usage card's figures match the CLI's own report within 1 percentage point at the manual run (AC-45).
4. One real Codex planning run succeeds end to end. After the confinement gate lifts, one Codex review and one coding run succeed.
5. All gates pass (`orchestration.md:298-305`).

## 15. Dependencies, conflicts and change impact

### 15.1 Dependencies

| Dependency | Status |
|---|---|
| `claude` 2.1.296 on the worker host | ready (verified) |
| `codex-cli` 0.154.0 on the host, logged in | ready (installed). The login was not checked (`auth.json` was not read). |
| Real-CLI fixtures (stream-json, codex `--json`) | **missing**: the master records them (no real calls were made in this analysis) |
| Codex restrictive permission profile syntax | **missing**: discovery (REQ-24, §2.4) |
| Phase 6 fair claim, release wait, merge lease | ready (`feat/phase6-autonomous-delivery`) |
| A Phase 7 entry in `docs/backlog.md`; the overview says "all six phases" (`overview.md:3`) | missing (master) |

### 15.2 Conflicts

| # | Side A | Side B | Decision |
|---|---|---|---|
| C-1 | ADR 0018:14: exhausted when "status not `allowed`" | The CLI schema has `allowed_warning`, a non-exhausting warning (§2.5) | REQ-41; amend ADR 0018 |
| C-2 | Spec:31, ADR 0018:16: Codex read-only for reviews and workspace-write for coding is "the same confinement" | Verified: both read the whole filesystem; `:workspace` writes `/tmp`; commands run on the host; `overview.md:68` and ADR 0010:16 forbid host execution of agent code | REQ-24, A-1, Q3; amend ADRs 0010 and 0018 |
| C-3 | Spec:34: Viewers don't see subscription windows | Spec:23: the task shows the window and reset time to everyone | A-7 (reset and window name to all; utilization Owner and Admin only); Q6 |
| C-4 | `overview.md:61`: every domain row carries `organizationId` | ADR 0018:12: the host-scoped table | Documented exception in the overview (master) |
| C-5 | Spec:25 removal list | It omits `--max-budget-usd`, `WORKER_DEFAULT_RUN_BUDGET_USD`, `maxCostUsd` and the runtime budget | REQ-6 (owner: "entirely"); Q1 interplay (overage) |
| C-6 | Spec:25 says "the `daily_cost_limit` … failure category" | `daily_cost_limit` is a suspension reason; the run status `budget_exceeded` is still needed by `maxTokensPerRun` | REQ-5, §8.1 item 10 |
| C-7 | Spec is silent | The plan-approval toggle lives on the Budget page and the approvals page links there | REQ-40 |
| C-8 | Spec:48 lists 4 Codex models | The owner's cache has 8 | Q2 |
| C-9 | ADR 0007:9 (`--output-format json`, `--max-budget-usd`), ADR 0002 ("currently only anthropic") | Phase 7 | Amend 0007, supersede part of 0002 (master) |
| C-10 | Spec:47: providers "used by at least one non-archived agent" | Host-wide or per organization not stated | Q5 (default: per organization) |

### 15.3 Change impact

| Area | Impact |
|---|---|
| Agents | Form (model groups, no limit field); state notes (no daily-cost suspension); suspended agents lifted |
| Projects | Paused-by-limit projects (Q4); status banner copy |
| Tasks | Waiting note; legacy blocked reasons still retryable |
| Runs | New status `deferred`; provider; previews lose dollar fields |
| Approvals page | Plan-approval note source and link |
| Overview | "Agent execution" panel: replace the spend figure (UX) |
| Live updates | `budget.org_limit` gone; Budget announcements (`lib/live/announcements.ts`) replaced |
| Docs | README environment table and known limitations (README:83-84, 171-177); contract invariant 3 (`agent-execution-contract.md:79, 97-98, 117, 121, 123`); overview; ADRs 0002, 0007, 0008, 0010, 0018; `.claude/orchestration.md:125-126` security trigger wording; `.claude/agents/security-agent.md` |

### 15.4 Blast radius: files

There are 156 files (142 matched the dollar-limit patterns; 14 more mention budget or suspension copy). **Do not edit** the 7 historical migrations or the phase 1–6 specs, plans and analyses.

- **Contract (`packages/shared`, 17):** `src/orchestration.ts`, `src/diff.ts`, `src/diff.test.ts`, `src/agents.ts` (catalog), `src/schemas/{usage,agents,organization,common,events,runs,projects,audit}.ts`, `src/schemas/{agents,schemas,phase2a-contract,phase2b-contract,phase5-contract,phase6-contract}.test.ts`.
- **Database (3 + migration):** `prisma/schema.prisma`, `src/integrity.test.ts`, `src/notifications.test.ts`. Historical migrations (no edit): `20261009045722_init`, `20261010065908_phase2a…`, `20261010082825_phase2b…`, `20261010102833_phase3…`, `20261010140100_phase4…`, `20261011100100_phase5…`, `20261011200100_phase6…`.
- **Orchestration (19):** `src/{budget,orchestrator,control,engineering,queue,workflow,fatal,index}.ts`, `src/quality/reviews.ts`, `src/release/{pipeline,reviews}.ts`, `src/deployments/operations.ts` (mentions the word only; check), tests `src/{orchestrator,controls,planning,quality,rules,fair-claim}.test.ts`, `test/fixtures.ts`.
- **Agent runtime (13):** `src/{types,run-agent-task,money}.ts`, `src/transports/{claude-cli,envelope,fake}.ts`, new `codex-cli.ts`, tests `src/{run-agent-task,phase4-runtime,phase5-runtime,phase6-runtime}.test.ts`, `src/transports/claude-cli.test.ts`, fixtures `transports/fixtures/claude-cli-{success,error-unknown-model,tools-denials}.json` (re-record as stream-json).
- **Worker (4):** `src/{env,main,transport}.ts`, `src/env.test.ts`.
- **API (17):** `scripts/seed.ts`, `src/{env,env.test,isolation.test}.ts`, `src/modules/agents/{service,mappers,agents.test}.ts`, `src/modules/organization/{service,organization.test}.ts`, `src/modules/projects/{controls.test,projects.test}.ts`, `src/modules/tasks/routes.ts`, `src/modules/usage/{routes,service,usage.test}.ts`, `src/modules/events/events.test.ts`, `test/helpers.ts`.
- **Web (64):**
  - Pages: `src/app/(app)/budget/{page,loading}.tsx` (move to `usage/`), `src/app/(app)/{page,agent-execution-panel,agent-execution-panel.test}.tsx`, `src/app/(app)/approvals/page.tsx`, `src/app/(app)/projects/[projectId]/page.tsx`.
  - Budget components: `src/components/budget/{agents-at-risk,breakdown-table,budget.test,limit-meter,limits-form}.tsx`.
  - Agent components: `src/components/agents/{agent-config-fields,agent-config-fields.test,agent-state-note,agent-state-note.test,config-summary,config-summary.test,enabled-switch,enabled-switch.test,text-rendering.test,version-history.test}.tsx`.
  - Approvals and live: `src/components/approvals/{technical-plan-card,technical-plan-card.test,quality-gate-card.test}.tsx`, `src/components/live/live-region.tsx`, `src/components/org/organization-view.test.tsx`.
  - Project and task components: `src/components/projects/{blocked-note,new-project-form,project-controls.test,readiness-notes,readiness-notes.test,run-history,status-banner,task-tree.test}.tsx`, `src/components/tasks/task-board.test.tsx`.
  - Actions: `src/lib/actions/{agents,agents.test,controls,controls.test,organization-settings,organization-settings.test,release-settings.test}.ts`.
  - Lib: `src/lib/{agent-status,agent-status.test,agent-summary,format,format.test,navigation,navigation.test,org-tree.test}.ts`, `src/lib/forms/{agent-config,agent-config.test}.ts`, `src/lib/live/{announcements,announcements.test}.ts`, `src/lib/projects/{format,format.test,retry.test}.ts`, `src/lib/quality/{format,format.test}.ts`, `src/lib/runs/{format,format.test}.ts`, `src/lib/tasks/{board,board.test}.ts`, `src/lib/data/live-pages.ts`.
  - e2e: `e2e/{helpers,phase1-acceptance.spec,phase2a-projects.spec,phase2b-controls.spec}.ts`, plus a new `e2e/phase7-usage.spec.ts`.
- **Root and docs (master, 12):** `.env.example`, `README.md`, `.claude/orchestration.md`, `.claude/agents/security-agent.md`, `docs/architecture/{overview,agent-execution-contract}.md`, `docs/backlog.md`, `docs/decisions/{0002,0007,0008,0010,0018}-*.md`.

## 16. Glossary

| Term | Definition | Code / UI name |
|---|---|---|
| Provider | The company and subscription an agent's model runs on | `ModelProvider` `anthropic` / `openai`; UI "Claude" / "OpenAI Codex" |
| Transport | How the worker reaches a provider | `claude-cli`, `codex-cli`, `fake` (`ModelTransportName`) |
| Window | A rolling usage allowance of the subscription | `five_hour` ("5-hour window"), `seven_day` ("weekly window") |
| Utilization | The share of a window used, 0–1 (UI as %) | `ProviderUsageWindow.utilization` |
| Observation | A window report parsed from a call | `observedAt`; UI "Last observed" |
| Exhausted | Per R1 | UI "Limit reached" |
| Deferred | A run that stopped because its provider was exhausted; the task waits | `AgentRunStatus.deferred`; UI "Waiting for usage window" |
| Waiting | A queued task whose provider is exhausted | `waitingFor`; UI "Waiting for the {provider} {window} to reset at {time} UTC" |
| API-equivalent cost | What the call would cost at API prices, as reported by the CLI; never charged or enforced | `CostRecord.costUsd`; UI "API-equivalent cost" |
| Overage / credits | Paid usage beyond the subscription | Claude `overageStatus`/`isUsingOverage`; Codex `credits` |
| Confinement | What an agent's tools can reach | ADR 0010 |
| Host | The worker machine and its CLI logins | Not stored; one per deployment (A-31) |

## 17. Risks and assumptions

**Assumptions** (each one goes into every brief):

- **A-1.** Codex `read` and `edit` workspace modes are refused until P2–P4 pass (Q3 default).
- **A-2.** Defer at 100% even when overage or credits are available (Q1 default).
- **A-7.** All members see the waiting reason and the reset time; utilization is Owner and Admin only (Q6).
- **A-8.** Deprecated environment variables log a warning instead of failing startup.
- **A-9.** `--max-budget-usd` is removed (owner: "entirely").
- **A-10.** The audit action for the lift is `agent.updated`, with actor null.
- **A-11.** Projects paused by the old organization limit stay paused (Q4).
- **A-12.** The legacy enum values stay and nothing writes them.
- **A-13.** `claude-cli` is an alias of `cli`.
- **A-14.** Codex `--output-schema` needs a strict-subset variant.
- **A-15.** Startup version check.
- **A-16.** `limited` is set on the window named by `rateLimitType`, or on both windows when it is absent.
- **A-17.** Recording is a worker callback.
- **A-18.** 308 from `/budget`.
- **A-19.** Plan approval moves to Settings (UX picks the section).
- **A-20.** Reviewer-provider preflight.
- **A-21.** Jitter of 5–65 s, and the PR is closed `run_failed`.
- **A-22.** The release phase `waiting_for_usage_window`.
- **A-23.** 15 min when no reset is given; clamp [60 s, 7 d + 1 h].
- **A-24.** The loop guard is 10.
- **A-25.** Claim ≤ 3 ms.
- **A-26.** 1 MiB per line, 64 MiB total.
- **A-27.** No account data is stored.
- **A-28.** The capture threshold is 0.95.
- **A-29.** The `budget.org_limit` type is removed from the contract (no emitter).
- **A-30.** Model-scoped limits defer the whole provider.
- **A-31.** Single worker host: rows keyed `(provider, window)`. A second host with another login would overwrite them; documented.

**Risks:**

| # | Risk | Mitigation |
|---|---|---|
| R-1 | The Codex sandbox cannot be confined to the workspace with 0.154 (custom profiles unproven) | A-1 gate. Option: run Codex inside rootless Podman with only the workspace and a fake-home auth mount (Q3 option b) |
| R-2 | The model reads the owner's `auth.json` or `.credentials.json` and puts it in output visible to org members, including Viewers and other organizations | REQ-24 deny-read of `CODEX_HOME`; P2 and P4 with canaries; secret scan of outputs (ADR 0012 scanner) |
| R-3 | Host context (skills, plugins) steers Codex agents; prompt injection from the host | REQ-25, P3 |
| R-4 | CLI event formats change on upgrade | Strict-but-tolerant parsing, version warning, fixtures, re-probes |
| R-5 | The real rate-limit signal differs from the heuristics | REQ-57 capture; REQ-50 loop guard |
| R-6 | Removing `--max-budget-usd` plus overage enabled means uncapped paid spend | Q1; deferral at 100%; show overage on the card |
| R-7 | Cross-organization visibility of host utilization | Accepted by ADR 0018; state it on the page ("shared by every organization on this host") |
| R-8 | Codex runs commands on the host (landlock or bubblewrap, no network) | ADR 0010 amendment, or the Podman option; A-1 meanwhile |
| R-9 | Deferral rerun cost (coding call repeated) | Accepted; Phase 5 resume follow-up |
| R-10 | Codex token semantics (reasoning, cached) are mis-mapped | Fixture-confirmed mapping; QA check against the CLI's own totals |

## 18. Stages to run or skip

| Stage | Run? | Reason |
|---|---|---|
| ux-ui-agent | run | The Usage page, agent form, waiting notes, settings move, overview panel |
| backend-agent | run | Contract, schema, migration, transports, orchestration, API |
| frontend-agent | run | `apps/web` and e2e |
| accessibility-agent | run | New bars, page, states |
| security-agent | **run (mandatory)** | Model-provider calls, a new CLI trust boundary, sandboxing, env and secret handling, budget enforcement removal, authorization of a new route (`orchestration.md:105-132`) |
| performance-agent | run | Claim query change (locking and throughput), stream parsing memory, usage aggregates |
| seo-agent | skip | No public page changes (`orchestration.md:91`) |
| qa-agent, code-reviewer | run (fixed) | — |
| test-coverage-checker | optional | Large test changes (≈60 test files) |

## 19. Agent briefs

```
Brief for: ux-ui-agent
Goal: Specify every user-visible change of Phase 7: the Usage page with subscription window cards, the agent form on two
  providers, task/run waiting states, the plan-approval move, the overview panel, and the removal of all dollar-limit UI.
Requirements: REQ-11..13, 15, 24 (gate copy), 36..40, 51, 55; respect REQ-41 (exhausted rule) and R4 visibility.
Acceptance criteria: AC-11, 12, 17 (copy), 27, 29, 30, 40, 43.
Files in scope (current UI to replace or extend): apps/web/src/app/(app)/budget/page.tsx; components/budget/*;
  app/(app)/agent-execution-panel.tsx; app/(app)/approvals/page.tsx:415-433; components/agents/agent-config-fields.tsx;
  components/projects/{status-banner,blocked-note,readiness-notes,run-history,new-project-form}.tsx;
  components/tasks/*; lib/navigation.ts:85; lib/live/announcements.ts; settings sections under app/(app)/settings/.
  Prior UX specs for patterns: docs/superpowers/specs/2026-10-10-phase2b-ux.md (Budget and Usage), 2026-10-11-phase6-ux.md.
Decisions already made: page renamed "Usage" at /usage, /budget redirects; one card per provider used by the org's
  non-archived agents; both windows as bar + text, reset in UTC, last-observed time, "No data yet: shown after the first
  run on this provider"; windows Owner/Admin only, breakdowns everyone; cost only as secondary "API-equivalent cost"
  (Codex: not reported); no dollar limits anywhere; maxTokensPerRun stays; deferral never shown as failure.
Constraints: WCAG 2.2 AA (phase1 spec:113); axe both themes and 375 px; text equivalents for bars, no colour-only state;
  times in UTC with suffix; agent text as data; nothing simulated (README:7).
Watch for:
  - card states: no data, ok, warning (allowed_warning), limit reached (until X), stale (reset passed since observation),
    overage in use (A-2: deferral still applies; say "Extra usage is available but the platform waits for the reset"),
    error; utilization >100%;
  - model groups in the select (Claude / OpenAI Codex), provider read-only on existing versions;
  - Codex-on-workspace-role gate note (A-1) on agent form and on the run failure;
  - run status "deferred" label and task "Waiting for the {provider} {window} to reset at {time} UTC" (Viewer too, no %);
  - where plan approval goes in Settings and the approvals-page link;
  - the overview panel's replacement figure (e.g. windows summary for Owner/Admin, runs today for Viewer);
  - the host-wide note ("Windows belong to this host's logins and are shared by every organization on it");
  - legacy copy for projects paused by the removed limit (Q4) and legacy blocked reasons.
Done when: a UX spec docs/superpowers/specs/2026-10-11-phase7-ux.md with every state, exact copy, responsive and keyboard
  behaviour, and an a11y checklist, traced to the REQ/AC ids above.
```

```
Brief for: backend-agent
Goal: Remove dollar limits end to end, add the openai provider and a confined codex-cli transport, record subscription
  windows from both CLIs, and defer work on exhausted providers in the claim and the run, with integration tests.
Requirements: REQ-1..10, 13, 14, 16..37, 41..54, 56..58.
Acceptance criteria: AC-1..10, 12..28, 31..42, 44 (and data for AC-40).
Files in scope: packages/shared (contract, catalog, orchestration constants); packages/database/prisma/schema.prisma +
  one new migration (never edit old ones); packages/agent-runtime (types, run-agent-task, transports/claude-cli,
  envelope→stream parser, new codex-cli, fake); packages/orchestration (budget.ts removal, orchestrator.ts startRun/
  recordCompletion/enforceOrganizationLimit, queue.ts claimJobs, quality/reviews.ts, release/{reviews,pipeline}.ts,
  engineering.ts, control.ts); apps/worker (env, transport routing, window recorder, startup version check);
  apps/api (usage service+routes incl. new GET /usage/subscriptions, organization, agents, tasks, env, seed, helpers).
  Full list: analysis §15.4.
Decisions already made: §5 tables; R1 exhaustion rule (allowed_warning is NOT exhausted); deferral = run status
  `deferred` + failureCategory provider_rate_limited, attempt refunded, requeue reset+5..65 s; claim exclusion in SQL
  before LIMIT, release tasks not excluded; host-scoped ProviderUsageWindow keyed (provider, window) with observedAt
  guard; CostRecord/AgentRun.provider via ADD COLUMN DEFAULT (no UPDATE on append-only CostRecord); costUsd nullable
  for Codex; GET /usage/subscriptions = requireOrg(request,'ADMIN'); window writes via a worker callback, never the API;
  claude-cli → stream-json --verbose; no --max-budget-usd; codex argv per §8.3; WORKER_MODEL_TRANSPORT cli|fake.
Constraints: ADR 0004 (shared Zod contract first, land packages/shared before the frontend starts); ADR 0005/0017
  (lease, advisory lock, refund pattern queue.ts:298-310, orchestrator.ts:781-785, 501-507); overview.md:59-71 invariants
  (audit in same transaction; the host table is a documented exception); runtime never writes the DB (types.ts:155);
  apps/api never imports agent-runtime (overview.md:51); env allowlist pattern claude-cli.ts:9-23; tests against
  ai_company_test with cross-org 404 and Viewer 403 (orchestration.md:176-180).
Watch for:
  - CODEX CONFINEMENT (§2.4, §8.4): built-in sandboxes read everything, write /tmp, run host commands; implement the
    A-1 gate (refuse read/edit modes, policy_violation, no spawn) and P1–P3 tests (P2/P3 use a fake HOME/CODEX_HOME
    with canaries; never read ~/.codex/sessions or auth.json); discover the bubblewrap permission-profile syntax;
  - host context: `codex debug prompt-input` showed skills/apps/multi-agent/plugins blocks; --disable multi_agent did
    not remove them; find the configuration that does (P3 must pass);
  - withhold OPENAI_API_KEY, CODEX_API_KEY, CODEX_ACCESS_TOKEN; --ephemeral; schema/-o files outside cwd and /tmp;
  - process-group kill (detached spawn, kill(-pid)); line-streaming parse with REQ-54 caps for both CLIs;
  - map Codex windows by window_minutes; used_percent/100; only the LAST token_count of a call;
  - rate-limit detection rules §8.5 (claude rejected event → kill and defer immediately), REQ-57 capture;
  - the claim's candidate LIMIT/prank cap must not be filled by excluded jobs (AC-32); keep advisory-lock semantics;
  - coding runs: reviewer providers (REQ-44), nested review signal (REQ-46), PR closed run_failed; release wait (REQ-47);
  - migration: enum ADD VALUE ordering, recreate AgentSuspendedReason after lifting, audit rows, leave legacy values;
  - maxTokensPerRun still suspends; budget_exceeded status stays;
  - Codex usage mapping and --output-schema strict subset (REQ-27) for every role schema;
  - real-CLI fixtures: ask the master to record them (stream-json claude, codex --json success/failure); do not make
    real model calls yourself.
Done when: typecheck, lint, test (with pnpm db:start), build pass; every route in §8.2 has integration tests incl.
  isolation and role cases; P1–P3 pass (P2/P3 skip only where codex is absent, with a message); the gate constant
  documented; EXPLAIN ANALYZE numbers for the claim reported.
```

```
Brief for: frontend-agent
Goal: Build the Usage page and every Phase 7 UI change from the UX spec, removing all dollar-limit UI, on the agreed
  contract from packages/shared (consume it, never change it).
Requirements: REQ-11..13, 15, 37..40, 51 (display), 55.
Acceptance criteria: AC-11, 12, 17 (copy), 27 (UI), 29, 30, 40, 43.
Files in scope: apps/web/src/app/(app)/budget → usage (page, loading, redirect), components/budget/* (replace),
  app/(app)/{page,agent-execution-panel}.tsx, app/(app)/approvals/page.tsx, settings section for plan approval,
  components/agents/*, components/projects/*, components/tasks/*, components/live/live-region.tsx,
  lib/{navigation,format,agent-status,agent-summary}.ts, lib/forms/agent-config.ts (provider from model),
  lib/actions/{agents,controls,organization-settings}.ts, lib/live/announcements.ts, lib/data/live-pages.ts, all their
  tests, e2e/{helpers,phase1-acceptance,phase2a-projects,phase2b-controls}.spec and new e2e/phase7-usage.spec.ts.
Decisions already made: UX spec 2026-10-11-phase7-ux.md (to come); /budget → 308 /usage keeping ?range; Viewers never
  call /usage/subscriptions; provider derived from the selected model; cost column "API-equivalent cost", "—"/"Not
  reported" for null; deferred run label; waiting note on tasks for every member.
Constraints: apps/web never imports @aico/database (overview.md:50); Server Actions validate with shared Zod schemas
  (overview.md:75); WCAG 2.2 AA, axe in both themes at 375 px; React text nodes for agent text; no fabricated data.
Watch for: historical audit entries with daily cost limit must still render (format.ts); legacy paused/blocked labels;
  utilization >100% bar capping with true text; stale-observation state computed from resetsAt vs now; refresh on
  run.cost live events only (no window live event); e2e flows built on the old limits must be rewritten, not deleted
  silently; the e2e for both faked providers incl. an exhausted window and a deferred run (spec:35).
Done when: typecheck, lint, test, build, e2e (axe) pass; every AC above has a test; no "daily cost limit" text remains
  outside legacy audit rendering.
```

```
Brief for: security-agent
REVIEW_BASE=feat/phase6-autonomous-delivery
Goal: Review Phase 7 for the new Codex trust boundary, the removal of budget enforcement, the host-scoped window data
  and the new route; confirm the confinement and context-isolation proofs.
Requirements to check: REQ-4..6 (removal leaves no bypass of maxTokensPerRun), REQ-18..20, 22, 24..26, 31, 34, 36, 56.
Acceptance criteria to verify: AC-5, 14, 16..19, 27, 44.
Files in scope: packages/agent-runtime/src/transports/{claude-cli,codex-cli,*stream*}.ts and tests;
  apps/worker/src/{transport,env,main}.ts; the window recorder; packages/orchestration/src/{queue,orchestrator}.ts
  deferral paths; apps/api/src/modules/usage/*; migration SQL; packages/shared contract changes.
Decisions already made: ADR 0018; A-1 gate until P2–P4 pass; windows Owner/Admin read-only, host-scoped.
Constraints: orchestration.md:105-132 (mandatory triggers: model-provider calls, sandboxing, secrets, budget
  enforcement, authorization); ADR 0007/0010/0013 confinement standard; overview.md:59-71.
Watch for (verified facts in analysis §2.4): codex `:read-only`/`:workspace` read outside the workspace; `:workspace`
  writes /tmp; shell commands run on the host; host skills/apps/plugins/multi-agent instructions enter the prompt;
  OPENAI_API_KEY/CODEX_API_KEY/CODEX_ACCESS_TOKEN switch billing; credential exfiltration via outputs visible to
  Viewers and other organizations (R-2); session persistence (--ephemeral); schema/-o file tampering via writable dirs;
  argv contents visible in /proc; telemetry/update calls; stored CLI fields limited to the strict schema (no account
  data); GET /usage/subscriptions role check and that it leaks no other org's agents; loop guard against signal
  misclassification; that removing dollar checks does not remove the maxTokensPerRun suspension path.
Done when: findings in the orchestration.md format; an explicit verdict on whether P2–P4 evidence suffices to lift A-1,
  and whether ADR 0010's host-execution invariant needs an owner-accepted amendment (Q3).
```

```
Brief for: performance-agent
REVIEW_BASE=feat/phase6-autonomous-delivery
Goal: Verify that the provider exclusion in the fair claim, the stream parsing of both CLIs and the reworked usage
  endpoints meet REQ-53/54 without regressions.
Requirements: REQ-42, 48, 51 (derived waitingFor cost), 53, 54, 37.
Acceptance criteria: AC-32, 42 (and AC-21 cap behaviour).
Files in scope: packages/orchestration/src/queue.ts (claimJobs, chooseFairJobs), orchestrator.ts startRun preflight;
  packages/agent-runtime/src/transports/* (stream parsers); apps/api/src/modules/usage/service.ts, the new
  subscriptions query, task/project read paths that derive waitingFor.
Decisions already made: exclusion in SQL before LIMIT/prank; ≤ 4 window rows; no live window event.
Constraints: ADR 0017 (advisory lock per queue, 1.3 ms baseline at 1,200 queued, F8 index note); backlog.md:105
  (LATERAL rewrite trigger); usage/service.ts:79-97 (two hash aggregates, perf F1); README pool sizing.
Watch for: the join Job→Task→Agent→AgentConfigVersion inside the ranking query (plan shape, no per-row subquery
  explosion); starvation when many jobs are excluded; thundering herd at reset (jitter 5–65 s vs WORKER_CONCURRENCY);
  stream memory for 2-hour coding runs (per-line 1 MiB, total 64 MiB); window upsert frequency (one per call per
  window; contention on two rows under concurrency 8); N+1 in waitingFor derivation.
Done when: EXPLAIN ANALYZE before/after at 1,200 and 12,000 queued jobs, memory profile of a large fixture stream,
  query counts per endpoint, findings in the orchestration.md format.
```

```
Brief for: accessibility-agent
REVIEW_BASE=feat/phase6-autonomous-delivery
Goal: Verify the Usage page, window cards, agent form model groups, waiting notes and moved plan-approval setting meet
  WCAG 2.2 AA in both themes and at 375/768/1280 px.
Requirements: REQ-38..40, 51, 55.
Acceptance criteria: AC-29, 30, 40, 43.
Files in scope: apps/web/src/app/(app)/usage/*, components replacing components/budget/*, agent-config-fields.tsx,
  task/run status components, the settings section with plan approval, e2e/phase7-usage.spec.ts.
Decisions already made: UX spec 2026-10-11-phase7-ux.md; times in UTC; windows hidden for Viewers.
Constraints: phase1 spec:113 target; axe WCAG A/AA scans in e2e; WCAG 2.2 SC 1.4.1 (use of colour), 1.4.3/1.4.11
  (contrast incl. bar fill vs track), 1.3.1 (progress semantics: role=progressbar or meter with aria-valuenow/
  valuetext, or text-only), 4.1.3 (status messages for exhausted/waiting), 2.4.6 headings, 1.4.10 reflow at 320 CSS px.
Watch for: >100% values (aria-valuenow vs max), stale state conveyed in text, optgroup labelling in the model select,
  the 308 redirect preserving focus/landmarks, live-region announcements replacing the budget ones (no chatter on
  idle pages), keyboard order of range tabs and cards.
Done when: findings in the orchestration.md format with axe output in both themes at 375 px, and a manual keyboard +
  screen-reader-name pass of the cards and form.
```

## 20. Open questions

```
Q1: When a subscription offers paid extra usage (Claude overage, Codex credits) after a window is full, should the platform stop and wait for the reset, or keep running on paid usage?
Why it matters: Claude reports "overageStatus allowed … nothing will be cut off" (§2.5); without --max-budget-usd, running on overage has no spend cap at all.
Options: (a) always wait at 100% (no paid usage by the platform); (b) continue on overage/credits and show it; (c) wait, unless the owner turns on a per-provider "allow extra usage" setting.
Recommended: (a). It matches "remove $ limits" plus "monitor my subscription" with no paid surprises; (c) can come later.
If unanswered: (a) (A-2).
Blocks: REQ-41 (exact rule), REQ-6 (risk acceptance), UX overage copy.

Q2: Which Codex models go in the catalog?
Why it matters: Only catalog models can be registered (isKnownModel); the spec lists 4, the owner's CLI lists 8.
Options: (a) all 8 slugs (gpt-6.1-sol, gpt-6-astra, gpt-6-sol, gpt-6-luna, gpt-5.6-sol, gpt-5.6-terra, gpt-5.6-luna, gpt-5.5); (b) the spec's 4; (c) 8 minus gpt-5.5 (older).
Recommended: (a), with labels from the CLI's display names, gpt-5.6-terra listed first as the configured default.
If unanswered: (a).
Blocks: REQ-14, AC-12.

Q3: If Codex can't be proven confined to the workspace (no reads of the home directory or credentials, no writes outside, no host access beyond its sandbox), what should agents on Codex be allowed to do?
Why it matters: Verified: Codex's built-in sandboxes read the whole disk and run shell commands on the host. Today's rule (ADR 0010) is that agent-written code never runs on the host, and Claude agents can't read outside their workspace.
Options: (a) Codex agents plan only (no code review or editing) until a proof passes; (b) run the Codex CLI inside rootless Podman with only the workspace mounted (more work, stronger isolation); (c) accept Codex's own landlock/bubblewrap sandbox as equivalent once its read access is restricted (needs an ADR 0010 amendment).
Recommended: (a) now, then (c) if P2–P4 pass; (b) if the restricted profile can't be made to work.
If unanswered: (a) (A-1).
Blocks: REQ-24, R3, AC-17/18; the Codex coding/review part of spec success criterion 3.

Q4: Projects currently paused because the old organization daily cost limit was reached: resume them automatically when the limits are removed, or leave them paused?
Why it matters: Auto-resume starts real model usage without an owner action.
Options: (a) leave paused, labelled "Paused by the removed daily cost limit", owner resumes; (b) resume all in the migration.
Recommended: (a). No surprise usage, and resume already works.
If unanswered: (a) (A-11).
Blocks: REQ-8, AC-8.

Q5: Should the Usage page show a subscription card for a provider only when this organization's agents use it, or whenever any organization on the host uses it?
Why it matters: The windows are shared by every organization on the host; the spec doesn't say which agents count.
Options: (a) this organization's non-archived agents; (b) any organization's agents on the host.
Recommended: (a). It doesn't reveal which providers other organizations use.
If unanswered: (a).
Blocks: REQ-36, AC-27.

Q6: May Viewers see that a task is waiting for a provider's window, with the reset time (but not the usage percentage)?
Why it matters: The spec hides windows from Viewers but also shows the waiting message on the task.
Options: (a) yes, provider, window name and reset time only; (b) Viewers see "Waiting for model capacity" without provider or time.
Recommended: (a). It explains why work isn't moving, and the percentages stay hidden.
If unanswered: (a) (A-7).
Blocks: REQ-51, AC-40.
```

## 21. Scope

- **In scope:** §5 REQ-1 to REQ-58. The Codex transport in full, with workspace modes behind the A-1 gate.
- **Out of scope** (do not build):
  - API-key billing and dollar budgets of any kind;
  - buying or showing credits and balances;
  - provider dashboards and undocumented account endpoints;
  - probing a provider without a run;
  - reading `~/.codex/sessions`, `auth.json` or `~/.claude` session files;
  - notifications;
  - per-organization logins;
  - other providers;
  - automatic fallback or routing between providers (spec:40);
  - a live window event across organizations;
  - per-model deferral (A-30).
- **Future work:**
  - lift A-1 after P2–P4 (Phase 7 follow-up);
  - per-model window tracking and deferral (Claude `seven_day_opus`/`sonnet`, Codex "for {model}");
  - a review-only resume to avoid rerunning the coding call after a deferral (backlog.md:99);
  - a host id column if a second worker host appears (A-31);
  - an optional "allow extra usage" per provider (Q1 c);
  - cost-record retention (backlog.md:33);
  - add Phase 7 to `docs/backlog.md`.

## 22. Sources read

`README.md`; `docs/architecture/overview.md`; `docs/architecture/agent-execution-contract.md`; `docs/backlog.md`; `.claude/orchestration.md`; `.claude/agents/requirements-analyst.md` (the brief); `docs/superpowers/specs/2026-10-11-phase7-subscription-usage-design.md`; `docs/decisions/0002`, `0007`, `0010`, `0013` (confinement sections), `0017`, `0018`.

Code: `packages/database/prisma/schema.prisma`; `packages/shared/src/{agents,orchestration}.ts`, `schemas/{usage,agents,organization,events}.ts` and greps of the rest; `packages/orchestration/src/{queue,budget,orchestrator}.ts` and greps of `control.ts`, `engineering.ts`, `quality/reviews.ts`, `release/reviews.ts`; `packages/agent-runtime/src/{types,money}.ts`, `transports/{claude-cli,envelope}.ts`, greps of `run-agent-task.ts`, `fake.ts`; `apps/worker/src/transport.ts` and greps of `env.ts`, `main.ts`; `apps/api/src/modules/usage/{routes,service}.ts`, `plugins/auth.ts`, greps of the organization, agents and tasks modules; `apps/web/src/app/(app)/{budget/page,page,agent-execution-panel}.tsx`, `approvals/page.tsx`, greps of components and e2e.

CLIs: `codex --help`, `codex exec --help`, `codex sandbox --help`, `codex features list`, `codex debug prompt-input` (with no model call), `codex sandbox` probes in scratch directories, strings of the codex 0.154.0 and claude 2.1.296 binaries, `claude --help`. No model call was made; `~/.codex/sessions` and `auth.json` were not read.
