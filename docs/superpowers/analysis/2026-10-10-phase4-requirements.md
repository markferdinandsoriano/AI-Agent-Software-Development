
# Requirements analysis: Phase 4, Autonomous Engineering

## 0. Status: READY WITH ASSUMPTIONS

Every gap is resolved with a labelled assumption (A-n) that follows the master's recommendation. Nothing is BLOCKED.

## 1. Goal
- **OBJ-1:** So that the owner gets working code without writing it, the FE, BE and UI/UX engineering tasks planned in Phase 3 run as agents. Their work reaches `main` only through a pull request whose install, build and test checks passed.
- **OBJ-2:** No agent-authored code ever runs on the worker host, and agents never touch tokens, `.git`, CI or dependency files.
- **OBJ-3:** The owner can see and audit the result on the Repositories and Pull Request pages: the repository, its branches, PRs, checks, logs and merge state.

## 2. Evidence and current behaviour (path:line)

| # | Fact | Consequence for Phase 4 |
|---|---|---|
| E1 | `buildClaudeArgs` hard-codes `--tools ""` and takes no cwd or tool options (`packages/agent-runtime/src/transports/claude-cli.ts:30-48`). Each call gets an empty `mkdtemp` cwd that is then deleted (`:88-93`). `GenerateRequest` has no workspace field (`types.ts`). | The transport needs a tool-using mode with a caller-owned cwd. |
| E2 | `runAgentTask` allows at most 2 model calls, one of them corrective (`run-agent-task.ts:41`). The corrective prompt only carries schema issues. | Guardrail and check failures need a way into the corrective call. |
| E3 | `createEngineeringTasks` creates every engineering task as `blocked` with no agent and no schema (`packages/orchestration/src/workflow.ts:246-270`). | This must become: assign an agent, set the schema, then `awaiting_approval` or `pending`. |
| E4 | `decideApproval` moves **every** `awaiting_approval` task of the project (`control.ts:285,319`). `approvalSchema.payload` accepts only `projectPlanPayloadSchema` (`packages/shared/src/schemas/approvals.ts:33`). `APPROVAL_KINDS = ['project_plan']` (`orchestration.ts:110`), and the Prisma enum matches. | Approval decisions must be scoped per approval, and the payload must allow a second kind. |
| E5 | The partial unique index on pending approvals covers `(subjectType, subjectId, kind)` (`schema.prisma:515`). | A `technical_plan` approval can coexist with a project_plan approval, so the approve step must be scoped by approval. |
| E6 | `resolveProject` treats a `blocked` dependency as unsatisfiable (`workflow.ts:289,324`). | An FE task that depends on a QA or SECURITY task (blocked `_phase_5`) would be blocked and **fail the project**. |
| E7 | `deriveProjectStatus` counts `LATER_PHASE_BLOCKED_REASONS` as complete (`project-status.ts`, `orchestration.ts:54`). | Phase 3 projects that already finished are `completed` with `_phase_4` rows. |
| E8 | `buildHandoff` passes only the artifacts of succeeded **dependencies** (`orchestrator.ts:600`). It labels the parent's output "CEO plan" (`:617-618`). | The parent of an engineering task is the Eng Lead, so the technical plan is **not** passed and the summary label is wrong. |
| E9 | `runTimeoutMsFor` defines two deadlines only: planning roles get 900 s, everything else 300 s (`orchestrator.ts:280`). The env maximum is 3600 s (`apps/worker/src/env.ts`). | A coding run needs its own deadline. |
| E10 | Store keys must match `artifact/<uuid>.json` (`packages/artifact-store/src/index.ts:84`). `MAX_ARTIFACT_OBJECT_BYTES` is 256 KB (`:36`). `artifacts:gc` deletes any object with no `Artifact` row (`apps/worker/src/artifacts-gc.ts:41`). | Check logs stored there would be swept within 24 h. |
| E11 | Live events come only from triggers on Project, Task, AgentRun, Approval, CostRecord, Agent and Artifact (`migrations/20261010083000_phase2b_live_event_triggers`). `LIVE_EVENT_TYPES` is in `packages/shared/src/schemas/events.ts:9`. | The new tables need triggers and event types. |
| E12 | The Repositories nav entry is `availableInPhase: '4'` and its summary says "GitHub" (`apps/web/src/lib/navigation.ts:33`). | Make it available and fix the copy. |
| E13 | The worker hard-exits 20 s after a shutdown signal (`apps/worker/src/main.ts:57`). `WORKER_CONCURRENCY` is at most 8, default 2 (`env.ts:15`). | Containers must be killed within that window. |
| E14 | The e2e worker uses the fake transport, and the repo `.env` is not loaded (`apps/web/playwright.config.ts`). CI runs the gates plus `pnpm e2e` (`.github/workflows/ci.yml:22-35`). | The fake transport must write files, and CI may not have Podman. |
| E15 | `phase3-contract.test.ts:53` asserts that `design_spec` is rejected. `ARTIFACT_KINDS` holds 3 kinds (`orchestration.ts:157`). `ArtifactRef` in agent-runtime already lists `design_spec` and `code_change`. | The contract test must change. |
| E16 | The fake Eng Lead fixture has 5 tasks: design-ui (UI_UX), api (BACKEND), web (FRONTEND, depends on design-ui and api), security-review and qa (`packages/agent-runtime/src/transports/fake.ts:137-185`). | This is the e2e and integration graph. |
| E17 | Plan approval is gated by `requirePlanApproval`, default `true` (`schema.prisma:143`). No approval is created when nothing is runnable (2B A-10). | The technical-plan approval follows the same rules. |

## 3. Lens findings
- **Business analyst.** New actors: the UI_UX, FRONTEND and BACKEND agents, and the orchestrator acting as committer and merger. The flow becomes: plan approval → BA → PM → Eng Lead → **technical-plan approval** → UI/UX design spec → FE/BE coding → PR → checks → merge in dependency order.
- **Business consultant.** Most of the value is real merged code with green checks. MUST: local provider, fake and podman runners, auto-merge. SHOULD: GitHub driver with one manual run. WON'T: dependency changes or human code review.
- **Data analyst.** Measures per project:
  - PRs opened and merged;
  - check pass rate on the first try vs after the corrective call;
  - attempts per task;
  - cost and duration per coding run;
  - merge-conflict reruns.

  All of these come from `CheckRun`, `PullRequest`, `AgentRun` and `CostRecord` rows. Cost is always transport-reported.
- **Data scientist.** Not applicable: nothing is ranked or scored.
- **Data engineer.** New org-scoped tables: `Repository`, `PullRequest`, and `CheckRun` (append-only by trigger). New enum values. NOTIFY triggers. No backfill of existing rows (A-3). The merge lease is serialized per repository.
- **Solutions architect.** New `packages/execution-sandbox` and `packages/git-provider`, used only by the worker and orchestration. The API stays database- and store-only. The runtime and transport are extended rather than forked (A-6).

## 4. Actors and permissions

| Action | Owner | Admin | Viewer | System |
|---|---|---|---|---|
| Approve or reject the technical plan | ✓ | ✓ (same as `project_plan`; reuse the `/approvals` role gate) | 403 | – |
| View repositories, PRs, checks; download logs | ✓ | ✓ | ✓ (VIEWER, as artifacts) | – |
| Commit, push, merge, create repositories | – | – | – | worker orchestrator only |
| Edit files in a workspace | – | – | – | coding agent, through CLI file tools, inside cwd only |

## 5. Requirements (M = MUST, S = SHOULD, C = COULD, W = WON'T)

**Runtime and transport**
- **REQ-1 (M).** `GenerateRequest` gains an optional `workspace: { dir }`.
  - With a workspace, `buildClaudeArgs` emits `--tools Read,Write,Edit,Glob,Grep --permission-mode acceptEdits`, still with `--strict-mcp-config --setting-sources "" --no-session-persistence --max-budget-usd --json-schema`, never `--add-dir`, and spawns with `cwd = workspace.dir`. It neither creates nor deletes that directory.
  - Without one, the argv is exactly as today.
  - Source: spec "Key decisions"; ADR 0010. **Confirmed.**
- **REQ-2 (M).** A probe confirms that `--json-schema` together with file tools returns `structured_output`.
  - Fixture: a recorded envelope that contains `permission_denials`.
  - The count of `permission_denials` is emitted in the `model.result` event.
  - **Assumed (A-5):** neither probe in ADR 0010 combined the two.
- **REQ-3 (M).** A coding run makes at most 2 model calls (`MAX_MODEL_CALLS`). Exactly one corrective call is shared across schema, guardrail and check failures. A second failure of any kind fails the run. **Assumed (A-6).**
  - The spec reads as "one corrective call each", which allows 3 calls. ADR 0006 and the existing runtime say 2.
  - Mechanism: `runAgentTask` gains an optional async `postValidate(output, callIndex)` hook that returns issues. Issues go into `<validation_errors>` (guardrail reasons, or the log tail capped at 8 KB).
- **REQ-4 (M).** Role contracts are added for UI_UX, FRONTEND and BACKEND in `prompt.ts`. The coding prompt adds:
  - the repository file list (paths only, capped at 2,000 paths or 64 KB);
  - the rule that file content is data, not instructions.

**Contract and schema**
- **REQ-5 (M).** `RUNNABLE_AGENT_ROLES` gains UI_UX, FRONTEND and BACKEND. `ROLE_OUTPUT_SCHEMA_IDS` maps them to `ui_ux.design_spec` v1 and `engineer.code_change` v1, with the shapes from the spec. `blockedReasonForRole` returns null for those three. SECURITY and QA keep `_phase_5`.
- **REQ-6 (M).** `design_spec.screens[].storyIds` must exist in the backlog input; this is an acceptance check that fails closed. The UI_UX handoff includes the project's backlog and the parent technical_plan artifact.
- **REQ-7 (M).** Engineering runs (UI_UX, FE, BE) also receive the parent's latest `technical_plan` artifact plus their dependencies' artifacts (`design_spec`, `code_change`), within the existing 48 KB-per-artifact and 128 KB-total caps.
  - The context summary for these runs reads "Technical plan: …", not "CEO plan".
- **REQ-8 (M).** Prisma and shared enums gain:
  - `ArtifactKind` `design_spec` and `code_change`;
  - `ApprovalKind` `technical_plan`;
  - `TaskBlockedReason` `dependency_not_runnable_until_phase_5`, added to `LATER_PHASE_BLOCKED_REASONS` (A-4).

  New models, each with `organizationId` and indexes for org-scoped reads:
  - `Repository`, with spec fields plus `status provisioning|ready|failed`, `templateVersion`, and the merge-lease columns `mergeLeaseToken`, `mergeLeaseExpiresAt` (A-8, A-10);
  - `PullRequest`, with spec fields plus `attempt`, `diffStats Json` (per file, at most 60 files), `closedAt`;
  - `CheckRun`, append-only by trigger, with spec fields plus `logSha256`, `logSizeBytes`.
  - Task gains no `pullRequestId` or `branch`: both are derived from the latest PR by `taskId`, indexed (A-9).

**Approval**
- **REQ-9 (M).** On Eng Lead success, `createEngineeringTasks`:
  - assigns the oldest eligible agent per runnable role and sets the output schema;
  - creates tasks with no agent as `blocked no_eligible_agent`, and SECURITY/QA as `_phase_5`;
  - when `requirePlanApproval` is on and at least one task is runnable, puts runnable tasks in `awaiting_approval` behind one `technical_plan` approval (A-2);
  - otherwise makes them `pending`.

  The payload is `{ summary, technicalPlanArtifactId, tasks[{ taskId, key, title, role, objective, acceptanceCriteria, dependsOn, estimate, traceIds, runnable }] }`.
- **REQ-10 (M).** `decideApproval` only moves the tasks listed in **that** approval's payload. Reject → `cancelled plan_rejected`; approve → `pending`. `approvalSchema.payload` becomes a union discriminated by `kind`.
- **REQ-11 (M).** A pending task whose dependency is blocked with a later-phase reason becomes blocked `dependency_not_runnable_until_phase_5` (later-phase, counts as complete). Other blocked or failed dependencies are unchanged (`dependency_not_satisfiable`).

**Sandbox**
- **REQ-12 (M).** `packages/execution-sandbox` exports `SandboxRunner.run({ step, workspaceDir, runId, signal, timeoutMs })`, returning `{ status, exitCode, durationMs, log (capped at 256 KB minus a margin; head+tail) }`. It has two drivers:
  - **`podman`:** argv only, no shell. Flags:
    - `--rm --read-only --tmpfs /tmp:rw,size=…`;
    - `--user 1000:1000 --userns=keep-id:uid=1000,gid=1000` (A-11);
    - `--cap-drop=all --security-opt no-new-privileges`;
    - `--memory=1g --memory-swap=1g --cpus=2 --pids-limit=512`;
    - `--network=none` for build and test, and the default network for install only;
    - `--name aico-<runId>-<step> --label aico.managed=1 --label aico.run=<runId>`;
    - `--timeout <s>`, plus a node-side kill;
    - `-v <workspace>:/workspace -w /workspace`;
    - `-e HOME=/tmp -e npm_config_cache=/tmp/.npm`;
    - no host env, no tokens;
    - the image is used by its resolved digest.

    Steps: `npm ci --ignore-scripts`, `npm run build`, `npm test`.
  - **`fake`:** scripted pass or fail, deterministic; refused when `NODE_ENV=production`.
- **REQ-13 (M).** At worker start, the podman driver:
  - checks `podman --version`;
  - resolves the image digest, pulling the image once if it is missing;
  - kills and removes containers labelled `aico.managed` whose run is not `running`;
  - fails fast with a clear message if any of this fails.

  `WORKER_SANDBOX_DRIVER` defaults to `fake` under `NODE_ENV=test` and to `podman` otherwise. `WORKER_SANDBOX_IMAGE` defaults to `docker.io/library/node:24-alpine`.
- **REQ-14 (M).** On abort (cancel heartbeat, shutdown or timeout):
  - the CLI gets SIGTERM, then SIGKILL;
  - the container gets `podman kill`, then `rm -f`;
  - the workspace is deleted in `finally`.

  The worker-start sweep deletes leftover `.data/workspaces/*` whose run is not `running`.

**Git provider**
- **REQ-15 (M).** `packages/git-provider` defines the `GitProvider` interface. Git runs as a subprocess with an argument array and a fixed env, plus `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.allow=never -c protocol.file.allow=user` (A-12) and explicit `user.name`/`user.email` for "AI Company Bot".
  - The **git dir is kept outside the agent workspace** (`--separate-git-dir` under `.data/gitdirs/<runId>`), so neither the agent's file tools nor the container can modify `.git`.
- **REQ-16 (M).** The `local` driver keeps bare repositories in `WORKER_GIT_REPOS_DIR` (default `<repo>/.data/repos`). A `pre-receive` hook refuses every push to `refs/heads/main`.
  - The merge updates `main` only with `git update-ref refs/heads/main <new> <expectedOld>`, a compare-and-swap that bypasses hooks.
  - PRs and checks are database rows.
- **REQ-17 (S).** The `github` driver uses REST with `GITHUB_TOKEN` and `GITHUB_OWNER` from the worker env only.
  - It creates the repository and pushes the template.
  - It applies branch protection on `main`: PR required, required status `aico/checks`. If protection cannot be applied (for example 403 on a free private repository), provisioning **fails closed** (A-13).
  - It publishes the commit status, and merges with `PUT …/merge` using `merge_method: squash` and `sha: headSha`.
  - The token reaches git only through `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` env entries (`http.extraHeader`). It never appears in argv, a remote URL or `.git/config`, and is never logged.
  - Env validation refuses `WORKER_GIT_PROVIDER=github` without `GITHUB_TOKEN` and `GITHUB_OWNER`, and refuses `github` under `NODE_ENV=test`.
- **REQ-18 (M).** The project template lives at `packages/git-provider/template/`, versioned by `TEMPLATE_VERSION`, which is recorded on `Repository.templateVersion`.
  - Contents: npm workspaces, TypeScript, `api/` (Fastify), `web/` (Vite + React), Vitest, `package-lock.json`, `.gitignore` (with `node_modules`, `dist`), and `.github/workflows/ci.yml`.
  - It is excluded from the monorepo's eslint, tsc, vitest, turbo and pnpm-workspace globs.
  - It must pass install, build and test as committed (A-7).

**Engineering run**
- **REQ-19 (M).** The engineering run follows the spec's "Engineering run" steps 1–6 with these specifics:
  - **Repository provisioning.** The first coding run for a project inserts `Repository(status=provisioning)`; the unique `projectId` serializes concurrent first runs. It then creates the repository and marks it `ready`. Provisioning is idempotent after a crash: an existing bare repository with the template commit is adopted (A-8).
  - **Branch** `task/<delegationKey>-<attempt>`, where the attempt is the run attempt.
  - **Guardrails** run on the working-tree diff against `main`. Rejected:
    - protected paths: `.github/**`, any `.git` entry, `.gitmodules`, `.gitattributes`, `**/package.json`, `package-lock.json`, `npm-shrinkwrap.json`, `.npmrc`, `.yarnrc*`, `pnpm-*`, `CLAUDE.md`, `.claude/**`, `.mcp.json`;
    - symlinks;
    - files over 1 MB;
    - more than 60 files;
    - more than 400 KB changed;
    - an empty diff;
    - path traversal or non-UTF-8 paths.
  - **Diff and stats** are computed by the orchestrator, never taken from the agent's claim.
  - **Commit before install.** The pushed SHA is the commit; container writes are never committed.
- **REQ-20 (M).** The PR body (task, trace ids, agent summary, check results) is rendered as plain text and capped at 16 KB. Logs go to the artifact store under the new key family `org/<o>/project/<p>/check-log/<checkRunId>.log`. They are sha256-verified on read, and `artifacts:gc` treats `CheckRun.logKey` as referenced (A-14).
- **REQ-21 (M).** The merge runs under a per-repository merge lease (DB columns, renewed by heartbeat, expiry recovers a crash; A-10). With the lease held:
  1. fetch `main`;
  2. rebase;
  3. if `main` moved, rerun install, build and test on the rebased head (new CheckRuns, new `headSha`);
  4. squash, then compare-and-swap `main` (local) or call the merge API with `sha` (github);
  5. record `mergedSha`, mark the task `succeeded`, release the lease.

  Every squash commit carries the trailer `AICO-Task: <taskId>`. On retry after a crash, a trailer already on `main`, or a PR already merged on GitHub, means "already merged": record it and succeed without re-merging.
- **REQ-22 (M).** A rebase conflict:
  - marks the PR `closed`;
  - fails the attempt as retryable (`tool_error`) so it reruns from fresh `main`, consuming an attempt (A-15).

  A failed check after the corrective call fails the run as retryable (`tool_error`). Guardrail failure after the corrective call fails as `validation_error`, not retryable.
- **REQ-23 (M).** Timeouts:
  - `WORKER_CODING_RUN_TIMEOUT_SECONDS` (default 3600, maximum 3600) is the whole-run deadline;
  - each model call gets the remaining time, capped by `WORKER_CODING_CALL_TIMEOUT_SECONDS` (default 900);
  - each sandbox step has its own limit, `WORKER_SANDBOX_STEP_TIMEOUT_SECONDS` (default 300).

  UI_UX runs use the planning deadline.
- **REQ-24 (M).** Pause: no new run starts, and an in-flight run finishes, including its merge. Cancel:
  - aborts the run (REQ-14);
  - closes the project's open PRs (best effort on GitHub);
  - after a successful `update-ref` or merge API call, records the merge as truth and does not undo it.

  When a run is aborted and its PR is not yet merged, the PR is marked `closed` on the abort.
- **REQ-25 (M).** Failures of the GitHub API:
  - 5xx, network errors and rate limits (`403`/`429` with `retry-after` or `x-ratelimit-remaining: 0`) are retryable `tool_error`s with backoff;
  - 401, 403 (permissions) and 404 are non-retryable `tool_error`s with a user-safe message;
  - no response body containing the token is ever stored.

**Live events, API, web**
- **REQ-26 (M).** NOTIFY triggers emit:
  - `repository.status` (insert or status change);
  - `pull_request.status` (insert or status change);
  - `check_run.created`.

  Payloads are ids and statuses only. The three types are added to `LIVE_EVENT_TYPES`.
- **REQ-27 (M).** New routes, all role VIEWER, org-scoped, with a cross-org 404 and Zod response schemas in `packages/shared`:
  - `GET /repositories` (cursor, 50 per page);
  - `GET /repositories/:id`;
  - `GET /pull-requests/:id`;
  - `GET /check-runs/:id/log`, served as `text/plain; charset=utf-8` with `nosniff` and `Content-Disposition: attachment`, and 500 `ARTIFACT_UNAVAILABLE` on a sha mismatch.

  All of them join the isolation, viewer and read sweeps.
- **REQ-28 (M).** Web:
  - Repositories becomes available in the nav, with summary copy that is not GitHub-specific.
  - `/repositories`, `/repositories/[id]` and `/pull-requests/[id]` pages.
  - The project detail shows each engineering task's branch, PR link, check status and merge state.
  - A technical-plan approval card appears on Approvals and on the project page.
  - The Artifacts page renders `design_spec` and `code_change`, with Markdown export.
  - Agent text is rendered as text, with the AI caveat.
- **REQ-29 (M).** The fake transport, given a workspace, writes deterministic fixture files for FE and BE: a source file plus a test file, inside the workspace only. For the corrective call it can be scripted to produce a protected-path or empty diff (test knobs only).
- **REQ-30 (S).** e2e uses its own isolated `WORKER_GIT_REPOS_DIR`, `WORKER_WORKSPACE_DIR` and artifact directory, all reset by the e2e reset script.
- **REQ-31 (C).** `WORKER_SANDBOX_CONCURRENCY` (default 2) caps concurrent containers with a semaphore.
- **REQ-32 (W).** Agents adding dependencies, security and QA gates, multi-repository projects, a GitHub App, merge queues, human review.

## 6. Business rules

**What happens to an engineering task when the Eng Lead succeeds (REQ-9, REQ-11)**

| Role | Eligible agent | requirePlanApproval and ≥1 runnable | Result |
|---|---|---|---|
| UI_UX, FE, BE | yes | yes | `awaiting_approval` plus a `technical_plan` approval |
| UI_UX, FE, BE | yes | no | `pending` |
| UI_UX, FE, BE | no | – | blocked `no_eligible_agent` (counts as failed) |
| SECURITY, QA | – | – | blocked `role_not_runnable_until_phase_5` |
| any pending task whose dependency is blocked `_phase_5` or `dependency_not_runnable_until_phase_5` | – | – | blocked `dependency_not_runnable_until_phase_5` (counts as complete) |

**When a pull request may merge (REQ-21):** checks passed on the head, every dependency task `succeeded` (merged), the merge lease is held, and the branch is rebased on the current `main`. If any of these is false, it does not merge.

## 7. Flow and state model
- **Task:** `awaiting_approval` → `pending` → `queued` → `running` → `succeeded`. `succeeded` means **merged**.
  - Retryable failures go back to `queued`; failures past the attempt limit end `failed`.
  - The state machine itself is unchanged.
- **PullRequest:** `open` → `merged | closed`.
- **Repository:** `provisioning` → `ready | failed`.
- **CheckRun:** append-only, with status `passed | failed | timed_out | error`.
- **Run phases,** emitted as agent events (all in `AGENT_EVENT_TYPES`): `workspace.prepared`, `diff.rejected`, `commit.created`, `check.finished`, `pr.opened`, `merge.finished`, `merge.conflict`.

## 8. Data requirements
- **Sources of truth:** git is the source for code. PostgreSQL holds PR, check and repository state, read by the API. The store holds logs and artifacts.
- **Migrations:**
  - enum values (separate migration, as in Phase 3);
  - tables;
  - append-only trigger on `CheckRun`;
  - NOTIFY triggers;
  - indexes `(organizationId, id)`, `PullRequest(repositoryId, id)`, `PullRequest(taskId)`, `CheckRun(pullRequestId, id)`.
- **Existing rows:** no backfill (A-3).

## 9. Non-functional requirements
- **Security:** REQ-1, REQ-12, REQ-15–REQ-20 (mandatory review).
- **Reliability:** idempotent merge (trailer or CAS), lease recovery, cleanup sweeps.
- **Performance:**
  - the PR list is paginated;
  - the repository detail is capped at 100 PRs per page;
  - the log route streams at most 256 KB;
  - each container is capped at 1 GB RAM and 2 CPUs.
- **Accessibility:** WCAG 2.1 AA with axe on the new pages, at phone and desktop sizes.
- **Cost:** each coding call is capped by `--max-budget-usd`, using the run budget rules unchanged. The manual run records cost and duration.
- **Observability:** each step is an event. `permission_denials` is counted. Logs are kept per check.

## 10. Edge cases

| Case | Required behaviour |
|---|---|
| Rebase conflict | PR `closed`; retryable attempt from fresh `main` (REQ-22). |
| Flaky check | No automatic re-run inside a run. The corrective call, then the attempt retry, absorb it. Each check is recorded. |
| Empty diff | Guardrail rejection, then corrective call, then `validation_error`. |
| Edit to a protected path, a symlink, or `.git` | Rejected before commit. `.git` is unreachable anyway, because the git dir lives outside the workspace. |
| Cancel while a container runs | `podman kill`; workspace deleted; PR closed; run `cancelled`; project `cancelled` once nothing runs. |
| Worker crash during merge | The lease expires. The retry detects the trailer or merged state and records it. With CAS there is no double merge. |
| Worker crash mid-container | Start-up sweep kills `aico.managed` containers and deletes orphan workspaces. |
| GitHub 5xx or rate limit | Retryable `tool_error` with backoff. |
| GitHub 401/403/404 | Non-retryable, with a clear message. |
| GitHub driver with no token | The worker refuses to start (env validation). |
| Branch protection unavailable | Provisioning fails closed (A-13). |
| Two first runs on one project | The unique `Repository.projectId` lets one provision; the other waits or retries. |
| Parallel sibling merges | Serialized by the merge lease. The second rebases and reruns its checks. |
| Dependency on SECURITY or QA | `dependency_not_runnable_until_phase_5` (REQ-11). |
| No FE, BE or UI_UX agent | `no_eligible_agent`; project fails. Phase 3 e2e and tests must register these agents or update expectations. |
| `technical_plan` rejected | Tasks `plan_rejected`; project completes. |
| Paused during a merge | The in-flight run finishes. |
| Pre-Phase-4 projects | Untouched (A-3). |
| Another organization's PR, check or repository id | 404. |
| Viewer | Read OK; no mutation routes are added. |
| Log over the cap | Head+tail kept, with a truncation marker. |
| Agent text with `<script>` or ANSI codes in logs or the PR body | Rendered as text; attachment download; `nosniff`. |
| `npm ci` needs network but the registry is down | Install `error`, retryable. |
| Disk fills | The `finally` deletes; the sweep deletes. Documented as a risk. |

## 11. Acceptance criteria (Given / When / Then; each traces to its REQ)
- **AC-1 (REQ-1).** Given a request with a workspace, when the argv is built, then it contains `--tools Read,Write,Edit,Glob,Grep`, `--permission-mode acceptEdits`, `--strict-mcp-config`, `--setting-sources ""` and `--json-schema`; it contains no `--add-dir` and no `""` tools value; and the spawn cwd is the workspace. Without a workspace, the argv equals today's byte for byte.
- **AC-2 (REQ-2).** Given the recorded tools envelope, when it is parsed, then `structured_output` is returned and `permission_denials` is counted in the event.
- **AC-3 (REQ-3).** Given an output that is schema-valid but fails guardrails, then exactly one corrective call carries the reasons. If the corrected output fails again, the run fails `validation_error` with 2 cost records.
- **AC-4 (REQ-5, 9).** Given the fake Eng Lead with `requirePlanApproval` on and UI, FE and BE agents registered, when the Eng Lead succeeds, then design-ui, api and web are `awaiting_approval` with one pending `technical_plan` approval whose payload lists all 5 tasks; security-review and qa are blocked `_phase_5`.
- **AC-5 (REQ-10).** When an Admin approves the technical plan, then only the payload's tasks become `pending`. Reject leaves them `cancelled plan_rejected`, and the project completes. A Viewer gets 403. Another organization's approval returns 404.
- **AC-6 (REQ-11).** Given a FE task that depends on a QA task, then the FE task is blocked `dependency_not_runnable_until_phase_5`, and the project can complete.
- **AC-7 (REQ-6, 7).** The UI_UX handoff contains the backlog and technical plan artifacts. A `storyId` not in the backlog triggers the corrective call. FE and BE handoffs include the `technical_plan` and the `design_spec` of their dependency.
- **AC-8 (REQ-12).** The podman argument builder includes every isolation flag listed in REQ-12. Build and test use `--network=none`; install does not.
- **AC-9 (REQ-12–14), integration, skipped with a message when Podman is absent.** On a fixture repository with no dependencies:
  - install, build and test pass;
  - a failing test gives `failed` with its exit code;
  - a sleep step gives `timed_out` and leaves no container;
  - outbound network in the build step fails;
  - an abort kills the container;
  - the workspace is deletable by the host user afterwards.
- **AC-10 (REQ-15, 16), integration.** With the local provider: clone, branch, commit, push, PR row, rebase, squash and CAS merge all work. A direct `git push` to `main` is refused by the hook. A hook placed in the workspace never runs. The git dir is not inside the workspace.
- **AC-11 (REQ-19).** Each guardrail case is rejected with its reason: a protected path, `CLAUDE.md`, a symlink, a 1.1 MB file, 61 files, more than 400 KB changed, an empty diff, `../` traversal.
- **AC-12 (REQ-19–21), integration on fake transport + local provider + fake runner.**
  - design-ui succeeds with a `design_spec` artifact;
  - api and web each open a PR with 3 passed CheckRuns and merge in dependency order (web after api and design-ui);
  - `main` contains both squash commits with trailers;
  - all three tasks are `succeeded`;
  - the project is `completed`;
  - no workspace is left behind.
- **AC-13 (REQ-21, 22).** Given two sibling PRs touching the same line, the second hits a conflict: its PR is `closed`, the attempt is retried, and it merges on the next attempt. Given a simulated crash after the CAS, the retry records the merge without a second commit.
- **AC-14 (REQ-24).** When a project is cancelled during a fake-runner step, the step is aborted, the PR closed, the workspace deleted, and the project ends `cancelled`.
- **AC-15 (REQ-17, 25).** Mocked GitHub fetch:
  - every request has the expected shape;
  - 429 with `retry-after` gives a retryable `tool_error`;
  - 401 gives a non-retryable `tool_error`;
  - a 403 on protection makes provisioning fail;
  - the token appears in no argv, URL, log line or event.
- **AC-16 (REQ-17).** Env validation: `github` without the token is refused; `fake` sandbox or transport is refused in production; `github` is refused under test.
- **AC-17 (REQ-20, 27).** `GET /check-runs/:id/log` returns `text/plain` with `nosniff` and an attachment. A tampered log gives 500 `ARTIFACT_UNAVAILABLE`. Cross-org gives 404. The sweeps cover all 4 routes.
- **AC-18 (REQ-26).** Inserting or updating PR, CheckRun or Repository rows emits the three events with ids only.
- **AC-19 (REQ-28, 29), e2e.** Register CEO, BA, PM, Eng Lead, UI, FE and BE agents. Submit a brief and approve the plan. After the Eng Lead runs, approve the technical plan. Then:
  - the design spec appears on Artifacts;
  - both PRs are merged;
  - the Repositories page lists one repository with 2 merged PRs;
  - the PR page shows 3 passed checks, a log download, diff stats and the agent summary with the AI caveat;
  - the project detail shows the branch, PR and merge state;
  - axe has no AA violations on the new pages;
  - the mobile PR page has no horizontal scroll.
- **AC-20 (REQ-14, 13).** Worker start removes stale `aico.managed` containers (integration, Podman) and stale workspaces (unit or integration).
- **AC-21 (REQ-18).** The template passes install, build and test in the podman runner (integration; skipped without Podman or network). Repository lint, typecheck and test ignore the template.
- **AC-22.** Manual: a real `claude-cli` (haiku) run with real Podman and the GitHub driver against a throwaway repository. Cost, duration and PR links are recorded in `docs/backlog.md`.

**Test scenarios** (H = happy path, N = negative, P = permission, E = edge)

| TS | AC | Level | Type |
|---|---|---|---|
| TS-1 | AC-1, 2 | unit (claude-cli.test) | H/N |
| TS-2 | AC-3 | unit (run-agent-task) | N |
| TS-3 | AC-4, 5, 6 | orchestration integration | H/P/E |
| TS-4 | AC-7 | orchestration integration | H/N |
| TS-5 | AC-8 | unit | H |
| TS-6 | AC-9, 20, 21 | sandbox integration (skip without podman) | H/N/E |
| TS-7 | AC-10 | git-provider integration | H/N |
| TS-8 | AC-11 | unit | N |
| TS-9 | AC-12, 13, 14 | orchestration integration | H/E |
| TS-10 | AC-15, 16 | unit | N |
| TS-11 | AC-17, 18 | API integration and DB trigger | P/N |
| TS-12 | AC-19 | e2e (desktop and mobile, axe) | H |
| TS-13 | AC-22 | manual | H |

**Traceability:** OBJ-1 → REQ-1–11, 19–24, 29 → AC-1–7, 12–14, 19. OBJ-2 → REQ-12–20, 25 → AC-8–11, 15–17, 20–21. OBJ-3 → REQ-26–28 → AC-17–19.

## 12. API inventory

| Route | Status | Tests |
|---|---|---|
| `GET /approvals`, `POST /approvals/:id/approve` and `/reject` | exist (`apps/api/src/modules/approvals/routes.ts`); payload union needed | `approvals.test.ts`; add technical_plan cases |
| `GET /artifacts`, `/artifacts/:id`, Markdown export | exist; new kinds and renderers needed (`modules/artifacts/markdown.ts`) | `artifacts.test.ts`; add kinds |
| `GET /projects/:id`, `/tasks` | exist; lack branch, PR status, check summary and merge state per task | extend tests |
| `GET /repositories`, `/repositories/:id`, `/pull-requests/:id`, `/check-runs/:id/log` | **missing**, new module `modules/repositories` | new tests plus `isolation.test.ts` sweeps |
| SSE `/events` | exists; three new types | extend events test |

## 14. Success measures
- AC-12 and AC-19 are green.
- The manual run produces a merged PR on GitHub with `aico/checks` green; its cost is recorded.
- No agent-authored file executes on the host. Evidence: AC-10's hook test, plus the security review.

## 15. Dependencies, conflicts, change impact

**Dependencies**
- Podman 4.9.3: ready locally. On CI it is unknown, so tests skip.
- git 2.43: ready.
- `node:24-alpine`: pulled.
- A throwaway GitHub owner and token: the owner provides these for the manual run only.

**Conflicts, each with its resolution**

| Topic | Spec says | Conflicts with | Resolution |
|---|---|---|---|
| Corrective calls | One per failure kind (up to 3 calls) | ADR 0006 and `MAX_MODEL_CALLS = 2` | 2 calls (A-6) |
| Check logs | Stored "as artifacts" | Artifact rows need an agent, a kind and `.json`; gc would sweep them | New key family, referenced by CheckRun (A-14) |
| Task columns | Task gains `pullRequestId` and `branch` | PR already has `taskId`; several PRs per task across attempts | Derive instead (A-9) |
| Merge condition | Merge when "dependencies are merged" | Dependents only start after their dependencies succeed | The check is kept as a guard |
| Workspace location | `.data/workspaces` inside the repo tree | CLI memory discovery walks parent directories | Re-probe with cwd there (A-5). The protected paths include `CLAUDE.md` and `.claude/**`. |
| Architecture docs | Overview says "GitHub App"; ADR 0011 uses a token | Docs disagree | The master updates `docs/architecture/overview.md`: module table, dependency rules for the two new packages, and Phase 4 lines |

**Change impact**
- Phase 3 e2e (`phase3-planning.spec.ts`) and `planning.test.ts` expect a project to complete after the Eng Lead. With approval on, it now waits for the technical plan, so tests must register agents and set approvals explicitly (as 2B A-21 did).
- `phase3-contract.test.ts:53` must change.
- The approvals web components (`components/approvals/plan-details.tsx`, `approval-actions.tsx`) must handle the new kind.
- The `[section]` placeholder is no longer used for Repositories.

## 16. Glossary
- **Workspace:** the per-run checkout the agent edits (`.data/workspaces/<runId>`).
- **Git dir:** that checkout's `.git` directory, kept outside the workspace.
- **Repository:** one per project.
- **Pull request (PR):** a database row, or a GitHub PR.
- **Check run:** one sandbox step's result on one head SHA.
- **Merge lease:** a per-repository serialization lock with expiry.
- **Protected path:** a path agents may not change.
- **Template:** the fixed starter repository content.
- **Technical-plan approval:** approval kind `technical_plan`.
- **Coding run:** an FE or BE run with tools.
- **Sandbox step:** `install`, `build` or `test`.

## 17. Risks and assumptions
- **A-1:** Owner and Admin decide technical plans, exactly as for project plans.
- **A-2:** The `technical_plan` approval follows `requirePlanApproval`, and none is created when nothing is runnable.
- **A-3:** Only new projects get Phase 4 behaviour. Existing `_phase_4` rows stay as historical records (they count as complete), with no migration or reopen.
- **A-4:** New blocked reason `dependency_not_runnable_until_phase_5`.
- **A-5:** Tools combined with `--json-schema`, and memory isolation with a cwd inside `.data`, must be probed before merge. If structured output fails with tools, fall back to parsing JSON from the final text, with the same validation.
- **A-6:** At most 2 model calls per coding run.
- **A-7:** The template is versioned in `packages/git-provider/template`.
- **A-8:** Repositories are provisioned lazily by the first engineering run (the API cannot run git).
- **A-9:** PR and branch are derived, not stored on Task.
- **A-10:** The merge lease uses DB columns, not an advisory lock (transactions are capped at 15 s).
- **A-11:** `--userns=keep-id` so the host can clean `node_modules`. This must be verified in AC-9.
- **A-12:** Git hardening flags, plus the separate git dir.
- **A-13:** GitHub fails closed when branch protection cannot be applied, so the manual run needs a public or Pro repository.
- **A-14:** Logs use the store key family `check-log`.
- **A-15:** A conflict rerun consumes an attempt.
- **A-16:** Pause never interrupts an in-flight merge.

**Risks**
- Coding cost and time per run are far above planning, and 25+ tasks per project are possible. The budget caps apply; the manual run measures it.
- Disk use per run is roughly 300 MB for `node_modules`.
- Install has registry network: anything published to the registry and pinned by the lockfile could exfiltrate during install. Mitigations: `--ignore-scripts`, no secrets in the container, and agents cannot change the lockfile.
- Agent confinement is CLI policy only (ADR 0010).

## 18. Stages
- **Run:** ux-ui (new pages and an approval card), backend, frontend, accessibility, security (**mandatory**: sandboxing, secrets, tools, git, prompt injection), performance (worker concurrency, containers, locks, new list queries, SSE), qa, code-reviewer.
- **Skip seo:** no public page changes.

## 19. Agent briefs

```
Brief for: ux-ui-agent
Goal: Specify the Phase 4 screens and states so frontend can build them without guessing.
Requirements: REQ-9, 10, 24, 26, 27, 28 (UI parts).
Acceptance criteria: AC-5, AC-19.
Files in scope: produce docs/superpowers/specs/2026-10-10-phase4-ux.md (master commits). Reference apps/web/src/components/{approvals,artifacts,projects,tasks}, apps/web/src/lib/navigation.ts:33, and the Phase 3 UX spec docs/superpowers/specs/2026-10-10-phase3-ux.md for patterns and copy tone.
Decisions already made: Repositories list → repository detail (PRs with status, check summary, task link, external link only for github, branch list) → PR page (check steps with status, duration and log download; diff stats by file; merge state; agent summary as text with the AI caveat). Project detail shows per engineering task its branch, PR link, check status and merge state. A technical-plan approval card on Approvals and the project page (payload: summary, tasks with role, key, estimate, dependsOn, traceIds, runnable; link to the technical_plan artifact). design_spec and code_change render on Artifacts. Nav: Repositories available; copy not GitHub-specific (the local provider is the default).
Constraints: WCAG 2.1 AA; phone, tablet and desktop; light and dark; status never shown by colour alone; nothing simulated (no PR data before a repository exists, so define empty states). Copy for the new blocked reason dependency_not_runnable_until_phase_5, for PR closed (conflict or cancel), for repository provisioning or failed, and for check statuses passed/failed/timed_out/error.
Watch for: long branch names and paths (wrapping); 60-file diff tables on mobile; log download for large logs (no inline render); live updates on pull_request.status and check_run.created; the difference between the project_plan and technical_plan cards.
Done when: every screen has initial, loading, empty, populated, error, unauthorised (404) and live-update states, with exact copy and the focus order for the approval actions.
```

```
Brief for: backend-agent
Goal: Run UI_UX, FRONTEND and BACKEND tasks end to end (design spec; code → guarded commit → sandbox checks → PR → serialized squash-merge) and expose repository, PR and check state read-only through the API.
Requirements: REQ-1–27, REQ-29–31 (REQ-17 SHOULD, REQ-31 COULD).
Acceptance criteria: AC-1–18, AC-20, AC-21 (and backend support for AC-19).
Files in scope:
- packages/agent-runtime: types.ts (GenerateRequest.workspace), transports/claude-cli.ts (tools argv, caller cwd, no mkdtemp when a workspace is given), transports/fake.ts (writes fixture files into the workspace; UI_UX and engineer fixtures), prompt.ts (role contracts, file list), run-agent-task.ts (postValidate hook; 2 calls).
- packages/shared: orchestration.ts (runnable roles, blockedReasonForRole, ARTIFACT_KINDS, APPROVAL_KINDS, new blocked reason in LATER_PHASE_BLOCKED_REASONS), schemas/agent-outputs.ts (ui_ux.design_spec v1, engineer.code_change v1, storyIds acceptance check), schemas/approvals.ts (payload union by kind), schemas/events.ts, new schemas/repositories.ts, artifacts.ts kinds; update phase3-contract.test.ts:53.
- packages/database: enum migration, tables Repository/PullRequest/CheckRun, append-only and NOTIFY triggers, indexes.
- NEW packages/execution-sandbox: SandboxRunner, podman driver (argv builder, kill, digest, startup sweep), fake driver. Depends on Node built-ins (and @aico/shared types only).
- NEW packages/git-provider: GitProvider, local driver (bare repo, pre-receive hook, CAS update-ref, separate git dir, hardened -c flags), github driver (fetch, GIT_CONFIG_* auth header), template/ with TEMPLATE_VERSION (excluded from eslint, tsc, vitest, turbo, workspace globs). Depends on Node built-ins and @aico/shared.
- packages/orchestration: workflow.ts (createEngineeringTasks assignment + technical_plan approval; REQ-11 in resolveProject), control.ts (decideApproval scoped to payload task ids; cancel closes open PRs), orchestrator.ts (input artifacts for engineering roles; summary label; coding deadline; engineering run pipeline, perhaps in a new engineering.ts; merge lease; idempotent merge by trailer); only the root (never control) imports the two new packages.
- packages/artifact-store: check-log key family and contentType; collectOrphans/artifacts-gc treats CheckRun.logKey as referenced.
- apps/worker: env.ts (WORKER_SANDBOX_DRIVER, WORKER_SANDBOX_IMAGE, WORKER_GIT_PROVIDER, GITHUB_TOKEN, GITHUB_OWNER, WORKER_GIT_REPOS_DIR, WORKER_WORKSPACE_DIR, WORKER_CODING_RUN_TIMEOUT_SECONDS, WORKER_CODING_CALL_TIMEOUT_SECONDS, WORKER_SANDBOX_STEP_TIMEOUT_SECONDS, WORKER_SANDBOX_CONCURRENCY with refusals), main.ts (startup checks and sweeps; kill containers on shutdown within 20 s), package.json deps, bundle-smoke.
- apps/api: new modules/repositories (routes, service; DB and store reads only), approvals/projects/tasks/artifacts extensions, isolation.test.ts sweeps, import-boundary (the API must not import execution-sandbox or git-provider; add to eslint no-restricted-imports).
- apps/web/playwright.config.ts worker env (fake sandbox, local git, isolated dirs) and the e2e reset script for repos and workspaces. Coordinate with frontend-agent, which owns apps/web; the master owns README env docs, docs/architecture/overview.md and the agent-execution-contract.md Phase 4 section.
Decisions already made: spec plus ADRs 0010 and 0011; assumptions A-1..A-16 in this analysis (2 calls per run; git dir outside the workspace; CAS merge and trailer idempotency; DB merge lease; lazy repository provisioning; check-log key family; no backfill of Phase 3 rows; technical_plan follows requirePlanApproval and is scoped by payload; keep-id userns; GitHub fails closed without protection).
Constraints: orchestrator is the sole writer (agent-execution-contract invariants); short transactions (TX_OPTIONS 15 s), no git or podman work inside a transaction; lock order org → project → approval → agent; append-only triggers; every route on the shared Zod contract (ADR 0004); integration tests against ai_company_test, including cross-org 404 and the Viewer sweeps (docs/architecture/overview.md testing section); spawn without a shell, argv arrays only; never log or store the token; agent text is inert data in prompts.
Watch for: a hook or fsmonitor in .git executing on the host; .npmrc tampering; files owned by a rootless uid in node_modules; containers left after a crash or shutdown; double merge after a crash; parallel sibling merges; the Phase 3 tests and e2e that expect completion after the Eng Lead (set requirePlanApproval explicitly and register agents); the 128 KB input cap when the technical plan is large; runTimeoutMsFor for the new roles; check logs must stay under 256 KB including the marker; podman integration tests skip (with a clear message) when podman is missing; stop every container and server you start; do not run pnpm e2e (qa-agent does).
Done when: AC-1–18, 20, 21 are covered by passing tests; pnpm typecheck, lint, test (with pnpm db:start) and build are green with real output; the A-5 probe result is recorded for the master to put in ADR 0010.
```

```
Brief for: frontend-agent
Goal: Build the Repositories, Repository detail and Pull Request pages, the technical-plan approval card, the engineering-task PR state on the project detail, and the design_spec/code_change renderers, per the Phase 4 UX spec.
Requirements: REQ-10 (UI), REQ-26, REQ-28.
Acceptance criteria: AC-19 (plus component tests for each state).
Files in scope: apps/web/src/lib/navigation.ts (Repositories available, new summary), apps/web/src/app/(app)/repositories/** (new), apps/web/src/app/(app)/pull-requests/[id] (or the route the UX spec names), components/approvals/{plan-details,approval-actions}.tsx (kind union), components/artifacts/* (new kinds), components/projects/* (engineering task PR state), components/live/* (new event types), apps/web/src/lib server fetchers, e2e spec phase4-engineering.spec.ts plus responsive additions, and updates to phase3-planning.spec.ts expectations (register UI, FE and BE agents; approve the technical plan or set approval explicitly).
Decisions already made: the shared contract from backend-agent (schemas/repositories.ts, the approvals payload union, the new event types); never invent a shape; apps/web never imports @aico/database; agent text rendered as React text with the AI caveat; the log is a download link (attachment), never rendered inline as HTML.
Constraints: the UX spec; WCAG 2.1 AA; existing patterns in components/artifacts and components/approvals; the Phase 1 spec's accessibility target.
Watch for: empty states before a repository exists; external links (github only) with rel="noopener noreferrer"; long paths and branches on mobile (no horizontal scroll); live refetch on pull_request.status and check_run.created; the role-aware approval actions (Viewer sees no buttons).
Done when: the pages and states match the UX spec, component tests pass, and typecheck, lint and build are green. Do not run pnpm e2e; qa-agent does.
```

```
Brief for: accessibility-agent
Goal: Review the new and changed UI for WCAG 2.1 AA.
Requirements: REQ-28. Acceptance criteria: AC-19 (axe portion).
Files in scope: the diff under apps/web; REVIEW_BASE=feat/phase3-autonomous-planning.
Watch for: check and merge status conveyed by text, not colour; table semantics for diff stats and PR lists; accessible names on log download links (step and status); focus after approve or reject; live updates announced politely without stealing focus; external-link indication; mobile reflow at 320 px.
Done when: findings reported in the orchestration format, with what you ran.
```

```
Brief for: security-agent
Goal: Mandatory review of sandboxing, coding-agent confinement, git and GitHub secret handling, and prompt-injection paths.
Requirements: REQ-1, 2, 12–20, 25, 27. Acceptance criteria: AC-1, 8–11, 15–17.
Files in scope: packages/execution-sandbox, packages/git-provider (including template/ and the hook), packages/agent-runtime transports and prompt, the orchestration engineering pipeline, apps/worker env and main, apps/api modules/repositories, artifact-store key and gc changes. REVIEW_BASE=feat/phase3-autonomous-planning.
Watch for:
- host code execution through .git (hooks, fsmonitor, filters, diff drivers) and .gitattributes or .gitmodules;
- argv injection through model-authored delegationKey or branch names or file paths;
- the token in argv, URL, .git/config, logs, events, PR bodies or errors;
- .npmrc or lockfile tampering, and the install-step network;
- every podman isolation flag present, plus --userns and the tmpfs options;
- symlink and traversal checks before commit;
- CLAUDE.md, .claude or .mcp.json in workspaces;
- the log route (nosniff, attachment, sha verification, org scoping);
- the fake driver and fake transport refused in production;
- `permission_denials` recorded;
- untrusted repository content and logs fed back into the corrective prompt as inert data.
Done when: findings reported; Critical and High ones routed to backend-agent and revalidated.
```

```
Brief for: performance-agent
Goal: Review throughput and resource use of coding runs and the new read paths.
Requirements: REQ-12, 21, 23, 26, 27, 31.
Files in scope: the worker, orchestration engineering pipeline, sandbox, git-provider, API repositories module and migrations. REVIEW_BASE=feat/phase3-autonomous-planning.
Watch for: WORKER_CONCURRENCY × container memory and CPU; merge-lease hold time (a check rerun while held) and renewal; no long work inside a transaction; heartbeat and lease (120 s) during 5-minute steps; disk growth (workspaces, node_modules, bare repos) and cleanup; query plans and indexes for the repository list with PR counts, and the PR list pagination; NOTIFY volume per check.
Done when: evidence-based findings reported.
```

```
Brief for: qa-agent
Goal: Verify AC-1..AC-22 with real evidence; you are the only stage that runs pnpm e2e.
Requirements: all REQs. Test scenarios: TS-1..TS-13.
Constraints: run pnpm typecheck, lint, test (after pnpm db:start), build and e2e, and report real exit codes. Podman integration tests may skip when podman is missing; report whether they ran here (podman 4.9.3 is installed, so they should run). Never use the claude-cli transport or the github driver in automated runs. Stop every server and container you start; afterwards confirm `podman ps -a --filter label=aico.managed` is empty and no .data/workspaces are left. REVIEW_BASE=feat/phase3-autonomous-planning.
Watch for: the Phase 3 e2e regression (completion after the Eng Lead); orphan containers or workspaces after cancel; idempotent merge after a crash; cross-org and Viewer sweeps on the 4 new routes; axe and mobile on the new pages.
Done when: PASS / PASS WITH RISK / FAIL with each AC mapped to evidence; AC-22 is marked manual (master).
```

```
Brief for: code-reviewer
Goal: An independent review of the Phase 4 diff for correctness and conformance.
Scope: REVIEW_BASE=feat/phase3-autonomous-planning (git merge-base with HEAD).
Rule sources: README, docs/architecture/overview.md and agent-execution-contract.md, ADRs 0005–0011, the Phase 4 spec, and this analysis (REQ, AC, A-list).
Watch for:
- the dependency rules (the API and control subpath must not import the new packages or agent-runtime; the new packages depend on Node built-ins and @aico/shared only);
- state-machine conformance;
- sole-writer invariant;
- transaction scope;
- lock order;
- append-only triggers;
- shared-contract usage;
- the unchanged non-workspace argv;
- the 2-call cap;
- the decideApproval scoping;
- REQ-11 project completion;
- cleanup in finally;
- template excluded from repository tooling;
- tests skip, not fail, without podman;
- no pnpm e2e run by you.
Done when: APPROVE or findings in the orchestration format, with any consultations requested.
```

## 20. Open questions
None that block the work. If the owner wants to override any of A-2, A-3, A-6 or A-13, that changes REQ-9, REQ-3 and REQ-17 respectively.

## 21. Scope
- **In scope:** REQ-1 to REQ-31.
- **Out of scope:** dependency changes by agents, security and QA gates, deployments, a GitHub App or webhooks, merge queues, human code review in the UI, multiple repositories per project, backfilling Phase 3 projects.
- **Future work:**
  - assigning an agent when a `no_eligible_agent` task is retried (Phase 4 follow-up);
  - a registry mirror for install (ADR 0010);
  - instant cancel through `LISTEN` (Phase 2B follow-up);
  - security and QA gates before merge (Phase 5);
  - release approvals (Phase 6).

## 22. Sources read
- Role and process: `.claude/agents/requirements-analyst.md`, `.claude/orchestration.md`.
- Phase 4: `docs/superpowers/specs/2026-10-10-phase4-autonomous-engineering-design.md`, ADRs 0006, 0007, 0010, 0011.
- Architecture and backlog: `docs/backlog.md`, `docs/architecture/overview.md`, `docs/architecture/agent-execution-contract.md` (sections).
- Earlier phases, in part: Phase 3 analysis (grep), Phase 2B analysis A-list (grep), Phase 3 spec (grep).
- Code:
  - agent-runtime: `claude-cli.ts`, `types.ts`, `run-agent-task.ts`, `prompt.ts`, `fake.ts` (fixture);
  - orchestration: `orchestrator.ts` (options, process, execute, startRun, buildHandoff, completion), `workflow.ts`, `control.ts`, `project-status.ts`, `state-machine.ts`, `delegation.ts`;
  - shared: `orchestration.ts`, `schemas/approvals.ts`, `schemas/events.ts`, `schemas/agent-outputs.ts` (parts);
  - `packages/artifact-store/src/index.ts`, `apps/worker/src/artifacts-gc.ts`;
  - Prisma schema (Task, Approval, Artifact, enums) and the 2B live-event trigger migration;
  - `apps/worker/src/{env,main,transport,worker}.ts`;
  - `apps/web/src/lib/navigation.ts`, `apps/web/playwright.config.ts`;
  - `.github/workflows/ci.yml`, `pnpm-workspace.yaml`.

Not read in full: the 2B and Phase 3 UX specs (only referenced in briefs), README.
