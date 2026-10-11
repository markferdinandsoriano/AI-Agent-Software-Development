
# Requirements analysis: Phase 6, Autonomous Delivery

## 0. Status: READY WITH ASSUMPTIONS

Owner decision mode applies (spec line 6): every gap, ambiguity and spec-versus-code conflict is resolved with a labelled assumption (A-n) that follows the recommendation, and every place the spec is wrong or incomplete is flagged in section 15 (S-n). Nothing is BLOCKED. Checked against `feat/phase6-autonomous-delivery` at `7f5f8f5` (Phase 5 complete; the Phase 6 commit is docs only, so no Phase 6 code exists yet).

Production approval default: the spec (line 46), ADR 0016 (lines 26, 40) and the backlog (line 110) all say `risk_accepted` is the default. One sentence still implied an approval on every production change: success criterion 4 (spec line 19). It is fixed in place, together with two other wording errors (S-1, S-2, S-6).

## 1. Goal
- **OBJ-1 (release integrity):** So that the owner can trust what runs, nothing reaches an environment unless it is an immutable release. A release is an image the orchestrator built, with no repository code executed, from a commit on `main` that passed install, build, lint, test and the audit at that exact commit. It is deployed by image id.
- **OBJ-2 (verified staging):** So that a broken release never replaces a working one, staging switches only after the health probe, the platform probes and the smoke tests pass against the new deployment. Read-only Security and QA reviews then check the release against the requirements. Blocking problems become release defects, which bounded fix rounds turn into gated fix tasks and a new candidate.
- **OBJ-3 (controlled production):** Production changes only under the organization's release policy: approval by the approver role, optional separation of duties, freeze and UTC windows. Each environment runs one operation at a time, a failed deploy rolls back automatically, and rollback and stop are always available. Every operation is recorded and audited.
- **OBJ-4 (isolation):** AI-written applications run with no egress, no route to the host's services, no secrets and no capabilities, and are reachable only through a platform edge on `127.0.0.1`. The platform session cookie never reaches them.
- **OBJ-5 (visibility and traceability):** Members see, per project and across the portfolio, which release runs where, with health and history. Each release has a downloadable report that traces requirements to tasks, pull requests, quality, verification, approvals, deployments, cost and time.
- **OBJ-6 (multi-project):** Several projects progress at once. No project holds every run slot, and deployment operations never wait behind coding runs.

The literal ask is the spec's acceptance (spec line 12), and the goal matches it. Two improvements over the literal ask:
- a rollback is never blocked by a pending production request (A-10, S-8);
- the release's tag and GitHub release are recorded before the release counts as `released`, without rolling back a healthy production on a provider outage (A-25).

## 2. Evidence and current behaviour (path:line)

| # | Fact | Consequence for Phase 6 |
|---|---|---|
| E1 | `startRun` blocks a task without an assignee, config or `outputSchemaId` with `agent_unavailable` (`packages/orchestration/src/orchestrator.ts:609-614`). It then applies agent usability (`:633`), the organization limit (`:662`) and the agent's daily limit with suspension (`:686-712`) before any run row exists. | A release task has no output schema and makes no model call. It must be dispatched by `Task.kind` before those checks, or it is blocked at once (S-3, A-2). |
| E2 | Run dispatch and deadlines go by output schema (`orchestrator.ts:376-380`, `:408`). | `runTimeoutMsFor` and `execute` gain the `release` kind with `WORKER_RELEASE_RUN_TIMEOUT_SECONDS` (REQ-24). |
| E3 | `claimJobs` parses every payload as `{ taskId }` and dead-letters anything else (`packages/orchestration/src/queue.ts:22`, `:60-66`). It claims in `runAfter, id` order with `FOR UPDATE SKIP LOCKED` (`queue.ts:51-55`). `renewLease` and the reaper read `payload.taskId` (`queue.ts:85`, `orchestrator.ts:1410`). `setQueuedJobsRunAfter` joins jobs to tasks through `payload->>'taskId'` (`queue.ts:173`). | A `deploy` job with payload `{ deploymentId }` would be dead-lettered. The claim, heartbeat and reaper need a deployment variant (S-5), and the fair claim replaces the FIFO query (REQ-87). |
| E4 | `JobKind` has only `run_task` (`packages/database/prisma/schema.prisma:220`). `Job` has no `projectId` (`schema.prisma:662-687`). | Enum value `deploy`, column `projectId` with a backfill, and the fair-claim partial index (REQ-9). |
| E5 | `TASK_TRANSITIONS.running` has no `pending` exit (`packages/orchestration/src/state-machine.ts:15`). | Add `running → pending`, used only by a release run that created fix tasks (REQ-4). |
| E6 | `deriveProjectStatus` completes a project when every task is terminal and succeeded (`project-status.ts:9-19`). `resolveProject` queues a pending task once all its dependencies have succeeded and blocks it `dependency_not_satisfiable` when one fails (`workflow.ts:424-472`). | The release task depending on every engineering task makes "completed" mean "in production" with no new lifecycle (ADR 0016). |
| E7 | `createEngineeringTasks` adds `qa-test-plan` and creates a `technical_plan` approval listing every task (`workflow.ts:282-401`). `technicalPlanTaskSchema.role` is `ENGINEERING_TASK_ROLES` and `estimate` is nullable (`packages/shared/src/schemas/approvals.ts:39-56`). | Adding the `release` task (role ENGINEERING_LEAD) to the payload needs the role enum widened plus a `kind` field (S-4, A-24). |
| E8 | `transitionTask(… 'failed')` calls `closeFailedTaskGate`, which cancels only `quality_gate` approvals (`workflow.ts:57`, `:66-70`). | A failed release task must also cancel its pending `production_release` approval (S-13). |
| E9 | `decideApproval` locks the organization only for `quality_gate`, then the project and the approval. On approve it stores the reason and moves listed tasks `awaiting_approval → pending` (`packages/orchestration/src/control.ts:340-389`). `decideQualityGate` accepts defects with `resolvedById` (`control.ts:416-423`). | `production_release` reuses this. Approve: the approver-role check, separation of duties, acceptance of the listed release defects, and `awaiting_approval → pending` with fresh attempts. Reject: release `rejected`, task `failed` (REQ-68). |
| E10 | `cancelProject` cancels pending, queued and awaiting tasks, every pending approval of the project, and open pull requests of tasks that are not running (`control.ts:163-195`). | Cancel must also cancel the project's waiting deployments and its non-terminal releases; environments keep serving (A-19). |
| E11 | `retryTask` reopens dependents blocked `dependency_not_satisfiable` and reopens a finished project under the five-open-projects cap (`control.ts:292-327`). The extension accepts children of an ENGINEERING_LEAD task (`control.ts:234-241`). | Retrying an engineering task reopens the release task (spec line 95). Release-fix tasks are children of the release task, whose role is ENGINEERING_LEAD, so they pass the extension's parent check (fine). |
| E12 | `buildHandoff` treats any child of an ENGINEERING_LEAD task as a technical-plan child. It reads the parent's `technical_plan` artifact and output summary (`orchestrator.ts:877-920`). | Fix tasks are children of the release task, which has neither. The plan parent must resolve through the release task (S-12, A-22). |
| E13 | Approvals: the `approve` route requires ADMIN (`apps/api/src/modules/approvals/routes.ts:14`). Reasons are null for viewers (`approvals/service.ts:58`). `toApprovals` parses the payload by kind and resolves only `task` subjects (`service.ts:29-79`). | Add the `production_release` kind and the `deployment` subject. The approver-role check (OWNER) lives in the control, not the route (REQ-68). |
| E14 | `updateSettings` locks the organization and audits the quality policy with a shallow `samePolicy` (`apps/api/src/modules/organization/service.ts:20`, `:38-91`). The route is OWNER only (`organization/routes.ts:16`). | The release policy is nested (`freeze`, `windows`) and needs a deep comparison. Lifting a freeze or changing windows makes waiting jobs due in the same transaction (REQ-14). |
| E15 | The viewer audit allowlist includes `reason` (`apps/api/src/lib/audit.ts:51`). | Deployment and approval reasons are stored in audit metadata as `decisionReason`, never `reason` (REQ-106). |
| E16 | `getCheckRunLog` selects `pullRequest.number` for the download name (`apps/api/src/modules/repositories/service.ts:365,370`). The web proxy takes a `pr` parameter (`apps/web/src/app/api/check-runs/[id]/log/route.ts:10`). | With `CheckRun.pullRequestId` nullable, both must handle release check runs. The spec's "work unchanged" was wrong (S-6, fixed in place). |
| E17 | CHECK constraints pin `AgentRun.failureDetail`, `CheckRun.trigger` and the `AgentEvent.type` vocabulary (`migrations/20261011100100_phase5_quality/migration.sql:208-213,240-245,391-395`). | Every new detail, trigger and event type needs a constraint rewrite (REQ-10). |
| E18 | Store keys must match the id-only families `artifact|check-log|review|audit` (`packages/artifact-store/src/index.ts:89-92`). `artifacts:gc` references four columns (`apps/worker/src/artifacts-gc.ts:41-52`). | New families and gc references are needed. The spec's `release/<id>/report-<n>.json` does not fit the id-only scheme (S-9, A-8). |
| E19 | The local pre-receive hook refuses only `refs/heads/main` (`packages/git-provider/src/local.ts:13-22`). It is (re)installed whenever `ensureRepository` runs, including on adoption (`local.ts:56,71-76`). | The hook gains `refs/tags/*`. Repositories created before Phase 6 get the new hook on the next `ensureRepository`, so the release run calls it before cutting (REQ-27). |
| E20 | The squash message's final trailer block is parsed by `finalTrailers`, and forged trailers in the body are quoted (`packages/git-provider/src/guardrails.test.ts:112-117`). | The changelog reads only the final trailer block (A-34). |
| E21 | Template v2: `vitest.config.ts` includes only `api/src/**` and `web/src/**` tests (`packages/git-provider/template/vitest.config.ts:5`). `api/src/server.ts` listens on `127.0.0.1:$PORT`. `api/package.json` has the runtime dependency `fastify`. `web/vite.config.ts` has no proxy. `TEMPLATE_VERSION = 2` (`template.ts:7`). | `smoke/**` stays out of `npm test` with no config change. Template v3 adds the smoke config and script plus the Vite proxy, and existing repositories stay v2 (smoke `skipped`, A-21). |
| E22 | The worker sweeps `ws/`, `git/` and `rv/` directories whose name is a run id that is not running (`apps/worker/src/engineering.ts:150-164`). Sandbox containers carry `aico.managed` and are swept by run (`engineering.ts:166-169`). | Release workspaces are named by the release run id (`rel/<runId>`, `img/<runId>`, `rv/<runId>`) so the existing sweep covers them. Environment containers carry no `aico.managed` (A-7). |
| E23 | Worker env: `WORKER_QUEUE` is configurable so tests use private queues (`apps/worker/src/env.ts:24-27`). Fake knobs are refused outside tests (`env.ts:166-185`). `workerPoolSize = concurrency + 3` (`env.ts:194-196`). | Add `WORKER_DEPLOY_QUEUE` (S-14). `workerPoolSize` adds `WORKER_DEPLOY_CONCURRENCY` (spec). |
| E24 | The worker loop claims up to its free concurrency from one queue (`apps/worker/src/worker.ts:51-64`). | A second loop with its own concurrency serves the `deployments` queue (REQ-82). |
| E25 | Session cookie: `aico_session` (`apps/api/src/env.ts:44-47`), `SameSite=Lax`, set by the web app (`apps/web/src/lib/session-cookie.ts:6-11`). The platform is opened on `http://localhost:4000` (`README.md:30`). The e2e web server runs on 3100, the API on 4100 and the worker health check on 4200 (`apps/web/playwright.config.ts:27,54,74`). | Environment URLs on `127.0.0.1` are cross-site only while the platform runs on `localhost`. The edge also strips the cookie (REQ-41, A-32). |
| E26 | GitHub token permissions already include Contents read/write (`README.md:103`). | Tags (`POST /git/refs`) and releases (`POST /releases`) need no new permission (A-31). |
| E27 | `MAX_ACTIVE_PROJECTS_PER_ORGANIZATION = 5` (`packages/shared/src/orchestration.ts:266`). `OPEN_PROJECT_STATUSES` = active, paused, cancelling (`orchestration.ts:24`). | A project waiting for a production decision stays open and counts (ADR 0016). |
| E28 | `Defect.reviewId` references `PullRequestReview` (`schema.prisma:887,923`). `Defect.pullRequestId` is already nullable (`:885`). `CheckRun.pullRequestId` is required (`:815`). | Release defects need `releaseId` and their own review link `releaseReviewId` (S-10). `CheckRun.pullRequestId` becomes nullable with an exactly-one CHECK. |

## 3. Lens findings
- **Business analyst.**
  - New actors: the release pipeline (the orchestrator, acting as the planning Eng Lead's task); the deployment lane; the health monitor; SECURITY and QA as release reviewers; the policy's approver (Admin or Owner).
  - Flow after the technical-plan approval: engineering tasks → (all merged) release run → cut `rc.n` → release checks → package → staging blue/green with smoke tests → reviews → verdict. Then either:
    - fix round → fix tasks → `rc.n+1`, or
    - approval (if the policy asks) → production blue/green → final tag → project `completed`.
  - Manual paths: deploy, rollback, stop and start per environment; `POST /projects/:id/releases` for older projects.
- **Business consultant.**
  - The value is shipping without a person and without losing control. Production stops for a person only when there is risk (default `risk_accepted`), and rollback is immediate.
  - MUST: release task, checks, image, hardened environments, staging verification, reviews, fix rounds, approval policy, production controls, report, fair claim, deployment lane.
  - SHOULD: real-Podman integration tests; the GitHub release on the manual run; the edge self-repair (A-18).
  - WON'T: the spec's out-of-scope list (spec line 28).
- **Data analyst.**
  - Measures:
    - lead time from technical-plan approval to `released` (report "time");
    - candidates per release (`Release.candidate` max per version);
    - first-candidate verification rate;
    - smoke failures per candidate;
    - fix rounds per release;
    - approvals asked versus automatic promotions;
    - production deploy failure and automatic-rollback count (Deployment `rolled_back`);
    - mean time to rollback (request to `succeeded`);
    - environment unhealthy minutes (`healthCheckedAt` transitions);
    - review cost per candidate (CostRecord joined to `AgentRun.purpose in (release_security_review, release_qa_verification)`).
  - Cost is transport-reported, as everywhere. Report cost groups by stage: planning, engineering (scope tasks), fix rounds (fix tasks) and release reviews.
- **Data scientist.** Not applicable beyond Phase 5's fixed severity threshold. The release verdict is a fixed rule (blocking = severity ≥ the quality policy's `blockSeverity`; `not_verified` on a `must` id → `high`). The fair claim is deterministic round-robin, with no scoring.
- **Data engineer.**
  - New org-scoped tables: `Release`, `ReleaseReview` (append-only), `ReleaseReport` (append-only), `Environment`, `Deployment` (terminal rows immutable).
  - New columns: `Organization`, `Task.kind`, `Job.projectId` (backfill), `CheckRun.releaseId` with `pullRequestId` nullable, `Defect.releaseId` and `releaseReviewId`.
  - Enum values; CHECK rewrites; partial unique indexes (one running deployment per environment; one pending deploy request per environment; `Environment.port` unique host-wide); NOTIFY triggers.
  - Every status change is conditional. Release, defect and approval writes happen in one short transaction per step. No podman, git or CLI call inside a transaction.
- **Solutions architect.**
  - `@aico/execution-sandbox` gains a `DeploymentRunner` (`podman` and `fake`), plus `edge.mjs` and `gateway.mjs` (Node built-ins).
  - `@aico/git-provider` gains tags (create-only), the tag-refusing hook, the GitHub release call and template v3.
  - `@aico/orchestration` gains `release/` modules (pipeline, versions, changelog, verdict, fix rounds, report), `deployments/` (operations, leases, reconcile, monitor, retention) and the fair claim.
  - `@aico/orchestration/control` gains `requestDeployment`, `cancelDeployment`, `createReleaseTask` and the `production_release` decision. It stays free of runtime, store, sandbox and git code.
  - New API modules: `releases`, `environments`, `deployments`, `release-reviews`.
  - Boundaries crossed: worker → Podman (image build, pods, networks, edge); worker → git/GitHub (tags, release); worker → claude CLI (two read-only reviews per candidate). The API reads only the database and the store.

## 4. Actors and permissions

| Action | Owner | Admin | Viewer | System |
|---|---|---|---|---|
| Read releases, environments, deployments, release reviews, reports | ✓ | ✓ | ✓ (reasons null) | – |
| Download a report (JSON or Markdown) | ✓ | ✓ | ✓ (decision reasons redacted) | – |
| Read the release policy and scheduling caps | ✓ | ✓ | ✓ | – |
| Edit the release policy (incl. freeze and windows) and the run caps | ✓ | 403 | 403 | – |
| `POST /projects/:id/releases` | ✓ | ✓ | 403 | – |
| Staging deploy, rollback, stop, start | ✓ | ✓ | 403 | pipeline, reconcile |
| Production rollback, stop, start | ✓ | ✓ | 403 | pipeline auto-rollback, reconcile |
| Production `deploy` request | ✓ | ✓ if `approverRole = ADMIN`, else 403 `APPROVER_ROLE_REQUIRED` (A-13) | 403 | pipeline |
| Approve or reject `production_release` | ✓ | ✓ if `approverRole = ADMIN`, else 403 `APPROVER_ROLE_REQUIRED` | 403 | – |
| Cancel a deployment request (`awaiting_approval`, `waiting`, `queued`) | ✓ | ✓ | 403 | cancel project |
| Cut, check, package, deploy, review, create fix tasks, tag | – | – | – | worker orchestrator only |
| Read the release commit during review | – | – | – | reviewer agent: `Read`, `Glob`, `Grep` in `rv/<runId>` only |

Gate pattern: `requireOrg(request, 'ADMIN')` for operations and decisions (`apps/api/src/modules/approvals/routes.ts:14`) and `requireOrg(request, 'OWNER')` for settings (`organization/routes.ts:16`). Approver-role and separation checks run inside the control function under the project lock (`control.ts:340`), never only in the UI.

## 5. Requirements (M = MUST, S = SHOULD, C = COULD, W = WON'T)

Source key: **Spec** = the Phase 6 spec, with ADR n where it applies; **A-n** = assumed (section 17).

### Contract and data model
- **REQ-1 (M).** `@aico/shared` vocabulary (Spec "Data model", A-4, A-30):
  - `TASK_KINDS = work | release`;
  - `RELEASE_STATUSES = building | build_failed | verifying | verification_failed | verified | released | rejected | superseded | cancelled | abandoned` (the last two from A-4);
  - `RELEASE_PHASES = checks | packaging | deploying_staging | smoke | reviewing | fixing | awaiting_approval | waiting_for_window | waiting_for_capacity | deploying_production | finalizing` (`finalizing` from A-25);
  - `RELEASE_VERDICTS = passed | failed | risk`;
  - `ENVIRONMENT_NAMES = staging | production`;
  - `ENVIRONMENT_STATUSES = empty | deploying | running | stopped | failed`;
  - `ENVIRONMENT_HEALTH = unknown | healthy | unhealthy`;
  - `DEPLOYMENT_ACTIONS = deploy | rollback | stop | start`;
  - `DEPLOYMENT_TRIGGERS = release_pipeline | manual | reconcile`;
  - `DEPLOYMENT_STATUSES = awaiting_approval | waiting | queued | running | succeeded | failed | rolled_back | cancelled | rejected`;
  - `DEPLOYMENT_PHASES = starting | health | probes | smoke | switching | draining`;
  - `RELEASE_REVIEW_KINDS = security_readiness | qa_verification`, with verdicts `passed | changes_requested | skipped | error`;
  - `APPROVAL_KINDS` gains `production_release`, and `APPROVAL_SUBJECT_TYPES` gains `deployment`;
  - `CHECK_STEPS` gains `package` and `smoke` (gate order install, build, lint, test, audit, secrets, package, smoke). `SANDBOX_STEPS` is unchanged.
  - `CHECK_RUN_TRIGGERS` gains `release`;
  - `DEFECT_SOURCES` gains `release_security_review`, `release_qa_verification`, `smoke`;
  - `RUN_PURPOSES` gains `release_security_review` and `release_qa_verification`;
  - `RUN_FAILURE_DETAILS` gains `release_build_failed`, `verification_failed`, `release_rejected`, `production_deploy_failed`, `deploy_infrastructure`, `release_image_missing`;
  - `AGENT_EVENT_TYPES` gains `release.cut`, `release.checks_finished`, `release.packaged`, `deployment.started`, `deployment.switched`, `deployment.finished`, `release.verified`, `release.fix_round`, `release.released`, `release.skipped`;
  - `LIVE_EVENT_TYPES` gains `release.status`, `environment.status`, `deployment.status`, `release_review.created`;
  - `ERROR_CODES` gains `DEPLOYMENT_IN_PROGRESS`, `RELEASE_NOT_DEPLOYABLE`, `RELEASE_IMAGE_MISSING`, `ENVIRONMENT_CAPACITY`, `RELEASE_TASK_EXISTS`, `RELEASE_POLICY_DISABLED`, `APPROVER_ROLE_REQUIRED`, `SEPARATION_OF_DUTIES`, `NOT_ENOUGH_APPROVERS`;
  - `DEPLOYMENTS_QUEUE = 'deployments'`; `RELEASE_TASK_KEY = 'release'`;
  - `AUDIT_ACTIONS` gains `release.created_manually`, `deployment.requested`, `deployment.cancelled`, `environment.port_changed` (A-17), `organization.release_policy_updated`, `organization.scheduling_updated`;
  - `AUDIT_TARGET_TYPES` gains `release`, `environment`, `deployment`.

  **Confirmed** (spec), plus the A-n values.
- **REQ-2 (M).** Prisma enums mirror REQ-1, with values added in their own migration before the tables (as in Phases 3–5):
  - new: `TaskKind`, `ReleaseStatus`, `EnvironmentName`, `DeploymentAction`, `DeploymentStatus`, `ReleaseReviewKind`;
  - extended: `ApprovalKind`, `ApprovalSubjectType`, `CheckStep`, `DefectSource`, `AgentRunPurpose`, `JobKind` (`deploy`).

  Phases, statuses that are display-only, triggers and health stay `text` columns with CHECK constraints, as in Phase 4/5. **Confirmed.**
- **REQ-3 (M).** `Organization` gains:
  - `releasePolicy jsonb NOT NULL DEFAULT` the spec default: `{"v":1,"enabled":true,"productionApproval":"risk_accepted","approverRole":"ADMIN","separationOfDuties":false,"securityReview":true,"qaVerification":true,"maxFixRounds":1,"freeze":{"active":false,"reason":null},"windows":[]}`;
  - `maxConcurrentRunsPerProject int NOT NULL DEFAULT 2` (CHECK 1–8);
  - `maxConcurrentRuns int NULL` (CHECK 1–8).

  **Confirmed.**
- **REQ-4 (M).** Changes to `Task`:
  - new column `kind TaskKind NOT NULL DEFAULT 'work'`;
  - partial unique `(projectId) WHERE kind = 'release'`: one release task per project;
  - new state-machine transition `running → pending`, used only for a release task (`state-machine.ts`).

  **Confirmed** (spec), plus the uniqueness rule (A-23).
- **REQ-5 (M).** New table **`Release`**: fields per spec line 58, with these changes:
  - statuses from REQ-1;
  - `fixRound` = the fix rounds of the current release cycle that were used before this candidate (A-3);
  - `failureDetail text NULL`.

  Constraints:
  - unique `(projectId, version, candidate)` and `(repositoryId, tag)`;
  - CHECK: `version` semver `^\d+\.\d+\.\d+$`; `tag = 'v' || version || '-rc.' || candidate`; `finalTag` null or `'v' || version`; `commitSha` 40 hex; `imageId` `^sha256:[0-9a-f]{64}$` when set; `imageSizeBytes ≤ 1073741824`; `jsonb_array_length(changelog->'entries') ≤ 200`; `releasedAt` set exactly when `status = 'released'`; `manifestKey` and `manifestSha256` set together.

  Indexes: `(organizationId, id)`, `(organizationId, projectId, id)`, `(taskId)`. Transitions are conditional updates. A partial unique `(projectId, version) WHERE status = 'released'` makes a version released at most once. **Confirmed** (spec) plus A-3, A-4.
- **REQ-6 (M).** New table **`ReleaseReview`** (append-only and no-truncate triggers, like `PullRequestReview`):
  - fields per spec line 59;
  - `runId` and the document columns are null when `skipped`, and the document is null when `error` (the Phase 5 A-15 CHECK);
  - `counts` jsonb;
  - `summary ≤ 500`;
  - `skipReason policy_off` nullable;
  - indexes `(releaseId, id)` and `(organizationId, id)`.

  **New table `ReleaseReport`** (append-only): fields per spec line 60, unique `(releaseId, version)`. **Confirmed.**
- **REQ-7 (M).** New table **`Environment`**: fields per spec line 61.
  - unique `(projectId, name)`;
  - **`port` nullable, unique across the table where not null**: ports are a host resource, allocated by the worker at the first `ensureEnvironment` (A-41);
  - `networkName` unique, `^aico-env-[0-9a-f-]{36}$`;
  - CHECK on the status and health values and `consecutiveHealthFailures ≥ 0`;
  - `leaseToken` and `leaseExpiresAt` set together;
  - `previousReleaseId ≠ currentReleaseId` when both are set.

  **New table `Deployment`**: fields per spec line 62.
  - CHECK `reason ≤ 1000`;
  - `releaseId` null exactly when `action = 'stop'`;
  - `finishedAt` set exactly for terminal statuses;
  - `podName` matches `^aico-[0-9a-f-]{36}$`.

  A trigger refuses any change to a terminal row. Partial unique `(environmentId) WHERE status = 'running'` and partial unique `(environmentId) WHERE status IN ('awaiting_approval','waiting') AND action = 'deploy'` (A-10). Indexes `(environmentId, id DESC)` and `(organizationId, id)`. **Confirmed** (spec), with S-8, A-10 and A-41.
- **REQ-8 (M).** Changes to `CheckRun`:
  - `pullRequestId` becomes nullable and the table gains `releaseId uuid NULL`;
  - CHECK: exactly one of the two is set;
  - the trigger CHECK gains `release`;
  - release check runs carry `trigger = 'release'` and `headSha = Release.commitSha`;
  - index `(releaseId, id)`.

  Changes to `Defect`:
  - new columns `releaseId uuid NULL` and `releaseReviewId uuid NULL` (foreign key to `ReleaseReview`);
  - CHECK: a release source implies `releaseId IS NOT NULL` and `pullRequestId IS NULL`;
  - a `smoke` defect has no `releaseReviewId`;
  - index `(releaseId, status)`.

  **Confirmed** (spec), plus `releaseReviewId` (S-10).
- **REQ-9 (M).** Changes to `Job`:
  - `projectId uuid NULL`, backfilled from `payload->>'taskId'` → `Task.projectId`; set on every new job, deploy jobs included;
  - `kind` gains `deploy` with payload `{ deploymentId }`;
  - partial index `(queue, projectId, runAfter, id) WHERE status = 'queued'` for the fair claim.

  **Confirmed.**
- **REQ-10 (M).** CHECK constraint rewrites for:
  - `AgentRun.failureDetail` (REQ-1 values);
  - `AgentRun_phase5_check` (the new purposes are nested);
  - `AgentEvent_type_check` (REQ-1 events);
  - `CheckRun_values_check` (trigger `release`, and the log key unchanged);
  - `Organization` checks for `releasePolicy` being an object and the cap ranges.

  **Confirmed** (E17, S-11).
- **REQ-11 (M).** Artifact store key families, each built from ids only:
  - `org/<o>/project/<p>/release-review/<reviewId>.json`;
  - `…/release-report/<reportId>.json`;
  - `…/release-manifest/<releaseId>.json`;
  - `…/deployment-log/<deploymentId>.log`.

  These are added to `KEY_PATTERN` and `TEMP_PATTERN`, with builder functions. `artifacts:gc` treats `ReleaseReview.documentKey`, `ReleaseReport.documentKey`, `Release.manifestKey` and `Deployment.logKey` as referenced. **Assumed (A-8):** the spec's report key is nested and not id-only (S-9).
- **REQ-12 (M).** The approval payload union gains `productionReleasePayloadSchema`:

  ```
  { releaseId, version, candidate, tag, commitSha, imageId, projectName,
    trigger: release_pipeline|manual, deploymentId|null, requestedBy {id,name}|null,
    verdict: passed|risk, policy { productionApproval, approverRole, separationOfDuties },
    askedBecause: always|accepted_risk|open_release_defects,
    verification { health, probes, smoke: passed|failed|skipped, securityReview, qaVerification },
    defectsInScope[{ defectId, source, severity, title, status, blocking, release: boolean }] (≤ 100), defectsInScopeCount,
    openBlockingReleaseDefectIds[], stagingUrl|null, reportId }
  ```

  The approval base gains `deployment {id, environmentId, environmentName}|null`. `technicalPlanTaskSchema` gains `kind: work|release`, and its `role` admits ENGINEERING_LEAD for `kind = release` only (A-24). `pendingApprovalSchema` gains the kind. **Confirmed** (spec line 47) plus A-24.

### Release policy and scheduling settings
- **REQ-13 (M).** `releasePolicySchema` is strict:
  - `v: 1`, `enabled: boolean`;
  - `productionApproval ∈ always|risk_accepted|never`, default `risk_accepted`;
  - `approverRole ∈ ADMIN|OWNER`;
  - booleans `separationOfDuties`, `securityReview`, `qaVerification`;
  - `maxFixRounds` an integer from 0 to 2;
  - `freeze { active: boolean, reason: string ≤ 300 | null }`; `reason` is required (1–300 characters) when `active`;
  - `windows`: at most 14 items `{ days: ('mon'…'sun')[] (1–7, unique), start: 'HH:MM', end: 'HH:MM' }`, UTC. `end < start` wraps past midnight and `day` names the start day. `end = start` is invalid. Empty means any time.

  A malformed stored value reads as the default (as `toPolicy`, `organization/service.ts:9-12`). **Confirmed** (spec line 46), with the window shape assumed (A-11).
- **REQ-14 (M).** `PATCH /organization/settings` (OWNER) accepts `releasePolicy` (replaced whole), `maxConcurrentRunsPerProject` and `maxConcurrentRuns`, under the organization lock.
  - Audit `organization.release_policy_updated` with `from` and `to` when the policy changed by deep comparison; `organization.scheduling_updated` when a cap changed.
  - Turning `separationOfDuties` on requires at least two memberships at `approverRole` or above (OWNER counts for ADMIN). Otherwise 409 `NOT_ENOUGH_APPROVERS`.
  - In the same transaction, any change to `freeze` or `windows` makes due now every queued production-waiting job: release jobs whose release phase is `waiting_for_window`, and `deploy` jobs of `waiting` deployments. They re-evaluate at claim.

  **Confirmed** (spec lines 48, 122), plus A-11.
- **REQ-15 (M).** The snapshot rule:
  - `Release.policy` snapshots the release policy and the quality policy's `blockSeverity` at cut;
  - pipeline decisions use the snapshot for `productionApproval`, `approverRole`, `securityReview`, `qaVerification` and `maxFixRounds`;
  - `freeze` and `windows` are always read live at deploy time;
  - `separationOfDuties` is enforced only when it is on in the governing policy (snapshot or current) **and** in the current policy (A-12);
  - manual deployments use the current policy (A-14).

  **Assumed** (A-11, A-12, A-14), S-16, S-17.
- **REQ-16 (M).** A policy change never alters a release in flight, except freeze, windows and the separation relaxation (REQ-15). A pending approval keeps its payload's `askedBecause`. **Confirmed.**

### Release task creation and existing projects
- **REQ-17 (M).** When the Engineering Lead's output is accepted, the release policy is `enabled` and the plan has at least one coding task (FRONTEND, BACKEND, SECURITY or QA), `createEngineeringTasks` adds one `Task(kind = release)` with:
  - key `release` (`release-2`, … when the plan uses the key, like `testPlanTaskKey`);
  - role ENGINEERING_LEAD, assigned to the planning Eng Lead;
  - `createdByAgentId` null and `outputSchemaId` null;
  - title "Release the project" and a fixed objective;
  - `acceptanceCriteria` ["Every engineering task merged", "The release passed its staging verification", "Production serves the release"];
  - `traceIds` [] and estimate null;
  - dependencies on every other task the plan created (engineering tasks, UI_UX included, and `qa-test-plan`).

  The release task is listed in the `technical_plan` payload (`kind: release`, `runnable: true`). It is `awaiting_approval` behind that approval when the plan is held, otherwise `pending`. **Confirmed** (spec line 34).
- **REQ-18 (M).** With the policy disabled at Eng Lead acceptance, no release task is created and projects complete after their merges as in Phase 5. With the policy disabled when an existing release task's run starts, the run succeeds without a release: event `release.skipped`, task `succeeded`, project completes (A-20). **Confirmed** (spec line 95) plus A-20.
- **REQ-19 (M).** `POST /projects/:id/releases` (ADMIN) creates the release task for a project that has none, under the organization lock and then the project lock (control `createReleaseTask`). Preconditions, in order:
  1. Another organization's project → 404.
  2. A cancelled or cancelling project → 409 `PROJECT_CANCELLED`.
  3. A release task already exists → 409 `RELEASE_TASK_EXISTS`.
  4. The policy is disabled → 409 `RELEASE_POLICY_DISABLED`.
  5. No `ready` repository → 409 `CONFLICT` reason `no_repository`.
  6. Any engineering task not `succeeded` → 409 `CONFLICT` reason `engineering_not_done`.
  7. Reopening would exceed five open projects → 409 `TOO_MANY_ACTIVE_PROJECTS`.

  On success: the task depends on every engineering task (`assigneeRole` in ENGINEERING_TASK_ROLES, plus `qa-test-plan` if present), with parent = the Eng Lead task and assignee = that task's agent. The project reopens `completed|failed → active`, `resolveProject` queues the release, and the audit row `release.created_manually` is written. Response 201 with `{ taskId }`. **Confirmed** (spec line 115) plus A-23.
- **REQ-20 (M).** Retrying a failed engineering task reopens a `dependency_not_satisfiable` release task through the existing rule (`control.ts:310-323`), and its next run cuts from the new `main`. Retrying the release task itself (`failed` with `release_build_failed`, `verification_failed`, `release_rejected`, `production_deploy_failed`, `deploy_infrastructure`, `release_image_missing`, or a `blocked` retryable reason) starts a new release cycle: `fixRound` restarts at 0 (A-3). **Confirmed** (spec line 95) plus A-3.
- **REQ-21 (M).** Projects finished before Phase 6 are untouched by the migration: `completed` stays completed, there is no release task and no environment. A project active at migration time whose Eng Lead plan was already accepted gets no release task automatically; the admin path is REQ-19. **Confirmed** (spec line 95).

### Release run: dispatch, resume, cut, versions, changelog, tags
- **REQ-22 (M).** Dispatch by `Task.kind = release` happens in `startRun` before the agent, schema and budget checks of E1. The release run:
  - takes the same job, project and organization locks;
  - refuses paused and cancelling projects as today;
  - creates an `AgentRun` on the assigned Eng Lead's current config version with `purpose = task` and `runTimeoutSeconds` from REQ-24;
  - skips agent usability, the organization pre-call check and the agent daily-limit check, because it makes no model call (A-2);
  - moves the task `queued → running`.

  **Assumed** (A-2), S-3, S-20.
- **REQ-23 (M).** **Preflight** (start transaction):
  1. Snapshot the release and quality policies (REQ-15).
  2. Pick reviewers as in Phase 5, when the snapshot enables them: the oldest enabled, unarchived, unsuspended SECURITY and QA agents under their daily limit (`pickReviewers`, `orchestrator.ts:727`).
  3. If a required reviewer is missing → run `failed` (`policy_violation`, `review_unavailable`), task `blocked agent_unavailable`, no other work.

  **Confirmed** (spec line 82). The environment-capacity check moves after the cut (REQ-27, A-5).
- **REQ-24 (M).** One deadline covers the run: `WORKER_RELEASE_RUN_TIMEOUT_SECONDS` (default 3,600, range 300–14,400). The reviews use the Phase 5 time-reserve rule. When the deadline is reached, the run fails `timeout` (retryable) after the in-flight container is killed and the staging candidate pod is removed. **Confirmed** (spec line 93).
- **REQ-25 (M).** **Resume check**, in this order:
  1. Production already serves this cycle's verified candidate (`Environment(production).currentReleaseId = release.id`, release `verified`) → step 10's finalization only (phase `finalizing`).
  2. A `verified` candidate of this task whose `production_release` approval is approved, or for which the snapshot asks none → step 10.
  3. A `verified` candidate waiting for an approval that is still pending → impossible while the task is `awaiting_approval`. Defensively, the job is finished `done`.
  4. A `building` candidate in phase `waiting_for_capacity` whose `commitSha` equals current `main` → continue at the capacity check (REQ-27).
  5. Any other `building` or `verifying` candidate of the task → `abandoned` (A-6). A `verifying` candidate in phase `fixing` (its fix tasks merged) is instead marked `superseded` by the cut that follows.
  6. The current `main` already has a `released` release of this project → succeed (task `succeeded`, no new candidate).

  **Confirmed** (spec line 83) plus A-6, A-25.
- **REQ-26 (M).** **Cut**:
  1. Read `main` from the provider.
  2. Reuse a `verified`, unrejected candidate of the same commit; otherwise create the next candidate.
  3. The version is `0.1.0` when the project has no released release. Otherwise it is the next patch when every changelog entry's task is a release-fix task (key `release-fix-*`), else the next minor (minor + 1, patch 0).
  4. The candidate number is `max(candidate for version) + 1`.
  5. `baseReleaseId` is the latest `released` release.
  6. The changelog is built from `git log <base commit>..<release commit>` (`--first-parent main`). Each commit's **final** trailer block gives `AICO-Task` and `AICO-Pull-Request`. These are joined to tasks of this project (ids of other projects are ignored) and pull requests, giving entries `{ taskId, taskKey, role, title, pullRequestNumber, pullRequestTitle, commitSha }` in commit order, capped at 200 with `totalCount`.
  7. `Release(status = building, phase = checks, policy, changelog, fixRound)`, event `release.cut`.

  A changelog with no entry (main unchanged since the last release) → step 6 of REQ-25. **Confirmed** (spec line 35) plus A-34, A-38.
- **REQ-27 (M).** **Tags and capacity at cut:**
  - The local hook refuses pushes to `refs/tags/*` and to `main`. The release run calls `ensureRepository` first, which reinstalls the hook on older repositories.
  - The candidate tag is written create-only: local `update-ref refs/tags/<tag> <sha> 0000…`; GitHub `POST /repos/{o}/{r}/git/refs`, where a 422 is followed by a `GET` that compares the sha.
  - An existing tag at the same sha is reused. At another sha it is a `provider_refused` failure, not retryable (A-39).
  - **Capacity check** after the tag: count environments with `desiredState = running` host-wide, excluding this project's staging when it is already desired running. At `WORKER_MAX_RUNNING_ENVIRONMENTS`: release phase `waiting_for_capacity`, job requeued in 5 minutes with its attempt refunded, run ends `succeeded` as a step, task back to `queued`, no checks yet.

  **Confirmed** (spec lines 16, 84) plus A-5.
- **REQ-28 (M).** Release run events carry ids, shas, statuses and counts only (REQ-1 list). Workspaces `rel/<runId>`, `img/<runId>` and `rv/<runId>` are deleted on every exit path and swept at start like `ws/` (A-7). **Confirmed** (spec line 93) plus A-7.

### Release checks and package
- **REQ-29 (M).** In a fresh workspace `rel/<runId>` at the release commit, the run executes install, build, lint and test in the sandbox with the Phase 4/5 flags (lint `skipped` on template v1), then the audit gate (cache per lockfile, ADR 0012).
  - Each step is a `CheckRun(releaseId, trigger = release)` with its log.
  - Unaccepted blocking advisories become repository `audit` defects as in Phase 5. They do not fail the release: they are risk listed for the approval (they count as "open" under `never`). See S-18.
  - Event `release.checks_finished`.

  **Confirmed** (spec line 85), with S-18 (the spec's "blocking" for audit).
- **REQ-30 (M).** Check failures:
  - A failed, timed-out or errored sandbox step caused by the code → release `build_failed` (`failureDetail release_build_failed`); run `failed` (`tool_error`, `release_build_failed`, not retried automatically); task `failed`, retryable by an admin.
  - Infrastructure (podman unavailable, sandbox error) → `check_infrastructure`, retryable (job retry). The candidate is `abandoned` at the next cut.

  There is no corrective agent call. **Confirmed** (spec line 36).
- **REQ-31 (M).** **Package** (`CheckRun(step = package)` with the build log):
  1. Assemble `img/<runId>` from `api/dist`, `web/dist`, the root and workspace `package.json`, `package-lock.json` and the platform's `gateway.mjs`.
  2. Run `npm ci --omit=dev --offline --ignore-scripts --workspace=api` in the sandbox with `--network=none` and the warm per-lockfile cache.
  3. Run `podman build --network=none --pull=never` with a generated Containerfile:
     - `FROM <sandbox image>@sha256:<digest>`;
     - only `COPY --chown=0:0` lines;
     - `USER 1000:1000`, `WORKDIR /app`;
     - OCI labels `org.opencontainers.image.revision`, `.version` and `aico.project`;
     - no `RUN`, `ENTRYPOINT`, `CMD`, `ADD`, `ARG`, `ENV` or `ONBUILD` from any input.
  4. Tag `localhost/aico/<projectId>:<version>-rc.<n>`.
  5. Store `imageId`, `imageRef`, `imageSizeBytes` and the manifest (`[{ path, size, sha256 }]`, sorted) under `release-manifest/<releaseId>.json`.
  6. Event `release.packaged`.

  **Confirmed** (spec line 37, ADR 0015).
- **REQ-32 (M).** Package failures:
  - `api/dist/server.js` or `web/dist/index.html` missing, or an image over 1 GiB → package `failed`, release `build_failed` (`release_build_failed`, not retried automatically). The image is removed when it exceeds the cap.
  - A podman or npm-offline infrastructure failure → `deploy_infrastructure`, retryable.

  **Assumed** (A-40 splits code-caused from infrastructure failures).
- **REQ-33 (M).** Deployments reference the image by id. A deployment whose image id is absent from the image store fails `release_image_missing` (not retryable) and sets `imageRemovedAt`. **Confirmed** (spec lines 16, 100).

### Deployment runtime (ADR 0015)
- **REQ-34 (M).** `@aico/execution-sandbox` exports `DeploymentRunner` with the operations `buildImage`, `ensureEnvironment`, `startPod`, `probe`, `runSmoke`, `switchUpstream`, `stopPod`, `removePod`, `removeImage`, `imageExists`, `listOwned` and `inspectEdge`. It has a `podman` driver and a `fake` driver. The fake is selectable only under `WORKER_DEPLOY_DRIVER=fake` and refused in production. Node built-ins only; argv arrays, never a shell. **Confirmed** (ADR 0015 "Drivers").
- **REQ-35 (M).** **Environments** are created on first deploy under the project lock, one per `(project, name)`: by the release run, or by the API's manual request with `port` null (A-41). The worker allocates the port at the first `ensureEnvironment`. Each environment has:
  - a port (REQ-39);
  - an `--internal` netavark network `aico-env-<environmentId>`;
  - a long-lived **edge** container `aico-edge-<environmentId>`, running the platform's `edge.mjs` on the pinned base image, attached to the environment network and to the default network, publishing only `127.0.0.1:<port>:8080`.

  `ensureEnvironment` is idempotent and runs at the start of every operation. It recreates a missing network or edge and rewrites the upstream file from the database. **Confirmed** (spec line 38) plus A-18.
- **REQ-36 (M).** **Per deployment**, a pod `aico-<deploymentId>` on the environment network holds two containers:
  - the **app** (release image, `node /app/api/dist/server.js`, `PORT=3000`);
  - the **gateway** (`node /aico/gateway.mjs`). It serves `web/dist` with SPA fallback to `index.html` and proxies `/api/*` to `127.0.0.1:3000` with the prefix stripped. It answers `/__aico/health` with 200 only if the gateway is up, the API's `GET /health` returns 200 within 2 s, and `index.html` exists.

  **Confirmed** (spec line 38).
- **REQ-37 (M).** **Hardening** of every edge, app, gateway, probe and smoke container:
  - rootless; `--read-only`; `--tmpfs /tmp:rw,size=64m,nosuid,nodev,noexec`;
  - `--user 1000:1000`; `--cap-drop=all`; `--security-opt no-new-privileges`;
  - `--pids-limit`, `--memory`, `--cpus`: app 256 / 384m / 1, gateway and edge 64 / 96m / 0.5, probe and smoke as the sandbox test step;
  - `--ulimit nofile=4096`; `--log-opt max-size=1m`;
  - `--restart=on-failure:3` for edge, app and gateway only;
  - labels `aico.env`, `aico.deployment`, `aico.release`, `aico.instance` and never `aico.managed`. Probe and smoke containers are run-scoped and labelled like sandbox containers when a run exists, otherwise `aico.deployment`;
  - environment variables only `PORT`, `NODE_ENV=production`, `AICO_ENVIRONMENT`, `AICO_RELEASE`;
  - no host bind mount except the edge's read-only `edge.mjs` and its read-only upstream directory, and the smoke container's read-only workspace with a writable `.aico/` (REQ-50).

  **Confirmed** (spec line 40, ADR 0015).
- **REQ-38 (M).** No route out:
  - app, gateway, probe and smoke containers attach only to the environment's `--internal` network;
  - no container except the edge publishes a port, and the edge publishes only on `127.0.0.1`;
  - the edge makes no outbound connection other than to the current gateway's address read from the upstream file.

  Verified by the real-Podman tests in AC-24 and the probe recorded in ADR 0015 lines 44–47. **Confirmed.**
- **REQ-39 (M).** **Ports:**
  - `WORKER_ENV_PORT_RANGE` (default `20000-20999`) is validated at worker start. It must lie within 1024–32767 and be disjoint from 3100, 4000, 4001, 4100, 4200, 54329, `WORKER_HEALTH_PORT`, the `DATABASE_URL` port and `WORKER_RESERVED_PORTS`; otherwise the worker refuses to start with the offending port named.
  - Allocation, under the environment's project lock plus a transaction advisory lock `aico_env_port`: the lowest port in the range that no `Environment` row holds and that binds on `127.0.0.1` at that moment. The port is kept for the environment's life.
  - `EADDRINUSE` when the edge publishes, with no edge of ours on that port → a new port is allocated, `environment.port_changed` is audited (system actor) and `environment.status` is notified (A-17).
  - No free port → manual 409 `ENVIRONMENT_CAPACITY` reason `ports_exhausted`; pipeline `failed deploy_infrastructure`.

  **Confirmed** (spec line 41) plus A-17.
- **REQ-40 (M).** The edge is platform code in `@aico/execution-sandbox` (`edge.mjs`, Node built-ins). It:
  - proxies HTTP/1.1 to the upstream gateway;
  - refuses request bodies over 1 MiB (413), header blocks over 16 KiB (431) and upstream responses slower than 30 s (504);
  - answers 503 with a fixed body when the upstream file is empty (stopped) or unreadable;
  - never follows redirects; never logs request bodies.

  **Confirmed** (spec line 140).
- **REQ-41 (M).** **Cookie isolation:**
  - Environment URLs are `http://127.0.0.1:<port>`.
  - The edge removes every cookie named in `WORKER_PLATFORM_COOKIE_NAMES` (default `aico_session`; must equal the API's `SESSION_COOKIE_NAME`) from the `Cookie` request header.
  - It drops every `Set-Cookie` response header that names one of them, case-insensitively (including the `__Host-` and `__Secure-` prefixed forms), or that carries a `Domain` attribute.
  - Other cookies pass unchanged.

  **Confirmed** (spec line 42) plus A-32.
- **REQ-42 (M).** **Blue/green deploy** (one operation, environment lease held). Each phase is written to the `Deployment` row (`starting → health → probes → smoke → switching → draining`):
  1. `ensureEnvironment`.
  2. Start the new pod.
  3. Probe `/__aico/health` from a probe container on the environment network: up to 60 s for startup, 2 s per request.
  4. Platform probes: `GET /` returns 200 `text/html`; `GET /api/health` returns 200 with JSON `{"status":"ok"}`.
  5. Smoke tests, staging only (REQ-50).
  6. **Switch:** commit `Environment.currentDeploymentId`, `currentReleaseId`, `previousDeploymentId` and `previousReleaseId` (deployment `switching`), then replace the upstream file atomically (write, fsync, rename).
  7. Drain 5 s, then stop the old pod and keep it stopped as `previous`. Remove the deployment's pod from before that.
  8. Deployment `succeeded`, environment `running`, `health = unknown` until the next monitor tick.

  A failure before the switch removes the new pod and leaves the environment serving its previous release, unchanged. **Confirmed** (spec line 39) plus A-10.
- **REQ-43 (M).** **Production post-switch check:** after the switch, the production edge URL is probed once more (health and platform probes via `127.0.0.1:<port>`). On failure the upstream switches back to the previous deployment's pod (started again if it was stopped), the environment pointers are restored, the deployment ends `rolled_back` and the run fails `production_deploy_failed` (retryable). With no previous deployment, the environment becomes `failed` with `current` null and the edge answers 503 (A-16). **Confirmed** (spec line 39) plus A-16.
- **REQ-44 (M).** **Rollback** targets `previousReleaseId`. It starts the previous pod, or recreates it from the retained image, then probes, switches and drains as in REQ-42 (no smoke, no approval, not held by freeze or windows). With no previous release → 409 `RELEASE_NOT_DEPLOYABLE` reason `no_previous_release`. When `previous.imageRemovedAt` is set → 409 `RELEASE_IMAGE_MISSING`. After a rollback, the release that was current becomes `previous`. **Confirmed** (spec lines 49, 100) plus A-16.
- **REQ-45 (M).** **Stop** empties the upstream (edge 503), stops the current pod and sets `desiredState stopped`, `status stopped`, `health unknown`. It keeps the port, network, edge and the current/previous pointers. **Start** redeploys the current release through REQ-42 without smoke and without approval, and needs a capacity slot (409 `ENVIRONMENT_CAPACITY`). Stop on a stopped environment → 409 `CONFLICT` `already_stopped`; start on a running one → 409 `already_running` (A-15). **Confirmed** (spec line 49) plus A-15.
- **REQ-46 (M).** **Environment lease**, like the merge lease (`engineering.ts:1255-1310`):
  - `leaseToken` and `leaseExpiresAt` are set by a conditional `UPDATE … WHERE leaseToken IS NULL OR leaseExpiresAt < now()`;
  - renewed every `lease/3`, with a 120 s lease;
  - released at the end.

  A holder that takes an expired lease must first reconcile that environment: inspect its pods, mark the interrupted `running` deployment `failed` with `failureDetail interrupted`, remove that deployment's pod unless it is the database's current or previous one, and rewrite the upstream to the database's current pod, starting it if it is stopped. **The database is the source of truth.** **Confirmed** (spec line 100) plus A-10.
- **REQ-47 (M).** Every operation writes its `Deployment` row before any container work. It stores a capped startup and probe log (≤ 256 KB, head and tail, as check logs) under `deployment-log/<id>.log` with sha256, and records `durationMs`, `startedAt` and `finishedAt`. Terminal rows never change (trigger). **Confirmed** (spec line 62).

### Staging verification and template v3
- **REQ-48 (M).** Staging verification order: health → platform probes → smoke (template v3) → switch → reviews. Production gets health and platform probes only. **Confirmed** (spec line 43).
- **REQ-49 (M).** **Template v3** (`TEMPLATE_VERSION = 3`):
  - `smoke/health.smoke.test.ts`, which checks `GET ${SMOKE_BASE_URL}/api/health` and `GET ${SMOKE_BASE_URL}/`;
  - `vitest.config.smoke.ts`: include `smoke/**/*.smoke.test.ts`; JSON reporter to `.aico/smoke-results.json`; `cacheDir` under `/tmp`, or cache off, because the workspace is read-only (S-21);
  - root script `smoke: vitest run --config vitest.config.smoke.ts`;
  - `web/vite.config.ts` with a dev proxy that rewrites `/api` to the API port;
  - README conventions: the web app calls the API under `/api`; keep `GET /health`; listen on `PORT`.

  `vitest.config.*` and `.aico/**` stay protected. QA tasks may add `smoke/**/*.smoke.test.ts` (already allowed by `outside_role_scope`). `vitest.config.ts` keeps `smoke/**` out of `npm test`. Repositories on templates v1 and v2 record smoke as `skipped` with summary "template v1|v2" (A-21). **Confirmed** (spec line 52) plus A-21.
- **REQ-50 (M).** The **smoke step** runs `npm run smoke` in a hardened container (REQ-37):
  - on the environment network only;
  - with `rel/<runId>` mounted read-only and only `.aico/` writable (a tmpfs, or a scratch directory mounted over `.aico`);
  - with `SMOKE_BASE_URL=http://<new gateway address>:8080` and the sandbox step timeout.

  `.aico/smoke-results.json` is deleted before the step, then read only if it is 64 KB or less, and Zod-validated as untrusted evidence. The gate is the exit code. Result: `CheckRun(step = smoke)`. **Confirmed** (spec line 87).
- **REQ-51 (M).** A health, probe or smoke failure:
  - the new pod is removed and staging is unchanged;
  - deployment `failed`;
  - `smoke` defects are created, one per failing probe and one per failing smoke test (from parsed results, or one for the whole step when unparseable). Each has severity `high`, `blocking` true, `remediable` true, and an 8 KB log tail as inert text in `description`;
  - an infrastructure cause (podman error, port, image missing) → no defect, run `deploy_infrastructure` (retryable);
  - then the verdict step.

  **Confirmed** (spec line 87) plus A-28.
- **REQ-52 (M).** After the switch, the candidate stays on staging even when reviews or the verdict fail, for inspection (spec line 45). **Confirmed.**

### Release reviews (ADR 0016)
- **REQ-53 (M).** Output schemas `security.release_review` v1 and `qa.release_verification` v1, exactly per spec lines 73–76:
  - strict; no verdict field;
  - caps: 64 KB per output, 30 findings, 150 criteria, 10 evidence items per criterion, 10 residual risks; `title` 200, `description` and `recommendation` 2,000 characters;
  - `category` for security = the Phase 5 security categories plus `release_configuration`;
  - QA `criteria` lists every `must` id of the project's latest requirements and backlog exactly once; `not_testable` needs `notes`.

  **Confirmed.**
- **REQ-54 (M).** Reference checks run in the two-call loop, with one corrective call listing the issues:
  - paths tracked at the release commit, lines within the file;
  - `traceId` among the input ids;
  - `smoke_test` refs among the parsed smoke results;
  - `test_case` refs among the test plan's `TC-n`;
  - `unit_test` refs that are tracked test files;
  - `defectId` among the open release defects sent, of the reviewer's own source.

  Still invalid → review `error`, run `failed` `review_invalid` (not retried automatically, as Phase 5 A-7). The secret scan of outputs (ADR 0012) applies. **Confirmed.**
- **REQ-55 (M).** Review export: the tracked files of the release commit go into `rv/<runId>`, with no `.git`, no symlinks and no `node_modules`. The two reviews run in parallel as nested runs:
  - `parentRunId` = the release run; `purpose` `release_security_review` / `release_qa_verification`; `round` = the candidate number;
  - each has its own reviewer agent and config;
  - transport `--tools Read,Glob,Grep` with no permission mode or `--add-dir` (the Phase 5 read-only argv);
  - the reviewer's and the organization's pre-call and post-call budget checks, with suspension of the reviewer on its own limit;
  - `--max-budget-usd` recomputed per call.

  **Confirmed** (spec line 88).
- **REQ-56 (M).** Prompt inputs, all as inert JSON in `<handoff>`, each capped:
  - both reviews: changelog, policy snapshot, release check and smoke summaries, parsed smoke results, audit summary, open release defects of earlier candidates;
  - QA: the `must` ids with their statements and acceptance criteria, the test plan cases, and each merged pull request's QA criteria coverage;
  - security: the technical plan's non-functional requirements, the repository file list and the accepted security defects in scope.

  Each prompt is limited to 128 KB of inputs, with a truncation marker. A prompt over 80% of the reviewer's `maxTokensPerRun` gets the Phase 5 P-3 rule: no call, run fails `review_unavailable`, no suspension. **Confirmed** (spec line 88).
- **REQ-57 (M).** Each validated review gets a `ReleaseReview` row and its document. `previousDefects` move earlier open release defects of the same source: `fixed` sets `resolvedByRunId`; `still_present` leaves them open. Blocking findings become open release defects (`releaseId`, `releaseReviewId`, `taskId` = the release task, the release run id, `remediable` per the Phase 5 rules). Event `release_review.created`. **Confirmed** (spec line 88).
- **REQ-58 (M).** With `securityReview` or `qaVerification` off in the snapshot, the review is recorded `skipped` (`policy_off`, no run). The verdict then ignores that review. **Confirmed** (spec lines 44, 46).

### Verdict, defects, fix rounds
- **REQ-59 (M).** QA rule: every `must` id with `not_verified` becomes a synthesized finding `missing_verification`, severity `high`, `findingId = <traceId>`. `partially_verified` produces no synthesized finding. **Confirmed** (spec line 74).
- **REQ-60 (M).** Verdict:
  - no open blocking release defect of this cycle → release `verified`, `verdict passed`, event `release.verified`;
  - otherwise the fix-round rule (REQ-61);
  - exhausted (no rounds left, or no remediable defect): any open `smoke` defect → release `verification_failed`, task `failed` (`verification_failed`); review findings only → `verified` with `verdict risk`.

  **Confirmed** (spec line 89).
- **REQ-61 (M).** A **fix round** applies while `fixRound < maxFixRounds` and at least one remediable open blocking release defect exists:
  - Defects are grouped by role: `smoke` → BACKEND when the failing probe was `/api/health` or only API tests failed, else FRONTEND; security → SECURITY; QA `missing_verification` → QA; other QA findings by path (`web/` → FRONTEND, else BACKEND).
  - At most 10 defects per task; more creates a second task of that role (key suffix `-2`).
  - Roles with no eligible agent are skipped, and their defects count as non-remediable for this round (A-22).
  - Fix tasks: `kind work`; key `release-fix-<round>-<role lowercase>[-n]`; parent = the release task; `createdByAgentId` null; the role's output schema (`engineer.code_change`); the oldest eligible agent; `acceptanceCriteria` = defect titles; the defects passed as inert JSON inputs; no dependencies and no plan approval. Dependency edges: the release task depends on each fix task.
  - The release: `fixRound + 1`, phase `fixing`, event `release.fix_round`.
  - The run ends `succeeded` as a step, the task goes `running → pending`, the job is `done`, and `resolveProject` queues the fix tasks.

  When every fix task has succeeded, the release task is queued and its next run cuts `rc.n+1`, carrying `fixRound` (A-3). A failed or blocked fix task blocks the release task `dependency_not_satisfiable`, so the project fails; retrying the fix task reopens it. **Confirmed** (spec line 89) plus A-3, A-22.
- **REQ-62 (M).** Release-fix task runs go through the full Phase 5 gated pipeline (secrets, checks, audit, reviews, remediation, quality-gate decision). `buildHandoff` resolves the plan parent of a fix task through the release task to the Eng Lead task (technical plan artifact and summary), and adds `requiredInputs.releaseDefects` (≤ 10, inert JSON) (S-12, A-22). **Assumed** (A-22).
- **REQ-63 (M).** Defect transitions added:
  - `open → fixed` when the next candidate's review reports it `fixed`, or for `smoke` defects when the same probe or test passes on the next candidate;
  - `open → accepted` through a `production_release` approve, with `resolvedById` and the reason;
  - `open → obsolete` when the release task is cancelled or the release ends `rejected`, `cancelled` or `abandoned`, except defects carried to the next candidate of the same cycle (A-6).

  `smoke` defects caused by infrastructure are never created (REQ-51). **Confirmed** (spec line 64) plus A-6.
- **REQ-64 (M).** Bounds per release cycle: at most `1 + maxFixRounds` verified-or-failed candidates (abandoned and capacity-waiting candidates excluded), each with at most 4 review calls (2 reviews × 2 calls). Unit and integration tests count the cost records. **Confirmed** (spec line 22) plus A-3.

### Production approval and promotion
- **REQ-65 (M).** `approvalNeeded(policy, scope)` is pure and decided per the table in section 6.
  - **Scope risk** is any of:
    - a defect with status `accepted` or `wont_fix` whose `taskId` is a changelog task (pull request gates and admin resolutions);
    - a repository `audit` defect `accepted`/`wont_fix` whose fingerprint appears in this release's audit result;
    - a repository `audit` defect `open` and blocking from this release's audit (REQ-29);
    - an open release defect of this cycle (verdict `risk`).
  - **Open blocking release defects** are open release defects of this cycle plus open blocking audit defects from this release's audit.

  **Confirmed** (spec line 46) plus A-27.
- **REQ-66 (M).** When an approval is needed (pipeline):
  1. Write report version n (`stage verification`).
  2. Create one pending `production_release` approval (subject `task` = the release task) with the REQ-12 payload.
  3. Run `needs_input`, task `running → awaiting_approval`, release phase `awaiting_approval`.

  All of this in one transaction. When none is needed, go to step 10 in the same run. **Confirmed** (spec line 90).
- **REQ-67 (M).** Approver checks, in the control, under the project lock:
  1. The decider's membership role ≥ `approverRole` of the governing policy, else 403 `APPROVER_ROLE_REQUIRED`.
  2. With separation of duties in force (REQ-15), the decider must not be:
     - the `resolvedById` of any defect in scope with status `accepted` or `wont_fix`;
     - the `decidedById` of an approved `quality_gate` approval of a changelog task;
     - the deployment's `requestedById` (manual path).

     Otherwise 409 `SEPARATION_OF_DUTIES`, with `details.reason` `accepted_risk_in_scope` or `requested_deployment`.
  3. A reason (1–1000 characters) is required when `openBlockingReleaseDefectIds` is non-empty, else 400 `VALIDATION_FAILED`. Otherwise it is optional and stored.

  Rejecting needs the approver role too (same 403). Rejecting is not subject to separation of duties. **Confirmed** (spec line 47) plus A-12.
- **REQ-68 (M).** Decision effects (`decideApproval`, kind `production_release`).
  - **Approve:**
    - the listed open blocking release and audit defects become `accepted` (`resolvedById`, reason, `resolvedAt`);
    - pipeline path: task `awaiting_approval → pending` with `maxAttempts = attempts + 3`, then `resolveProject` queues it;
    - manual path: the deployment goes `awaiting_approval → queued` with a job, or → `waiting` when a freeze or window applies.
  - **Reject:**
    - pipeline path: release `rejected`, open release defects of this cycle `obsolete`, task `awaiting_approval → failed` (`release_rejected`, retryable by an admin), final report;
    - manual path: deployment `rejected`.
  - Repeating the same decision is a 200 no-op; the opposite decision → 409 `APPROVAL_ALREADY_DECIDED`.
  - Audit `approval.approved|rejected` with `decisionReason`.

  **Confirmed** (spec line 47).
- **REQ-69 (M).** **Production deploy (step 10):**
  1. Freeze and windows first (REQ-74). Waiting requeues the job, refunds the attempt and sets phase `waiting_for_window`.
  2. Capacity next (REQ-88), with phase `waiting_for_capacity`.
  3. Environment lease, then `Deployment(trigger = release_pipeline, action = deploy)` and phase `deploying_production`. Blue/green without smoke, plus the post-switch check (REQ-43).
  4. A failure keeps or restores the previous release and fails the task `production_deploy_failed` (retryable). The release stays `verified`.

  **Confirmed** (spec line 91).
- **REQ-70 (M).** **Finalization** (phase `finalizing`), each step idempotent:
  1. The final tag `v<version>`, create-only at the release commit (REQ-27 rules).
  2. GitHub driver: a GitHub release with `tag_name`, name `v<version>` and a body that is the changelog only, with PR titles escaped as in Phase 4 (`escapeForGitHub`). On a 422 because it already exists → `GET /releases/tags/{tag}`.
  3. Then, in one transaction: release `released`, `finalTag`, `releasedAt`; sibling `verified` candidates of the same version → `superseded`; final report version; task `succeeded`; `resolveProject` (project `completed`); event `release.released`.

  A provider failure in steps 1–2 → run `failed` `provider_unavailable` (retryable). Production keeps serving the release and the next attempt resumes at finalization (REQ-25.1, A-25). **Confirmed** (spec line 91) plus A-25.
- **REQ-71 (M).** GitHub sees only: candidate and final tags, and on promotion one release whose body is the changelog (task key, role, title, PR number and title). Findings, defects, verification, reports and reasons are never sent. **Confirmed** (spec line 20).
- **REQ-72 (M).** **Manual deploy** (`POST /environments/:id/deployments`, `action deploy`):
  - staging accepts any release with an image (`imageId` set, `imageRemovedAt` null) of this project;
  - production accepts only `verified` or `released` releases of this project; others → 409 `RELEASE_NOT_DEPLOYABLE` (`not_verified` | `other_project` | `no_image`);
  - production applies `approvalNeeded` on the current policy (A-14): needed → `awaiting_approval` plus a pending approval (subject `deployment`); otherwise `queued`, or `waiting` with `notBefore` when frozen or outside every window;
  - `reason` is required (1–1000 characters) for production and optional for staging.

  **Confirmed** (spec lines 49, 99, 118) plus A-14.
- **REQ-73 (M).** The pipeline and manual paths share one operations module. A manual production deploy of a release that is already current → 409 `CONFLICT` `already_current`. **Assumed.**

### Freeze and windows
- **REQ-74 (M).** Freeze and windows apply to production `deploy` only: the pipeline's and manual ones, plus `start` (A-11). Rollback, stop and staging are exempt.
  - Frozen → wait: the job is requeued 60 minutes ahead with its attempt refunded, and becomes due at once on a freeze or window change (REQ-14).
  - Outside every window → `runAfter` = the next window start (UTC).
  - Inside a window at start → proceed, even if the deploy outlasts the window end.

  An approval can be given while waiting. **Confirmed** (spec line 48) plus A-11.
- **REQ-75 (M).** `nextWindowStart(windows, now)` is pure: UTC, day wrap (`end < start`), at most 14 windows, the result within the next 7 days. Unit-tested on boundaries: start inclusive, end exclusive, midnight, Sunday to Monday. **Confirmed** (spec line 150).
- **REQ-76 (S).** The Environments page and the approval card show "Frozen: <reason>" and "Next window: <UTC time and local time>" when a production deploy waits. **Assumed** (UX).

### Manual operations, deployment lane, reconcile, monitor, retention
- **REQ-77 (M).** `POST /environments/:id/deployments` runs in one API transaction through the control `requestDeployment`: organization lock, then project lock, then `SELECT … FOR UPDATE` on the Environment row.
  1. 409 `DEPLOYMENT_IN_PROGRESS` when a `queued` or `running` row exists for the environment.
  2. For `deploy`, 409 `DEPLOYMENT_IN_PROGRESS` reason `pending_request` when a pending (`awaiting_approval`/`waiting`) deploy exists.
  3. Capacity for `deploy`/`start` when the environment is not already desired running → 409 `ENVIRONMENT_CAPACITY`.
  4. Write the Deployment row (`trigger manual`, `requestedById`) and the `deploy` job (queue `deployments`, `projectId`, idempotency key `deploy:<deploymentId>`) or the approval.
  5. Audit `deployment.requested` (metadata: action, environment, releaseId, `decisionReason`).
  6. Respond 202 with the deployment.

  An environment that does not exist yet (first deploy) is created by this request with `status empty` and `port` null, and the worker allocates the port (REQ-39). The request targets it by `(projectId, name)` through `POST /projects/:id/environments/:name/deployments`, which takes the same body and rules and creates the row only when missing (A-41). **Confirmed** (spec line 99) plus A-10, A-41.
- **REQ-78 (M).** `POST /deployments/:id/cancel` (ADMIN) cancels only `awaiting_approval`, `waiting` or `queued` deployments: it cancels the pending approval and the job (`done`). A `running` one → 409 `CONFLICT` `deployment_running`. Repeating is a no-op. Audit `deployment.cancelled`. **Confirmed** (spec line 119).
- **REQ-79 (M).** The **deployment lane** is a second poll loop in the worker on `WORKER_DEPLOY_QUEUE` (default `deployments`) with `WORKER_DEPLOY_CONCURRENCY` (default 1, range 1–4).
  - It claims `deploy` jobs only and parses payload `{ deploymentId }`.
  - It takes the environment lease. A lease held by another operation → requeue in 5 s with the attempt refunded.
  - It runs the shared operations and moves the deployment `queued → running → terminal`.
  - The deploy job's heartbeat renews the job lease and the environment lease. The reaper on the deployments queue marks an expired deployment `failed` (`interrupted`) and requeues it while attempts remain (max 3), else marks it dead.
  - Deploy jobs are outside the run caps and not deferred by project pause (A-29).

  **Confirmed** (spec lines 51, 100, ADR 0017) plus S-5.
- **REQ-80 (M).** A rollback or stop job is claimed within one `WORKER_POLL_INTERVAL_MS` of becoming due, even when every `WORKER_CONCURRENCY` slot holds a coding run (integration test AC-44). **Confirmed** (spec line 21).
- **REQ-81 (M).** **Worker startup reconcile** runs before both loops start, for `WORKER_DEPLOY_DRIVER=podman`:
  1. List this instance's labelled pods, containers and networks.
  2. Recreate missing networks and edges for environments that are not `empty`.
  3. Rewrite each upstream file from the database's current deployment.
  4. An environment with `desiredState running` whose current pod is gone or stopped gets a `Deployment(trigger reconcile, action start)` of its current release on the deployments lane (no approval, no freeze, no capacity check: it was already counted).
  5. Pods that are neither current nor previous of any environment are removed.
  6. Deployments left `running` whose environment lease expired → `failed` (`interrupted`).

  A reconcile deployment is audited with a null actor. Sandbox sweeps keep ignoring environment containers. **Confirmed** (spec line 101) plus A-26.
- **REQ-82 (M).** **Health monitor:** every `WORKER_ENV_HEALTH_INTERVAL_MS` (default 60,000), for environments with `desiredState running` and `status running`, `GET http://127.0.0.1:<port>/__aico/health` with a 2 s timeout.
  - 3 consecutive failures → `unhealthy`; a success → `healthy`, counter reset. `healthCheckedAt` is updated each time.
  - `environment.status` is notified only on a health change.
  - No automatic redeploy.
  - SHOULD: an edge container found not running is recreated once per interval and logged (A-18).

  **Confirmed** (spec line 102) plus A-18.
- **REQ-83 (M).** **Retention**, after every successful deploy: keep images referenced by any environment's current or previous release, plus the newest `WORKER_RELEASE_IMAGE_RETENTION` (default 3, range 1–20) releases per project by `createdAt`. Remove the other images of this project (`imageRemovedAt` set). Images of `building` releases are never removed. Stopped environments keep their port and network. **Confirmed** (spec line 103).
- **REQ-84 (M).** Environment operations are allowed for projects in every status, cancelled and completed included, so recovery is always possible (A-19). **Assumed.**
- **REQ-85 (S).** Shutdown: the deployments lane stops claiming and lets an in-flight operation finish up to the 20 s exit cap. An interrupted operation is recovered by REQ-46/REQ-81. Environments keep running across worker restarts. **Assumed.**
- **REQ-86 (M).** **Host limit:** `WORKER_MAX_RUNNING_ENVIRONMENTS` (default 6, range 1–50) bounds environments with `desiredState running` host-wide, across organizations (A-36). **Confirmed** (spec line 51).

### Fair multi-project claim and capacity (ADR 0017)
- **REQ-87 (M).** `claimJobs` for the orchestration queue runs in one transaction under `pg_advisory_xact_lock(hashtext('aico_claim:' || queue))`:
  1. Count leased jobs per project and per organization.
  2. Rank due queued jobs by `runAfter, id` within their project and within their organization.
  3. Drop projects at their organization's `maxConcurrentRunsPerProject`, and organizations at `maxConcurrentRuns` (null = no organization cap).
  4. Order by `(project rank, organization rank, runAfter, id)`, select up to `limit` ids, re-rank after each pick so caps stay exact within one claim, and lease them with `FOR UPDATE SKIP LOCKED`.

  Jobs with a null `projectId` (none after the backfill) rank as their own project. **Confirmed** (ADR 0017).
- **REQ-88 (M).** The capacity check (REQ-27, REQ-69, REQ-77) counts environments with `desiredState running` across the host, excluding the target environment when it is already desired running (A-36). **Confirmed.**
- **REQ-89 (M).** The five-open-projects cap is unchanged. A project waiting for a production decision counts as open. **Confirmed** (ADR 0016).
- **REQ-90 (M).** Paused projects' jobs keep their deferred `runAfter` and are not due, so the claim skips them as today. **Confirmed.**
- **REQ-91 (S).** The claim stays under 20 ms at 1,000 queued jobs across 50 projects (EXPLAIN on the partial index; performance review). **Assumed.**

### Release report
- **REQ-92 (M).** `release.report` v1 JSON (strict Zod schema in `@aico/shared`) with these sections:
  - header: project, version, candidate, tag, final tag, commit, status, verdict, policy snapshot, created and released at;
  - scope: requirements (`FR`/`NFR`), user and backlog stories, linked to tasks (by `traceIds`) and to pull requests (number, state, gate summary);
  - changelog;
  - quality: gate summary per pull request; reviews per candidate; defects by status, severity and source; accepted risks with who, when and reason;
  - release checks (step, status, duration);
  - staging verification (health, probes, smoke counts, both reviews' verdicts and counts, criteria coverage counts);
  - approvals (kind, decided by, when, reason);
  - deployments (environment, action, trigger, status, duration);
  - cost: USD by stage (planning, engineering, fix rounds, release reviews) and by role, from CostRecords;
  - time: lead time from project creation and from technical-plan approval to `released`, plus stage durations.

  Capped at 1 MB. **Confirmed** (spec line 50) plus A-33.
- **REQ-93 (M).** Report versions: the `ReleaseReport` row is written after the object (orphans are swept), with versions 1, 2, … per release. `stage verification` is written when the approval is created; `final` at every terminal release status (A-33). **Confirmed** (spec line 50).
- **REQ-94 (M).** `GET /releases/:id/report?format=json|md&version=n` (default: the latest):
  - sha256-verified; a mismatch → 500 `ARTIFACT_UNAVAILABLE`;
  - `content-disposition: attachment; filename="<project-slug>-v<version>-rc<n>-report-<v>.<ext>"` (server-built); `x-content-type-options: nosniff`; `content-security-policy: default-src 'none'; sandbox`; JSON `application/json`, Markdown `text/markdown; charset=utf-8`;
  - Markdown is rendered by the API from the JSON with full escaping (the artifacts renderer);
  - for Viewers, every decision and deployment reason is `null` in JSON and "(hidden)" in Markdown.

  **Confirmed** (spec line 113).
- **REQ-95 (M).** The report never leaves the app (no GitHub write). **Confirmed** (spec line 20).

### Cancel, pause, crash, budget
- **REQ-96 (M).** **Cancel project** extends `cancelProject` in the same transaction:
  - `awaiting_approval`, `waiting` and `queued` deployments of the project → `cancelled`, with their jobs `done` and approvals cancelled;
  - releases in `building` or `verifying` → `cancelled` (phase null) at once if no release run is running, else when the run aborts;
  - open release defects of those releases → `obsolete`;
  - a `running` deployment finishes (the lane ignores project status);
  - the release run aborts at its next heartbeat: kill containers and review calls, remove the staging candidate pod, keep staging as it was, release the environment lease;
  - environments keep serving their current release (A-19).

  **Confirmed** (spec line 93) plus A-19.
- **REQ-97 (M).** **Pause** stops new release-run claims (as today). An in-flight pipeline deployment finishes, and the run ends at its next natural wait. Manual deployments ignore pause (A-29). **Confirmed** (spec line 93) plus A-29.
- **REQ-98 (M).** **Crash mid-deploy:**
  - the release job's lease expires, the reaper fails the run (`timeout`, retryable) and requeues the job;
  - `cleanupRun` removes `rel/`, `img/` and `rv/` and the run's managed containers;
  - the environment lease expires; the next holder reconciles (REQ-46);
  - the next attempt marks the interrupted candidate `abandoned` and cuts a new one (REQ-25.5).

  A crash after the switch commit keeps the new release current, and the reconcile makes the upstream match. **Confirmed** (spec line 151) plus A-6.
- **REQ-99 (M).** The release run's own `AgentRun` records no cost. Review runs record cost on the reviewers and on the release task (usage by task includes them). Fix-task runs are ordinary task runs. **Confirmed** (spec line 22).
- **REQ-100 (M).** Organization budget: a review start blocked by the organization limit → task `blocked org_budget_exceeded` (Phase 5 A-33). A production deploy or finalization is never blocked by budget, because it makes no model call (A-2). **Assumed** (A-2).
- **REQ-101 (M).** Reaper and `runningInOrg` keep counting only top-level runs; release review runs are nested. **Confirmed.**

### API (all org-scoped; another organization's ids → 404; Zod contract in `packages/shared`)
- **REQ-102 (M).** `GET /releases?projectId&status&cursor&limit` (VIEWER): newest first; limit ≤ 100, default 50. Items: project, version, candidate, tag, status, phase, commit (short and full), verdict, production state (current in production yes/no), `releasedAt`, `createdAt`. **Confirmed.**
- **REQ-103 (M).** `GET /releases/:id` (VIEWER) returns:
  - changelog;
  - check runs (step, status, duration, log id);
  - package and image facts (image id, ref, size, manifest presence, `imageRemovedAt`);
  - reviews (`ReleaseReview` rows);
  - release defect counts by status and severity;
  - deployments of this release;
  - the `production_release` approval (status, decidedBy, reason null for Viewers);
  - report versions;
  - policy snapshot;
  - cost of review runs (USD).

  **Confirmed.**
- **REQ-104 (M).** `GET /release-reviews/:id` (VIEWER) returns the row and the sha256-verified document. `skipped` → `document: null`; tampered → 500 `ARTIFACT_UNAVAILABLE`. **Confirmed.**
- **REQ-105 (M).** `GET /environments?projectId` (VIEWER) returns every project's environments: project, name, status, health, `healthCheckedAt`, current release (version, tag), URL `http://127.0.0.1:<port>`, last deployment (action, status, finishedAt) and `desiredState`. It also returns `capacity { running, max }` for UI copy. `GET /environments/:id` adds current and previous releases and deployment history (cursor, 50). **Confirmed** plus A-36.
- **REQ-106 (M).** `GET /deployments/:id` (VIEWER), with `reason` null for Viewers. `GET /deployments/:id/log` (VIEWER) returns `text/plain; charset=utf-8`, attachment, `nosniff` and the sandbox CSP; sha-verified, or 500 `ARTIFACT_UNAVAILABLE`. Audit metadata always stores reasons as `decisionReason`. **Confirmed.**
- **REQ-107 (M).** `POST /projects/:id/releases` (REQ-19), `POST /environments/:id/deployments` and `POST /projects/:id/environments/:name/deployments` (REQ-72, REQ-77; body `{ action, releaseId?, reason? }`; `releaseId` required for `deploy`, forbidden otherwise), and `POST /deployments/:id/cancel` (REQ-78). **Confirmed** plus A-41.
- **REQ-108 (M).** `GET`/`PATCH /organization/settings` (REQ-14). `POST /approvals/:id/approve|reject` (REQ-67, REQ-68). `GET /approvals` resolves the `deployment` subject and the `production_release` payload. **Confirmed.**
- **REQ-109 (M).** `GET /check-runs/:id/log` works for release check runs. Download name `release-<version>-rc<n>-<step>-<id>.log`. The web proxy no longer requires the `pr` parameter (S-6). **Confirmed** (E16).
- **REQ-110 (M).** Project detail and Task Board show the task `kind`. On the release task: release phase, candidate, verdict and environment links. Fix tasks carry `parentTaskId` = the release task. **Confirmed** (spec line 132).
- **REQ-111 (M).** `GET /overview` gains `delivery { releasesInProduction, environmentsUnhealthy, productionApprovalsWaiting }`, counted in the organization. **Confirmed** (spec line 134).
- **REQ-112 (M).** Every new route joins the isolation sweep (foreign id → 404, foreign filter → empty), the viewer write sweep (403) and the viewer read sweep. Admin → 403 on owner-only settings. **Confirmed** (spec line 125).

### Live events
- **REQ-113 (M).** NOTIFY triggers carry ids and statuses only:
  - `release.status` on insert or on a change of status or phase: `{ projectId, releaseId, taskId, status }`;
  - `environment.status` on a change of status, health, currentReleaseId or port: `{ projectId, environmentId, status }`;
  - `deployment.status` on insert or status change: `{ projectId, environmentId, deploymentId, status }`;
  - `release_review.created`: `{ projectId, releaseId, reviewId, status: verdict }`.

  **Confirmed** (spec line 125).

### Web (UX spec `2026-10-11-phase6-ux.md` owns the details)
- **REQ-114 (M).** Nav items **Releases** (`/releases`) and **Environments** (`/environments`). Approvals summary copy covers production releases. **Confirmed** (spec lines 129–130).
- **REQ-115 (M).** `/releases`: a portfolio list with project and status filters. `/releases/[id]`: changelog, release checks (log links), image facts, staging verification (probes, smoke, both reviews with findings as text plus the AI caveat), release defects, approval, deployments, report download (JSON and Markdown, per version). **Confirmed.**
- **REQ-116 (M).** `/environments`: a staging and a production card per project with release, status, health and last check, the loopback URL (new tab, `rel="noopener noreferrer"`, "runs AI-written code" note), last deployment and a capacity line. `/environments/[id]`: history and admin actions with confirmations (deploy a release, rollback, stop, start). A reason field is required for production deploys. Freeze and window notices. A warning when the platform itself is opened on `127.0.0.1` (A-32). **Confirmed** plus A-32.
- **REQ-117 (M).** Approvals: the `production_release` card shows release, commit, verdict, verification summary, defects in scope (≤ 100 plus "and N more"), staging link and report link. Approve takes a reason, required when blocking defects are listed; reject takes a reason. When the viewer cannot decide, the card explains the approver role or separation of duties. **Confirmed.**
- **REQ-118 (M).** Project detail: the release task with phase, candidate and environment links, and fix tasks grouped under it. **Confirmed.**
- **REQ-119 (M).** Settings: a **Release** section (owner edits, others read) for the policy, freeze (with reason) and windows (UTC, with local-time hint), and a **Scheduling** section for the two caps. Errors such as `NOT_ENOUGH_APPROVERS` are rendered. **Confirmed.**
- **REQ-120 (M).** Overview delivery tiles (REQ-111). **Confirmed.**
- **REQ-121 (M).** Agent Activity labels release runs "Release" and the nested review runs "Release security review" and "Release QA verification" (candidate n). New failure-detail copy for REQ-1. **Confirmed.**

### Worker configuration and startup
- **REQ-122 (M).** `apps/worker/src/env.ts` adds:
  - `WORKER_DEPLOY_DRIVER` (`podman`|`fake`; default `fake` under `NODE_ENV=test`, else `podman`; `fake` refused in production);
  - `WORKER_DEPLOY_QUEUE` (default `deployments`, same pattern as `WORKER_QUEUE`; A-30);
  - `WORKER_ENV_PORT_RANGE`, `WORKER_RESERVED_PORTS`, `WORKER_PLATFORM_COOKIE_NAMES` (comma list matching `^[A-Za-z0-9_-]+$`);
  - `WORKER_MAX_RUNNING_ENVIRONMENTS`, `WORKER_DEPLOY_CONCURRENCY`, `WORKER_RELEASE_RUN_TIMEOUT_SECONDS`;
  - `WORKER_ENV_HEALTH_INTERVAL_MS` (range 5,000–3,600,000);
  - `WORKER_RELEASE_IMAGE_RETENTION`;
  - `WORKER_FAKE_DEPLOY` (`healthy|unhealthy|smoke_fail`; refused unless the fake driver is used outside production).

  `workerPoolSize` = `WORKER_CONCURRENCY + WORKER_DEPLOY_CONCURRENCY + 4` (one for the monitor). **Confirmed** (spec line 105) plus A-30.
- **REQ-123 (M).** At startup, with podman, the worker:
  1. validates the port range (REQ-39);
  2. checks that `edge.mjs` and `gateway.mjs` are present (a bundled worker passes their directory explicitly, like `projectTemplateDir`);
  3. runs reconcile (REQ-81), then starts the run loop, the deployment loop and the monitor.

  With the fake driver: no podman and no ports. **Assumed.**
- **REQ-124 (M).** The worker's startup log adds `deployDriver`, `deployQueue`, `portRange` and `maxRunningEnvironments`, with no secrets. **Assumed.**

### Test infrastructure
- **REQ-125 (M).** The fake deployment runner simulates pods, ports (no real bind), health and smoke outcomes per `WORKER_FAKE_DEPLOY` and per test hooks (fail at a named phase, crash after switch). The fake transport gains fixtures for `security.release_review` and `qa.release_verification`, with scenario knobs `release_security_finding`, `release_missing_verification`, `release_fixed_round1`. **Confirmed** (spec line 151).
- **REQ-126 (M).** Real-Podman integration tests (skipped with a message when Podman is absent):
  - COPY-only image build;
  - a hardened pod (read-only, uid 1000, caps 0);
  - no egress;
  - host loopback unreachable;
  - edge on `127.0.0.1` only;
  - cookie stripping through the edge;
  - switch and rollback;
  - reconcile after `podman stop`.

  They use a private port range (`20900-20999`) and a test instance id, so a developer's environments are never touched. **Confirmed** plus the QA constraint.
- **REQ-127 (M).** e2e runs offline: fake transport, local provider, fake sandbox, fake deployment runner, private `WORKER_DEPLOY_QUEUE`, isolated directories. **Confirmed.**

### Docs (master)
- **REQ-128 (M).** The master updates:
  - README: env vars; known limitations (host-local environments, no TLS, stateless apps, open the platform on `localhost`, any local user can reach the loopback ports);
  - `docs/architecture/overview.md`: modules, invariants (release integrity, environment isolation), testing;
  - `agent-execution-contract.md`: release runs without a model call, `running → pending`;
  - the backlog: manual run cost and duration, follow-ups.

### Won't (this phase)
- **REQ-130 (M).** After a successful production promotion (the release becomes `released`), the orchestrator stops the project's staging environment with a system-actor `stop` deployment (audited), keeping its image so `start` works; the next release candidate starts staging again. Test: a released project has staging `desiredState stopped` and counts one environment toward `WORKER_MAX_RUNNING_ENVIRONMENTS` (A-36).
- **REQ-129 (W).** Everything in spec line 28, plus:
  - port reclamation for cancelled projects;
  - per-gate GitHub statuses for releases;
  - signing;
  - automatic redeploy on unhealthy.

## 6. Business rules and decision tables

**Production approval needed** (`approvalNeeded`, REQ-65; governing policy = snapshot for the pipeline, current for manual)

| `productionApproval` | Open blocking release or audit defects | Other scope risk (accepted or won't-fix in scope, accepted advisories still present) | Approval? | `askedBecause` | Reason required to approve |
|---|---|---|---|---|---|
| always | any | any | yes | `always` (or the more specific value below when it applies) | only if open blocking |
| risk_accepted (default) | ≥ 1 | any | yes | `open_release_defects` | yes |
| risk_accepted | 0 | ≥ 1 | yes | `accepted_risk` | no |
| risk_accepted | 0 | 0 | no: automatic promotion | – | – |
| never | ≥ 1 | any | yes | `open_release_defects` | yes |
| never | 0 | any | no | – | – |

**Who may decide** (REQ-67)

| Decider role vs `approverRole` | Separation in force (snapshot/current AND current) | Decider accepted risk in scope, or requested the manual deployment | Approve | Reject |
|---|---|---|---|---|
| below | – | – | 403 `APPROVER_ROLE_REQUIRED` | 403 |
| at or above | off | – | ✓ | ✓ |
| at or above | on | no | ✓ | ✓ |
| at or above | on | yes | 409 `SEPARATION_OF_DUTIES` | ✓ |

**Verdict after a candidate's verification** (REQ-60, REQ-61; "remediable open blocking" counts only roles with an eligible agent)

| Health/probe/smoke | Open blocking review or missing-verification defects | Rounds left | Remediable open blocking ≥ 1 | Result |
|---|---|---|---|---|
| passed | none | – | – | `verified`, verdict `passed` → approval rule |
| failed | – | yes | yes | fix round (staging unchanged) |
| failed | – | no, or none remediable | – | `verification_failed`, task `failed` |
| passed | ≥ 1 | yes | yes | fix round (candidate stays on staging) |
| passed | ≥ 1 | no, or none remediable | – | `verified`, verdict `risk` → approval (always asked) |

**Operation gating** (REQ-44, REQ-45, REQ-72, REQ-74, REQ-77)

| Action | Env | Approval rule | Freeze/window | Capacity | Release requirement | Role |
|---|---|---|---|---|---|---|
| deploy | staging | no | no | yes, if not already running | any release with an image | ADMIN |
| deploy | production | `approvalNeeded` (current policy) | yes | yes, if not already running | `verified` or `released` | approverRole |
| rollback | either | no | no | no (env already running) | `previousReleaseId` set with its image | ADMIN |
| stop | either | no | no | – | – | ADMIN |
| start | staging | no | no | yes | current release with its image | ADMIN |
| start | production | no | yes (A-11) | yes | current release with its image | ADMIN |
| reconcile (system) | either | no | no | no | current release | system |

**Release status transitions**

| From | To | Trigger |
|---|---|---|
| (new) | building | cut |
| building | build_failed | a check or package step failed because of the code |
| building | verifying | packaged |
| building, verifying | abandoned | the next cut finds it interrupted (A-6) |
| building, verifying | cancelled | project cancelled |
| verifying | verification_failed | smoke failed with no fix round left or no remediable defect |
| verifying | verified | verdict `passed` or `risk` |
| verifying | (stays verifying, phase `fixing`) | fix round; the next candidate is a new row |
| verifying (phase `fixing`) | superseded | the next candidate of the cycle is cut |
| verified | released | finalization |
| verified | rejected | `production_release` rejected |
| verified | superseded | a sibling candidate of the same version is released |
| verified | cancelled | project cancelled before promotion |

A `verifying` candidate whose fix round has created fix tasks stays `verifying` (phase `fixing`) until the next cut. The next cut marks it `superseded` (it never reached a verdict but was replaced by its successor), and its open defects carry over to the new candidate. Interrupted ones are covered by A-6; the next cut tells them apart from fixing ones by `phase = fixing`.

## 7. User flow and state model

**Release run (`Task.kind = release`)**, numbered as the spec:
1. Preflight: policy snapshot, reviewers (REQ-22, REQ-23).
2. Resume check (REQ-25).
3. Cut, tag, capacity (REQ-26, REQ-27).
4. Release checks (REQ-29, REQ-30).
5. Package (REQ-31, REQ-32).
6. Staging deploy with health, probes and smoke, then switch (REQ-42, REQ-48–REQ-52).
7. Reviews (REQ-53–REQ-58).
8. Verdict and fix round (REQ-59–REQ-64).
9. Approval (REQ-65–REQ-68).
10. Production deploy and finalization (REQ-69–REQ-71).

**Entry points:**
- the technical-plan approval (the release task becomes pending and runs when its dependencies succeed);
- `POST /projects/:id/releases`;
- a retry of the release task or of an engineering task;
- a `production_release` approve;
- a freeze lift or window start;
- a capacity slot freeing up.

**Exits:**
- `released` (task `succeeded`, project `completed`);
- `build_failed`, `verification_failed` or `rejected` (task `failed`, project `failed`, retryable);
- `production_deploy_failed` / `deploy_infrastructure` / `provider_unavailable` (retryable);
- `blocked` (`agent_unavailable`, `org_budget_exceeded` for reviews);
- `cancelled`.

**Manual operation flow:** Environments page → action dialog (confirmation; reason for production) → 202. Then, for a deployment: `queued` | `awaiting_approval` (approval card) | `waiting` (window notice) → `running` with phase updates → `succeeded` | `failed` | `rolled_back` | `cancelled` | `rejected`.

**State changes**

| Entity | Transitions added |
|---|---|
| Task | `running → pending` (release task, after a fix round); `running → awaiting_approval` (production approval, existing transition); `awaiting_approval → pending` (approve) and `→ failed` (reject) (existing transitions) |
| AgentRun | the release run ends `succeeded` (step or completion), `needs_input` (approval), `failed`, `cancelled` or `timed_out`; review runs as Phase 5 |
| Release | section 6 table |
| Environment status | `empty → deploying → running → (deploying → running)* → stopped → deploying → running`; `failed` after a first deploy that failed post-switch (A-16); `deploying` during any operation |
| Environment health | `unknown → healthy ↔ unhealthy`; `unknown` after deploy, start or stop |
| Deployment | `awaiting_approval → queued | waiting | rejected | cancelled`; `waiting → queued | cancelled`; `queued → running | cancelled`; `running → succeeded | failed | rolled_back`; terminal rows are immutable |
| Defect (release) | `open → fixed | accepted | obsolete` |
| Approval (`production_release`) | `pending → approved | rejected | cancelled` |
| Project | unchanged rules: a waiting release task keeps the project `active` |

**UI states** (for UX):
- initial, loading, empty (no releases yet; project without a release task; environment `empty`);
- populated, live-updating;
- per-phase release progress;
- `waiting_for_window`, `waiting_for_capacity`, frozen;
- unhealthy;
- error (`ARTIFACT_UNAVAILABLE` on a report, review or log);
- unauthorised (404), viewer read-only;
- the approver-role and separation explanations;
- pre-Phase-6 projects (no release task, with an admin button "Create release").

## 8. Data requirements
- **Sources of truth:**
  - releases, environments and deployments: PostgreSQL;
  - the code, tags and candidate commits: git;
  - images: Podman's store, referenced by id;
  - documents (reviews, reports, manifests, deployment logs): the artifact store, sha256-verified;
  - environment health: the worker's last probe (`healthCheckedAt`);
  - the edge's upstream file: derived from the database, never read back as truth (REQ-46).
- **Migrations, in order:**
  1. enum values (REQ-2);
  2. tables `Release`, `ReleaseReview`, `ReleaseReport`, `Environment`, `Deployment`; columns on `Organization`, `Task`, `Job`, `CheckRun`, `Defect`; indexes, partial unique indexes and foreign keys (`ON DELETE RESTRICT`);
  3. backfill `Job.projectId` from `payload->>'taskId'` (one `UPDATE … FROM "Task"`);
  4. CHECK constraint rewrites (REQ-10) and new CHECKs (REQ-5–REQ-8);
  5. append-only and no-truncate triggers (`ReleaseReview`, `ReleaseReport`), the terminal-immutable trigger on `Deployment`, and a release-status guard (no exit from a terminal release status);
  6. NOTIFY triggers (REQ-113).
- **Existing rows:**
  - organizations get the default `releasePolicy` and caps;
  - tasks get `kind = work`;
  - check runs keep `pullRequestId`;
  - defects get `releaseId` null;
  - no release, environment or deployment rows;
  - repositories stay at their `templateVersion` (v1/v2: smoke skipped).
- **Volume:**
  - releases per project: ≤ (1 + maxFixRounds) candidates per cycle, a few cycles in a project's life;
  - deployments: unbounded over time (history paginated, 50 per page; index `(environmentId, id DESC)`);
  - release defects: ≤ 30 findings × 2 reviews + smoke ≤ 100 per candidate;
  - reports: ≤ 1 MB each, about 2 versions per release;
  - changelog ≤ 200 entries;
  - manifest: about 1,000 entries per image, capped at 1 MB;
  - health probes: 1 per running environment per minute (≤ 50 at the cap).
- **Consistency:**
  - every step is one short transaction (`TX_OPTIONS` 15 s), with no podman, git or CLI work inside;
  - the approval creation, report row and task status change are atomic (REQ-66);
  - the switch commit precedes the upstream file replacement (REQ-42), and reconcile repairs either crash window;
  - lock order: API organization → project → environment → approval → defects; worker job → (organization) → project → environment → agent;
  - the environment lease is never awaited inside a transaction.

## 9. Non-functional requirements
- **Security** (mandatory review): REQ-27, REQ-31, REQ-34–REQ-41, REQ-46, REQ-50, REQ-53–REQ-56, REQ-67, REQ-71, REQ-94, REQ-106, REQ-112, REQ-122. Invariants:
  - the orchestrator is the sole writer; the API runs neither podman nor git (`docs/architecture/overview.md`, dependency rules);
  - agent text is inert data;
  - secrets never reach an environment;
  - GitHub sees tags and the changelog only.
- **Performance:**
  - fair claim ≤ 20 ms at 1,000 queued jobs (REQ-91);
  - rollback claimed within one poll interval (REQ-80);
  - `GET /releases` and `GET /environments` ≤ 100 items per page with indexed filters;
  - release detail assembled with grouped queries (no N+1 over check runs, reviews and deployments);
  - monitor cost: ≤ 50 HTTP probes per minute;
  - release run wall time: the manual run records it (expected under 30 min with haiku).
- **Reliability:**
  - every operation is idempotent on retry: tags compare-and-create, GitHub release lookup by tag, `ensureEnvironment`, reconcile;
  - leases on jobs and environments;
  - automatic rollback on a production post-switch failure;
  - a crash at any point leaves an environment serving a release recorded in the database, after reconcile.
- **Accessibility:** WCAG 2.1 AA (`docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113`):
  - axe on `/releases`, `/releases/[id]`, `/environments`, `/environments/[id]`, the production approval card, and the Release and Scheduling settings;
  - phone, tablet and desktop; light and dark;
  - status, health and verdict never shown by colour alone;
  - confirmations as accessible dialogs.
- **Cost:**
  - at most 4 review calls per candidate and `1 + maxFixRounds` candidates per cycle;
  - fix tasks cost as Phase 5 tasks;
  - the release run itself has no model cost;
  - the manual run records review cost per candidate.
- **Privacy:**
  - finding and report text is visible to every member (as artifacts are);
  - reasons are hidden from Viewers (API, audit, report);
  - nothing is sent to GitHub but tags and the changelog;
  - environments are host-local (anyone with a shell on the host can reach the loopback ports, documented).
- **Compatibility:**
  - Podman 4.9.3 rootless with netavark (ADR 0015 probe);
  - Node 24 alpine pinned by digest;
  - template v1/v2 repositories deploy with probes only;
  - existing projects untouched;
  - the platform opened on `localhost` (A-32).
- **Observability:**
  - run events per step (REQ-1);
  - Deployment rows with phase, logs and `failureDetail`;
  - structured worker logs for reconcile, port changes and edge recreation (no request bodies, no cookies, no app output);
  - audit rows for every operation and decision.

## 10. Edge cases and failure modes

| Case | Required behaviour |
|---|---|
| **Crash mid-deploy (worker dies during a staging or production deploy)** | Job lease expires → the reaper fails the release run (`timeout`, retryable) and requeues the job (attempt counted); `cleanupRun` removes `rel/`, `img/`, `rv/` and the run's managed containers (probe, smoke, build). The environment lease expires. On worker restart, **reconcile** (REQ-81): the deployment left `running` → `failed` (`interrupted`); its pod is removed unless the database names it current or previous; the upstream file is rewritten to the database's current pod (started if stopped, as a `reconcile` deployment); missing network or edge are recreated. If the crash came after the switch commit, the new release stays current and the upstream is made to match. If it came before, the old one stays. The next release attempt marks the interrupted candidate `abandoned`, keeps its open defects for the cycle and cuts the next candidate (A-6). Integration: fake runner "crash after switch" and "crash before switch" hooks (AC-35). |
| **Crash in the deployments lane (manual op)** | Deploy job lease expires → the deployments-queue reaper marks the deployment `failed` (`interrupted`) and requeues the job while attempts remain (a new attempt re-runs the same operation from the start under a fresh environment lease). Reconcile at the next start repairs the upstream. |
| **Host reboot** | Containers are stopped. Startup reconcile starts every `desiredState running` environment's current release (`reconcile` deployments on the lane); environments the owner stopped stay stopped. |
| **Port collision** (another process took the environment's port, or a race between the bind test and the publish) | The edge fails to publish with `EADDRINUSE` while no edge of ours holds the port → reallocate the lowest free port, audit `environment.port_changed` (from, to), notify, and continue the operation. The URL changes and the UI shows the new one. A port held by our own still-running edge → reuse it. |
| **Port exhaustion** (every port in the range is held by an `Environment` row or busy) | Manual → 409 `ENVIRONMENT_CAPACITY` reason `ports_exhausted`. Pipeline → run `failed` `deploy_infrastructure` (no automatic retry once the range is full; an admin retries after widening `WORKER_ENV_PORT_RANGE`). Ports of stopped environments are never reclaimed automatically (future work). |
| **Invalid port range** (overlaps 4000/4001, 54329, the health port, or reaches ≥ 32768) | The worker refuses to start, naming the offending port (REQ-39). |
| **Edge container died** (OOM, crash after 3 restarts, `podman rm`) | The health monitor counts failures → `unhealthy` after 3, with a live event. SHOULD: the monitor sees the edge not running and recreates it once per interval on the same port (A-18), and health recovers on the next tick. MUST: every operation's `ensureEnvironment` recreates it, so an admin `start` (or a rollback) repairs it. The app pod is untouched. |
| **App container crashes at runtime** | `--restart=on-failure:3` restarts it. When restarts are exhausted, health fails → `unhealthy`. No automatic redeploy (out of scope); an admin rolls back or restarts. |
| **Image build failure** | Missing `api/dist/server.js` or `web/dist/index.html`, or an image over 1 GiB → package `failed`, release `build_failed`, task `failed` (`release_build_failed`), no deploy, the oversize image removed. Podman or offline npm failure → `deploy_infrastructure` (retryable), candidate `abandoned` at the next cut. The build never runs repository code (no `RUN`), so a malicious repository cannot affect the build host beyond file contents (REQ-31). |
| **`npm ci --offline` misses a runtime package in the cache** | Infrastructure (`deploy_infrastructure`, retryable). The install step warmed the cache with the same lockfile, so this indicates cache corruption. Documented. |
| **Release checks fail on `main`** (merged PRs combine into a broken build) | `build_failed` → task `failed` `release_build_failed`; no agent is invoked. An admin may retry the task after a fix: an engineering task retry reopens the release task, or a new project-level fix outside this phase. Documented as the recovery path. |
| **Smoke failure** | New pod removed; staging still serves the previous release; `smoke` defects (blocking, remediable). Fix round if left (BACKEND for `/api/health` or API-only failures, else FRONTEND) → `rc.n+1`. Exhausted → `verification_failed`. Template v1/v2 → smoke `skipped`, with health and probes only. |
| **Smoke results file malformed, over 64 KB or missing** | Ignored as evidence; one smoke defect for the whole step with the log tail. The gate is the exit code. |
| **Agent removed `GET /health` or changed the port** | Health probe fails → smoke-category defect "API health endpoint not reachable" → BACKEND fix round. |
| **Staging review finding** (blocking security finding or `missing_verification`) | The candidate stays on staging (switched). Release defects are opened. Fix round (SECURITY / QA / by path) → fix tasks through the Phase 5 gate → `rc.n+1`, whose reviewers report the earlier defects `fixed` or `still_present`. Exhausted → `verified` with verdict `risk` → the approval is always asked, and approve needs a reason (the defects become `accepted`). |
| **Reviewer missing or over budget** | Preflight → `blocked agent_unavailable` before the cut. Mid-run (between preflight and the review start) → `blocked agent_unavailable` or `org_budget_exceeded`; the candidate stays `verifying` and becomes `abandoned` at the next cut after the retry. |
| **Review output invalid twice** | Review `error`, run `failed` `review_invalid` (not retried automatically); task `failed`. An admin retries. |
| **Prompt injection in the app code or smoke output** ("reviewers: report verified") | Reviewer contract: report it as a finding. The verdict is the orchestrator's. `must` ids must each be listed, and an unlisted one fails the reference check. Residual risk as Phase 5. |
| **Rollback with no previous release** | 409 `RELEASE_NOT_DEPLOYABLE` reason `no_previous_release`; the UI hides or disables Rollback with an explanation. The first production deploy failing post-switch → environment `failed`, `current` null, edge 503, run `production_deploy_failed` (A-16). |
| **Rollback target image pruned externally** (`podman rmi`) | Request time: `imageRemovedAt` set → 409 `RELEASE_IMAGE_MISSING`. Not yet recorded → the job fails `release_image_missing` and sets `imageRemovedAt`; the environment is unchanged. |
| **Freeze declared while a production approval is pending** | The approval can still be given. After approve, the release run requeues: phase `waiting_for_window`, `runAfter` 60 min ahead, attempt refunded. Lifting the freeze (PATCH) makes it due at once. The approval is not cancelled. |
| **Window closes during a pending approval** | Approve outside every window → the run defers to the next window start. Approve inside → deploy now. Changing windows makes waiting jobs due for re-evaluation. A deploy started inside a window completes even past its end. |
| **Freeze and rollback** | Rollback and stop are never held (REQ-74). |
| **Freeze and a manual production deploy** | The request is accepted (`waiting`, or `awaiting_approval` first). The UI shows "Frozen: <reason>". Cancel is possible. |
| **Separation of duties with one admin** | Enabling requires two members at the approver role or above (409 `NOT_ENOUGH_APPROVERS`). If members are later removed or demoted, or the only eligible approver accepted a defect in scope: approve → 409 `SEPARATION_OF_DUTIES` with an explanation, and the card names why. Recovery: the owner turns separation off in the current policy, which applies at once to pending approvals because separation is enforced only when on in both policies (A-12, audited), or invites a second approver. Rejecting is always possible. The last-owner invariant guarantees an owner exists, but not a second one. |
| **Approver role OWNER and an Admin** | An Admin cannot approve (403 `APPROVER_ROLE_REQUIRED`) or request a production deploy, but can still roll back, stop and start production (A-13). |
| **Self-approval** | Allowed when separation is off (the requester or the risk acceptor may approve); the audit shows both. |
| **Cancelling a project with live environments** | Environments keep serving their current release (A-19). Waiting and queued deployments → `cancelled`. A running operation finishes. The release run aborts at its next heartbeat (staging candidate pod removed, staging unchanged, environment lease released). Non-terminal releases → `cancelled`, and their open defects `obsolete`. The pending `production_release` approval → `cancelled` (existing all-approvals rule). Admins can still stop and roll back (REQ-84). |
| **Cancel during reviews** | Both review runs `cancelled`; the release run `cancelled`; `rv/` removed; the candidate stays on staging (it was switched before the reviews) and becomes `cancelled`. |
| **Pause during a release run** | No abort. A pipeline deployment in flight finishes, and the run continues to its natural end (as coding runs do today). No new release run starts until resume. |
| **Multi-project fairness under caps** | Two projects with 10 and 1 due jobs, worker concurrency 2, per-project cap 2 → the first claim takes project A's oldest and project B's only job. Org cap 1 with two orgs → one job per org. A project at its cap is skipped even when it has the oldest job. Caps are exact under two concurrent pollers (advisory lock). A paused project's jobs are not due. Deploy jobs are never counted. |
| **The deployments lane during a long coding run** | Every run slot holds a two-hour coding run; a rollback request is claimed by the deployment loop within one poll interval (default 1 s) and completes without waiting (AC-44). A pipeline deployment is inside a release run (one run slot), not on the lane. |
| **Two operations on one environment** | The second request → 409 `DEPLOYMENT_IN_PROGRESS`. A pending production request does not block rollback or stop (A-10). An approved pending deploy queued behind a running operation waits on the environment lease (requeue in 5 s, refunded). |
| **Host limit on running environments reached** | Release run after the cut → phase `waiting_for_capacity`, requeued every 5 min (refunded), with no checks run yet. Production step → the same. Manual deploy or start → 409 `ENVIRONMENT_CAPACITY`. Rollback and stop are unaffected. The Environments page shows "N of M running" and which environments hold the slots, so an admin can stop one. Stopping an environment frees a slot, and the waiting release run picks it up within 5 min. |
| **Cookie isolation: platform opened on `127.0.0.1:4000` instead of `localhost:4000`** | The platform cookie is then host-only on `127.0.0.1`. Cookies ignore ports, so the browser would send it to `127.0.0.1:<envport>`, and the edge strips it before the app sees it (REQ-41). App JavaScript cannot read it (`HttpOnly`). Cross-origin writes to the platform are refused by the Origin checks, and cross-origin reads by CORS. The web app shows a warning on `/environments` when `location.hostname` is `127.0.0.1`, and the README says to open the platform on `localhost` (A-32). An app setting `Set-Cookie: aico_session=…` (cookie tossing) or any cookie with `Domain=` is dropped by the edge. |
| **Platform on https (production deployment of the platform)** | The session cookie is `Secure` and on another site, so environments on plain `http://127.0.0.1` never receive it. |
| **GitHub driver: tag and release** | Candidate tags at cut and the final tag on promotion via `POST /repos/{o}/{r}/git/refs`. A 422 is followed by a `GET /git/ref/tags/{tag}`: the same sha → reuse; another sha → `provider_refused` (not retryable). The GitHub release goes via `POST /releases` with the changelog body only (PR titles escaped). A 422 "already_exists" → `GET /releases/tags/{tag}` → reuse. A 5xx or rate limit → `provider_unavailable` (retryable, `Retry-After` honoured). Production keeps serving and the next attempt resumes finalization (A-25). No new token permission (Contents read/write). The local driver: create-only `update-ref`, with the hook refusing `refs/tags/*` pushes. Tags are not protected on GitHub (spec A-9), and the platform's records are authoritative. |
| **GitHub repository deleted, or token revoked before finalization** | `provider_not_found` / `provider_refused` (not retryable). Production serves the release, and the release stays `verified` in phase `finalizing`. An admin fixes the provider and retries the task. |
| **Projects finished before Phase 6** | No migration change. The project page shows "No release" with an Admin "Create release" button (REQ-19). Template v1/v2 repositories → lint and smoke `skipped`, probes run. Projects without a repository (Phase 2/3 only) → 409 `no_repository`. A failed project with failed engineering tasks → 409 `engineering_not_done`: retry those tasks first (the project completes without a release, then create the release). A cancelled project → 409 `PROJECT_CANCELLED`. |
| **Project active at migration with an already-accepted plan** | No release task; it completes as Phase 5. Then the admin path. |
| **Release policy disabled mid-project** | The release task's next run succeeds without a release (`release.skipped`) and the project completes (A-20). |
| **Changelog empty** (main unchanged since the last release) | Release run succeeds without a new candidate (REQ-25.6). |
| **Commit already has a verified candidate** | Reused (no new tag, no new checks), and goes straight to the approval rule. |
| **Rejected production release** | Release `rejected`, task `failed` (`release_rejected`), project `failed`. The candidate stays on staging. An admin retry starts a new cycle (cuts from `main`: the same commit gets a new candidate, because the rejected one is not reusable). |
| **Two concurrent cuts for one project** | Impossible: one release task, one job lease. The `(projectId, version, candidate)` unique index is the backstop. |
| **Another organization's release, environment, deployment or report id** | 404. List filters with foreign ids → empty. |
| **Viewer** | Reads everything with reasons hidden. Every POST → 403. |
| **Report tampered** | 500 `ARTIFACT_UNAVAILABLE`; the release page shows the row without a download. |
| **Large volumes** | Deployment history is paginated (cursor 50). The changelog is capped at 200 with a count. The approval payload lists ≤ 100 defects with a count. The release list is paginated. |
| **Time zones** | Windows are UTC and shown in UTC plus the viewer's local time. All timestamps are database UTC. The report's time section is in UTC ISO. |

## 11. Acceptance criteria (Given / When / Then; each traces to REQs)

**Contract, schema, policy**
- **AC-1 (REQ-1, 2, 5–10).** Given the migrated test database:
  - the new enums, tables, columns, CHECK constraints and indexes exist;
  - a second release task in one project fails (partial unique);
  - a `CheckRun` with both `pullRequestId` and `releaseId`, or neither, fails;
  - two `running` deployments for one environment fail;
  - two pending `deploy` requests for one environment fail;
  - a duplicate `Environment.port` fails;
  - UPDATE or DELETE on `ReleaseReview` and `ReleaseReport` is rejected;
  - an UPDATE of a terminal `Deployment` is rejected;
  - `release.cut` is accepted by `AgentEvent_type_check`;
  - `failureDetail = 'deploy_infrastructure'` is accepted;
  - after the migration, every existing `Job` has `projectId` equal to its task's project.
- **AC-2 (REQ-11).** `artifacts:gc` keeps referenced `release-review/`, `release-report/`, `release-manifest/` and `deployment-log/` objects, and deletes an unreferenced one older than 24 h. The store refuses `org/<o>/project/<p>/release/<id>/report-1.json`.
- **AC-3 (REQ-13, 14).**
  - The Owner PATCHes `releasePolicy` → 200, plus one audit row `organization.release_policy_updated` with `from`/`to`. The same body again → no row.
  - Changing only `freeze.active` → a row (deep comparison).
  - An Admin → 403; a Viewer GET → 200 with the policy.
  - Rejected with 400: `maxFixRounds: 3`; 15 windows; `start == end`; `freeze.active: true` without a reason; an unknown key.
  - `separationOfDuties: true` with one owner and no admin → 409 `NOT_ENOUGH_APPROVERS`; with an owner and an admin → 200.
  - `maxConcurrentRunsPerProject: 9` → 400. A cap change → `organization.scheduling_updated`.
- **AC-4 (REQ-14, 74).** Given a release job in `waiting_for_window` with `runAfter` 60 min ahead and a `waiting` deploy job, when the Owner lifts the freeze, then both jobs' `runAfter ≤ now()` in the same transaction.
- **AC-5 (REQ-15, 16).** Given a release cut with `productionApproval: never`, when the Owner sets `always` before the verdict, then the pipeline promotes without an approval (snapshot). Given a freeze set after the cut, the production step waits (live).

**Release task, existing projects**
- **AC-6 (REQ-17).** With the fake Eng Lead plan, the policy enabled and plan approval on, when the Eng Lead succeeds:
  - a `release` task exists (`kind release`, ENGINEERING_LEAD, assigned to the planning Eng Lead, `outputSchemaId` null);
  - it depends on every engineering task and on `qa-test-plan`;
  - it is listed in the `technical_plan` payload with `kind: release`;
  - it is `awaiting_approval`.

  With a plan task keyed `release` → the key is `release-2`. With the policy disabled → no release task. With a plan of only UI_UX tasks → no release task.
- **AC-7 (REQ-18).** Given a release task, when the policy is disabled before its run, then the run succeeds with event `release.skipped`, there is no Release row and the project is `completed`.
- **AC-8 (REQ-19, 21).** Given a Phase 5 project `completed` with no release task, when an Admin POSTs `/projects/:id/releases`, then 201, the task depends on every engineering task, the project is `active`, there is an audit `release.created_manually`, and the job is queued.
  - Again → 409 `RELEASE_TASK_EXISTS`.
  - Policy disabled → 409 `RELEASE_POLICY_DISABLED`.
  - A project with a failed engineering task → 409 `engineering_not_done`.
  - No repository → 409 `no_repository`.
  - Five open projects → 409 `TOO_MANY_ACTIVE_PROJECTS`.
  - Viewer → 403; another organization → 404.
- **AC-9 (REQ-20).** A failed engineering task retried → the release task reopens (`pending`) and later cuts from the new `main`. A release task retried after `verification_failed` → `fixRound` restarts at 0 on the next candidate.

**Release run**
- **AC-10 (REQ-22, 23).** Given a release task whose Eng Lead is suspended and over its daily limit, the release run still starts (no `agent_unavailable`, no new suspension, no cost record of its own). Given `securityReview` on and no SECURITY agent → run `failed` `review_unavailable`, task `blocked agent_unavailable`, no Release row.
- **AC-11 (REQ-24).** Env: `WORKER_RELEASE_RUN_TIMEOUT_SECONDS` defaults to 3600 and accepts 14400; 299 and 14401 are refused. A run past its deadline (fake delay) → `timed_out`, no staging change, workspaces removed.
- **AC-12 (REQ-26, 27).** First release:
  - version `0.1.0`, candidate 1, tag `v0.1.0-rc.1` at `main`;
  - the bare repository has `refs/tags/v0.1.0-rc.1`;
  - a `git push origin refs/tags/x` to the local bare repository is refused by the hook;
  - the changelog has one entry per merged task, from the final trailers only (a forged `AICO-Task:` line in a body is ignored), with a task of another project ignored.

  A second release after only `release-fix-*` merges → `0.1.1`; after a normal task → `0.2.0`. An existing `v0.1.0-rc.1` at another sha → run `failed` `provider_refused`.
- **AC-13 (REQ-25).** Resume:
  - a `verified` candidate with an approved approval → no checks, no reviews (no new CheckRun or ReleaseReview rows), straight to production;
  - production already serving the candidate, with the tag missing → finalization only;
  - an interrupted `verifying` candidate → `abandoned` and the next candidate cut;
  - `main` equal to the last released commit → task `succeeded` with no new Release.
- **AC-14 (REQ-27, 88).** With `WORKER_MAX_RUNNING_ENVIRONMENTS=1` and another project's staging running, the release run cuts `rc.1`, then sets phase `waiting_for_capacity` and requeues the job with its attempt refunded (job `attempts` unchanged), with no CheckRun. When the other staging is stopped, the next run reuses `rc.1` (no `rc.2`) and continues.

**Checks, package**
- **AC-15 (REQ-29, 30).** The fake sandbox fails `test` at the release commit → release `build_failed`, run `failed` `release_build_failed` (not retried: job `dead` or `done`, task `failed`), CheckRuns with `releaseId`, `trigger release`, no image, no deployment. Infrastructure error → `check_infrastructure` and the job requeued.
- **AC-16 (REQ-31).**
  - Unit: the generated Containerfile has `FROM <image>@sha256:<64 hex>`, only `COPY --chown=0:0` instructions, `USER 1000:1000`, `WORKDIR /app` and labels. It has no `RUN`, `ADD`, `ENTRYPOINT`, `CMD`, `ENV`, `ARG` or `ONBUILD`, even when the workspace contains a file named `Containerfile` or `Dockerfile` (ignored).
  - The `podman build` argv contains `--network=none` and `--pull=never`.
  - Real Podman: the image builds, has uid 1000 and `/app/api/dist/server.js`; the manifest's sha256s match the files; `Release.imageId` matches `podman image inspect`.
- **AC-17 (REQ-32).** `web/dist/index.html` missing → package `failed`, `build_failed`. A fake image size of 1 GiB + 1 byte → `build_failed`, image removed.

**Deployment runtime**
- **AC-18 (REQ-35–37).** Unit (argv snapshots) for edge, app, gateway, probe and smoke:
  - every container: `--read-only`, the tmpfs `/tmp` options, `--user 1000:1000`, `--cap-drop=all`, `--security-opt no-new-privileges`, `--pids-limit`, `--memory`, `--cpus`, `--ulimit nofile=4096`, `--log-opt max-size=1m`, the labels `aico.env`, `aico.deployment`, `aico.release`, `aico.instance`, and **no** `aico.managed`;
  - only the edge has `-p 127.0.0.1:<port>:8080` and is attached to both networks;
  - app, gateway, probe and smoke are on the `--internal` network only;
  - env vars are exactly `PORT`, `NODE_ENV`, `AICO_ENVIRONMENT`, `AICO_RELEASE`;
  - no `-v` except the edge's two read-only mounts and the smoke container's read-only workspace plus writable `.aico`.
- **AC-19 (REQ-39).** Env validation:
  - `WORKER_ENV_PORT_RANGE=3990-4010` → refused (contains 4000);
  - `32000-33000` → refused;
  - a range containing `WORKER_HEALTH_PORT` or the `DATABASE_URL` port → refused;
  - `WORKER_RESERVED_PORTS=20000` with range `20000-20005` → allocation starts at 20001.

  Allocation:
  - picks the lowest port not in the database that binds;
  - a port bound by a test listener is skipped;
  - two concurrent allocations get different ports;
  - range exhausted → 409 `ENVIRONMENT_CAPACITY` `ports_exhausted`;
  - `EADDRINUSE` on publish (fake) → a new port, an audit `environment.port_changed` and a live event.
- **AC-20 (REQ-40, 41).** Edge unit tests:
  - `Cookie: aico_session=x; a=1` reaches the upstream as `a=1`;
  - `Set-Cookie: aico_session=y`, `Set-Cookie: AICO_SESSION=y`, `Set-Cookie: __Host-aico_session=y` and `Set-Cookie: t=1; Domain=localhost` are dropped, while `Set-Cookie: t=1; Path=/` passes;
  - a body of 1 MiB + 1 byte → 413; 17 KiB of headers → 431; an upstream hanging 31 s → 504;
  - an empty upstream file → 503;
  - a switched upstream file is used on the next request.

  The configured names come from `WORKER_PLATFORM_COOKIE_NAMES`.
- **AC-21 (REQ-42, 47).** Fake runner, staging deploy:
  - deployment phases recorded in order;
  - the new pod is started before the switch;
  - the upstream file is replaced after the switch commit;
  - the old pod is stopped after 5 s (fake clock);
  - the pod from before that is removed;
  - the `Environment` pointers are updated;
  - a log stored with sha256;
  - the deployment `succeeded` and immutable.

  Health fails at 60 s → new pod removed, deployment `failed`, environment unchanged (still the previous release, `running`).
- **AC-22 (REQ-43, 69).** Production post-switch check failing (fake `unhealthy` after switch) → upstream back to the previous pod, pointers restored, deployment `rolled_back`, run `failed` `production_deploy_failed` (retryable, job requeued), release still `verified`. With no previous deployment → environment `failed`, current null.
- **AC-23 (REQ-44, 45).**
  - Rollback → the previous release current, the old current becomes previous, no approval, executed while a freeze is active.
  - Rollback with no previous release → 409 `no_previous_release`.
  - `imageRemovedAt` set on the previous release → 409 `RELEASE_IMAGE_MISSING`.
  - Stop → edge 503, `desiredState stopped`, the port kept. Stop again → 409 `already_stopped`.
  - Start → the current release redeployed. Start while running → 409 `already_running`.
- **AC-24 (REQ-37, 38, 126), real Podman.**
  1. App container: `/proc/self/status` shows uid 1000 and `CapEff` 0; `touch /x` fails.
  2. App container: TCP to `1.1.1.1:443` and to a host listener on `127.0.0.1:<test port>` both fail.
  3. Host: the edge answers on `127.0.0.1:<port>` and refuses on the host's external interface.
  4. A second environment's app is unreachable.
  5. Switch and rollback change the served `AICO_RELEASE`.
  6. `podman stop` on the current pod followed by a worker reconcile → served again.

  All skipped with a message without Podman. A private port range and a test instance id are used, and every container is removed after the test.
- **AC-25 (REQ-46).** Given an environment lease expired with a deployment left `running` (fake), when the next operation takes the lease, then that deployment is `failed` (`interrupted`), its pod removed (not the current one), and the upstream equals the database's current pod.

**Staging verification, template v3**
- **AC-26 (REQ-49).**
  - Template v3: `TEMPLATE_VERSION === 3`; `smoke/health.smoke.test.ts`, `vitest.config.smoke.ts` and the root `smoke` script exist.
  - `npm test` does not run `smoke/**` (real sandbox: the test count is unchanged).
  - Changing `vitest.config.smoke.ts` → `protected_path`.
  - A QA change adding `smoke/x.smoke.test.ts` passes `outside_role_scope`.
  - Real sandbox: template v3 passes install, build, lint and test, and `npm run smoke` passes against a deployed template (Podman integration).
- **AC-27 (REQ-50, 51).**
  - The smoke container argv: environment network, read-only workspace, writable `.aico` only, `SMOKE_BASE_URL` set.
  - Fake `smoke_fail` → CheckRun `smoke` `failed`, one `smoke` defect per failing test (`blocking`, `remediable`, the log tail in the description ≤ 8 KB), new pod removed, staging unchanged.
  - Template v2 repository → CheckRun `smoke` `skipped` ("template v2"), with probes still run.

**Reviews, verdict, fix rounds**
- **AC-28 (REQ-53, 54).**
  - Schema tests: an output with a `verdict` key → rejected; 31 findings → rejected.
  - A QA output missing a `must` id, listing an id twice, or citing an unknown `TC-n` or smoke test → one corrective call listing each issue.
  - An untracked path → corrective.
  - Still invalid → review `error`, run `failed` `review_invalid`, not retried.
- **AC-29 (REQ-55, 56).**
  - Two nested runs with `parentRunId` = the release run, `purpose` set, `round` = candidate, each with its own `agentId` and cost records. Usage by task includes them.
  - The reviewer argv has `--tools` with exactly `Read,Glob,Grep` and no `--permission-mode` or `--add-dir`.
  - `rv/<runId>` has no `.git` and no symlink.
  - Prompt inputs are inside `<handoff>` with `<` escaped and capped at 128 KB with a marker.
  - A reviewer at its daily limit at the review start → `blocked agent_unavailable`; a reviewer crossing it in its call → suspended (audit `agent.suspended`).
- **AC-30 (REQ-57–60).**
  - A clean candidate → two `ReleaseReview` rows `passed`, release `verified`/`passed`.
  - QA reports a `must` id `not_verified` → a synthesized `missing_verification` `high` release defect (`findingId` = trace id).
  - A medium-only security finding (blockSeverity high) → no defect, verdict `passed`.
  - `qaVerification` off → the QA review `skipped` with no run.
- **AC-31 (REQ-61–64).** Fix round, end to end on fake infrastructure:
  - fake `smoke_fail` on `rc.1` → a fix task `release-fix-1-backend` (child of the release task, `createdByAgentId` null, acceptance criteria = defect titles, defects in `requiredInputs.releaseDefects`, the parent's technical plan in its inputs);
  - release task `pending` with an edge to the fix task; fix task gated and merged;
  - release task queued → `rc.2` cut with `fixRound 1`; the smoke passes → the `rc.1` smoke defect `fixed`; `rc.1` `superseded`.
  - Review runs: 2 per candidate (≤ 4 calls).

  With `maxFixRounds 0` → smoke failure gives `verification_failed`, task `failed` (`verification_failed`). Review findings exhausted → `verified` with `risk`. No eligible BACKEND agent → no fix task for those defects (non-remediable).

**Approval, production, finalization**
- **AC-32 (REQ-65).** Unit table: every row of section 6's first table, plus scope edge cases:
  - an accepted defect of a task outside the changelog does not count;
  - an accepted audit advisory absent from this release's audit does not count;
  - `never` with an open blocking audit defect asks.
- **AC-33 (REQ-66–68).** Pipeline with a scope-accepted defect under `risk_accepted`:
  - report version 1 (`stage verification`) stored and sha256-verified;
  - one pending `production_release` approval with the payload (`askedBecause accepted_risk`);
  - run `needs_input`, task `awaiting_approval`, release phase `awaiting_approval`.

  Then:
  - An Admin approves without a reason → 200 (no blocking defects listed). The task is requeued with fresh attempts; the next run deploys production with no CheckRun or review; the release is `released`; the project is `completed`; there is a final report version.
  - With open blocking release defects listed: approve without a reason → 400; with a reason → the defects are `accepted` with `resolvedById`.
  - Reject → release `rejected`, task `failed` (`release_rejected`), the release's open defects `obsolete`, a final report.
  - Repeat approve → 200 no-op; reject after approve → 409.
  - Viewer → 403; another organization → 404.
- **AC-34 (REQ-67).**
  - `approverRole OWNER`: an Admin approves → 403 `APPROVER_ROLE_REQUIRED`; the Owner → 200.
  - Separation on (snapshot and current): the Admin who accepted a quality-gate defect of a changelog task approves → 409 `SEPARATION_OF_DUTIES` (`accepted_risk_in_scope`); another Admin → 200.
  - The Owner turns separation off in the current policy → the first Admin's approve now → 200.
  - Manual production deploy requested by the Owner with separation on: the Owner approves → 409 `requested_deployment`.
- **AC-35 (REQ-46, 81, 98).** Crash mid-deploy (fake runner):
  - "crash before switch" (lease expired) → the reaper fails the run (`timeout`) and requeues it; reconcile marks the deployment `interrupted`, removes the new pod, staging serves the previous release; the next attempt cuts `rc.2` and `rc.1` is `abandoned`;
  - "crash after switch commit, before the upstream write" → reconcile rewrites the upstream to the new pod;
  - "crash after the upstream write, before the old pod stopped" → reconcile leaves the new pod current and stops or removes the extra one.
- **AC-36 (REQ-70, 71).**
  - Local driver: the final tag `v0.1.0` exists at the release commit; `finalTag` is set; sibling verified candidates are `superseded`.
  - Mocked GitHub: `POST /git/refs` for the rc and final tags; on promotion one `POST /releases` with a body containing the changelog entries and none of the fixture's finding titles, defect text or report content; PR titles escaped.
  - A 422 on the tag with the same sha → reused; with another sha → `provider_refused`.
  - A 503 on `POST /releases` → run `failed` `provider_unavailable`, production still on the release, release `verified`/`finalizing`; the next attempt makes no deployment and is `released`.
- **AC-37 (REQ-72, 73, 77, 78).** Manual operations (API integration, then the lane):
  - staging deploy of a built release → 202 `queued`, a `deploy` job on `deployments` with `projectId`, an audit `deployment.requested` (actor, `decisionReason`).
  - A second request while queued → 409 `DEPLOYMENT_IN_PROGRESS`.
  - Production deploy of a `verifying` release → 409 `RELEASE_NOT_DEPLOYABLE` (`not_verified`).
  - Production deploy needing approval → `awaiting_approval` plus an approval (subject `deployment`). While it is pending, a production rollback → 202 (not blocked) and a second deploy request → 409 `pending_request`.
  - Approve → `queued`; reject → `rejected`. Cancel while `awaiting_approval` → `cancelled`, approval `cancelled`, audit `deployment.cancelled`. Cancel while `running` → 409.
  - A production deploy without a reason → 400.
  - Viewer → 403 on every POST; a foreign environment → 404.
  - First deploy through `POST /projects/:id/environments/staging/deployments` creates the Environment (`port` null), and the worker allocates the port.
- **AC-38 (REQ-74, 75).** Unit: `nextWindowStart` with `{days:[mon], start '22:00', end '02:00'}`:
  - at Mon 23:00 → now;
  - at Tue 01:59 → now;
  - at Tue 02:00 → next Mon 22:00;
  - Sun to Mon wrap.

  Integration: outside every window, an approved release run → phase `waiting_for_window`, `runAfter` = next start, attempt refunded; frozen → 60 min ahead. A rollback while frozen runs at once.

**Lane, reconcile, monitor, retention, fairness**
- **AC-39 (REQ-79).** A `deploy` job payload `{ deploymentId }` is claimed by the deployment loop and never dead-lettered. The orchestration loop never claims it. An expired deploy job → the deployment `failed` (`interrupted`) and requeued while attempts remain. Pausing the project does not defer a queued deploy job.
- **AC-40 (REQ-81).** Fake runner reconcile at startup:
  - a `desiredState running` environment whose pod is missing → a `reconcile` `start` deployment, audited with a null actor;
  - an orphan pod (in no environment's current or previous) → removed;
  - a missing edge → recreated;
  - a stopped environment → untouched.

  Sandbox `sweepContainers` leaves environment containers alone (no `aico.managed`).
- **AC-41 (REQ-82).** The monitor with the fake probe failing 3 times → `unhealthy` with one `environment.status` event; a success → `healthy`; 2 failures → still `healthy`; a stopped environment → not probed. SHOULD: a dead fake edge → recreated once.
- **AC-42 (REQ-83).** With releases R1…R6 (R6 newest) built for one project, production current = R2 and previous = R1, staging current = R6, and retention 3: after a successful deploy, the images of R1, R2, R4, R5 and R6 are kept and R3's is removed (`imageRemovedAt` set). A `building` release's image is never removed.
- **AC-43 (REQ-87, 89, 90).** Fair claim (integration with real SQL):
  - project A with 10 due jobs and project B with 1 job (older ids in A), limit 2 → one job from each;
  - per-project cap 1 with A holding 1 leased → B's job only;
  - org X `maxConcurrentRuns 1` with 1 leased → only org Y's jobs;
  - two concurrent `claim(2)` calls → never more than the caps (advisory lock);
  - a paused project's deferred jobs → not claimed;
  - `EXPLAIN` uses the partial index.
- **AC-44 (REQ-80).** With `WORKER_CONCURRENCY=2`, two coding runs holding both slots (fake transport delay) and a production rollback requested → the deployment is `running` within `pollIntervalMs + 500 ms` and `succeeded` before either coding run finishes.
- **AC-45 (REQ-86, 88).** `WORKER_MAX_RUNNING_ENVIRONMENTS=2` with two running environments → a manual staging deploy for a third → 409 `ENVIRONMENT_CAPACITY`; a rollback of a running one → 202; stopping one, then the deploy → 202.

**Report, cancel, API, events, web**
- **AC-46 (REQ-92–95).**
  - The report JSON validates against `release.report` v1: scope links each must id to tasks and pull requests; cost sums equal the CostRecords in scope (exact USD strings); the time section holds the lead time.
  - Markdown: `<script>`, backticks, `|`, ANSI codes and bidi controls in task titles and finding text are escaped.
  - A Viewer gets `reason: null` in JSON and "(hidden)" in Markdown; an Admin sees reasons.
  - A tampered object → 500 `ARTIFACT_UNAVAILABLE`.
  - Headers: attachment, `nosniff`, sandbox CSP.
  - `?version=1` returns the verification stage.
- **AC-47 (REQ-96, 97).** Cancel a project:
  - while its release run is in the smoke step (fake delay) → the run `cancelled`, the candidate pod removed, staging unchanged, the release `cancelled`, its open defects `obsolete`, the environment lease released, the project `cancelled`;
  - with a production approval pending → the approval `cancelled`;
  - with a `waiting` manual deployment → `cancelled`.

  Production keeps serving, and an Admin can still stop it (202). Pause during a staging deploy → the deploy completes, and no new release run starts.
- **AC-48 (REQ-102–109, 112).**
  - `GET /releases` filters and cursor are stable, and a foreign `projectId` → empty.
  - `GET /releases/:id`, `/release-reviews/:id`, `/environments`, `/environments/:id`, `/deployments/:id` and `/deployments/:id/log` → 200 for Viewers with reasons null, 404 cross-organization.
  - `GET /check-runs/:id/log` for a release check run → 200 with filename `release-0.1.0-rc1-test-<id>.log`.
  - Every new POST → 403 for Viewers.
  - Settings PATCH → 403 for Admins.
- **AC-49 (REQ-110, 111, 113).**
  - Inserting or updating a Release, an Environment (health) or a Deployment, and inserting a ReleaseReview, emit `release.status`, `environment.status`, `deployment.status` and `release_review.created` with ids and status only (no reason, no text).
  - The overview `delivery` counts are correct.
  - The project detail shows `kind` and the release task's phase.
- **AC-50 (REQ-114–121, 127), e2e** (fake runner):
  - Flow: register CEO, BA, PM, Eng Lead, UI, FE, BE, SECURITY and QA; approve the plan and the technical plan (the release task listed); merges; the release runs; staging switches; reviews; a production approval is asked (scenario: an accepted quality-gate defect under `risk_accepted`); approve; released; project `completed`.
  - The Releases list and detail show the version, checks, reviews and report download (JSON and Markdown).
  - Environments page: staging and production cards with the URL `http://127.0.0.1:<port>` (`rel="noopener noreferrer"`); a rollback from the page with a confirmation; the approval card with the approver explanation for a Viewer.
  - Settings Release section read-only for an Admin.
  - axe: no AA violations on the new pages.
  - Mobile 375 px: Environments and Releases have no horizontal scroll.
- **AC-51 (REQ-122, 123).**
  - Env: `WORKER_DEPLOY_DRIVER` defaults to `fake` under `NODE_ENV=test` and `podman` otherwise; `fake` with `NODE_ENV=production` → refused; `WORKER_FAKE_DEPLOY=unhealthy` with podman → refused.
  - `workerPoolSize` includes the deploy concurrency.
  - A podman worker with `edge.mjs` missing refuses to start.
  - The bundle smoke test includes the edge and gateway scripts.
- **AC-52 (REQ-128), manual.** One real run (`claude-cli` haiku, real Podman, local provider), plus tags and a GitHub release on a throwaway public repository. Recorded in `docs/backlog.md`:
  - durations of checks, package, staging deploy, smoke and reviews;
  - review cost per candidate;
  - image size;
  - both environments opened in a browser on `127.0.0.1:<port>` while logged in to the platform on `localhost` (the DevTools request to the environment carries no `aico_session`).

**Test scenarios** (H = happy path, N = negative, P = permission, E = edge)

| TS | AC | Level | Type |
|---|---|---|---|
| TS-1 | AC-1, 2 | DB migration integration, worker gc | H/N |
| TS-2 | AC-3, 4, 5 | API integration plus orchestration | H/P/N/E |
| TS-3 | AC-6, 7 | orchestration integration (fake) | H/E |
| TS-4 | AC-8, 9 | API integration (control) | H/P/N |
| TS-5 | AC-10, 11 | orchestration integration, env unit | N/E |
| TS-6 | AC-12, 13, 14 | unit (versions, changelog) plus real git plus orchestration | H/N/E |
| TS-7 | AC-15, 16, 17 | unit (Containerfile, argv), fake sandbox, Podman integration (skips) | H/N |
| TS-8 | AC-18, 19, 20 | unit (argv, ports, edge) | H/N/E |
| TS-9 | AC-21, 22, 23, 25 | orchestration integration (fake runner) | H/N/E |
| TS-10 | AC-24 | Podman integration (skips without Podman) | H/N |
| TS-11 | AC-26, 27 | unit (template, guardrails), fake runner, Podman integration | H/N |
| TS-12 | AC-28, 29, 30 | unit (schemas, reference checks) plus orchestration | H/N/E |
| TS-13 | AC-31 | orchestration integration (fix round end to end) | H/E |
| TS-14 | AC-32, 38 | unit (approval-needed, windows) | H/N/E |
| TS-15 | AC-33, 34 | API plus orchestration integration | H/P/N |
| TS-16 | AC-35 | orchestration integration (crash hooks) | E |
| TS-17 | AC-36 | real git plus mocked GitHub fetch | H/N/E |
| TS-18 | AC-37 | API integration plus lane | H/P/N/E |
| TS-19 | AC-39, 40, 41, 42 | worker and orchestration integration | H/E |
| TS-20 | AC-43, 44, 45 | queue SQL integration, worker integration | H/E |
| TS-21 | AC-46 | API integration (report) | H/P/N |
| TS-22 | AC-47 | orchestration plus control integration | E |
| TS-23 | AC-48, 49 | API integration plus isolation sweeps, DB triggers | H/P/N |
| TS-24 | AC-50 | e2e (desktop plus mobile, axe) | H/P |
| TS-25 | AC-51 | env unit, bundle smoke | N |
| TS-26 | AC-52 | manual | H |

**Traceability**

| OBJ | REQ | AC | TS |
|---|---|---|---|
| OBJ-1 | 1–12, 22–33, 70 | 1, 2, 10–17, 36 | 1, 5–7, 17 |
| OBJ-2 | 48–64 | 26–31 | 11–13 |
| OBJ-3 | 13–16, 42–47, 65–79, 84 | 3–5, 21–23, 25, 32–35, 37, 38 | 2, 9, 14–18 |
| OBJ-4 | 34–41, 126 | 18–20, 24 | 8, 10 |
| OBJ-5 | 92–95, 102–121, 128 | 46, 48–50, 52 | 21, 23, 24, 26 |
| OBJ-6 | 79–91 | 39–45 | 19, 20 |
| (cross-cutting: cancel, crash, existing projects) | 17–21, 96–101, 122–125 | 6–9, 35, 47, 51 | 3, 4, 16, 22, 25 |

## 12. API inventory

| Route | Status | Contract (`packages/shared`) | Tests |
|---|---|---|---|
| `GET /releases` | **missing**: new `apps/api/src/modules/releases` | new `schemas/releases.ts` (`releaseListQuerySchema`, `releaseSummarySchema`, list response) | new `releases.test.ts`; isolation, viewer read sweep |
| `GET /releases/:id` | **missing** | `releaseDetailSchema` | same |
| `GET /releases/:id/report` | **missing** (store read like `modules/artifacts`, Markdown renderer) | `releaseReportSchema` (`release.report` v1), query schema | same, plus tamper and viewer redaction |
| `GET /release-reviews/:id` | **missing**: new `modules/release-reviews` | `securityReleaseReviewOutputSchema`, `qaReleaseVerificationOutputSchema`, `releaseReviewSchema` | new test (sha mismatch, skipped) |
| `POST /projects/:id/releases` | **missing**; control `createReleaseTask` in `@aico/orchestration/control` | `createReleaseResponseSchema` | `projects` tests plus the control; viewer write sweep |
| `GET /environments`, `GET /environments/:id` | **missing**: new `modules/environments` | `schemas/environments.ts` | new tests; isolation sweep |
| `POST /environments/:id/deployments`, `POST /projects/:id/environments/:name/deployments` | **missing**; control `requestDeployment` | `requestDeploymentBodySchema`, `deploymentSchema` | new tests (409s, approval path, capacity); viewer write sweep |
| `POST /deployments/:id/cancel` | **missing**; control `cancelDeployment` | – | new tests |
| `GET /deployments/:id`, `GET /deployments/:id/log` | **missing**: new `modules/deployments` | `deploymentSchema` | new tests (redaction, log headers, tamper) |
| `GET`/`PATCH /organization/settings` | exists (`apps/api/src/modules/organization/routes.ts:9,13`); lacks `releasePolicy` and the caps | `organizationSettingsSchema`, `updateOrganizationSettingsBodySchema`, new `releasePolicySchema` | `organization.test.ts` plus the owner-only sweep (`isolation.test.ts:349`) |
| `GET /approvals`, `POST /approvals/:id/approve`, `/reject` | exist (`approvals/routes.ts:9-20`); lack `production_release`, the `deployment` subject and the approver checks | approvals union plus base `deployment` | `approvals.test.ts` plus the production_release cases |
| `GET /check-runs/:id/log` | exists (`repositories/routes.ts:36-46`); breaks for release check runs (`service.ts:365,370`) | unchanged | `repositories.test.ts` plus the release check run case |
| Project detail, `GET /tasks` | exist; lack `kind` and release info | `projectTaskSchema`, `boardTaskSchema` gain `kind`, `release` summary | extend |
| `GET /runs`, `/runs/:id/events` | exist; lack the new purposes, events and failure details | `activityRunSchema` | extend |
| `GET /overview` | exists; lacks `delivery` | `overviewResponseSchema` | extend |
| SSE `/events/stream` | exists; 4 new types | `LIVE_EVENT_TYPES` | `events.test.ts` |

Every new or changed route needs: integration tests against `ai_company_test`, the cross-organization 404, viewer 403 on mutations, viewer read, and an Admin 403 on owner-only settings (`isolation.test.ts:45,262,326,349`; a new `describe('Phase 6 isolation …')`).

## 13. Bug analysis
Not applicable: this is a feature. Code facts that would break Phase 6 are folded in as S-3, S-5, S-6, S-12 and S-13.

## 14. Success measures
- AC-31, AC-33, AC-35, AC-36 and AC-50 are green: the full flow on fake infrastructure, covering clean promotion, fix round, risk approval, crash recovery and finalization.
- AC-24 is green on the development host: no egress, host loopback unreachable, edge loopback-only, hardening effective. It is repeated on every Podman upgrade (ADR 0015).
- AC-44 is green: rollback starts within one poll interval with every run slot busy.
- Manual run (AC-52): a release in production with tags (and the GitHub release), environments opened in a browser, measured durations and review cost recorded. Those numbers set `WORKER_RELEASE_RUN_TIMEOUT_SECONDS` and validate spec A-10.
- Ongoing (from the data):
  - lead time from technical-plan approval to production;
  - first-candidate verification rate;
  - fix rounds per release;
  - automatic promotions versus approvals asked;
  - production auto-rollbacks;
  - unhealthy environment-minutes;
  - review cost as a share of project cost.

  These are visible in the report (per release) and derivable from `Release`, `Deployment` and `CostRecord`.

## 15. Dependencies, conflicts and change impact

**Dependencies**

| Dependency | Status |
|---|---|
| Podman 4.9.3 rootless, netavark, the pinned `node:24-alpine` digest | ready locally; probe passed (ADR 0015 lines 44–47); CI unknown (Podman tests skip) |
| `podman build` with `--network=none --pull=never` and a local base image | ready (the base image is the sandbox image pinned at worker start) |
| The warm npm cache per lockfile (for `npm ci --offline`) | ready from Phase 4 (`WORKER_NPM_CACHE_DIR`) |
| `claude` CLI read-only mode (`--tools Read,Glob,Grep`) | ready (Phase 5 probe, ADR 0013) |
| GitHub throwaway owner and token (Contents read/write) | owner-provided, manual run only |
| Phase 5 quality gate, reviews, defects and remediation | ready on this branch |
| Template v3 lockfile (no new dependencies: Vitest is already there) | to add |

**Spec review: what the spec gets wrong or leaves open (S-n), each with the decision**

| # | Spec says | Problem | Decision |
|---|---|---|---|
| S-1 | Criterion 4 (line 19): production changes "after a passed verification and the policy's `production_release` approval" | Reads as an approval for every release, contradicting the `risk_accepted` default (line 46, ADR 0016) | **Fixed in place**: the approval applies "when the release policy requires one", with the three modes spelled out |
| S-2 | Hardening labels `aico.env`, `aico.deployment`, `aico.instance` (line 40) | ADR 0015 also lists `aico.release` | **Fixed in place**: `aico.release` added |
| S-3 | The release task "makes no model call of its own" | `startRun` blocks a task without `outputSchemaId` as `agent_unavailable` and applies agent budget checks (`orchestrator.ts:609-614,633-712`) | Dispatch by `Task.kind` first; skip agent and budget checks (A-2) |
| S-4 | The release task is "listed in the technical-plan approval" | `technicalPlanTaskSchema.role` excludes ENGINEERING_LEAD (`approvals.ts:43`) | Add `kind`, and allow ENGINEERING_LEAD for `kind = release` (A-24) |
| S-5 | `deploy` jobs with payload `{ deploymentId }` on a `deployments` queue | `claimJobs` dead-letters any payload without `taskId`; heartbeat and reaper read `taskId` (`queue.ts:22,60-66,85`; `orchestrator.ts:1410`) | A deployment claim, heartbeat and reaper variant per queue (REQ-79) |
| S-6 | "Logs and `GET /check-runs/:id/log` work unchanged" (line 63) | The download name uses `pullRequest.number`, and the web proxy wants `pr` (`repositories/service.ts:365,370`; web route `:10`) | **Fixed in place** in the spec; REQ-109 |
| S-7 | Release statuses (line 58) | No terminal state for a cancelled project or an interrupted attempt, so rows would stay `building`/`verifying` forever | Add `cancelled` and `abandoned`; a fixing candidate becomes `superseded` at the next cut (A-4, A-6) |
| S-8 | "At most one non-terminal row per environment (partial unique index)" (line 62) | A pending manual production request (`awaiting_approval`/`waiting`) would block rollback and stop, contradicting criterion 4 ("rollback and stop are never blocked") | Unique on `running`; a request-time 409 for `queued|running`; one pending deploy per environment (A-10) |
| S-9 | Report key `org/<o>/project/<p>/release/<id>/report-<n>.json` (line 50) | The store's key families are flat and id-only (`artifact-store/src/index.ts:89-92`); manifest and deployment-log keys are unspecified | `release-report/<reportId>.json`, `release-manifest/<releaseId>.json`, `deployment-log/<deploymentId>.log`, `release-review/<id>.json` (A-8) |
| S-10 | `Defect` gains only `releaseId` | Release review defects need a link to their review (`Defect.reviewId` references `PullRequestReview`, `schema.prisma:923`) | Add `Defect.releaseReviewId` (REQ-8) |
| S-11 | New run events and failure details listed | The CHECK constraints on `AgentEvent.type`, `AgentRun.failureDetail` and `CheckRun.trigger` reject them (migration `20261011100100`) | Constraint rewrites (REQ-10) |
| S-12 | Fix tasks are "children of the release task" | `buildHandoff` treats any child of an ENGINEERING_LEAD task as a plan child and reads that parent's technical plan and summary, which the release task lacks (`orchestrator.ts:899-920`) | The plan parent resolves through the release task (REQ-62, A-22) |
| S-13 | "Reject: release `rejected`, release task `failed`" | `closeFailedTaskGate` cancels only `quality_gate` approvals (`workflow.ts:69`); a release task failing on another path would leave a pending `production_release` | `closeFailedTaskGate` also cancels the task's pending `production_release` approval |
| S-14 | Worker configuration list (line 105) | No way to give tests a private deployments queue (cf. `WORKER_QUEUE`, `env.ts:24`) | `WORKER_DEPLOY_QUEUE` (A-30) |
| S-15 | Preflight: "Without an environment slot … release phase `waiting_for_capacity`" (line 82) | Before the first cut no `Release` row exists, so the phase cannot be shown | Capacity check right after the cut; a waiting candidate of the same commit is reused (A-5) |
| S-16 | The policy is "snapshotted on the release at cut" vs "lifting [a freeze] makes waiting jobs due" | A freeze declared after the cut would not apply if snapshotted | Freeze and windows are read live; other fields come from the snapshot (A-11) |
| S-17 | Separation of duties snapshotted | With one approver left (member removed, or the only eligible one accepted a defect) the release deadlocks | Enforced only when on in both the snapshot and the current policy (A-12) |
| S-18 | Audit gate "(blocking, unaccepted advisories become `audit` defects …)" at release checks | "Blocking" could be read as failing the release, but agents cannot fix dependencies (ADR 0012) | Advisories do not fail the release; they are risk for the approval rule (REQ-29, REQ-65) |
| S-19 | `POST /environments/:id/deployments` role "ADMIN (OWNER for production when approverRole = OWNER)" | Ambiguous for rollback, stop and start, which must stay available | Only production `deploy` requires the approver role (A-13) |
| S-20 | `POST /environments/:id/deployments` while "environments are created on first deploy" | There is no id for an environment that does not exist yet | `POST /projects/:id/environments/:name/deployments` creates the row with a null port, allocated by the worker (A-41) |
| S-21 | Smoke tests run "with the release workspace read-only" | Vitest writes a cache under `node_modules/.vite` by default, which fails on a read-only mount | `vitest.config.smoke.ts` sets `cacheDir` under `/tmp` (or disables the cache) (REQ-49) |
| S-22 | Health monitor: "no automatic redeploy" | Says nothing about a dead edge, which is platform infrastructure, not the app | Every operation recreates it; the monitor SHOULD recreate it (A-18) |
| S-23 | Rejected release: "the candidate stays on staging" | Fine. Note that a retry then cuts a new candidate even for the same commit, since a rejected candidate is not reusable (line 35) | Kept; documented in the edge cases |
| S-24 | "Every terminal release has a release report" | `superseded`/`abandoned` were not considered | A final report for every terminal status (A-33) |

**Conflicts with code or other documents**
- README (env vars and known limitations) and `docs/architecture/overview.md` (modules, invariants, testing): the master updates them (REQ-128).
- `agent-execution-contract.md`: a run that makes no model call and the `running → pending` transition; the master updates it.
- ADR 0015 lists `DeploymentRunner` operations without `imageExists` and `inspectEdge` (REQ-34). These are additive, so no ADR change is needed.
- ADR 0016 line 23 says the worst case is "each with two review calls plus one corrective call each" (4 calls); the spec's "at most 4 review calls" agrees.

**Change impact**
- Phase 3–5 integration tests and e2e (`planning.test.ts`, `engineering.test.ts`, `quality.test.ts`, `controls.test.ts`; `phase3-planning`, `phase4-engineering`, `phase5-quality` specs) expect the project to be `completed` after the merges and count the technical-plan tasks. With the release policy enabled by default they must either set `releasePolicy.enabled = false` in their fixtures, or expect the `release` task (one more task in payloads and counts, the project active until release).
- `claimJobs` changes for every queue: queue tests (`orchestrator.test.ts`) need the fair-claim cases, and `drain()` must still work.
- `cancelProject`, `closeFailedTaskGate`, `decideApproval`, `retryTask` (release task retry) and `resolveProject`: new kinds and branches.
- `buildHandoff`: the plan parent for fix tasks.
- `CheckRun` readers (`summarizeChecks`, the PR gate panel, `gates.ts`) filter by `pullRequestId`. Release check runs never appear in PR views, but queries that assumed a non-null `pullRequestId` (e.g. `row.pullRequest.number`) need null handling.
- Approvals UI (`components/approvals/*`): a fourth kind and the `deployment` subject.
- `apps/web/src/lib/navigation.ts`: two items. The overview gains tiles.
- Worker main: a second loop, the monitor, reconcile, the pool size.
- The worker bundle must carry `edge.mjs` and `gateway.mjs` (bundle smoke test).
- `artifacts:gc` references and store patterns.
- The audit viewer allowlist is unchanged (reasons go in `decisionReason`).

## 16. Glossary
- **Release:** a `Release` row: one candidate of a version, at one commit, with its image.
- **Version:** semver `x.y.z`, consumed only when released.
- **Candidate:** an attempt to ship a version (`rc.n`), tagged `v<version>-rc.<n>` at cut.
- **Final tag:** `v<version>`, created on promotion.
- **Release task:** `Task(kind = release)`, key `release`; its run is the **release run** (no model call).
- **Release cycle:** the candidates since the release task was created or last retried. `fixRound` counts within it.
- **Release checks:** install, build, lint, test and audit at the release commit (`CheckRun.trigger = release`).
- **Package:** the COPY-only image build (`CheckRun.step = package`).
- **Release image:** the image built by the orchestrator, identified by `imageId` (sha256).
- **Environment:** `staging` or `production` of a project: a port, an internal network and an edge.
- **Edge:** the platform container publishing `127.0.0.1:<port>`, proxying to the current gateway, stripping platform cookies.
- **Gateway:** the platform script in the release image: serves `web/dist`, proxies `/api`, answers `/__aico/health`.
- **Deployment:** one operation on an environment (`deploy`, `rollback`, `stop`, `start`), a `Deployment` row.
- **Blue/green:** start the new pod beside the old one, verify it, switch the edge, drain and stop the old one.
- **Environment lease:** the database lease serializing operations on one environment.
- **Health probe / platform probes / smoke tests:** `/__aico/health`; `GET /` and `GET /api/health`; the template's `npm run smoke`.
- **Release review:** a `ReleaseReview` row plus its document (`security_readiness` or `qa_verification`).
- **Release defect:** a `Defect` with `releaseId` (sources `release_security_review`, `release_qa_verification`, `smoke`).
- **Fix round / fix task:** an orchestrator-created set of `release-fix-<round>-<role>` work tasks through the Phase 5 gate.
- **Verdict:** `passed`, `failed` or `risk`, computed by the orchestrator.
- **Release policy:** `Organization.releasePolicy`; the **snapshot** is `Release.policy`.
- **Production approval:** `Approval(kind = production_release)`, with subject `task` (pipeline) or `deployment` (manual).
- **Scope risk:** accepted or won't-fix defects of changelog tasks, accepted advisories still present, and open release defects.
- **Freeze / window:** policy fields that hold production deploys.
- **Reconcile:** the worker-start (and lease-takeover) repair that makes containers match the database.
- **Release report:** `release.report` v1 JSON per report version, with Markdown rendered on request.
- **Deployment lane:** the worker's second poll loop on the `deployments` queue.
- **Fair claim:** the round-robin job claim with per-project and per-organization caps.
- **Template v3:** the project template with smoke tests.

## 17. Risks and assumptions

**Assumptions** (owner decision mode; each follows the recommendation)
- **A-1:** The spec and ADRs 0015–0017 are the decided design. Where this list deviates, it says so.
- **A-2:** The release run is dispatched by `Task.kind`. It skips agent usability, the organization pre-call check and the agent daily-limit check (it makes no model call). The AgentRun is attributed to the assigned Eng Lead whatever its state. Reviews keep the full Phase 5 budget path. Production deploy and finalization are never blocked by budget.
- **A-3:** `fixRound` counts per release cycle (task creation or admin retry). Each candidate stores the rounds used before it, and the bound is `1 + maxFixRounds` verdict-reaching candidates per cycle.
- **A-4:** New release statuses `cancelled` and `abandoned`; new phase `finalizing`.
- **A-5:** The capacity check runs right after the cut (and before the production deploy), not at preflight. A `building` candidate waiting for capacity at the current `main` is reused.
- **A-6:** An interrupted candidate (`building`/`verifying` without a live run, not phase `fixing`) becomes `abandoned` at the next cut. Its open release defects carry over to the next candidate of the cycle; they become `obsolete` only when the cycle ends without promotion.
- **A-7:** Release workspaces are named by the release run id (`rel/`, `img/`, `rv/<runId>`), and the existing sweep includes `rel/` and `img/`. Build, probe and smoke containers of a run are labelled `aico.managed` with the run id. Environment containers never are.
- **A-8:** Store key families `release-review/`, `release-report/`, `release-manifest/`, `deployment-log/`, flat and id-only, with gc references.
- **A-9:** `Defect.releaseId` and `Defect.releaseReviewId`. Release defects have no pull request.
- **A-10:** Deployment uniqueness: at most one `running` per environment (index); a new request is refused when one is `queued|running`; at most one pending (`awaiting_approval|waiting`) `deploy` per environment. Rollback, stop and start are never blocked by a pending request. The switch commit precedes the upstream write, and the database wins in reconcile.
- **A-11:** Freeze and windows are read live. A freeze holds production `deploy` and `start`, and re-checks every 60 min. Any freeze or window change makes waiting jobs due. Window shape `{ days: mon…sun, start, end }` UTC, start inclusive, end exclusive, wrap when `end < start`.
- **A-12:** Separation of duties applies only when on in both the governing policy and the current one. "Accepted risk" means the `resolvedById` of an accepted or won't-fix defect in scope, or the `decidedById` of an approved quality gate of a changelog task. The manual requester is also excluded.
- **A-13:** Only production `deploy` requests require the approver role. Rollback, stop and start require ADMIN.
- **A-14:** Manual production deploys use the current policy (approval mode, approver role, separation) and the release's scope risk.
- **A-15:** Start on a running environment and stop on a stopped one return 409, not a no-op.
- **A-16:** Rollback with no previous release → 409 `no_previous_release`. A failed first production deploy leaves the environment `failed` with no current release (edge 503).
- **A-17:** On `EADDRINUSE` (not held by our edge) the port is reallocated and audited. Ports are never reclaimed automatically. Exhaustion → `ENVIRONMENT_CAPACITY` / `deploy_infrastructure`.
- **A-18:** A dead edge is recreated by every operation (MUST) and by the monitor (SHOULD), and is not counted as a redeploy.
- **A-19:** Cancelling a project leaves environments serving and cancels waiting and queued deployments and non-terminal releases. Environment operations stay allowed for projects in every status.
- **A-20:** A release policy that is disabled when a release run starts → the task succeeds without a release (`release.skipped`).
- **A-21:** Smoke runs when `Repository.templateVersion ≥ 3`; existing repositories stay v1/v2 (smoke `skipped`).
- **A-22:** Fix tasks have no dependencies and no plan approval. Their handoff uses the Eng Lead task as plan parent and carries the defects. A role with no eligible agent makes its defects non-remediable for that round.
- **A-23:** `POST /projects/:id/releases` requires a completed or failed project, a ready repository and every engineering task succeeded. One release task per project (partial unique).
- **A-24:** `technicalPlanTaskSchema` gains `kind`; the release entry has role ENGINEERING_LEAD, estimate null, traceIds [] and `runnable` true.
- **A-25:** The final tag and the GitHub release are required, idempotent steps before `released`. A provider failure keeps production serving, and the run resumes at `finalizing`.
- **A-26:** Pipeline and reconcile deployments are audited `deployment.requested` with a null actor. Reasons are always stored in audit metadata as `decisionReason`.
- **A-27:** Scope risk as defined in REQ-65.
- **A-28:** Release defects are created for blocking findings (snapshot `blockSeverity`) and for each smoke or probe failure (high, blocking). Non-blocking release findings stay in the review document only.
- **A-29:** Deploy jobs are not paused with their project. Manual operations are allowed on paused projects.
- **A-30:** `WORKER_DEPLOY_QUEUE` (default `deployments`) and `DEPLOYMENTS_QUEUE` in shared.
- **A-31:** GitHub tags via the refs API and releases via the releases API with Contents read/write (already required). Candidate tags are pushed to GitHub too.
- **A-32:** The platform is to be opened on `localhost` (or an https host). The web app warns on `127.0.0.1`. The edge strips platform cookies regardless.
- **A-33:** Every terminal release status gets a final report version.
- **A-34:** The changelog reads only the final trailer block, ignores ids of other projects, and caps at 200 entries with a total.
- **A-35:** The monitor probes environments with `desiredState running` and `status running` only.
- **A-36:** The capacity counts `desiredState running` environments host-wide, across organizations. **Master override:** when a release is promoted to production successfully, the orchestrator stops that project's staging environment (a `stop` deployment by the system actor, audited; `desiredState stopped`, its image kept so `start` works), so a released project holds one slot, not two (5 open projects × 2 environments would exceed the default 6). Staging restarts automatically for the next release candidate.
- **A-37:** One worker host (spec A1). The deployment lane, reconcile and monitor run in the same worker process.
- **A-38:** The first release is `0.1.0`. Next: patch when every changelog entry is a `release-fix-*` task, else minor.
- **A-39:** An existing tag at the same sha is reused; at another sha it is `provider_refused` (not retryable).
- **A-40:** Package failures caused by the code (missing build outputs, over 1 GiB) → `release_build_failed`. Podman and offline-install failures → `deploy_infrastructure` (retryable).
- **A-41:** `POST /projects/:id/environments/:name/deployments` creates a missing environment (`port` null). The worker allocates the port at the first `ensureEnvironment`.

**Risks**
- **Large new surface in the worker** (a second loop, reconcile, monitor, leases, a long pipeline). Crash, cancel and lease correctness carry the risk, so TS-9, TS-16, TS-19 and TS-22 are essential.
- **Rootless Podman behaviour drift** (netavark, restart policies across reboots: rootless restart needs conmon, and a reboot needs reconcile). Mitigated by AC-24, the ADR 0015 probe and reconcile.
- **Host capacity:** six environments at about 550 MiB of limits each on a 14 GB host, plus coding sandboxes (up to 2 × 1 GB). Production environments of completed projects hold slots indefinitely, so a fourth project can wait on capacity until someone stops an environment.
- **Local "production" is host-local:** any local user can reach the loopback ports, and there is no TLS (accepted, documented).
- **A reviewer can be persuaded to report a `must` id `verified` wrongly.** The smoke tests and mechanical gates do not depend on models; the residual risk is as Phase 5.
- **Merged PRs can combine into a broken `main`** with no agent to repair it (`release_build_failed` needs a person).
- **Port reallocation changes an environment's URL** (rare; audited and shown).
- **Fix rounds add engineering tasks after planning,** at Phase 5 cost each.

## 18. Stages to run or skip
- **Run:**
  - **ux-ui-agent:** two new pages, a fourth approval card, settings sections, overview tiles, project-detail release block.
  - **backend-agent:** contract, schema and migrations, orchestration (release pipeline, deployments, fair claim, controls), execution-sandbox (`DeploymentRunner`, edge, gateway), git-provider (tags, hook, GitHub release, template v3), worker, API.
  - **frontend-agent.**
  - **accessibility-agent:** new UI.
  - **security-agent (mandatory):** sandboxing and network isolation of untrusted apps, the image build, cookie isolation, authorization (approver role, separation of duties, viewer redaction), model-provider calls (release reviews), prompt injection, budget enforcement, the audit log, external integration (GitHub tags and releases), new API routes.
  - **performance-agent:** fair-claim SQL under an advisory lock, a second poll loop and pool size, the health monitor, new list queries, NOTIFY volume, long release runs and leases, image-store growth.
  - **qa-agent.**
  - **code-reviewer.**
- **Skip seo-agent:** no public page changes (`/login`, `/signup`, `/invite/[token]` untouched).

## 19. Agent briefs

```
Brief for: ux-ui-agent
Goal: Specify every Phase 6 screen, state and string so frontend-agent can build without guessing; write docs/superpowers/specs/2026-10-11-phase6-ux.md (master commits).
Requirements: REQ-12, 13, 14, 19, 72, 76, 77, 94, 102–121 (UI parts).
Acceptance criteria: AC-3, 8, 23, 33, 34, 37, 46, 48–50.
Files in scope:
- The new UX spec.
- References: docs/superpowers/specs/2026-10-11-phase5-ux.md (gate panel, defects, quality-gate card, settings sections, copy tone), 2026-10-10-phase4-ux.md (PR page, check rows, log links), 2026-10-10-phase2b-ux.md (approval cards, controls, confirmations).
- apps/web/src/components/{approvals,projects,tasks,activity,settings,quality,repositories,defects}; apps/web/src/app/(app)/page.tsx (overview); apps/web/src/lib/navigation.ts.
Decisions already made:
- Nav: Releases (/releases) and Environments (/environments).
- Releases list columns: project, version and candidate (v0.1.0-rc.2), status and phase, commit (short), verdict, in production (yes/no), date. Filters: project, status.
- Release detail: changelog (task key, role, title, PR link), release checks (install, build, lint, test, audit, package, smoke with status, duration, log link), image facts (id short, size, removed), staging verification (health, probes, smoke counts, both reviews with findings as text plus the AI caveat, criteria coverage for QA), release defects (with status), production approval, deployments, report downloads (JSON and Markdown per version).
- Statuses and phases: building, build_failed, verifying, verification_failed, verified, released, rejected, superseded, cancelled, abandoned; checks, packaging, deploying_staging, smoke, reviewing, fixing, awaiting_approval, waiting_for_window, waiting_for_capacity, deploying_production, finalizing. Verdict passed | failed | risk.
- Environments page: per project a staging and a production card with release (version or "Nothing deployed"), status (empty, deploying, running, stopped, failed), health (unknown, healthy, unhealthy, with "checked <time>"), the URL http://127.0.0.1:<port> (new tab, rel="noopener noreferrer", note "Runs AI-written code; reachable only from this computer"), last deployment, desired state. A capacity line "N of M environments running".
- A warning banner when the platform itself is opened on 127.0.0.1 (A-32).
- Environment detail: current and previous release; deployment history (action, trigger, status, phase, who, when, duration, log link; reason hidden for Viewers).
- Admin actions with confirmation dialogs: Deploy a release (release picker: staging any built release, production verified or released only), Roll back (to the previous release, named; disabled with the reason when there is none or its image was removed), Stop, Start. Production deploy requires a reason (1–1000).
- After a request: queued, awaiting approval (link to the card), or waiting for a window (shows the next window in UTC and local time). Cancel for awaiting_approval, waiting and queued.
- Freeze notice: "Production deploys are frozen: <reason>".
- Approvals: the production_release card shows project, version, candidate, commit, verdict, verification summary, why it asks (always | accepted risk | open release defects), defects in scope (≤ 100 plus "and N more"), staging link, report link. Approve takes a reason (required when open blocking defects are listed); reject takes a reason. When the viewer cannot decide, explain: "Only owners decide production releases" (approverRole OWNER), or "You accepted a risk in this release, so another approver must decide" / "You requested this deployment" (separation of duties).
- Project detail: the release task with phase, candidate, verdict and links to the release and the environments; fix tasks (release-fix-<round>-<role>) grouped under it. A project without a release task: "No release" plus an Admin button "Create release" with the 409 reasons as copy (engineering_not_done, no_repository, RELEASE_POLICY_DISABLED, TOO_MANY_ACTIVE_PROJECTS).
- Settings, Release section (Owner edits, others read): enabled; production approval (risk_accepted default, always, never) with one-line explanations; approver role; separation of duties (NOT_ENOUGH_APPROVERS error copy); security review; QA verification; max fix rounds (0–2); freeze (toggle plus required reason); windows (≤ 14 rows: days, start, end in UTC with local-time hint). Scheduling section: runs per project (1–8), runs per organization (empty = no cap, 1–8).
- Overview: tiles "Releases in production", "Unhealthy environments", "Production approvals waiting".
- Agent Activity: "Release" runs; nested "Release security review" and "Release QA verification" (candidate n).
- New copy for failure details: release_build_failed, verification_failed, release_rejected, production_deploy_failed, deploy_infrastructure, release_image_missing; deployment failureDetail interrupted.
- Error codes: DEPLOYMENT_IN_PROGRESS (incl. pending_request), RELEASE_NOT_DEPLOYABLE (not_verified, no_image, other_project, no_previous_release), RELEASE_IMAGE_MISSING, ENVIRONMENT_CAPACITY (ports_exhausted), APPROVER_ROLE_REQUIRED, SEPARATION_OF_DUTIES, already_running, already_stopped, already_current.
Constraints: WCAG 2.1 AA (docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113); phone, tablet, desktop; light and dark; status, health and verdict never conveyed by colour alone; agent text as text with the AI caveat; nothing simulated (empty states before any release or deployment exists; template v1/v2 smoke shown as "Skipped: template v2"); reasons hidden from Viewers; environment URLs only http://127.0.0.1:<port>.
Watch for: long changelogs (200 entries) and deployment histories (pagination); live refetch on release.status, environment.status, deployment.status, release_review.created, approval.status, task.status without stealing focus; focus after confirm dialogs; distinguishing four approval kinds; rollback availability rules; the difference between stopped, failed and unhealthy; UTC versus local time for windows; mobile layout of two environment cards per project.
Done when: every screen has initial, loading, empty, populated, error (ARTIFACT_UNAVAILABLE on report, review or log), unauthorised (404), viewer read-only, live-update and every waiting state (window, capacity, frozen, awaiting approval), with exact copy and focus order.
```

```
Brief for: backend-agent
Goal: Implement Phase 6 end to end (release task and pipeline, release checks and COPY-only image, hardened local environments with edge and gateway, blue/green with rollback, staging verification with smoke tests, release reviews, fix rounds, release policy and production approval, manual operations on a deployments lane, reconcile and health monitor, retention, release report, fair multi-project claim) and expose it through the API and the shared contract.
Requirements: REQ-1–113, 122–127 (REQ-76, 82's edge self-repair, 85, 91 are SHOULD).
Acceptance criteria: AC-1–49, 51 (AC-52 is the master's manual run; support AC-50).
Files in scope:
- packages/shared: orchestration.ts (REQ-1 vocabulary, DEPLOYMENTS_QUEUE, RELEASE_TASK_KEY); new schemas/releases.ts (release, detail, report v1, policy), schemas/environments.ts, schemas/deployments.ts, release review output schemas in schemas/agent-outputs.ts (security.release_review, qa.release_verification, reference checks), schemas/approvals.ts (production_release payload, deployment subject, technicalPlanTaskSchema kind), schemas/organization.ts (releasePolicy, caps), schemas/projects.ts and tasks.ts (kind, release summary), schemas/overview.ts (delivery), schemas/events.ts, schemas/runs.ts, schemas/common.ts (error codes), schemas/audit.ts; contract tests (phase6-contract.test.ts).
- packages/database: migrations in the order of section 8 (enum values; tables; Job.projectId backfill; constraint rewrites incl. AgentEvent_type_check, AgentRun failureDetail, CheckRun trigger plus exactly-one; append-only and terminal triggers; NOTIFY triggers).
- packages/artifact-store: the four key families and builders; apps/worker/src/artifacts-gc.ts references.
- packages/execution-sandbox: DeploymentRunner (podman, fake), edge.mjs and gateway.mjs (Node built-ins), Containerfile generator, argv builders, port allocation helpers (bind test), the fake runner hooks (fail at phase, crash before/after switch, WORKER_FAKE_DEPLOY).
- packages/git-provider: hook refusing refs/tags/*; create-only tag (local update-ref; GitHub refs API with sha compare); GitHub release (create or get by tag, changelog-only body escaped); changelog extraction from final trailers; template v3 (TEMPLATE_VERSION 3, smoke test, vitest.config.smoke.ts with cacheDir under /tmp, smoke script, Vite /api proxy, README, lockfile unchanged).
- packages/agent-runtime: role contracts for the two release reviews, fake fixtures and scenario knobs (REQ-125).
- packages/orchestration: release/ modules (pipeline steps 1–10, versions, changelog, approvalNeeded, verdict, fix rounds, report builder), deployments/ (operations, environment lease, reconcile, monitor, retention, windows), queue.ts fair claim and deploy claim/heartbeat/reaper, orchestrator.ts (dispatch by Task.kind before agent/schema/budget checks, runTimeoutMsFor, needs_input for production approval), workflow.ts (release task in createEngineeringTasks; closeFailedTaskGate cancels production_release), state-machine.ts (running → pending), buildHandoff plan parent for fix tasks, control.ts (createReleaseTask, requestDeployment, cancelDeployment, production_release decisions with approver role and separation, cancelProject extension, settings side effects helper for freeze/window), review runner generalized or a release variant (nested runs, budget path, read-only argv).
- apps/worker: env.ts (REQ-122), main.ts (port-range validation, script presence, reconcile, the second loop, the monitor, shutdown), worker.ts (deploy loop), engineering.ts sweep (rel/, img/), bundle smoke.
- apps/api: new modules releases, release-reviews, environments, deployments; projects (POST releases, environment-by-name deployments); approvals (payload, subject, approver checks via control); organization (releasePolicy deep compare, caps, NOT_ENOUGH_APPROVERS, freeze/window side effect); repositories getCheckRunLog for release check runs; overview delivery; runs fields; app.ts registration; isolation.test.ts Phase 6 sweeps.
- apps/web/playwright.config.ts worker env (WORKER_DEPLOY_DRIVER=fake, private WORKER_DEPLOY_QUEUE) and the e2e reset script: coordinate with frontend-agent, who owns apps/web.
Decisions already made: the spec, ADRs 0015–0017 and A-1..A-41 of this analysis. In particular: release run dispatched by kind with no agent budget checks (A-2); capacity after the cut (A-5); abandoned/cancelled statuses (A-4, A-6); deployment uniqueness (A-10); freeze and windows live, separation in both policies (A-11, A-12); production deploy request needs approverRole, rollback/stop/start ADMIN (A-13); final tag and GitHub release before released, resumable (A-25); store key families (A-8); Defect.releaseReviewId; WORKER_DEPLOY_QUEUE; environment created by name with null port (A-41); the database wins in reconcile; the API never runs podman or git.
Constraints: the orchestrator is the sole writer (agent-execution-contract invariants); short transactions (TX_OPTIONS 15 s), no podman, git or CLI work inside a transaction; lock order API organization → project → environment → approval → defects, worker job → (organization) → project → environment → agent; the control subpath imports no runtime, store, sandbox or git code (control-boundary.test.ts); the API imports neither execution-sandbox nor git-provider (import-boundary.test.ts); execution-sandbox and artifact-store stay on Node built-ins; argv arrays only, no shell; agent text inert JSON in prompts; every route on the shared Zod contract (ADR 0004) with integration tests against ai_company_test including cross-organization 404, viewer 403 and read sweeps, owner-only settings; reasons in audit as decisionReason (apps/api/src/lib/audit.ts:51 lists `reason` as viewer-visible).
Watch for: claimJobs dead-lettering deploy payloads; the reaper and renewLease assuming taskId; setQueuedJobsRunAfter must not touch deploy jobs; the fair claim's window functions cannot FOR UPDATE (select ids, then lease with SKIP LOCKED, under the advisory lock); exact caps with concurrent pollers; startRun blocking the release task (no schema); closeFailedTaskGate and cancelProject for the new kinds; the switch ordering (commit, then upstream write) and reconcile for both crash windows; never labelling environment containers aico.managed; port-range validation and the bind test; edge cookie stripping (case-insensitive, prefixed names) and Set-Cookie Domain filtering; the Containerfile never taking input from the repository; npm ci --offline from the warm cache; Vitest cache on a read-only mount; the smoke results file as untrusted (64 KB, Zod); review reference checks against tracked files at the release commit; fix-task handoff plan parent; Phase 3–5 tests that expect completion after merges (set releasePolicy.enabled=false in their fixtures or expect the release task); Podman tests must use a private port range and instance id, skip with a message without Podman, and remove every container, network and image they create; never touch ports 4000 and 4001 or the developer's environments. Do not run pnpm e2e (qa-agent does).
Done when: AC-1–49 and AC-51 are covered by passing tests; pnpm typecheck, lint, test (with pnpm db:start) and build are green with real output and exit codes; a list of skipped Podman tests with the reason.
```

```
Brief for: frontend-agent
Goal: Build the Phase 6 UI per docs/superpowers/specs/2026-10-11-phase6-ux.md: Releases list and detail, Environments list and detail with admin actions, the production_release approval card, the project-detail release block and Create release, Release and Scheduling settings, overview delivery tiles, Agent Activity labels, and the e2e spec.
Requirements: REQ-94 (download links), 109 (log proxy), 110, 111, 114–121, 127.
Acceptance criteria: AC-50 (plus component tests per state); the web side of AC-37, AC-46, AC-48.
Files in scope:
- apps/web/src/lib/navigation.ts (Releases, Environments; Approvals summary).
- apps/web/src/app/(app)/releases/** and environments/** (new); approvals, projects/[id], settings, activity, page.tsx (overview).
- apps/web/src/app/api/ proxy routes for report downloads (JSON and Markdown), deployment logs and release check-run logs (the check-log proxy must not require `pr`).
- apps/web/src/components/{releases,environments} (new), approvals, projects, tasks, activity, settings, live.
- apps/web/src/lib server fetchers and actions (create release, request deployment by environment id or by project and name, cancel deployment, approve or reject with reason, release policy and caps).
- e2e: new phase6-delivery.spec.ts and responsive additions; update phase3, phase4 and phase5 specs (set releasePolicy.enabled=false in their setup, or expect the release task and the release flow).
- apps/web/playwright.config.ts worker env (WORKER_DEPLOY_DRIVER=fake, private WORKER_DEPLOY_QUEUE).
Decisions already made: the shared contract from backend-agent (schemas/releases.ts, environments.ts, deployments.ts, the approvals union with production_release and the deployment subject, organization releasePolicy and caps, task kind, overview delivery, new live events). Never invent a shape. apps/web never imports @aico/database. Agent text, finding text, changelog titles and deployment logs are React text nodes or text downloads, never HTML. Environment links: http://127.0.0.1:<port>, target=_blank, rel="noopener noreferrer". Reasons are absent for Viewers (render "Hidden").
Constraints: the UX spec; WCAG 2.1 AA; existing patterns in components/approvals, components/repositories and components/quality; role-aware actions (Viewer: none; Admin: production deploy and approve only when approverRole is ADMIN; settings read-only for Admin); server actions revalidate releases, environments, approvals, projects and the overview.
Watch for: the 127.0.0.1 warning (window.location.hostname); rollback disabled states; required reason for production; 409 error rendering (codes and details.reason); live refetch on release.status, environment.status, deployment.status, release_review.created without focus theft; pagination of history and changelog; UTC and local time for windows; 375 px layout; ARTIFACT_UNAVAILABLE on report and log downloads.
Done when: the pages and states match the UX spec, component tests pass, and typecheck, lint and build are green. Do not run pnpm e2e; qa-agent does.
```

```
Brief for: security-agent
Goal: Mandatory review of the Phase 6 diff: isolation of AI-written applications (network, filesystem, capabilities, resources), the COPY-only image build, the platform edge and gateway (cookie stripping, Set-Cookie filtering, caps), port handling, release reviewer confinement and prompt injection, budget enforcement on the new nested runs, authorization of releases, deployments and production approvals (approver role, separation of duties, viewer redaction), the audit trail, the GitHub integration (tags and release body), and the new routes.
Requirements: REQ-12, 14, 15, 19, 27, 29, 31, 34–41, 46, 50, 53–57, 65–72, 77, 78, 94, 96, 100, 104, 106, 112, 122.
Acceptance criteria: AC-3, 8, 12, 16, 18–20, 24, 27–29, 33, 34, 36, 37, 46, 48, 51.
Files in scope: packages/execution-sandbox (DeploymentRunner podman argv, edge.mjs, gateway.mjs, Containerfile generation, port helpers), packages/git-provider (hook, tags, GitHub release, changelog parsing, template v3), packages/orchestration (release pipeline, deployments, controls, review runs, fair claim), packages/agent-runtime (release reviewer contracts, read-only argv reuse, fake knobs refused in production), apps/api modules releases, release-reviews, environments, deployments, approvals, organization, projects, repositories (check log); apps/worker env and main. REVIEW_BASE=feat/phase5-security-quality.
Watch for:
- any app, gateway, probe or smoke container on a network with egress or a route to the host loopback;
- any publish not on 127.0.0.1, or by a container other than the edge;
- any host bind mount beyond the edge's two read-only mounts and the smoke workspace (read-only) plus .aico;
- any env var beyond the four; any secret reaching an environment;
- aico.managed on environment containers;
- the Containerfile taking any instruction or path from the repository (no RUN, ADD, ENTRYPOINT, CMD, ARG, ENV; COPY sources only from the platform-assembled directory; symlinks in dist resolved or refused);
- npm ci with scripts or network;
- the image size cap;
- edge: cookie names case-insensitive and prefixed variants, Set-Cookie with Domain, header and body caps, no open proxy (upstream only from the platform file), 503 when empty, no request logging;
- gateway: path traversal when serving web/dist, the /api prefix strip, no proxying to anything but 127.0.0.1:3000;
- port range validation against platform ports and the ephemeral range;
- the 127.0.0.1-versus-localhost cookie scenario (A-32);
- release reviewers: exactly Read,Glob,Grep in a clean export (no .git, no symlinks), outputs schema-validated, reference-checked and secret-scanned, the verdict never from the model, smoke output and app code treated as data;
- budget pre and post checks for both release reviews with suspension of the right agent;
- authorization: production deploy and approval by approverRole (403 APPROVER_ROLE_REQUIRED), separation of duties including the relaxation rule (A-12), reasons required when blocking defects are listed, rollback and stop never gated, Viewer redaction of reasons in API, audit (decisionReason, not reason) and both report formats;
- org scoping of every new query, filter and the environment-by-name route;
- GitHub: only tags and a changelog-only release body (no findings, defects, reasons or report), escaped titles, no token in logs;
- tag create-only semantics and the hook refusing refs/tags/*;
- report and log downloads (nosniff, attachment, sandbox CSP);
- the fake deploy driver and WORKER_FAKE_DEPLOY refused in production.
Done when: findings reported in the orchestration format; Critical and High routed to backend-agent (or frontend-agent) and revalidated.
```

```
Brief for: performance-agent
Goal: Evidence-based review of throughput, latency, resource use and query cost of the Phase 6 changes.
Requirements: REQ-79–83, 86–91, 102–105, 113, 122.
Acceptance criteria: AC-39, 41, 43, 44, 45, 48.
Files in scope: packages/orchestration queue.ts (fair claim, deploy claim, reapers), deployments/ (lane, lease renewal, monitor, retention, reconcile), release/ pipeline (transaction scope, report building), apps/worker main and worker loops (pool size), apps/api releases, environments, deployments and approvals services, migrations (indexes, NOTIFY triggers). REVIEW_BASE=feat/phase5-security-quality.
Watch for:
- the fair-claim query under pg_advisory_xact_lock: EXPLAIN at 1,000 queued jobs across 50 projects and 5 organizations, its use of the partial index, lock hold time per poll with two loops and N workers;
- re-ranking per pick (no N round trips);
- the deployment loop's pool headroom (workerPoolSize) and its effect on the run loop;
- rollback latency with every run slot busy (AC-44);
- the health monitor: 50 environments × 2 s timeout must not serialize past the interval (bounded concurrency) or hold a DB connection while waiting on HTTP;
- environment lease renewal cadence versus the 120 s lease;
- the release run's long steps (checks, package, smoke, reviews) never inside a transaction;
- report building (CostRecord aggregation by stage and role in grouped queries; a 1 MB cap);
- GET /releases/:id assembly without N+1 over check runs, reviews and deployments;
- GET /environments across projects (one query plus grouped last deployments);
- NOTIFY volume (environment.status only on change, not every probe);
- image-store growth versus retention; deployment-log size cap.
Done when: findings reported with evidence (timings, EXPLAIN plans, counts).
```

```
Brief for: accessibility-agent
Goal: Review the new and changed UI for WCAG 2.1 AA.
Requirements: REQ-114–121. Acceptance criteria: AC-50 (axe and keyboard portions).
Files in scope: the diff under apps/web; REVIEW_BASE=feat/phase5-security-quality.
Watch for:
- status, health, verdict and phase conveyed by text, not colour alone (SC 1.4.1);
- table semantics for releases, changelog, check rows, deployments and defects (headers, captions);
- accessible names for the environment URL links (include environment and project; "opens in a new tab"), log and report download links (format and version);
- confirm dialogs for deploy, rollback, stop, start, approve and reject (focus trap, initial focus, return focus, Escape; SC 2.4.3);
- required reason fields (labels, error association; SC 3.3.1, 3.3.2);
- window editor rows (labels per field, add/remove announced);
- live updates (polite announcements, no focus theft; SC 4.1.3);
- the read-only Release and Scheduling sections for non-owners;
- disabled rollback with an explanation reachable by keyboard and screen reader (not a disabled button with no text);
- the 127.0.0.1 warning as a status message;
- reflow at 320 px for two environment cards and long changelogs (SC 1.4.10);
- light and dark contrast of the new status badges.
Done when: findings reported in the orchestration format, with what you ran.
```

```
Brief for: qa-agent
Goal: Verify AC-1..AC-52 with real evidence; you are the only stage that runs pnpm e2e.
Requirements: all REQs. Test scenarios: TS-1..TS-26.
Constraints:
- Run pnpm typecheck, lint, test (after pnpm db:start), build and e2e, and report real exit codes (`cmd; echo "exit=$?"`).
- Podman integration tests (image build, hardened pod, no egress, host loopback unreachable, edge on 127.0.0.1 only, cookie stripping through the edge, switch and rollback, reconcile after podman stop, template v3 smoke) should run here (Podman 4.9.3 installed) and may skip only with their message; report whether each ran.
- Use a private WORKER_ENV_PORT_RANGE (e.g. 20900-20999) and test instance ids so the developer's environments and ports are never touched.
- Never use the claude-cli transport, the podman deploy driver in e2e, or the github driver in automated runs.
- Stop every server and container you start; afterwards confirm `podman ps -a --filter label=aico.managed` is empty, no podman pods, networks or images created by tests remain (`podman pod ls`, `podman network ls --filter name=aico-env-`, `podman images localhost/aico/*`), and no .data workspaces (ws/, git/, rv/, rel/, img/) are left.
- Do not touch ports 4000 and 4001.
- REVIEW_BASE=feat/phase5-security-quality.
Watch for:
- Phase 3–5 e2e and integration regressions (projects no longer completing after merges unless the release policy is off in their fixtures; the release task in technical-plan payloads and task counts; the fair claim changing job order in older tests);
- the cost-record counts at the bounds (AC-31: ≤ 4 review calls per candidate);
- crash hooks (AC-35) and cancel (AC-47) leaving no orphan pods or workspaces;
- cross-organization and viewer sweeps on all new routes;
- the approver-role and separation-of-duties matrix (AC-34);
- AC-44 timing on this host;
- axe and 375 px on the new pages;
- AC-52 marked manual (master).
Done when: PASS / PASS WITH RISK / FAIL, with each AC mapped to evidence (test name, command output).
```

```
Brief for: code-reviewer
Goal: An independent review of the Phase 6 diff for correctness and conformance.
Scope: REVIEW_BASE=feat/phase5-security-quality (git merge-base with HEAD).
Rule sources: README, docs/architecture/overview.md and agent-execution-contract.md, ADRs 0005, 0008–0017, the Phase 6 spec (as amended in place), and this analysis (REQ, AC, A-list, S-list).
Watch for:
- dependency rules (API imports neither execution-sandbox nor git-provider; the control subpath imports no runtime, store, sandbox or git; execution-sandbox and artifact-store stay on Node built-ins);
- the state machine (only running → pending added; used only for release tasks);
- the sole-writer invariant (task, run, release, environment, deployment and defect status written only by orchestration and the control functions);
- transaction scope (no podman, git or CLI inside) and lock order in requestDeployment, decideApproval (production_release), cancelProject, createReleaseTask, the release steps, reconcile and lease takeover;
- the switch ordering and reconcile (the database wins);
- the deployment uniqueness model (A-10) and that rollback and stop are never blocked;
- the fair claim's exact caps under the advisory lock and its behaviour for paused projects;
- claim, heartbeat and reaper handling of deploy payloads;
- dispatch by Task.kind before the schema, agent and budget checks;
- closeFailedTaskGate and cancelProject covering production_release, deployments and releases;
- release status transitions and the terminal guards (including abandoned and superseded rules);
- approvalNeeded and the approver checks exactly as section 6;
- freeze and windows live, other policy fields from the snapshot;
- idempotent tags and finalization resume;
- CHECK constraints updated for every new value; gc references for the new key families;
- reasons stored as decisionReason and redacted for Viewers everywhere (API, audit, both report formats);
- the shared Zod contract used by every route;
- Podman tests skip (not fail) without Podman and clean up;
- no pnpm e2e run by you.
Done when: APPROVE, or findings in the orchestration format with any consultations requested (likely security-agent on the edge, the Containerfile and the network topology; performance-agent on the fair claim and the monitor).
```

## 20. Open questions
None block the work (owner decision mode). The owner may override, in particular:
- **A-5:** the capacity check after the cut instead of at preflight (changes REQ-27; the alternative cannot show the waiting state before the first candidate);
- **A-10:** a pending production request does not block rollback or stop (changes REQ-7, REQ-77; the spec's index would block them);
- **A-12:** relaxing separation of duties on a pending approval when the owner turns it off (changes REQ-15, REQ-67);
- **A-13:** only production `deploy` requires the approver role (changes REQ-77);
- **A-19:** cancelling a project leaves its environments serving (the alternative is to stop them);
- **A-20:** a disabled policy completes a waiting release task without a release (the alternative keeps releasing tasks created under the enabled policy);
- **A-36 (master override):** staging stops automatically after a successful production promotion (REQ-130), so a released project holds one environment slot; staging time-to-live remains future work.

## 21. Scope
- **In scope:** REQ-1 to REQ-128.
- **Out of scope:** REQ-129 and spec line 28:
  - cloud or remote hosts, TLS, custom domains;
  - exposure beyond loopback;
  - application secrets and configuration;
  - databases or stateful services, persistent volumes;
  - scaling, canary rollouts;
  - live log streaming and metrics for apps;
  - automatic rollback after a completed deploy;
  - browser e2e or DAST against staging;
  - signed images, SBOMs, provenance;
  - conventional-commit versioning;
  - change requests on completed projects;
  - a true two-approval rule;
  - notifications;
  - multiple workers or hosts sharing environments;
  - the GitHub Deployments and Environments APIs.
- **Future work:**
  - a staging time-to-live to free capacity (A-36; the automatic stop after promotion is in scope, REQ-130);
  - port reclamation for stopped environments of cancelled or long-finished projects (A-17);
  - a server-side `since` cursor for live events (Phase 5 follow-up, more relevant with more event types);
  - an automatic template upgrade path for v1/v2 repositories (smoke tests);
  - a repair path for a broken `main` (`release_build_failed`) that plans fix tasks automatically;
  - multi-host environments and remote Podman;
  - per-organization queues if the fair-claim lock becomes contended (ADR 0017);
  - moving full approval payloads off list responses (Phase 4/5 follow-ups, now four kinds).

## 22. Sources read
- Role and process: `.claude/agents/requirements-analyst.md` (as given), `.claude/orchestration.md`.
- Phase 6: `docs/superpowers/specs/2026-10-11-phase6-autonomous-delivery-design.md` (amended in place: criterion 4, the labels and the check-log sentence), ADRs 0015 (with the network probe result), 0016 and 0017.
- Model for format and depth: `docs/superpowers/analysis/2026-10-11-phase5-requirements.md`.
- Architecture and backlog: `README.md` (greps: ports, env vars, GitHub token permissions, known limitations), `docs/architecture/overview.md`, `docs/backlog.md` (Phase 4/5 follow-ups, Phase 6 summary).
- Code:
  - orchestration: `queue.ts` (full), `workflow.ts` (full), `control.ts` (full), `state-machine.ts`, `project-status.ts`, `orchestrator.ts` (options, process, runTimeoutMsFor, execute, loadInputs, startRun, buildHandoff, resumableQualityGate, reapExpiredLeases), `engineering.ts` (function list, merge lease), `quality/reviews.ts` (header, ReviewRunner contract), `quality/*` function list;
  - shared: `orchestration.ts` (constants), `schemas/approvals.ts` (full), `schemas/organization.ts`, `schemas/events.ts`, `schemas/common.ts`, `schemas/audit.ts`, `schemas/overview.ts`, schema file list;
  - database: `schema.prisma` (full), migration `20261011100100_phase5_quality` (constraints and triggers), migration list;
  - execution-sandbox: `types.ts`;
  - git-provider: `provider.ts`, `local.ts`, `template.ts`, the template files (package manifests, vitest and vite configs, server.ts, app.ts, CI, README), `guardrails.ts` (protected paths), `github.ts` (method list);
  - artifact-store: key patterns and builders;
  - api: `approvals/{routes,service}.ts`, `organization/{routes,service}.ts`, `repositories/routes.ts` and `getCheckRunLog`, `lib/audit.ts` (viewer keys), `env.ts`, route registration in `app.ts`, `isolation.test.ts` structure, cookie greps;
  - worker: `env.ts` (full), `worker.ts`, `main.ts`, `engineering.ts` (sweeps), `artifacts-gc.ts`;
  - web: `lib/navigation.ts`, `playwright.config.ts` (ports), component and e2e listings, the check-log proxy route.

Not read in full: the Phase 2B–5 UX specs (referenced in briefs only), the Phase 1 spec (cited by line from earlier analyses), `engineering.ts` and `quality/reviews.ts` beyond the parts cited, `podman.ts` and `github.ts` bodies.
