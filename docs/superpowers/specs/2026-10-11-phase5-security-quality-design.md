# Phase 5 — Security and Quality Assurance: Design Spec

**Date:** 2026-10-11
**Branch:** `feat/phase5-security-quality` (stacked on `feat/phase4-autonomous-engineering`)
**Scope:** Phase 5 in `docs/backlog.md`: Security and QA agents; dependency, secret and static scanning; test plan generation and execution; defect creation and remediation loops with retry limits; pull request quality gates.
**Decision mode:** Owner asked for Phases 2–6 end to end without waiting ("follow what you recommend"). Choices are recommendations recorded as decisions and assumptions; ADRs 0012, 0013 and 0014 hold the reasoning. Environment unchanged from Phase 4: rootless Podman, the local Git provider by default, the GitHub provider against throwaway public repositories (`WORKER_GITHUB_PUBLIC_REPOSITORIES=true`), models through the local `claude` CLI (no API key), the fake transport in tests. No new external services or paid tools.

## Goal and acceptance

A pull request merges only after mechanical scans and two independent agent reviews (security and QA) find nothing at or above the organization's blocking severity, or after the owner accepts the remaining risk. Blocking findings become tracked defects that go back to the coding agent for a bounded number of remediation rounds. QA plans the tests before coding starts and checks every pull request against the task's acceptance criteria.

**Acceptance:** after the technical-plan approval, the QA agent writes a test plan artifact; frontend, backend, security and QA engineering tasks each open a pull request; besides install, build and test, the orchestrator scans the change for secrets before pushing, runs lint in the sandbox and a dependency audit against the lockfile, then the Security and QA agents review the change with read-only file tools. A blocking finding becomes a defect and the coding agent fixes it (at most two rounds by default), after which the reviews run again. A pull request still blocked after the last round waits for an owner decision (accept the risk and merge, or reject). The pull request page shows every gate, both reviews and their findings; a Defects page lists defects per project and pull request; the test plan renders on the Artifacts page.

**Success criteria**

1. No change reaches `main` unless every required gate passed on the pull request's head or an owner/admin accepted its blocking defects through a `quality_gate` approval. The local merge path checks this and the GitHub required status `aico/checks` reports `success` only then (tested on both drivers).
2. The secret scan runs before any commit is pushed: a blocking hit never leaves the worker (no push, no pull request, no GitHub request) and the secret value is never stored, logged or echoed back to the agent.
3. Lint runs in the sandbox with no network, with inline ESLint configuration disabled, from a configuration agents cannot change.
4. The dependency audit runs in a container that sees only the dependency manifests and the lockfile, has registry network and no credentials, is cached per lockfile, and fails closed.
5. Review agents get only `Read`, `Glob` and `Grep`, confined to a clean checkout of the head commit (CLI policy, verified by probe and by a test against the transport's arguments). The orchestrator computes the verdict from validated findings; nothing the reviewer writes is executed or trusted as a decision.
6. Remediation is bounded: at most `maxRemediationRounds` (default 2) remediation calls per attempt, each with at most one corrective call; exhaustion pauses the task for an owner decision and is never retried automatically.
7. Every model call added by Phase 5 (test plan, reviews, remediation) goes through the existing pre-call and post-call budget checks of the agent that makes it and of the organization; review prompts are size-capped; reviews run only after the mechanical gates pass and are skipped for documentation-only changes.
8. The full flow passes end to end on the fake transport with the local Git provider and the fake sandbox in e2e; integration tests run the real Podman runner for lint and the audit container; one manual run uses the real `claude` CLI, real Podman and the GitHub provider against a throwaway repository, with cost and duration recorded.
9. All gates pass.

## Out of scope

Dynamic testing of the running application (DAST, browser end-to-end tests in the sandbox: no browsers in the image), fuzzing, coverage thresholds (needs a coverage dependency in the template; follow-up), license scanning and SBOMs, agents adding or upgrading dependencies (audit findings are resolved by people updating the template, or accepted), SAST engines beyond ESLint (Semgrep, CodeQL), a repository-wide security assessment of `main` (Phase 6 release readiness), retroactive review of code merged before Phase 5, human line-by-line code review in the UI, per-gate GitHub statuses, defect retention.

## Key decisions

| Decision | Choice |
|---|---|
| Quality gate | A pull request's gate is the set of required gates in the organization's policy snapshot: `install`, `build`, `test` (always), `secrets` (always), `lint`, `audit`, `security_review`, `qa_review` (on by default, owner can turn off). Merge-ready = every required gate passed on the head (reviews: on the head they reviewed, see rebase rule) and no open blocking defect. Derived from `CheckRun` and `PullRequestReview` rows, not stored as a separate status (ADR 0012). |
| Secret scanning | In-house scanner in `@aico/git-provider` (Node built-ins), run by the orchestrator over the added lines of the diff and over the agent's PR text **before commit and push** (Phase 4 pushes before checks; a public GitHub repository would leak a secret the moment it is pushed). Known token formats and private keys are critical; credential-like assignments with high entropy are high (low in test files). No inline allowlist. A blocking hit is a guardrail rejection (`secret_detected`) that uses the corrective call (ADR 0012). |
| Static analysis | Project template v2 adds ESLint (`@eslint/js`, `typescript-eslint`, `eslint-plugin-security`, `globals`) and `lint`: `eslint . --no-inline-config`. New sandbox step `lint` between build and test, `--network=none`. `eslint.config.*`, `.eslintrc*`, `.eslintignore` and `vitest.config.*` become protected paths. Repositories on template v1 record `lint` as `skipped` (ADR 0012). |
| Dependency audit | `npm audit --json --package-lock-only` in a separate Podman container with registry network that mounts only the manifests and lockfile (read-only), never the workspace; cached per repository and lockfile sha256 for 24 h; a failed refresh falls back to a result at most 7 days old, else the gate is `error` (fail closed). Agents cannot change manifests, so findings are not sent to them: they are owner decisions (accept per advisory per repository) (ADR 0012). |
| Review agents | SECURITY and QA reviews are **nested agent runs** inside the coding task's job: each review is its own `AgentRun` of the reviewer agent (own configuration version, own budget, own cost records) with `parentRunId` = the coding run. Tools `Read,Glob,Grep` only, cwd = a clean review checkout of the head (no `node_modules`, no build output), no MCP, no settings. One call plus at most one corrective call for an invalid output. Security and QA reviews run in parallel (ADR 0013). |
| Untrusted review output | Strict Zod schemas, size caps, reference checks (paths must be tracked at the head, lines within the file, acceptance criteria indexes complete, defect ids known) as corrective-call issues; the verdict is computed by the orchestrator from severities, never read from the model; findings are inert JSON in later prompts and React text nodes in the UI (ADR 0013). |
| Defects and remediation | Blocking findings become `Defect` rows. The same coding run calls its own agent again with the open defects (`engineer.remediation` v1), then the gates and reviews run again on the new head. At most `maxRemediationRounds` (policy, default 2, range 0–3) per attempt (ADR 0013). |
| Exhausted gate | The pull request stays **open** (phase `awaiting_decision`), the run ends `needs_input`, the task waits `awaiting_approval` behind one `Approval(kind = quality_gate, subjectType = task)`. Approve (reason required) = accept the listed defects; the next run merges without a model call. Reject = pull request closed `gate_rejected`, task `failed` (retry reruns from fresh `main`). Reuses the 2B approval machinery (ADR 0013). |
| Test plan | On Eng Lead acceptance the orchestrator adds one QA task `qa-test-plan` (planning-like, no tools) producing `qa.test_plan` v1 (artifact kind `test_plan`): test cases `TC-n` traced to requirement and story ids and to engineering task keys. Every FRONTEND, BACKEND, SECURITY and QA task depends on it; coding runs and QA reviews receive the cases for their task key. |
| Planned SECURITY and QA tasks | Run through the coding pipeline: SECURITY tasks are hardening changes (any non-protected path), QA tasks write tests only (new guardrail `outside_role_scope`). Reviews are automatic per pull request, so the Eng Lead is told not to plan review-only tasks (ADR 0014). |
| Org policy | `Organization.qualityPolicy` (JSON, Zod-validated, owner-editable): `{ v: 1, lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 }`. Snapshotted per pull request at its run's start (`PullRequest.gatePolicy`); a change applies to runs that start later. |
| Cost and time | Reviews only after install, build, lint, test, audit and secrets pass; skipped for documentation-only diffs; review prompt carries the diff capped at 128 KB (the reviewer reads more with its tools); review call timeout `WORKER_REVIEW_CALL_TIMEOUT_SECONDS` (default 600). Worst case per attempt: 6 coding calls and 12 review calls (typical: 1–2 and 2). The coding run deadline default rises from 3,600 s to 7,200 s (max 14,400 s). |

## Data model

- **Organization** gains `qualityPolicy Json` (default above).
- **AgentRun** gains `parentRunId?` (the coding run a review belongs to), `purpose` (`task | security_review | qa_review`, default `task`) and `round` (`Int`, default 0). The unique `(taskId, attempt)` becomes partial (`WHERE "parentRunId" IS NULL`); review runs are unique on `(parentRunId, purpose, round)`. A review run's `taskId` and `attempt` are the coding run's, so task cost includes its reviews; its `agentId` is the reviewer, so agent budgets and Agent Activity attribute it correctly.
- **AgentRunStatus** gains `needs_input` (reserved in the contract): a coding run that ended waiting for a quality-gate decision.
- **CheckStep** gains `lint`, `audit`, `secrets`; **CheckRunStatus** gains `skipped`. `CheckRun.timeoutSeconds` and `stepLimitSeconds` become nullable (the orchestrator-run `secrets` step has neither). The `secrets` log is the redacted findings report; the `audit` log is the stored, capped `npm audit` JSON. `CHECK_RUN_TRIGGERS` adds `remediation` and `resumed`.
- **PullRequestReview** — append-only: `id`, `organizationId`, `projectId`, `pullRequestId`, `runId` (the review AgentRun), `parentRunId` (the coding run), `kind` (`security | qa`), `round`, `headSha`, `verdict` (`passed | changes_requested | skipped | error`), `counts` (`{ critical, high, medium, low }`), `documentKey` + `documentSha256` + `documentSizeBytes` (the validated review in the store, `org/<o>/project/<p>/review/<id>.json`, sha256-verified on read; not an `Artifact`, so the latest-per-task artifact list is unaffected), `summary` (≤ 500), `createdAt`.
- **Defect** — `id`, `organizationId`, `projectId`, `repositoryId`, `taskId`, `pullRequestId?`, `runId` (the run that found it), `reviewId?`, `source` (`security_review | qa_review | secrets | audit`), `severity` (`critical | high | medium | low`), `category`, `cwe?` (`CWE-n`), `title`, `description`, `recommendation`, `path?`, `line?`, `fingerprint` (sha256 hex), `blocking` (from the policy at creation), `remediable` (false for `audit`), `status` (`open | fixed | accepted | wont_fix | obsolete`), `round`, `resolvedAt?`, `resolvedById?` (user), `resolvedByRunId?`, `resolutionReason?`, `createdAt`, `updatedAt`. Audit defects are unique per `(repositoryId, fingerprint)` (partial index on `source = 'audit'`), so an advisory accepted once is accepted for the repository. Transitions: `open → fixed` (orchestrator: the reviewer reports it fixed on a later round of the same pull request, or the advisory is gone from a later audit), `open → accepted` (a `quality_gate` approval, or an admin for a non-blocking defect), `open → wont_fix` (admin, non-blocking only), `open → obsolete` (orchestrator: its pull request closed unmerged). `obsolete` is added to the four statuses in the brief because a finding in code that never merged is neither fixed nor accepted.
- **DependencyAudit** — cache: `id`, `organizationId`, `repositoryId`, `lockfileSha256`, `status` (`passed | failed | error`), `advisories` (≤ 200: `{ id, package, severity, title, url, range, fixAvailable }`), `counts`, `logKey`, `logSha256`, `ranAt`. Read by the `audit` gate when fresh.
- **PullRequest** gains `gatePolicy Json` (snapshot), `remediationRounds Int`; phases add `scanning`, `reviewing`, `remediating`, `awaiting_decision`; closed reasons add `gate_rejected`.
- **Artifact kind** gains `test_plan`.
- **Approval** kind gains `quality_gate`; subject type gains `task`; `projectId?` column (backfilled from `subjectId` for project subjects) so cancelling a project finds task-subject approvals.
- **Task** — new `awaiting_approval → failed` transition (quality gate rejected). SECURITY and QA are runnable; `role_not_runnable_until_phase_5` and `dependency_not_runnable_until_phase_5` remain only on existing rows.
- **RUN_FAILURE_DETAILS** adds `review_unavailable`, `review_invalid`, `gate_rejected`; **GUARDRAIL_REASON_CODES** adds `secret_detected` (path, line, rule id; never the value) and `outside_role_scope`.

## Agent outputs

- **`qa.test_plan` v1** (QA, planning-like) — `{ summary, strategy, testCases[{ id: TC-n, title, type: unit|integration|manual, traceIds[], taskKeys[], preconditions[], steps[], expected }] (≤ 200), risks[], outOfScope[] }`. `traceIds` must exist in the input requirements and backlog; `taskKeys` must be keys of the input technical plan (fail-closed reference checks, Phase 3 style). 256 KB cap.
- **`security.review` v1** (SECURITY) — `{ summary, scope[] (areas checked), findings[{ id: SF-n, severity, category, cwe?, path, line?, endLine?, title, description, recommendation }] (≤ 30), previousDefects[{ defectId, status: fixed|still_present, note }] }`. `category` ∈ `injection, xss, authentication, authorization, secrets, cryptography, ssrf, path_traversal, deserialization, denial_of_service, logging, configuration, dependency, prompt_injection, other`. No verdict field.
- **`qa.review` v1** (QA) — `{ summary, criteria[{ index, status: covered|partially_covered|not_covered|not_testable, tests[{ path, name? }], testCaseIds[], notes }], findings[{ id: QF-n, severity, category: missing_test|failing_behaviour|weak_assertion|flaky_test|test_plan_gap|regression_risk|other, path?, line?, title, description, recommendation }] (≤ 30), previousDefects[...] }`. `criteria` must list every acceptance-criterion index exactly once; a `not_covered` criterion becomes a synthesized `missing_test` finding of severity `high` (the orchestrator's rule, not the model's); `not_testable` needs notes.
- **`engineer.remediation` v1** (FRONTEND, BACKEND, SECURITY, QA in a remediation round) — the `engineer.code_change` fields plus `addressed[{ defectId, resolution: fixed|disputed, note }]`, one entry per defect sent. A disputed defect goes to the next review with the note; the reviewer decides.
- **`engineer.code_change` v1** is reused unchanged by SECURITY and QA tasks.

Review checks run in the two-call loop like Phase 3 references: an unknown path, a line past the end of the file, a missing criterion index or an unknown `defectId` is a corrective-call issue. Caps: 64 KB per review output; `title` 200, `description` and `recommendation` 2,000 characters.

## Quality-gated engineering run (FRONTEND, BACKEND, SECURITY, QA)

1. **Preflight** (in the start transaction): snapshot the policy; pick the reviewers (the oldest eligible SECURITY and QA agents, preferring one that is not the task's assignee). A required reviewer that is missing, disabled, suspended or at its daily limit (or the organization at its limit) ends the run before any model call: task `blocked agent_unavailable`, `failureDetail review_unavailable` (retry once the agent is usable).
2. **Prepare** as Phase 4. Resume check extended: if the task has an open pull request in `awaiting_decision` whose approved `quality_gate` approval names its head, go to step 9 (no model call).
3. **Agent** as Phase 4; the prompt adds the test plan cases for the task's key. QA runs are told they may change test files only.
4. **Guardrails and secret scan** (before commit): Phase 4 guardrails, `outside_role_scope` for QA (every changed path must be a `*.test.*` or `*.spec.*` file, under `__tests__`, `__fixtures__`, `__mocks__` or `test-utils`, or documentation), and the secret scanner over added lines and the agent's summary, approach and follow-ups. A rejection uses the run's corrective call.
5. **Commit, push, pull request, mechanical gates**: install, build, lint, test in the sandbox (stop at the first failure); then `audit` (cache or a fresh audit container); record the `secrets` CheckRun (passed, with any non-blocking hits as defects). A failed step gets the corrective call with its log tail (Phase 4). The `test` step also leaves `.aico/test-results.json` (Vitest JSON reporter, template v2), read back capped at 64 KB and Zod-validated as untrusted evidence for the QA review and the UI; the gate itself is the exit code.
6. **Reviews** (all mechanical gates passed, change not documentation-only): export the head into `rv/<runId>` (tracked files only), start the security and QA review runs in parallel. Each prompt carries the task, acceptance criteria, the changed-file list with diff stats, the diff (≤ 128 KB, truncation marker), the gate summary, the open defects of this pull request, and for QA the test plan cases and the parsed test results (or an 8 KB log tail). Each validated review is stored and gets a `PullRequestReview` row; blocking findings become open `Defect` rows; `previousDefects` move earlier defects to `fixed` or keep them open.
7. **Remediation**: if a remediable blocking defect is open and `remediationRounds < maxRemediationRounds`, the coding agent gets a remediation call in the same workspace with the open defects (inert JSON). Steps 4–6 repeat on the new head (checks trigger `remediation`). Unchanged head (every defect disputed) → mechanical gates are not rerun, reviews are.
8. **Decision**: blocking defects still open (including non-remediable audit defects) → phase `awaiting_decision`, `aico/checks` `failure` ("awaiting owner decision"), run `needs_input`, task `awaiting_approval`, one pending `quality_gate` approval whose payload snapshots the pull request, head, rounds, gate results and every blocking defect. Accept → those defects `accepted` (`resolvedById`, reason), task `pending → queued` with fresh attempts (like retry). Reject → pull request closed `gate_rejected`, its open defects `obsolete`, task `failed`.
9. **Merge** as Phase 4 (lease, FIFO, rebase in memory, compare-and-swap). If `main` moved, install, build, lint and test rerun on the rebased head; reviews and audit do not (the task's diff is unchanged and agents cannot change the lockfile). `aico/checks` turns `success` right before the merge call.
10. **Completion**: the `code_change` artifact gains `quality: { rounds, gates[], reviewIds[], defectCounts }`. Non-blocking defects of a merged pull request stay `open` as tracked debt. A pull request closed unmerged for any reason marks its open defects `obsolete`.

One run deadline covers all of it (`WORKER_CODING_RUN_TIMEOUT_SECONDS`). Cancel aborts the in-flight CLI, container or review calls at the next heartbeat (nested runs end `cancelled` with their parent); the reaper closes nested runs of a dead job. Each review and remediation call recomputes the transport cap (`--max-budget-usd`) from the calling agent's and the organization's remaining budget.

**Test plan run (QA, `qa-test-plan`).** Created with the engineering tasks (child of the Eng Lead task, `createdByAgentId` null, key `qa-test-plan` or `qa-test-plan-2` on collision), assigned the oldest eligible QA agent, listed in the technical-plan approval. Inputs: requirements, backlog, technical plan. With `qaReview` off it is still created (coders use it), and without a QA agent it is blocked `no_eligible_agent` like Phase 4 (retryable, below).

**Retry extension.** `retryTask` also accepts `blocked` tasks with `no_eligible_agent`, `role_not_runnable_until_phase_5` or `dependency_not_runnable_until_phase_5` when an eligible agent of the role exists: it assigns that agent and output schema, then follows the existing retry path (dependents reopen, a finished project reopens). This closes the Phase 4 follow-up and is how projects that finished before Phase 5 run their SECURITY and QA tasks.

## API additions

| Route | Role | Notes |
|---|---|---|
| `GET /defects` | VIEWER | filters `projectId`, `pullRequestId`, `taskId`, `status`, `severity`, `source`; cursor pagination; counts by status and severity |
| `GET /defects/:id` | VIEWER | defect with task, pull request, run and review links |
| `POST /defects/:id/resolution` | ADMIN | `{ status: accepted \| wont_fix, reason }` for an open **non-blocking** defect; blocking ones → 409 `DEFECT_DECIDED_BY_APPROVAL`; audited `defect.resolved` |
| `GET /reviews/:id` | VIEWER | the stored review document (sha256-verified, 500 `ARTIFACT_UNAVAILABLE` on mismatch) |
| `GET /pull-requests/:id` | VIEWER | extended: derived gate list (gate, required, status, round, check run or review id), reviews, defect counts, policy snapshot, remediation rounds, cost (coding and review runs) |
| `GET /organization/settings`, `PATCH` | VIEWER / OWNER | adds `qualityPolicy`; audited `organization.quality_policy_updated` |
| `POST /approvals/:id/approve` | ADMIN | accepts `{ reason }`, required (1–1000) for `quality_gate` |
| `POST /tasks/:id/retry` | ADMIN | the retry extension above |

All new routes join the isolation and viewer sweeps. Live events: triggers notify `defect.status` and `review.created` (ids and status only); review runs reuse the `AgentRun.status` trigger.

## Web

- **Pull request page:** a gate panel (one row per gate: required or off by policy, status, round, duration, log or review link), the reviews with their findings (severity, category, CWE, file and line, text only, AI caveat), remediation rounds, and the pull request's defects. A pull request merged before Phase 5 says so instead of showing an empty panel.
- **Defects** (`/defects`, new nav item): list with filters (project, status, severity, source), counts, links to task and pull request; detail with the resolution action for admins on non-blocking defects.
- **Approvals:** the `quality_gate` card (pull request, rounds, blocking defects, accept with a required reason, reject).
- **Project detail:** per engineering task, the gate state and open defect count; the test plan task.
- **Artifacts:** `test_plan` renders like the other kinds (cases grouped by task key, trace links).
- **Settings:** a Quality section (owner edits, others read) for the policy.
- The ux-ui-agent writes the full UX spec next (`2026-10-11-phase5-ux.md`).

## Security

- Reviewer confinement: CLI `--tools Read,Glob,Grep`, cwd = a clean export of the head, no `--add-dir`, `--strict-mcp-config`, `--setting-sources ""`, allowlisted env; no write tool exists. Probe before shipping and on CLI upgrades (ADR 0013).
- Prompt injection in code: the reviewer contract treats repository content, the coding agent's text and earlier findings as data, and reports instructions aimed at reviewers as a `prompt_injection` finding (high). The mechanical gates (secrets, lint, audit, tests) do not depend on any model; the orchestrator, not the reviewer, decides the verdict. Residual risk: a reviewer can still be talked into missing a finding (ADR 0013).
- Secrets: scanned before push; values never persisted (rule id, path, line, a 12-hex fingerprint and a masked preview of the first 4 characters and the length only); no inline allowlist an agent could write.
- Audit network: a container that mounts only protected manifest files (no agent-authored content), no credentials, no package scripts; it sends the lockfile's public package names and versions to the registry. Install keeps its Phase 4 network.
- Lint cannot be weakened by agents: config files protected, `--no-inline-config`, the `lint` script in a protected `package.json`.
- Owner decisions: only OWNER/ADMIN decide `quality_gate` approvals and resolve defects; every decision is audited with its reason.
- Findings, reviews and test results are agent or tool text: React text nodes in the UI, inert JSON in prompts, size-capped, documents served sha256-verified.

## Testing

- Unit: secret scanner (every rule, entropy, placeholders, test-file downgrade, redaction, no value in output), gate derivation and merge-readiness from check and review rows, policy schema and snapshot, review output schemas and reference checks, synthesized QA findings, verdict computation, defect transitions and fingerprints, `outside_role_scope`, new protected paths, Podman argv for `lint` (`--network=none`) and `audit` (manifest-only mounts), transport argv for reviewers (exactly `Read,Glob,Grep`, no `acceptEdits`), test-results parsing (oversize, malformed).
- Integration: the gated flow on the fake transport + local provider + fake sandbox — clean pass; secret in the change (no push, corrective call); lint failure and correction; blocking security finding fixed in round 1; defect disputed then accepted by the reviewer; exhaustion → approval → accept → merge without a model call; reject → failed and `obsolete` defects; audit block → owner accept → next pull request passes; reviewer over budget (preflight and mid-run); cancel during review; crash during review (reaper ends nested runs); rebase after review reruns mechanical gates only; docs-only skip. Real Podman: lint on template v2, `--no-inline-config`, audit container sees only manifests (skipped offline with a message). API routes with isolation and viewer sweeps.
- E2E: technical-plan approval → test plan → pull request with a blocking finding (fake transport) → remediation → merge; a second task exhausts → quality-gate approval → accept → merged; Defects page and pull request gate panel; axe on new pages; mobile pull request page.
- Manual: one real run (`claude-cli` haiku, real Podman, GitHub driver against a throwaway public repository): cost and duration per review and remediation round recorded in the backlog.

## Assumptions

1. Agents still cannot change dependencies, so `audit` guards the template; dependency findings are fixed by people releasing a new template or accepted by the owner per advisory and repository.
2. The npm registry's audit endpoint is reachable from the worker host; if not, the gate falls back to a cached result up to 7 days old and then fails closed.
3. One review call (plus one corrective call for an invalid output) per reviewer per round is enough signal; reviewers can read beyond the capped diff with their tools.
4. A reviewer of the same role as the author (a SECURITY task reviewed by the only SECURITY agent) is acceptable: it is a fresh call with its own context; a second agent of the role is preferred when registered.
5. Reviews are not rerun after a clean rebase at merge time; mechanical gates are.
6. A crash during reviews or remediation reruns the whole attempt from fresh `main` (Phase 4 recovery); acceptable with one worker, revisited if review stages move to their own jobs.
7. The default blocking severity is `high`; `medium` and `low` findings become non-blocking defects.
8. Projects that finished before Phase 5 keep their blocked SECURITY and QA tasks until an admin retries them; code merged before Phase 5 is not reviewed retroactively; template v1 repositories skip `lint`.
9. Default `WORKER_CODING_RUN_TIMEOUT_SECONDS` 7,200 s is a guess to be replaced by the manual run's measurement.
