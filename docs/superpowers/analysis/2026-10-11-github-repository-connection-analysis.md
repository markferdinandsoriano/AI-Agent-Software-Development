# GitHub Repository Connection: Requirements Analysis

- **Date:** 2026-10-11
- **Branch:** `feat/github-repository-connection` (stacked on `feat/phase6-autonomous-delivery`; `REVIEW_BASE=feat/phase6-autonomous-delivery`)
- **Inputs (owner-approved):** spec `docs/superpowers/specs/2026-10-11-github-repository-connection-design.md`, ADR `docs/decisions/0019-organization-github-connection.md`, plan `docs/superpowers/plans/2026-10-11-github-repository-connection.md`
- **Analyst:** requirements-analyst (read-only). The owner asked for autonomous delivery with no further decisions; every open point below is resolved as a labelled assumption (A-n) with a recommended default.

## 0. Status

**READY WITH ASSUMPTIONS.** Every critical business decision is made (spec + ADR 0019). The spec and plan are buildable only with the **36 corrections in section 0.1**, several of which are critical (they would otherwise create a template repository inside the user's linked repository's owner, force-push over user branches, overwrite user branch protection, kill repository jobs on the orchestration queue, or fail lint). Pass the assumptions (section 17) into every brief.

### 0.1 Corrections to the spec and plan (do these instead)

Severity: **C** critical (data loss, security, or the feature cannot work), **H** high (wrong behaviour or failing gate), **M** medium.

| # | Sev | Plan / spec says | Code says | Do instead |
|---|---|---|---|---|
| C-1 | C | API imports `credentials.ts` and `GitHubClient` from `@aico/git-provider` (plan Task 3/4; spec Security) | `apps/api/eslint.config.js:22,27` refuses `@aico/git-provider` and `@aico/git-provider/*`; `apps/api/src/import-boundary.test.ts:30-41` asserts it; `docs/architecture/overview.md:55` states it | Add a subpath export `"./github": "./src/github-entry.ts"` to `packages/git-provider/package.json:5-7` that re-exports **only** `credentials.ts`, `github-client.ts`, `compatibility.ts` (no `git.ts`, `workspace.ts`, `template.ts`, `node:child_process`). In `apps/api/eslint.config.js` allow exactly `@aico/git-provider/github` (keep the root and every other subpath refused, mirror the `@aico/orchestration/control` pattern at lines 25-28). Add `@aico/git-provider` to `apps/api/package.json` dependencies. Extend `import-boundary.test.ts` (allowed subpath passes, root still refused) and add `packages/git-provider/src/github-entry-boundary.test.ts` modelled on `packages/orchestration/src/control-boundary.test.ts` asserting the entry's import graph contains no `./git.ts`, `./workspace.ts`, `./template.ts`, `node:child_process`. Master amends `overview.md:55` and the dependency rule line 54. Check the API bundle (`apps/api/tsup.config.ts`, `apps/api/src/bundle-smoke.test.ts`) still builds. |
| C-2 | H | "Viewer and Member get 403" (spec Success 3; plan Task 4 tests) | Roles are `OWNER`, `ADMIN`, `VIEWER` only (`packages/shared/src/roles.ts:1`) | Tests: Viewer → 403 on every write; Admin and Owner allowed. No "Member". |
| C-3 | C | Enqueue `repository.link` / `repository.retarget` "through the existing jobs table helper used by the API" (plan Task 5, Task 7) | `JobKind` is `run_task` \| `deploy` only (`packages/database/prisma/schema.prisma:229-232`); the run claim selects `kind = 'run_task'` only (`packages/orchestration/src/queue.ts:127,135`); the orchestrator's reaper takes **every** expired job of its queue and dead-letters any job without a `taskId` as "Task not found" (`packages/orchestration/src/orchestrator.ts:1683-1697`, `queue.ts:312-316`); the API only enqueues `run_task` (`apps/api/src/modules/projects/service.ts:196-206`) and `deploy` jobs | New `JobKind` value `repository` (Prisma enum identifiers cannot contain `.`), added in its own `_enum_values` migration before use (pattern: `migrations/20261011200000_phase6_enum_values`). New queue constant `REPOSITORIES_QUEUE = 'repositories'` in `packages/shared/src/orchestration.ts` beside `DEPLOYMENTS_QUEUE` (line 690). New `claimRepositoryJobs` (FIFO, outside the fair-claim caps) modelled on `claimDeployJobs` (`queue.ts:180-215`) and a `RepositoryLane` modelled on `DeploymentLane` (`packages/orchestration/src/deployments/lane.ts`, own claim, renew and reaper), started and stopped in `apps/worker/src/main.ts` next to `lane.start()`/`lane.stop()`. Payload `{ repositoryId, operation: 'link' \| 'retarget', branch? }` validated with Zod (unreadable → dead, as `queue.ts:166-172`). `projectId` set on the job; `maxAttempts` 3; the last attempt dying (including on reap) sets the repository's failure (REQ-24, REQ-36). |
| C-4 | H | Job names `repository.link`, `repository.retarget` | Prisma enum values must be identifiers | Use one kind `repository` with `operation` in the payload (C-3). |
| C-5 | H | Link refused when "a task with `assigneeRole in (FRONTEND, BACKEND)` and a run started" (plan Task 5) | `CODING_ROLES = ['FRONTEND','BACKEND','SECURITY','QA']` (`packages/shared/src/orchestration.ts:216`); the first coding run inserts the `Repository` row (`packages/orchestration/src/engineering.ts:1172-1184`, `projectId @unique` at `schema.prisma:818`) | "Coding started" = the project has a `Repository` row **or** any `AgentRun` of a task with `isCodingRole(assigneeRole)` or `kind = 'release'`. Check under `lockProject` (`queue.ts:281`) in the link transaction; the unique `projectId` index is the final arbiter (P2002 on `projectId` → 409 `project_repository_exists`). |
| C-6 | H | Repository `failureDetail = link_incompatible:<reason>` (spec Data model; plan Task 6/7) | `failureDetail` is `z.enum(RUN_FAILURE_DETAILS)` (`packages/shared/src/schemas/repositories.ts:76`) and DB-checked by `Repository_values_check` (`migrations/20261010180000_phase4_review_fixes/migration.sql:17-22`) | `failureDetail = 'link_incompatible'` (new `RUN_FAILURE_DETAILS` value) plus a new nullable column `incompatibleReason` ∈ {`no_package_json`, `package_json_invalid`, `no_lockfile`, `not_npm`, `missing_script_build`, `missing_script_test`}, non-null iff `failureDetail = 'link_incompatible'` (CHECK). |
| C-7 | H | "Add columns; backfill; SET NOT NULL" | `Repository_values_check` caps `length("defaultBranch") ≤ 100` (same file, line 20) — a linked repository's GitHub default branch can be up to 255 bytes; the latest `AgentRun_phase4_check` is in `migrations/20261011200100_phase6_delivery/migration.sql:324-332` and lists every allowed run `failureDetail` | Drop and recreate `Repository_values_check`: `defaultBranch` 1..255; `targetBranch` 1..200; `pendingTargetBranch` null or 1..200; `provider = 'local' ⇒ origin = 'created' AND targetBranch = 'main'`; `origin = 'created' ⇒ templateVersion IS NOT NULL`; `origin = 'linked' ⇒ provider = 'github' AND githubRepositoryId IS NOT NULL AND templateVersion IS NULL`; `provider = 'github' ⇒ githubOwner IS NOT NULL` (after backfill); new failure details. Drop and recreate `AgentRun_phase4_check` with the new run failure details (REQ-38). |
| C-8 | C | Linked repository is `provisioning` until the link job; coding runs call `ensureRepository` unchanged | `Engineering.ensureRepository` (`engineering.ts:1170-1248`) inserts with `provider: provider.kind`, rejects any row whose provider differs from the single worker provider (`provider_mismatch`, lines 1186-1195), and for any non-`ready` row takes the lease and calls `provider.ensureRepository` — for GitHub that **creates a new template repository** `aico-<slug>-<id>` under the owner (`packages/git-provider/src/github.ts:142-190`). The release pipeline calls `provider.ensureRepository` on **every** release (`packages/orchestration/src/release/pipeline.ts:227-228`) | `origin = 'linked'`: never call `provider.ensureRepository`. A coding run on a linked repository that is not `ready` is **deferred** in `startRun` (REQ-29); if it is `failed` the run fails non-retryably with the repository's `failureDetail`. The release pipeline's "reinstall hook" call is skipped for `origin = 'linked'` and, for `created` GitHub repositories, protects `targetBranch`, not `main`. `provider_mismatch` is decided by the resolver (REQ-25), not by comparing to one process-wide provider. |
| C-9 | M | Local provider gets a configurable protected branch file `aico-protected-branch` and a generalized hook (plan Task 6) | Branch listing, creation and retargeting are GitHub-only by spec (`GET /repositories/:id/branches` → 404 for local); `local.ts:18,82,96,118` hard-code `main` | Do **not** change the local hook. Enforce `provider = 'local' ⇒ targetBranch = 'main'` (CHECK, C-7); `LocalGitProvider.merge` throws if `baseBranch !== 'main'`. Removes a risky change to the push-refusal hook. |
| C-10 | M | `guardrails.ts`: add `.aico/**` for all, template-only paths only for `created` (plan Task 6; spec Guardrails) | `.aico/**` is already protected since Phase 5 (`packages/git-provider/src/guardrails.ts:76-81`); `PROTECTED_PATH_PATTERNS` (lines 68-73) is generic (manifests, lockfiles, CI, lint/test config, agent config) — there is no template-only set | No guardrail change. Linked repositories get exactly the same protected paths. Add one test proving a linked repository's `.github/workflows/x.yml`, `package.json`, `.aico/x` and `eslint.config.js` changes are rejected. |
| C-11 | H | Compatibility reads `package-lock.json` content via `getFile` (plan Task 3/6: `packageLock: string \| null`) | GitHub's contents API returns no inline content for files over 1 MB; `package-lock.json` is routinely larger | Read the root tree once (`GET /repos/{o}/{r}/git/trees/{headSha}`, non-recursive) for the existence of `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`; fetch content only for `package.json` (refuse over 1 MB as `package_json_invalid`). Signature: `checkCompatibility({ packageJson: string \| null, hasPackageLock: boolean, hasPnpmLock: boolean, hasYarnLock: boolean })`. |
| C-12 | M | Server Actions in `apps/web/src/app/(app)/settings/integrations/actions.ts` and `apps/web/src/app/(app)/repositories/actions.ts` (plan Task 8) | No `actions.ts` exists under `apps/web/src/app`; actions live in `apps/web/src/lib/actions/*.ts` (e.g. `organization-settings.ts`), loaders in `apps/web/src/lib/data/*.ts` | `apps/web/src/lib/actions/github.ts` and `apps/web/src/lib/data/github.ts` (and extend `apps/web/src/lib/data/repositories.ts`). |
| C-13 | H | Token regex accepts `github_pat_` **or** `ghp_` (spec Security; plan Task 2) | ADR 0019:10 and the owner decision (spec line 7) specify a **fine-grained** token; `ghp_` is a classic token with account-wide scopes | Accept only `^github_pat_[A-Za-z0-9_]{22,251}$` (≤ 255). A `ghp_` token gets 400 `VALIDATION_FAILED` with message "Use a fine-grained personal access token (it starts with github_pat_)." (A-1). |
| C-14 | H | Error codes `github_token_rejected`, `github_rate_limited`, `branch_exists`, … returned as codes | `ErrorCode` is a closed enum (`packages/shared/src/schemas/common.ts:3-49`); 409 refusals use `CONFLICT` + `details.reason` (`apps/api/src/lib/control.ts`) | Use the contract in REQ-41. |
| C-15 | M | Audit target type `github_connection` only | `AUDIT_TARGET_TYPES` has no `repository` (`packages/shared/src/schemas/audit.ts:57-73`) | Add `github_connection` and `repository`. |
| C-16 | H | Worker maps 401 → `github_connection_invalid`, 403 → `github_permission_missing` | `GitHubGitProvider.fail` maps 401 **and** 403 to `provider_refused` (`github.ts:96-103`); `GitProviderFailureReason` is only `tag_conflict` (`packages/git-provider/src/provider.ts:20`) | Extend `GitProviderFailureReason` with `token_rejected`, `permission_missing`, `target_branch_missing`, `branch_exists`; carry `permission` (from `x-accepted-github-permissions`) on the error; orchestration maps them to run `failureDetail` (REQ-26). Share the mapping with the API client (plan Task 3 refactor) without changing `github.test.ts` expectations for existing reasons. |
| C-17 | C | Provider "owner from the connection"; owner-change blocked when any `provider = github` repository exists; `ownerLogin` "from `externalUrl`" | Every GitHub URL uses the provider's single owner (`github.ts:78,145,224-283`); env-fallback repositories live under `GITHUB_OWNER`, which can differ from the connected owner | New column `Repository.githubOwner` (canonical login), backfilled for existing GitHub rows from `externalUrl` (`substring("externalUrl" from '^https://github\.com/([^/]+)/')`). The resolver builds the provider for a repository with **that** owner and the token of the connection whose `ownerLogin` matches (case-insensitive), else the env token when `GITHUB_OWNER` matches, else `github_not_connected` (REQ-25). Owner change is blocked only by repositories whose `githubOwner` equals the current connection owner (REQ-4). |
| C-18 | C | "The user's other branches are never pushed to" (spec Success 4) | Task-branch pushes are force pushes (`engineering.ts:525,1676` → `workspace.ts:263-266`); the name is `task/<key>-<attempt>` (`workspace.ts:10-17`), e.g. `task/api-1`, which can already exist in a user's repository | Pushes never overwrite a branch the run did not create: the first push of an attempt's branch is create-only (`--force-with-lease=refs/heads/<b>:` with an empty expected value), later pushes lease on the run's last pushed head (the PR row's `headSha`). A pre-existing branch → run fails `provider_refused` reason `branch_exists`, not retried automatically (REQ-30). |
| C-19 | H | Silent | Eng Lead and coding agents receive `describeTemplate()` ("The repository is created from this template … files, scripts and dependencies below already exist") (`orchestrator.ts:1189-1194`, `packages/git-provider/src/template.ts:66-69`) | For a project whose repository is `linked`, do not pass the template description; pass a linked-repository description (REQ-32). |
| C-20 | C | Silent on releases | Release tasks are created at technical-plan time when the release policy is on (`packages/orchestration/src/workflow.ts:401-420`); packaging and deploy assume the template's runtime (`assembleImageContext` in `pipeline.ts:555`; probes `/__aico/health`, `/api/health` in `packages/execution-sandbox/src/deploy-args.ts:306-323`) | Releases of linked repositories are out of scope: their release task is **blocked** with a new reason `release_needs_template_repository` that counts as complete for the project (added to `LATER_PHASE_BLOCKED_REASONS`, `packages/shared/src/orchestration.ts:57-62`); manual `createReleaseTask` (`packages/orchestration/src/control.ts:626-645`) refuses with 409 reason `linked_repository` (REQ-33, A-4). |
| C-21 | H | `github_not_connected` "retryable" | A retryable `Fatal` is retried automatically up to `TASK_MAX_ATTEMPTS`; a disconnected organization would burn every attempt in seconds. Failed tasks are always admin-retryable (`packages/shared/src/orchestration.ts:64-65`) | `github_not_connected`, `github_connection_invalid`, `github_permission_missing`, `target_branch_missing`: `retryable: false` (no automatic retry); an Owner or Admin retries the task after fixing the cause (A-8). |
| C-22 | H | Permission probe reads `GET /repos/{o}/{r}` → `permissions.admin/push` | Those fields describe the **user's** role on the repository, not the fine-grained token's permissions: a token without Administration passes | Probe read access per permission on one reachable repository: Administration → `GET /repos/{o}/{r}/branches/{default}/protection` (404 or 200 = granted, 403 = missing); Contents → `GET /repos/{o}/{r}/contents/`; Pull requests → `GET /repos/{o}/{r}/pulls?per_page=1`; Commit statuses → `GET /repos/{o}/{r}/commits/{defaultHead}/statuses?per_page=1`. Read access proves the permission is granted at least read; write is confirmed on first use (REQ-56). |
| C-23 | C | "Choosing an existing branch … with an explicit warning that protection will be applied to it" | `PUT /repos/{o}/{r}/branches/{b}/protection` **replaces** the branch's protection (`github.ts:198-218` sends a full body with `required_approving_review_count: 0`): a user's existing required reviews and status checks are deleted | Refuse (409 `target_branch_protected`) an existing branch that is already protected unless its protection already requires the `aico/checks` context (applied by AI Company earlier). Unprotected branches, including the default branch, are allowed with the warning (A-3). |
| C-24 | M | Worker env "drop the GITHUB_TOKEN required refusal" | `prepareEngineering` creates `reposDir` only when `WORKER_GIT_PROVIDER=local` (`apps/worker/src/engineering.ts:88`); with per-organization providers the local provider is always reachable | Always create `reposDir`; keep the `github`-under-test refusal for the env fallback only (`apps/worker/src/env.ts:181-187`); log `gitProvider: 'per-organization'` plus whether the env fallback is configured (`main.ts:158`). |
| C-25 | C | Connect form clears the token after submit | `formValues` echoes every field except `SECRET_FIELDS = new Set(['password'])` back into the action state (`apps/web/src/lib/actions/state.ts:21,28-33`), i.e. into the RSC payload sent to the browser | Add `'token'` to `SECRET_FIELDS` (frontend-agent) and test that an error state never contains the token. |
| C-26 | H | API calls GitHub with the provider's 30 s default (`github.ts:71`) | The web's API client aborts after 10 s by default (`apps/web/src/lib/api/request.ts:52`) | API GitHub client: 8 s per request (A-7). Web actions/loaders that hit GitHub-backed routes pass `timeoutMs: 30_000`. Never call GitHub inside a database transaction (REQ-58). |
| C-27 | M | PR detail keeps `repository.defaultBranch` | The PR page says "into `<defaultBranch>`" (`apps/web/src/components/repositories/pull-request-view.tsx:284`; selected at `apps/api/src/modules/repositories/service.ts:177`) — wrong for linked repositories and for history after a retarget | New `PullRequest.baseBranch` (nullable, backfilled from the repository's `defaultBranch`), written at open; the PR detail returns it (REQ-40). |
| C-28 | M | New "Branches section" on the repository page | The repository detail already has a PR-derived "branches" list (`service.ts:158`, `apps/web/src/components/repositories/pull-request-table.tsx:80-86`) whose first row is `defaultBranch` | UX names the two lists distinctly ("Agent branches" vs "GitHub branches"); the agent list's first row becomes `targetBranch`. |
| C-29 | M | Retarget/link failure → `Repository.status = failed` (spec Worker; plan Task 7) | A failed repository blocks every coding run of the project; after a retarget failure the old target is still valid and protected | Link failure → `failed`. Retarget failure → back to `ready` on the unchanged `targetBranch`, `pendingTargetBranch = null`, `retargetFailureDetail` set (A-2, REQ-24). |
| C-30 | H | "Check again" re-enqueues `repository.link` (spec Error handling) | No route for it in the spec's API table | `POST /repositories/:id/link/retry` (REQ-19). |
| C-31 | H | Link dialog lists "projects without a repository and without a started coding task" | `GET /projects` returns `id, name, status, totalCostUsd, …` only (`packages/shared/src/schemas/projects.ts:53-60`) | `GET /github/linkable-projects` (REQ-13); `projectDetail.repository` gains `origin`, `targetBranch` and `projectDetail.linkable: boolean` (REQ-39). |
| C-32 | M | "Rate limit 10/hour/org via the existing rate-limit plugin pattern" | Existing route limits key on the client IP (`apps/api/src/modules/auth/routes.ts:20`, `invitations/routes.ts:18`); auth is resolved in an `onRequest` hook (`apps/api/src/plugins/auth.ts:20-25`) | Route `config.rateLimit = { max: 10, timeWindow: '1 hour', keyGenerator: (req) => 'gh:' + (req.auth?.activeMembership?.organizationId ?? req.ip) }`, with the limit hook running after auth (`hook: 'preHandler'`); a test proves org B is not limited by org A's 10 calls. |
| C-33 | H | E2E: worker builds providers from a connection under `NODE_ENV=test` with `GITHUB_API_URL` | The GitHub provider's git transport always targets `https://github.com` (`github.ts:59-60,78`); the fake server speaks REST only | Under `NODE_ENV=test` the connection-based provider requires `GITHUB_API_URL` (else refuses), and refuses git transport (`remoteUrl`/`gitAuthEnv` throw). E2E never starts a coding run on a linked repository (it does not approve the technical plan). |
| C-34 | M | API GET routes "any member" proxy GitHub (branches) | Viewers' page views spend the organization's GitHub rate limit | Per-organization limit on GitHub-proxied reads: 120 requests/minute (A-6), 429 `RATE_LIMITED` with `details.reason = 'github_proxy_limit'`. |
| C-35 | M | `GitProviderRegistry.forOrganization(orgId)` (spec) vs `forRepository`/`forNewRepository` (plan) | Callers need the repository's own owner (C-17) | Use the plan's resolver, with `forRepository({ organizationId, provider, githubOwner })`. |
| C-36 | M | Docs and `.env.example` in plan Task 9 | `docs/`, root files and `.env.example` are master-owned (`.claude/orchestration.md:170-174`) | Master updates `README.md`, `.env.example`, `docs/architecture/overview.md`, `docs/backlog.md`, ADR 0011 cross-reference. |

## 1. Goal

- **OBJ-1:** So that an Owner or Admin can put an organization's project repositories under the organization's own GitHub account, without a process-wide token and owner that nothing in the UI shows or changes.
- **OBJ-2:** So that an Owner or Admin can have agents work in an existing GitHub repository, without the platform creating a new template repository.
- **OBJ-3:** So that an Owner or Admin can choose the branch agents branch from, open pull requests against and merge into, and create branches for it, without agents touching any other branch.
- **OBJ-4:** So that organizations without a connection, and installations using `WORKER_GIT_PROVIDER=github`, keep working unchanged.

Literal ask equals the goal, with one gap: the request is silent about **delivery** (Phase 6 releases) for linked repositories, which cannot work on a non-template repository (C-20). Handled as out of scope with a non-simulated block (REQ-33).

**Phase:** an extension of Phase 4 ("GitHub App integration (repositories, branches, pushes, PRs, CI status, branch protection)", `docs/backlog.md:78`) built after Phase 6, stacked on `feat/phase6-autonomous-delivery`. Depends on Phase 4–6 code; nothing depends on a later phase.

## 2. Evidence and current behaviour

| Area | Current behaviour | Source |
|---|---|---|
| Provider selection | One provider per worker process from `WORKER_GIT_PROVIDER`; GitHub uses `GITHUB_TOKEN`/`GITHUB_OWNER` | `apps/worker/src/engineering.ts:40-53,111`; `apps/worker/src/env.ts:85-100,181-187` |
| Orchestration provider | `EngineeringOptions.gitProvider: GitProvider` used at `engineering.ts:303,801,864,1171,1362,1438,1458-1461,1489,1584-1586,1637`; release pipeline getter `pipeline.ts:144-146` | `packages/orchestration/src/engineering.ts:81-82` |
| Repository row | `provider`, `name`, `defaultBranch @default("main")`, `templateVersion Int`, `mainSha`, merge lease, `secretSalt`; `projectId @unique` | `packages/database/prisma/schema.prisma:815-845` |
| Provisioning | Lazy at first coding run; `createMany skipDuplicates`; `provider_mismatch` check; lease; `provider.ensureRepository` | `engineering.ts:1170-1248` |
| GitHub provisioning | Name `aico-<slug>-<id8>`; adopt only with `.aico-template`; push template to `main`; `protectMain` (full replace, `enforce_admins`, `aico/checks`) | `packages/git-provider/src/github.ts:35-44,142-218` |
| Base branch uses | Workspace fetch `defaultBranch` (`engineering.ts:333`, `pipeline.ts:231`, `workspace.ts:127-135`); PR base (`engineering.ts:1363`, `github.ts:224-229`); merge (`engineering.ts:1735`); repo row update (`engineering.ts:1230`) | as cited |
| Hard-coded `main` | GitHub provisioning `github.ts:161,175,190,198`; local `local.ts:18,62,82,96,118`; `git.ts:78` (`init.defaultBranch=main`) | as cited |
| Template version gates | Lint on `templateVersion >= 2` (`engineering.ts:1490,1511`), smoke `>= SMOKE_TEMPLATE_VERSION` (`pipeline.ts:304,505,660-661`), selected at `engineering.ts:547,1080,1096,1619,1691` | as cited |
| API repositories | Read-only `GET /repositories`, `GET /repositories/:id`, `GET /pull-requests/:id`, `GET /check-runs/:id/log` | `apps/api/src/modules/repositories/routes.ts:15-48` |
| API → GitHub | Forbidden by lint and test | `apps/api/eslint.config.js:22,27`; `apps/api/src/import-boundary.test.ts:30-41`; `docs/architecture/overview.md:55` |
| Authorization | `requireOrg(request, minimumRole)`; roles OWNER > ADMIN > VIEWER | `apps/api/src/plugins/auth.ts:33-45`; `packages/shared/src/roles.ts:1-14` |
| Audit | `recordAudit(tx, …)` in the same transaction; viewer metadata allow-list | `apps/api/src/lib/audit.ts:14-26,35-55` |
| Rate limit | `@fastify/rate-limit` global off; per-route `config.rateLimit` | `apps/api/src/app.ts:134-138`; `apps/api/src/modules/auth/routes.ts:20-40` |
| Live updates | `repository.status` NOTIFY on INSERT or UPDATE OF status; web `repositories` scope | `migrations/20261010140100_phase4_repositories/migration.sql:214-226`; `packages/shared/src/schemas/events.ts:19-20` |
| Settings tabs | Members, Invitations (manage only), Audit log, Quality, Release, Scheduling | `apps/web/src/components/settings/settings-tabs.tsx:7-16` |
| Repositories page | Empty state "A repository is created when a project's first frontend or backend task starts" + Approvals link | `apps/web/src/app/(app)/repositories/page.tsx:39-62` |
| Repository detail | `StatusNote` (provisioning text names the template), About with Default branch, PR-derived BranchList | `apps/web/src/app/(app)/repositories/[repositoryId]/page.tsx:32-64,186` |
| Release task | Created at technical-plan time when the release policy is on; depends on every engineering task | `packages/orchestration/src/workflow.ts:398-420` |

**Gap (the scope):** a per-organization encrypted credential and its management UI; API-side interactive GitHub calls behind a narrow import; linked repositories with a compatibility check; branch listing and creation; a mutable target branch honoured by every pipeline caller; per-repository provider resolution; and the safety rules the spec omits (C-8, C-18, C-19, C-20, C-23).

## 3. Lens findings

- **Business analyst.** Actors: Owner, Admin (manage connection, link, branches, target), Viewer (read status and branches), worker/orchestrator (pipeline writes), coding agents (never see the token). Process change: before, an operator sets env vars and every org shares one GitHub owner; after, each org's Admin connects in Settings → Integrations, optionally links a repository before the first coding run, and picks the target branch. Rules: role × connection state × repository origin × project state (section 6).
- **Business consultant.** Value: organizations own their code; agents can work on brownfield npm repositories; changes land on a dedicated branch (`aico/<slug>`) instead of the user's default branch. Smallest valuable scope: connect + link + target branch (MUST); branch creation is MUST because the default link path creates `aico/<slug>`. Better outcome than literal ask: refusing to overwrite user branch protection and user branches (C-18, C-23) protects the trust that makes linking acceptable.
- **Data analyst.** Success signals: audit counts of `github.connected`, `repository.linked`, `repository.target_branch_changed`; ratio of linked repositories reaching `ready` vs `failed` by `incompatibleReason`; run failures by `github_*` detail. Definitions: "expires soon" = `tokenExpiresAt - now ≤ 14 days` (UTC instant compare, displayed in the viewer's locale); "expired" = `tokenExpiresAt ≤ now`; "busy" per REQ-23. No cost figures.
- **Data scientist.** Not applicable: nothing ranks, scores or predicts.
- **Data engineer.** Sources of truth: `GitHubConnection` (PostgreSQL; ciphertext never selected by API read paths); `Repository` new columns; GitHub is the source for branch lists (not stored). Every new row carries `organizationId`. Migration: enum values first, then columns, backfill (`targetBranch = defaultBranch`, `origin = created`, `githubOwner` from `externalUrl`, `PullRequest.baseBranch = repository.defaultBranch`), then NOT NULL and CHECKs. Writes: connection upsert under the organization lock; link insert relies on `projectId` and `(organizationId, githubRepositoryId)` uniques; retarget under `lockProject`; audit in the same transaction. Volume: 1 connection per org; ≤ 1 repository per project; branch lists paged 30 from GitHub.
- **Solutions architect.** Fits `apps/api/src/modules/github` (new), `modules/repositories`, `modules/projects`; `packages/git-provider` (credentials, client, compatibility, provider changes, new `./github` subpath); `packages/orchestration` (resolver, engineering, release, repository lane, queue); `apps/worker` (registry, env, main); `packages/database`; `packages/shared`; `apps/web`. Boundaries crossed: API → GitHub (new, ADR 0019), worker → GitHub (existing). Recommended direction: the plan's resolver with per-repository owner (C-17, C-35), a repository job lane (C-3), and safety guards (C-18, C-23).

## 4. Actors and permissions

| Action | Owner | Admin | Viewer | Other org | Unauthenticated |
|---|---|---|---|---|---|
| See connection status (connected, owner, type, status, statusDetail, verifiedAt) | yes | yes | yes | sees own org only | 401 |
| See `tokenLast4`, `tokenExpiresAt` | yes | yes | null | — | 401 |
| Connect / replace / verify / disconnect | yes | yes | 403 | — | 401 |
| List GitHub repositories, linkable projects | yes | yes | 403 | — | 401 |
| Link, retry link, cancel link | yes | yes | 403 | 404 on other org's project/repository | 401 |
| List GitHub branches of a repository | yes | yes | yes | 404 | 401 |
| Create branch, set target branch | yes | yes | 403 | 404 | 401 |

Pattern: `requireOrg(request, 'ADMIN')` for writes (`apps/api/src/plugins/auth.ts:33`), `requireOrg(request)` for reads; web hides or disables with a reason using `canManage(role)` (`apps/web/src/lib/permissions.ts`). Writes re-read the role under lock where the pattern exists (`lockedActorRole`, `apps/api/src/lib/locks.ts:20-31`) for connect/disconnect.

## 5. Requirements

Source key: **S** spec (section), **ADR** ADR 0019, **P** plan, **code** `path:line`, **A-n** assumption. Priority MUST / SHOULD / COULD / WON'T.

### Connection (OBJ-1)

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-1 | MUST | `GET /api/v1/github/connection` (any member) returns `{ connected: false }` or `{ connected: true, ownerLogin, ownerType: 'User'\|'Organization', status: 'active'\|'invalid', statusDetail, verifiedAt, tokenLast4, tokenExpiresAt }`; `tokenLast4` and `tokenExpiresAt` are `null` for Viewers. The query uses an explicit `select` without `tokenCiphertext`, `tokenIv`, `tokenTag`. | S API; ADR |
| REQ-2 | MUST | `PUT /api/v1/github/connection` (ADMIN) body `{ owner, token }`: `token` matches `^github_pat_[A-Za-z0-9_]{22,251}$`; `owner` matches GitHub login rules (`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$`). After verification (REQ-3) it upserts one row per organization with the token encrypted (AES-256-GCM, 12-byte random IV, 16-byte tag, AAD = organizationId, `keyVersion`), `tokenLast4` = last 4 characters, `ownerLogin` = GitHub's canonical login, `ownerType` from GitHub, `status = active`, `statusDetail = null`, `verifiedAt = now`, `connectedById`; writes audit `github.connected` (no prior row) or `github.reconnected` with metadata `{ ownerLogin, ownerType, tokenLast4 }` in the same transaction under the organization lock; returns 200 with REQ-1's shape. | S; ADR; C-13 |
| REQ-3 | MUST | Verification before any write: `GET /user` (401 → 400 `GITHUB_TOKEN_REJECTED`; read `github-authentication-token-expiration`); `GET /users/{owner}` (404 → 400 `GITHUB_OWNER_INVALID` reason `not_found`); when `type = User` and the login differs (case-insensitive) from `GET /user`'s login → 400 `GITHUB_OWNER_INVALID` reason `not_token_user`; permission probe per REQ-56. Any failure writes nothing (no row, no audit). | S Verification; C-22 |
| REQ-4 | MUST | `PUT` with an owner different (case-insensitive) from the current connection's `ownerLogin` → 409 `CONFLICT` reason `github_owner_change_blocked` when any `Repository` of the organization has `provider = github` and `githubOwner` equal (case-insensitive) to the current `ownerLogin`; nothing written. | S; C-17; A-9 |
| REQ-5 | MUST | `PUT /github/connection` is limited to 10 requests per hour per organization; the 11th returns 429 `RATE_LIMITED`; another organization is unaffected. | S; C-32 |
| REQ-6 | MUST | `POST /api/v1/github/connection/verify` (ADMIN) re-runs REQ-3 checks with the stored token; on success sets `status = active`, `statusDetail = null`, `verifiedAt`, `tokenExpiresAt`; on failure sets `status = invalid` and `statusDetail` ∈ {`token_rejected`, `owner_not_found`, `permission_missing:<administration\|contents\|pull_requests\|statuses>`, `key_unavailable`}; returns 200 with the connection either way; audit `github.verified` with `{ result: 'active'\|'invalid', statusDetail }`. GitHub unavailable or rate-limited → 503/429 and no state change. No connection → 404. | S |
| REQ-7 | MUST | `DELETE /api/v1/github/connection` (ADMIN) deletes the row (ciphertext gone) → 204; audit `github.disconnected` `{ ownerLogin }`; repositories are unchanged. No connection → 404. | S |
| REQ-8 | MUST | The token (and any 8+ character substring of it) never appears in: any API response body or header, any API or worker log line, audit metadata, `AgentRun`/`AgentEvent` rows, agent prompts, sandbox environment, git argv/remote URL/`.git/config`, error messages, or the web's Server Action state or RSC payload. Logger redaction adds `req.body.token`, `*.token`, `*.tokenCiphertext`. | S Success 1; ADR; C-25 |
| REQ-9 | MUST | `GIT_CREDENTIALS_KEY` (base64 of exactly 32 bytes) and `GIT_CREDENTIALS_KEY_VERSION` (integer ≥ 1, default 1) are read by API and worker (same values). In production, API and worker refuse to start when the key is missing or malformed and at least one `GitHubConnection` row exists. When the key is missing in any environment, `PUT` returns 503 `SERVICE_UNAVAILABLE` reason `credentials_key_missing` and writes nothing. A decrypt failure (version mismatch, tamper, wrong key) sets the connection `invalid`/`key_unavailable` and never returns 500. | S Security; A-11 |
| REQ-10 | MUST | The API's GitHub client uses `https://api.github.com`; `GITHUB_API_URL` is honoured only under `NODE_ENV=test` and refused at startup otherwise; each request has an 8 s deadline; owner, repository and branch path segments are validated then `encodeURIComponent`-encoded; GitHub response bodies are never echoed; error mapping per REQ-41. | S; C-26; A-7 |
| REQ-11 | MUST | `apps/api` imports only `@aico/git-provider/github` (credentials, client, compatibility); the root and every other subpath stay lint-refused and test-asserted. | C-1 |

### Repositories and linking (OBJ-2)

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-12 | MUST | `GET /api/v1/github/repositories?cursor=<page>` (ADMIN) lists repositories the token reaches under the owner (`/orgs/{owner}/repos` for Organization, `/user/repos?affiliation=owner` for User), 30 per page, items `{ id (decimal string), fullName, name, defaultBranch, private, linkedProjectId \| null }`, `nextCursor` from the `Link` header. Requires an active connection (else 409 `GITHUB_NOT_CONNECTED` / `GITHUB_CONNECTION_INVALID`). | S; P |
| REQ-13 | MUST | `GET /api/v1/github/linkable-projects` (ADMIN) lists the organization's projects with status `active` or `paused`, no `Repository` row and no coding run started (C-5), `{ id, name, slug }` (slug per REQ-15), at most 100 newest. | C-31; A-16 |
| REQ-14 | MUST | `POST /api/v1/projects/:id/repository/link` (ADMIN) body `{ githubRepositoryId, targetBranch: { existing: name } \| { create: { name, from: branchName } } }` → 201 with the repository summary. Order: (1) unlocked pre-checks (project in org else 404; eligible per REQ-13 else 409 `project_repository_exists` / `project_coding_started` / `project_not_open`; connection active; not already linked in org); (2) GitHub calls outside any transaction: `GET /repositories/{id}` (owner must equal the connection owner case-insensitive, else 404 `NOT_FOUND` reason `github_not_found`), target branch exists or create it from `from`'s head (REQ-22 rules), REQ-16 protection rule; (3) one transaction: `lockProject`, re-check eligibility, insert `Repository { provider: github, origin: linked, status: provisioning, githubRepositoryId, githubOwner, name, defaultBranch, targetBranch, externalUrl, templateVersion: null }`, insert the `repository` job (operation `link`), audit `repository.linked` `{ projectId, projectName, fullName, targetBranch, createdBranch: boolean }`. Unique violation on `(organizationId, githubRepositoryId)` → 409 `repository_already_linked`; on `projectId` → 409 `project_repository_exists`. | S; P; C-5 |
| REQ-15 | MUST | The default target proposed by the link form is `aico/<slug>` created from the repository's default branch; `slug` = project name, NFKD-normalized, lowercased, runs of non `[a-z0-9]` → `-`, trimmed of `-`, ≤ 50 characters, `project` when empty. Choosing an existing branch (including the default branch) is allowed. | S; P |
| REQ-16 | MUST | A target branch (link or retarget) that is already protected on GitHub is refused (409 `target_branch_protected`) unless its protection's required status checks already include `aico/checks`. | C-23; A-3 |
| REQ-17 | MUST | Branch names (create, link, target) follow: 1–200 characters; no `..`, `@{`, `//`, ASCII control characters, space, `~ ^ : ? * [ \`; not starting with `-` or `/`; not ending with `/`, `.` or `.lock`; no path component starting with `.`; not `@` or `HEAD`; not starting with `refs/` or `task/` (reserved for agent task branches, `workspace.ts:10-17`). | P Global Constraints; A-13 |
| REQ-18 | MUST | The `link` job: resolves the repository by `githubRepositoryId` (refreshing `name`, `externalUrl`, `defaultBranch`, `githubOwner`; an owner that no longer matches the connection → `provider_not_found`); reads the target head (missing → `target_branch_missing`); runs the compatibility check (C-11) at that head; applies protection to `targetBranch` (pull request required, `aico/checks` required and strict, enforced for admins, no force pushes or deletions); sets `status = ready`, `mainSha` = target head, `checkCapabilities = { lint, smoke }`, `failureDetail = null`, `incompatibleReason = null`. Incompatible → `status = failed`, `failureDetail = link_incompatible`, `incompatibleReason`; protection refused → `branch_protection_unavailable`; other provider failures → their detail. Status changes emit `repository.status`. | S Worker; C-6, C-11 |
| REQ-19 | MUST | `POST /api/v1/repositories/:id/link/retry` (ADMIN) for `origin = linked` and `status = failed` only (else 409 `repository_not_failed`): sets `status = provisioning`, clears failure, enqueues a `link` job, audit `repository.link_retried`. 202. | C-30 |
| REQ-20 | SHOULD | `DELETE /api/v1/projects/:id/repository/link` (ADMIN) removes a linked repository row while it has `status = failed` and no `PullRequest`, `Defect`, `DependencyAudit` or `Release` rows (else 409 `repository_in_use`): the project can be linked again or get a created repository. Audit `repository.link_removed`. 204. Branches and protection on GitHub are left as they are. | A-5 |

### Branches and target branch (OBJ-3)

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-21 | MUST | `GET /api/v1/repositories/:id/branches?cursor=<page>` (any member): GitHub repositories only (local → 404 `NOT_FOUND` reason `branches_unavailable`); 30 per page; items `{ name, sha, protected, isTarget, isDefault }`; `nextCursor`. No connection for the repository's owner → 409 `GITHUB_NOT_CONNECTED`; invalid → 409 `GITHUB_CONNECTION_INVALID`. Cross-org id → 404 before any GitHub call. | S |
| REQ-22 | MUST | `POST /api/v1/repositories/:id/branches` (ADMIN) body `{ name, from: { branch } \| { sha: 40-hex } }` → 201 `{ name, sha }`; GitHub `POST /git/refs`; existing name (422 "Reference already exists") → 409 `branch_exists`; `from` branch or sha missing → 404 reason `branch_not_found`; name rules REQ-17 (400). Audit `repository.branch_created` `{ branch, from }`. Repository must be `ready` or `failed` (not `provisioning`). | S |
| REQ-23 | MUST | `PUT /api/v1/repositories/:id/target-branch` (ADMIN) body `{ branch }` → 202 with the summary (`status = provisioning`, `pendingTargetBranch = branch`), enqueues a `retarget` job, audit `repository.target_branch_changed` `{ from, to }`. Refusals (no state change, no job): same as current → 409 `target_branch_unchanged`; **busy** = any `AgentRun` with status `running` (or a `queued`/`leased` `run_task` job) for a task of the project with a coding role or `kind = release`, or any `PullRequest.status = open`, or the repository `status = provisioning` → 409 `target_branch_busy`; branch missing on GitHub → 404 reason `branch_not_found`; protected and not ours → 409 `target_branch_protected`; local provider → 409 reason `branches_unavailable`. Busy check under `lockProject` in the write transaction. | S; P |
| REQ-24 | MUST | The `retarget` job, holding the repository's merge lease: re-checks "no open pull request" (else retarget fails `target_branch_busy`); applies protection to the new branch; reads its head; sets `targetBranch`, `mainSha`, `status = ready`, `pendingTargetBranch = null`, `retargetFailureDetail = null`. On failure: `status = ready`, `targetBranch` unchanged, `pendingTargetBranch = null`, `retargetFailureDetail` = the failure detail. Protection on the old branch is left unchanged. | S; C-29; A-2 |

### Worker and orchestration (OBJ-1–4)

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-25 | MUST | Provider resolution (`GitProviderResolver`, `packages/orchestration/src/git-providers.ts`): `forRepository({ organizationId, provider, githubOwner })` → `local` for `local`; for `github`: the org's connection when `ownerLogin` matches `githubOwner`, else the env provider when `WORKER_GIT_PROVIDER=github` and `GITHUB_OWNER` matches (one warning log per process), else fails `github_not_connected`. `forNewRepository(orgId)` → connection (active) → env GitHub → local. Providers are cached by `organizationId:connection.updatedAt`; a disconnect or replacement takes effect at the next run. Every `this.options.gitProvider` use in `engineering.ts` and `pipeline.ts:145` goes through it, including `closeOnProvider` (`orchestrator.ts:1754`). | S; P; C-17, C-35 |
| REQ-26 | MUST | A connection with `status = invalid` is never used: runs fail `github_connection_invalid` without calling GitHub. A 401 from GitHub during a run sets the connection `invalid`/`token_rejected` (compare-and-set on the `updatedAt` the provider was built from, so a newer token is never invalidated) and fails the run `github_connection_invalid`; a 403 naming a missing permission sets `invalid`/`permission_missing:<name>` and fails `github_permission_missing`. Not automatically retried (C-21). | S; C-16 |
| REQ-27 | MUST | Every pipeline use of the base branch uses `targetBranch`: workspace fetch (`engineering.ts:333`, `pipeline.ts:231`), PR base (`engineering.ts:1363`), merge (`engineering.ts:1735`), merge compare-and-swap value `mainSha`, provisioning result (`engineering.ts:1230`), release base, and protection. `openPullRequest`/`merge` take `baseBranch`. `defaultBranch` is display only. | S; P |
| REQ-28 | MUST | A linked repository is never provisioned from the template: no `provider.ensureRepository` call for `origin = linked` in `engineering.ts` or `pipeline.ts:228`; GitHub `ensureRepository` for `created` protects `targetBranch` (= `main`). | C-8 |
| REQ-29 | MUST | `startRun` (`orchestrator.ts:743-800`), under the project lock, defers a coding or release task (requeue with refunded attempt, 30 s) while the project's repository has `status = provisioning` and `origin = linked` or a non-null `pendingTargetBranch`; a linked repository with `status = failed` fails the run non-retryably with the repository's failure detail. | C-8 |
| REQ-30 | MUST | Task-branch pushes never overwrite a branch the run did not create (C-18): first push of a branch create-only; later pushes leased on the run's last pushed head; refusal → run fails `provider_refused` reason `branch_exists`. | C-18; S Success 4 |
| REQ-31 | MUST | Lint and smoke decisions use `checkSupport(repository)`: `created` → current template-version rules; `linked` → `checkCapabilities`. Skipped lint on a linked repository records `skipped` with summary `This repository has no "lint" script.` | S Compatibility; P |
| REQ-32 | MUST | For a project whose repository is `linked`, Eng Lead and coding runs receive no template description; they receive `{ note: 'An existing repository linked by an admin. Read it before changing it.', scripts: <root package.json scripts>, protectedPathPatterns }` built from the stored compatibility result. | C-19; A-10 |
| REQ-33 | MUST | The release task of a project whose repository is `linked` is blocked at start with `blockedReason = release_needs_template_repository` (counts as complete for the project); `POST /projects/:id/releases` refuses with 409 reason `linked_repository`. | C-20; A-4 |
| REQ-34 | MUST | A run whose fetch of `targetBranch` fails because the branch no longer exists fails `target_branch_missing` (not retried automatically). | S Error handling |
| REQ-35 | MUST | Repositories created under a connection (or env GitHub) record `githubRepositoryId` and `githubOwner`; every provisioning, link and retarget resolves `owner/name` by id and refreshes `name` and `externalUrl`. | S; P Review Focus 2 |
| REQ-36 | MUST | Repository jobs run on their own kind, queue and lane (C-3): at most 3 attempts; the last failed or reaped attempt applies REQ-18/REQ-24 failure handling; an unreadable payload is dead-lettered. | C-3 |
| REQ-37 | MUST | Under `NODE_ENV=test`, connection-based providers require `GITHUB_API_URL` and refuse git transport; no test or e2e reaches `api.github.com` or `github.com`. | C-33 |

### Contract and data

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-38 | MUST | Schema and migrations per section 8 (enums first; columns; backfills; NOT NULL; CHECKs; indexes). Existing rows: `origin = created`, `targetBranch = defaultBranch`, `githubOwner` from `externalUrl` for GitHub rows, `PullRequest.baseBranch` from the repository's `defaultBranch`. | S Data model; C-6, C-7, C-17 |
| REQ-39 | MUST | Repository summary and detail add `origin`, `targetBranch`, `pendingTargetBranch`, `githubOwner`, `retargetFailureDetail`, `incompatibleReason`; `templateVersion` becomes nullable; `failureDetail` enum gains the new details. `projectDetail.repository` adds `origin`, `targetBranch`; `projectDetail.linkable: boolean`. | S; C-31 |
| REQ-40 | MUST | `PullRequest.baseBranch` is written at open; `GET /pull-requests/:id` returns `baseBranch` (fallback `repository.targetBranch` when null). | C-27 |
| REQ-41 | MUST | Error contract: new `ERROR_CODES` `GITHUB_NOT_CONNECTED` (409), `GITHUB_CONNECTION_INVALID` (409, `details.statusDetail`), `GITHUB_TOKEN_REJECTED` (400, PUT only), `GITHUB_PERMISSION_MISSING` (400 on PUT, 409 elsewhere, `details.permission`), `GITHUB_OWNER_INVALID` (400, `details.reason`); GitHub rate limits → 429 `RATE_LIMITED` `details { reason: 'github_rate_limited', retryAfterSeconds }`; GitHub 5xx/network/timeout → 503 `SERVICE_UNAVAILABLE` `details.reason = 'github_unavailable'`; 409 `CONFLICT` reasons `github_owner_change_blocked`, `project_repository_exists`, `project_coding_started`, `project_not_open`, `repository_already_linked`, `repository_not_failed`, `repository_in_use`, `branch_exists`, `target_branch_busy`, `target_branch_unchanged`, `target_branch_protected`, `linked_repository`, `branches_unavailable`; 404 `NOT_FOUND` reasons `github_not_found`, `branch_not_found`, `branches_unavailable`. Messages are fixed strings. | C-14 |
| REQ-42 | MUST | Audit actions `github.connected`, `github.reconnected`, `github.verified`, `github.disconnected`, `repository.linked`, `repository.link_retried`, `repository.link_removed`, `repository.branch_created`, `repository.target_branch_changed`; target types `github_connection`, `repository`. Metadata never contains the token; `ownerLogin`, `tokenLast4`, `fullName`, `branch`, `targetBranch` stay hidden from Viewers (not in `VIEWER_VISIBLE_METADATA_KEYS`, `apps/api/src/lib/audit.ts:35-55`); `from`/`to` (branch names) are visible. | S; C-15 |

### Web

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-43 | MUST | Settings → Integrations tab visible to every role (`manageOnly: false`); Owner and Admin can change; Viewers read status only. | S Web |
| REQ-44 | MUST | Not connected: explanation, owner field, token field (`type=password`, `autocomplete=off`, `spellcheck=false`), the exact permission list (Contents RW, Pull requests RW, Commit statuses RW, Administration RW, Metadata R), the note that creating new project repositories needs "All repositories" access while linking needs only the chosen repositories, a link to GitHub's fine-grained token page (`https://github.com/settings/personal-access-tokens/new`, `rel="noopener noreferrer"`), "Connect". Each REQ-41 failure has field- or form-level copy; the token field is empty after every submit. | S; README.md:116 |
| REQ-45 | MUST | Connected: owner (text + GitHub link), owner type, status badge, `•••• <last4>`, expiry ("No expiry", date, warning at ≤ 14 days, error when expired), `invalid` with `statusDetail` copy, "Verify again", "Replace token" (same owner; owner change blocked copy), "Disconnect" (confirmation naming the effect: runs on this owner's repositories fail until reconnected). | S |
| REQ-46 | MUST | Repositories page: header action "Connect GitHub" (not connected, Owner/Admin, links to Settings → Integrations) or "Link repository" (connected); empty state with both paths plus the existing Approvals path; table columns Origin (Created / Linked) and Target branch; a banner when the connection is `invalid`. | S |
| REQ-47 | MUST | Link dialog (from the Repositories page and from a linkable project's page): project select (linkable projects only), repository list with "Load more" and a client-side filter over loaded pages (≤ 10 pages), target branch radio — "Create `aico/<slug>` from `<default>`" (default) or "Use an existing branch" (select of branches; warning when the default branch is chosen; protected branches not selectable with the reason); safety notes (REQ-54). | S; A-12 |
| REQ-48 | MUST | Repository detail: About shows Target branch and Default branch and Origin; a GitHub branches section (GitHub only) with pagination, badges Protected/Target/Default, "New branch" dialog (name, from branch select or SHA, inline validation with the shared schema), row action "Set as agent base" (confirmation; disabled with reason when busy, protected-not-ours, or already the target); states: provisioning after link ("Checking the repository and protecting `<branch>`"), pending retarget ("Switching agents to `<branch>`"), `link_incompatible` with reason and "Check again" (+ "Remove link" when REQ-20 is built), `retargetFailureDetail` notice, not connected / invalid notices. Live via the `repositories` scope. | S; C-28 |
| REQ-49 | SHOULD | Copy that names `main` in repository, pull request, project and approval components uses the repository's target branch name where known, else "the target branch" (inventory in section 15). The PR page's "into `<branch>`" uses `baseBranch` (MUST via REQ-40). | C-27 |
| REQ-50 | COULD | Live event `github_connection.status` so Settings and the Repositories banner update without reload. Default: not built; pages reflect state on load (A-15). | S |
| REQ-51 | MUST | WCAG 2.2 AA on every new screen and dialog; axe scans in light and dark themes with zero serious/critical. | `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113` |
| REQ-52 | MUST | Phone, tablet and desktop layouts; tables reflow (existing repository table pattern). | Phase 1 spec; `apps/web/e2e/responsive.spec.ts` |
| REQ-53 | MUST | Web calls to GitHub-backed routes use `timeoutMs: 30_000`; a timeout shows "GitHub didn't answer in time; nothing changed" only for idempotent reads; for writes it says the result is unknown and to reload. | C-26 |
| REQ-54 | SHOULD | The link dialog states: protection on the chosen branch requires pull requests and `aico/checks` for everyone, including admins; the repository's own GitHub Actions workflows run on agent branches with the repository's secrets; agents never push to other branches. | Risk R-3 |

### Security, performance, docs

| ID | Pri | Requirement | Source |
|---|---|---|---|
| REQ-55 | MUST | Master documents `GIT_CREDENTIALS_KEY`, `GIT_CREDENTIALS_KEY_VERSION`, `GITHUB_API_URL` (test only), token creation steps and permissions, the deprecated env fallback, ADR 0019 in `overview.md`, and backlog entries (remove env fallback; GitHub App; branch deletion; unlinking ready repositories; releases for linked repositories). | P Task 9 |
| REQ-56 | SHOULD | Verification probes read access for Administration, Contents, Pull requests and Commit statuses on one reachable repository (C-22); with no reachable repository it accepts and records nothing missing. | C-22 |
| REQ-57 | MUST | Playwright against a local fake GitHub (`apps/web/e2e/fake-github.ts`): connect → link with `aico/<slug>` → provisioning → ready → create `feature/x` from the target → set as agent base → target badge moves; Viewer sees status and no actions; axe on Settings → Integrations, link dialog, branches section. | S Testing |
| REQ-58 | MUST | No GitHub call inside a database transaction; lock order organization → project → repository; link/retarget transactions hold row locks for database work only. | `docs/architecture/overview.md:65`; `docs/backlog.md:27` |
| REQ-59 | SHOULD | The repository detail page renders without waiting for GitHub: the branches section streams (Suspense) and fails alone. | perf |
| REQ-60 | SHOULD | GitHub-proxied reads (`GET /github/repositories`, `GET /repositories/:id/branches`) limited to 120/minute per organization (C-34). | A-6 |

## 6. Business rules and decision tables

**Provider for an existing repository (REQ-25)**

| `provider` | Connection for org | `ownerLogin` = `githubOwner` | Env GitHub configured and `GITHUB_OWNER` = `githubOwner` | Result |
|---|---|---|---|---|
| local | any | — | — | LocalGitProvider |
| github | active | yes | any | connection provider |
| github | invalid | yes | any | fail `github_connection_invalid` |
| github | none or other owner | no | yes | env provider (warn once) |
| github | none or other owner | no | no | fail `github_not_connected` |

**Provider for a new repository**: active connection → GitHub under `ownerLogin`; invalid connection → fail `github_connection_invalid`; no connection + env GitHub → env; else local.

**Link eligibility (REQ-14)**

| Project status | Repository row | Coding/release run started | Connection | Result |
|---|---|---|---|---|
| active / paused | none | no | active | allowed |
| cancelling / cancelled / completed / failed | any | any | any | 409 `project_not_open` |
| any open | exists | any | any | 409 `project_repository_exists` |
| any open | none | yes | any | 409 `project_coding_started` |
| eligible | none | no | none / invalid | 409 `GITHUB_NOT_CONNECTED` / `GITHUB_CONNECTION_INVALID` |

**Target branch choice (REQ-16, REQ-17, REQ-23)**

| Branch state on GitHub | Reserved name (`task/`, `refs/`) | Result |
|---|---|---|
| unprotected | no | allowed (warning if default branch) |
| protected, requires `aico/checks` | no | allowed |
| protected, other rules | no | 409 `target_branch_protected` |
| any | yes | 400 validation |
| missing | — | 404 `branch_not_found` (existing) / created (link `create`) |

**Retarget busy (REQ-23)**: busy if any of: open PR; running coding/release run; queued or leased `run_task` job of a coding/release task of the project; repository `provisioning`.

**Role × action**: section 4.

## 7. User flow and state model

**Entry points.** Settings → Integrations (tab); Repositories page header and empty state; project page repository panel ("Link a GitHub repository", only when `projectDetail.linkable` and Owner/Admin); repository detail branches section.

**Flow A — connect.** Admin opens Integrations → enters owner and token → Connect → API verifies (≤ 4 GitHub calls, ≤ 8 s each) → connected card. Exits: success card; inline error (token cleared); 429 with retry time.

**Flow B — link.** Repositories → Link repository → choose project → choose repository → choose target (create `aico/<slug>` default / existing) → Link → 201 → navigate to the repository detail showing provisioning → live `repository.status` → ready (or failed with reason and Check again).

**Flow C — branches and target.** Repository detail → GitHub branches → New branch (name, from) → row appears; Set as agent base → confirm → 202 → "Switching agents to `<branch>`" → ready with the Target badge moved, or a retarget-failure notice with the target unchanged.

**Repository state model (linked and retarget)**

```text
[link request] → provisioning(link job) ──ok──→ ready
                         │ fail (incompatible / protection / provider)
                         ▼
                       failed ──Check again──→ provisioning(link job)
                         │ (SHOULD) Remove link → (no row)
ready ──Set as agent base──→ provisioning(pendingTargetBranch) ──ok──→ ready(target = new)
                                         └──fail──→ ready(target unchanged, retargetFailureDetail)
```

Coding/release runs: `ready` → run; `provisioning` (linked or pending retarget) → deferred 30 s; `failed` (linked) → run fails non-retryably.

**Connection state model**: none → (connect) active ⇄ (verify fail / 401 / 403 / decrypt fail) invalid → (verify ok or replace) active; any → (disconnect) none.

**Page states** (UX to specify each): loading, empty (no connection; no repositories; no branches beyond the target), populated, success, failure (each REQ-41 code), disabled with reason (Viewer; busy; protected), unauthorised (Viewer writes hidden), stale (another admin disconnected meanwhile → 409/404 on submit with reload copy).

## 8. Data requirements

**New enums** (separate `_enum_values` migration first): `GitHubConnectionStatus { active invalid }`, `GitHubOwnerType { User Organization }`, `RepositoryOrigin { created linked }`, `JobKind += repository`, `TaskBlockedReason += release_needs_template_repository`.

**`GitHubConnection`** — as spec (`organizationId @unique`, ciphertext/iv/tag `Bytes`, `keyVersion Int`, `tokenLast4 String`, `tokenExpiresAt?`, `status`, `statusDetail?`, `verifiedAt`, `connectedById → User`, timestamps, `onDelete: Cascade` from Organization). CHECKs: `length(tokenLast4) = 4`, `octet_length(tokenIv) = 12`, `octet_length(tokenTag) = 16`, `keyVersion >= 1`, `(status = 'active') = (statusDetail IS NULL)`, `statusDetail` ∈ {`token_rejected`, `owner_not_found`, `key_unavailable`} or `~ '^permission_missing:(administration|contents|pull_requests|statuses)$'`, `ownerLogin ~ '^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$'`.

**`Repository` additions**: `origin RepositoryOrigin @default(created)`, `githubRepositoryId BigInt?`, `githubOwner String?`, `targetBranch String`, `pendingTargetBranch String?`, `retargetFailureDetail String?`, `incompatibleReason String?`, `checkCapabilities Json?`, `templateVersion Int?`; `@@unique([organizationId, githubRepositoryId])`. CHECKs per C-7, plus `checkCapabilities IS NULL OR jsonb_typeof = 'object'`, `retargetFailureDetail` in the allowed failure list.

**`PullRequest.baseBranch String?`** (backfill from repository `defaultBranch`).

**Failure details**: `RUN_FAILURE_DETAILS` (shared, `packages/shared/src/orchestration.ts:388`) += `github_not_connected`, `github_connection_invalid`, `github_permission_missing`, `target_branch_missing`, `link_incompatible`; DB `AgentRun_phase4_check` and `Repository_values_check` updated to match; web failure-text maps (`apps/web/src/lib/repositories/format.ts:342`, `apps/web/src/lib/projects/format.ts:173`) get copy for each.

**Contract (`packages/shared`)**: `schemas/github.ts` (connection, connect body, owner, repository list, linkable projects, branch name, link body, branch list, create branch body, set target body, `projectSlug`), `repositories.ts` (REQ-39, REQ-40), `projects.ts` (REQ-39), `common.ts` (REQ-41), `audit.ts` (REQ-42), `orchestration.ts` (failure details, blocked reason, `REPOSITORIES_QUEUE`), `events.ts` unchanged unless REQ-50.

**Volume**: 1 connection per org; repositories ≤ projects; branch pages of 30 from GitHub (not stored); repository jobs ≤ a handful per project.

**Revalidation (web)**: connect/verify/disconnect → `revalidatePath('/settings/integrations')`, `'/repositories'`; link → `'/repositories'`, `/projects/<id>`; branch create/retarget → `/repositories/<id>`.

**Audit**: every write in REQ-2, REQ-6, REQ-7, REQ-14, REQ-19, REQ-20, REQ-22, REQ-23 writes one audit row in its transaction. Worker-side state changes (connection invalidated by a 401; link/retarget results) write no audit row (system state, visible on the entity), consistent with repository provisioning today.

**Retention / privacy**: the ciphertext is deleted on disconnect; organization deletion does not exist. Tokens are the organization's secret; only Owner/Admin see last 4 and expiry.

## 9. Non-functional requirements

| Area | Requirement (measurable) |
|---|---|
| Performance | API GitHub request deadline 8 s; PUT connection ≤ 5 GitHub calls; link ≤ 5 GitHub calls; list pages 30 items; repository detail renders without waiting on GitHub (REQ-59); no transaction spans a network call (REQ-58). |
| Accessibility | WCAG 2.2 AA (REQ-51): labelled controls, visible focus, dialog focus trap and return, errors via `aria-live`, status badges with text not colour only, branch tables with header cells, disabled actions with an accessible reason. |
| Security | REQ-8, REQ-9, REQ-10, REQ-11, REQ-16, REQ-17, REQ-30; CSRF/Origin plugin on every write (`apps/api/src/plugins/csrf.ts`); org scoping on every query; branch names rendered as text only. |
| Privacy | Token visible to nobody after submit; last 4 + expiry to Owner/Admin only; audit metadata hidden from Viewers per REQ-42. |
| Reliability | Repository jobs attempt-limited (3) and idempotent (a re-run link reapplies protection and recomputes capabilities; a re-run retarget on an already-switched repository is a no-op success); connection invalidation compare-and-set (REQ-26); decrypt failures never crash. |
| Cost | No model calls; GitHub API budget protected by REQ-5 and REQ-60. |
| Compatibility | Existing local and env-GitHub repositories behave as before (OBJ-4); existing links and API fields unchanged apart from additions; `templateVersion` nullable is a contract widening — web code handles `null`. Breakpoints phone/tablet/desktop; light/dark. |
| Observability | Worker logs (no token): connection id, org id, repository id, failure detail on every provider failure; one warning when the env fallback is used; API logs GitHub failures by mapped code and status only. Users see failures on the repository, the run and the connection card. |

## 10. Edge cases

1. Two admins link the same GitHub repository to two projects at once → one 201, one 409 `repository_already_linked` (unique index, not only a pre-check).
2. Link and the project's first coding run race → `projectId` unique decides; the loser gets 409 or the run defers on a `provisioning` linked row (REQ-29).
3. Retarget requested while an agent PR is open → 409, no state change, no job; a PR opened after the request but before the job → the job fails `target_branch_busy` and keeps the old target.
4. Disconnect while a run is queued → the run fails `github_not_connected`; admin retries after reconnecting (Review Focus 4).
5. Token replaced while a run holds a provider built from the old token → old run may get 401 → compare-and-set prevents invalidating the new token.
6. Token revoked on GitHub → next GitHub call 401 → connection invalid, banner, runs fail fast.
7. Token expiry passes with no call → card shows "Expired" from the date while `status` is still `active`.
8. Repository renamed on GitHub → resolved by id; `name`, `externalUrl` refreshed. Transferred to another owner → `provider_not_found` (owner mismatch), not silently used.
9. Target branch deleted on GitHub → next run `target_branch_missing`; detail page offers "Set as agent base" on another branch.
10. User branch `task/api-1` exists in a linked repository → the agent's push refuses to overwrite (REQ-30).
11. Chosen existing branch already protected by the user → 409 `target_branch_protected` (REQ-16).
12. `aico/<slug>` already exists when linking with `create` → 409 `branch_exists`; the dialog offers "Use the existing branch".
13. Branch created on GitHub, then the link transaction loses (409) → orphan branch left on GitHub (documented; no cleanup).
14. Branch name D/F conflict (`aico` exists, creating `aico/x`) → GitHub 422 → 409 `branch_exists` with copy "A branch with this name or a conflicting name exists".
15. Repository with only `pnpm-lock.yaml` → `not_npm`; with no lockfile → `no_lockfile`; with `package.json` > 1 MB or invalid JSON → `package_json_invalid`; without `scripts.test` → `missing_script_test`.
16. Linked repository without `lint` script → lint `skipped` (`script_missing`), gate still passes on that step.
17. Linked project's release task → blocked `release_needs_template_repository`; project completes after engineering.
18. Another organization's repository/project ids → 404 before any GitHub call (assert zero fake calls).
19. Viewer opens the branches section → reads allowed; GitHub budget limited (REQ-60).
20. Owner type `User` with a token for another user → 400 `GITHUB_OWNER_INVALID` `not_token_user`.
21. Owner changes connection while env-created repositories under `GITHUB_OWNER` exist → allowed when their `githubOwner` ≠ current connection owner; they keep using the env provider.
22. `GIT_CREDENTIALS_KEY_VERSION` bumped without re-encrypting → old rows `key_unavailable` on next use; "Replace token" re-encrypts with the new version.
23. Refresh or back navigation after a link submit → the link is idempotent only through 409s; the dialog never double-submits (pending state).
24. Deep link to `/repositories/<id>` of a linked repository while provisioning → provisioning copy specific to linking, not "creating from the project template".
25. Large repositories (history size) → the workspace fetch can be slow or exceed `WORKER_SANDBOX_MAX_WORKSPACE_BYTES`; surfaced as existing provider/sandbox failures (risk R-6).
26. GitHub secondary rate limit (403 with `retry-after`) → 429 `RATE_LIMITED` with `retryAfterSeconds`, not `GITHUB_PERMISSION_MISSING`.
27. Time zones: expiry header `2026-12-01 00:00:00 UTC` parsed as UTC; displayed in the viewer's locale.
28. Historical data: existing repositories backfilled `origin = created`, `targetBranch = defaultBranch` (`main`); existing PR detail shows `baseBranch` = `main`; append-only audit rows untouched.

## 11. Acceptance criteria, test scenarios, traceability

### Acceptance criteria

| AC | REQ | Given / When / Then |
|---|---|---|
| AC-1 | REQ-1 | Given org A connected, When a Viewer of A GETs `/github/connection`, Then 200 with `connected: true`, `ownerLogin`, `status`, and `tokenLast4: null`, `tokenExpiresAt: null`. |
| AC-2 | REQ-1 | Given org A connected and org B not, When B's Owner GETs, Then `{ connected: false }`. |
| AC-3 | REQ-2 | Given an Admin and a valid fine-grained token, When PUT, Then 200 with `tokenLast4` = last 4 characters; the DB ciphertext ≠ the token bytes; decrypting with AAD = org A succeeds and with AAD = org B fails; one `github.connected` audit row. |
| AC-4 | REQ-2 | Given a `ghp_` token, When PUT, Then 400 `VALIDATION_FAILED` and no row. |
| AC-5 | REQ-3 | Given the fake rejects the token (401), When PUT, Then 400 `GITHUB_TOKEN_REJECTED`, no row, no audit. |
| AC-6 | REQ-3 | Given an unknown owner, When PUT, Then 400 `GITHUB_OWNER_INVALID` reason `not_found`; Given `ownerType User` ≠ token user, Then reason `not_token_user`. |
| AC-7 | REQ-4 | Given A connected to `alpha` with a GitHub repository whose `githubOwner = alpha`, When PUT with owner `beta`, Then 409 `github_owner_change_blocked` and the row is unchanged; When PUT with owner `ALPHA` (case differs) and a new token, Then 200 `github.reconnected`. |
| AC-8 | REQ-5 | Given 10 PUTs by org A within an hour, When the 11th PUT, Then 429 `RATE_LIMITED`; and org B's first PUT is not limited. |
| AC-9 | REQ-6 | Given the fake revokes the token, When POST verify, Then 200 with `status: invalid`, `statusDetail: token_rejected`, and audit `github.verified`. |
| AC-10 | REQ-7 | Given a connection, When DELETE, Then 204; GET returns `connected: false`; the row is gone; audit `github.disconnected`; repositories unchanged. |
| AC-11 | REQ-8 | Given every route in this feature exercised (success and failure), Then no response body, header, audit metadata, captured API/worker log line, run row, run event or web action state contains the token or any 8-character substring of it. |
| AC-12 | REQ-9 | Given a row encrypted with key version 1, When the API runs with version 2 and verifies, Then 200 `invalid`/`key_unavailable`, not 500; Given production env with no key and one connection row, When API or worker starts, Then it exits non-zero naming `GIT_CREDENTIALS_KEY`. |
| AC-13 | REQ-10 | Given `NODE_ENV=production` and `GITHUB_API_URL` set, When API or worker starts, Then it refuses to start. Given an owner `a/b`, Then the request is never sent (400). |
| AC-14 | REQ-11 | Given API source importing `@aico/git-provider`, Then lint fails; importing `@aico/git-provider/github`, Then lint passes; the subpath's import graph contains no `child_process`, `git.ts`, `workspace.ts`. |
| AC-15 | REQ-12 | Given 31 repositories in the fake, When an Admin GETs page 1, Then 30 items and a `nextCursor`; a linked one shows its `linkedProjectId`; a Viewer gets 403. |
| AC-16 | REQ-13 | Given projects P1 (active, no repo), P2 (repo exists), P3 (cancelled), P4 (coding run started), When an Admin GETs linkable projects, Then only P1. |
| AC-17 | REQ-14 | Given P1 eligible, When an Admin links repo R with `create aico/p1 from main`, Then 201; the fake has `aico/p1` at main's head; the repository is `origin linked`, `status provisioning`, `targetBranch aico/p1`; one `repository` job (`operation link`); audit `repository.linked`. |
| AC-18 | REQ-14 | Given two concurrent links of R to P1 and P5, Then statuses are `[201, 409]` with reason `repository_already_linked` (unique index). |
| AC-19 | REQ-14 | Given P4 (coding started), When link, Then 409 `project_coding_started`; Given a Viewer, Then 403; Given org B's project id, Then 404 and the fake recorded zero calls. |
| AC-20 | REQ-15 | Given project name `Todo App!`, Then the proposed branch is `aico/todo-app`; name `!!!` → `aico/project`. |
| AC-21 | REQ-16 | Given branch `release` protected by the user without `aico/checks`, When link or retarget to it, Then 409 `target_branch_protected` and its protection is unchanged in the fake. |
| AC-22 | REQ-17 | Given names `-x`, `a..b`, `a.lock`, `a/.b`, `a b`, `@`, `HEAD`, `task/x`, `refs/heads/x`, 201 characters, Then 400; `aico/todo-app`, `feature/x.y` accepted. |
| AC-23 | REQ-18 | Given a compatible repository, When the link job runs, Then `status ready`, `mainSha` = target head, `checkCapabilities = { lint, smoke }` per scripts, protection PUT on `/branches/aico%2Fp1/protection` with `aico/checks`; Given `pnpm-lock.yaml` only, Then `failed`, `link_incompatible`, `incompatibleReason not_npm`; Given a 2 MB `package-lock.json`, Then compatible (existence from the tree). |
| AC-24 | REQ-19 | Given a failed linked repository, When an Admin POSTs retry, Then 202, `provisioning`, a new job, audit; Given a ready one, Then 409 `repository_not_failed`. |
| AC-25 | REQ-20 | Given a failed linked repository with no PRs, When DELETE link, Then 204, the row is gone, the project is linkable again; with a PR row, Then 409 `repository_in_use`. |
| AC-26 | REQ-21 | Given a linked repository with 31 branches, When a Viewer GETs branches, Then 30 items with correct `isTarget`/`isDefault`/`protected` and a `nextCursor`; Given a local repository, Then 404 reason `branches_unavailable`. |
| AC-27 | REQ-22 | Given an Admin, When POST branch `feature/x` from `main`, Then 201 and audit; again → 409 `branch_exists`; from a 40-hex SHA → 201; Viewer → 403. |
| AC-28 | REQ-23 | Given an open PR, When PUT target-branch, Then 409 `target_branch_busy`, `targetBranch` unchanged, no job; Given idle, Then 202 with `status provisioning`, `pendingTargetBranch`, a `retarget` job carrying the branch, audit `{ from, to }`. |
| AC-29 | REQ-24 | Given a retarget job and the fake refusing protection, Then the repository is `ready` on the old target with `retargetFailureDetail = branch_protection_unavailable`; Given success, Then `targetBranch` = new, `mainSha` = its head. |
| AC-30 | REQ-25 | Given org A connected and org B not, When both run coding tasks, Then A's repository is created on the fake under A's owner and B's is local. Given a `github` row whose `githubOwner` matches no connection and no env, Then the run fails `github_not_connected` and the task is admin-retryable. |
| AC-31 | REQ-25 | Given a connection replaced (new `updatedAt`), When the next run starts, Then the provider is rebuilt with the new token. |
| AC-32 | REQ-26 | Given a connection `invalid`, When a run starts, Then it fails `github_connection_invalid` with zero GitHub calls; Given a 401 mid-run, Then the connection becomes `invalid/token_rejected`, unless its `updatedAt` changed meanwhile. |
| AC-33 | REQ-27 | Given a linked repository targeting `aico/todo-app`, When an engineering run completes, Then the workspace fetched `aico/todo-app`, the PR was opened with base `aico/todo-app`, the merge compare-and-swap used its head, and `mainSha` = the merge commit. Existing Phase 4–6 tests pass with `targetBranch = 'main'`. |
| AC-34 | REQ-28 | Given a linked repository in `failed` or `provisioning`, When a coding run or release run executes, Then `provider.ensureRepository` is never called (spy) and no repository is created on the fake. |
| AC-35 | REQ-29 | Given a linked repository `provisioning`, When a coding task's job is claimed, Then the job is requeued 30 s later with its attempt refunded and no run row is created. |
| AC-36 | REQ-30 | Given a linked repository with an existing `task/api-1`, When the agent's first push for `task/api-1` happens, Then the push is refused, the remote branch is unchanged, the run fails `provider_refused`/`branch_exists`. |
| AC-37 | REQ-31 | Given `checkCapabilities.lint = false`, Then the lint check run is `skipped` with summary `This repository has no "lint" script.`. |
| AC-38 | REQ-32 | Given a linked project, When an Eng Lead or coding run starts, Then its required inputs contain no template description and contain the linked description with the repository's root scripts. |
| AC-39 | REQ-33 | Given a linked project whose engineering tasks succeeded, Then its release task is `blocked` with `release_needs_template_repository` and the project becomes `completed`; `POST /projects/:id/releases` → 409 `linked_repository`. |
| AC-40 | REQ-34 | Given the target branch deleted on the fake/local remote, When a run fetches, Then it fails `target_branch_missing`, not retried automatically. |
| AC-41 | REQ-35 | Given the fake renames the repository (same id), When a link/retarget/provisioning runs, Then `name` and `externalUrl` are updated. |
| AC-42 | REQ-36 | Given a repository job whose lease expires on its last attempt, Then the lane reaper marks it dead and applies the failure to the repository; the orchestrator's reaper never touches it. |
| AC-43 | REQ-37 | Given `NODE_ENV=test` and no `GITHUB_API_URL`, When a connection-based provider is requested, Then it throws; `remoteUrl` throws under test. |
| AC-44 | REQ-38 | Given a database with Phase 6 data, When migrations apply, Then every repository has `origin created`, `targetBranch = defaultBranch`, GitHub rows have `githubOwner`, PRs have `baseBranch`, and `prisma migrate diff` reports no drift. |
| AC-45 | REQ-39, REQ-40 | Given a linked repository, Then list/detail/project detail include the new fields and parse with the shared schemas (`templateVersion: null` accepted); the PR detail returns `baseBranch`. |
| AC-46 | REQ-41 | Given each GitHub failure (401, 403 + permission header, 403 + `x-ratelimit-remaining: 0`, 404, 429, 500, network, timeout), Then the API returns the mapped code, status and fixed message, and the message contains no GitHub body. |
| AC-47 | REQ-42 | Given each write, Then exactly one audit row with the listed action and target type; a Viewer's audit view hides `ownerLogin`, `tokenLast4`, `fullName`, `branch`. |
| AC-48 | REQ-43–REQ-45 | Given a Viewer, Then Settings → Integrations shows status and no form or buttons; given an Admin not connected, Then the form shows the permission list, token field `type=password autocomplete=off`; after a failed submit the token field is empty and the action state has no `token`. Expiry 10 days away shows the warning; expired shows the error. |
| AC-49 | REQ-46, REQ-47 | Given connected and an Admin, Then the Repositories header shows "Link repository" and the dialog defaults to "Create `aico/<slug>` from `<default>`"; choosing the default branch shows the warning; protected branches are not selectable. Given invalid, Then a banner shows. |
| AC-50 | REQ-48 | Given a linked repository, Then the detail shows Target branch, the GitHub branches table, New branch with inline validation, and "Set as agent base" disabled with a reason while busy; provisioning → ready updates live. |
| AC-51 | REQ-49 | Given a linked repository targeting `aico/x`, Then the PR page says "into `aico/x`" and merged copy names `aico/x`. |
| AC-52 | REQ-51, REQ-52 | Given Settings → Integrations, the link dialog and the branches section, Then axe reports zero serious/critical in light and dark, and phone/tablet/desktop layouts have no horizontal page scroll. |
| AC-53 | REQ-53 | Given the fake delays 12 s, When the web reads branches, Then the page still renders and the section shows a timeout state; writes say the outcome is unknown. |
| AC-54 | REQ-54 | Given the link dialog, Then it shows the protection and GitHub Actions secrets notes. |
| AC-55 | REQ-55 | Given the docs, Then README lists the new env vars and token steps, overview states the API's narrow GitHub access, backlog lists the follow-ups. |
| AC-56 | REQ-56 | Given a token lacking Administration read on the probed repository, When PUT, Then 400 `GITHUB_PERMISSION_MISSING` `details.permission = administration`. |
| AC-57 | REQ-57 | The Playwright spec passes against the fake: connect → link → ready → branch → set as agent base → Target badge moves; Viewer sees no actions. |
| AC-58 | REQ-58 | Given a link with a GitHub call delayed 5 s, Then no database row lock on the project or organization is held during it (lock wait from a concurrent transaction < 100 ms). |
| AC-59 | REQ-59 | Given GitHub unavailable, Then the repository detail renders its PRs and About, and only the branches section shows an error with retry. |
| AC-60 | REQ-60 | Given 120 proxied reads in a minute by org A, Then the 121st is 429 `github_proxy_limit`; org B unaffected. |

### Test scenarios (starting point for qa-agent)

| TS | AC | Level | Kind |
|---|---|---|---|
| TS-1 | AC-3, AC-12 | unit (`credentials.test.ts`): round trip, AAD mismatch, version mismatch, tamper (ciphertext, iv, tag), distinct IVs, no plaintext in error | happy / negative |
| TS-2 | AC-22, AC-20 | unit (shared contract): branch names, slug, token regex | negative / edge |
| TS-3 | AC-46 | unit (`github-client.test.ts`): each mapping, headers, URL encoding, expiry header parse, pagination `Link` | negative |
| TS-4 | AC-23 | unit (`compatibility.test.ts`): matrix of 6 reasons + capabilities | edge |
| TS-5 | AC-1–AC-10, AC-56 | API integration (`modules/github/github.test.ts`, real DB, fake client factory) | happy / negative / permission |
| TS-6 | AC-11 | API integration: token-absence sweep over every response, audit row and captured log stream | security |
| TS-7 | AC-8, AC-60 | API integration: rate limits per org | edge |
| TS-8 | AC-15–AC-19, AC-24–AC-28, AC-45, AC-47 | API integration (`modules/repositories/github-link.test.ts`) | happy / negative / permission / concurrency |
| TS-9 | AC-2, AC-19, AC-26 | API isolation sweep: add every new route to `apps/api/src/isolation.test.ts` (B gets 404 / `connected: false`; zero fake calls) and the viewer write sweep (403) | permission |
| TS-10 | AC-14 | `apps/api/src/import-boundary.test.ts` + git-provider entry boundary test | security |
| TS-11 | AC-12, AC-13, AC-43 | API and worker env tests | negative |
| TS-12 | AC-30–AC-37, AC-40, AC-41 | orchestration integration (fake transport, local provider + fake GitHub provider, fake sandbox) | happy / negative / edge |
| TS-13 | AC-35, AC-42 | orchestration: deferral and repository lane reaper | edge |
| TS-14 | AC-38, AC-39 | orchestration: linked description in inputs; release task blocked; project completes | edge |
| TS-15 | AC-29, AC-21, AC-23 | git-provider GitHub driver with mocked fetch: protectBranch URL, protected-branch refusal, linkRepository | negative |
| TS-16 | AC-44 | database migration test on a seeded Phase 6 database + `prisma migrate diff` | edge |
| TS-17 | AC-48–AC-51, AC-53, AC-54 | web component tests (jsdom) | happy / permission / edge |
| TS-18 | AC-57, AC-52 | Playwright + axe with `apps/web/e2e/fake-github.ts` (desktop + mobile project for the Integrations page) | happy / permission / a11y |
| TS-19 | AC-58 | API integration: lock-wait timing with a delayed fake | performance |
| TS-20 | AC-33 | orchestration regression: full Phase 4–6 suites green | regression |
| TS-21 | — | manual: one recorded run with a real token against a throwaway repository: link, create `aico/<project>`, merge one agent PR into it (spec Success 5) | manual |

### Traceability

| OBJ | REQ | AC | TS |
|---|---|---|---|
| OBJ-1 | REQ-1–REQ-11, REQ-25, REQ-26, REQ-41–REQ-45, REQ-50, REQ-55, REQ-56, REQ-60 | AC-1–AC-14, AC-30–AC-32, AC-46–AC-48, AC-55, AC-56, AC-60 | TS-1, TS-3, TS-5–TS-7, TS-9–TS-12, TS-17, TS-18 |
| OBJ-2 | REQ-12–REQ-20, REQ-28, REQ-29, REQ-31–REQ-33, REQ-35–REQ-39, REQ-46, REQ-47, REQ-54, REQ-57 | AC-15–AC-25, AC-34, AC-35, AC-37–AC-39, AC-41–AC-45, AC-49, AC-54, AC-57 | TS-2, TS-4, TS-8, TS-12–TS-16, TS-18, TS-21 |
| OBJ-3 | REQ-16, REQ-17, REQ-21–REQ-24, REQ-27, REQ-30, REQ-34, REQ-40, REQ-48, REQ-49, REQ-59 | AC-21, AC-22, AC-26–AC-29, AC-33, AC-36, AC-40, AC-45, AC-50, AC-51, AC-59 | TS-8, TS-12, TS-15, TS-17, TS-18 |
| OBJ-4 | REQ-25, REQ-27, REQ-38, REQ-51–REQ-53, REQ-58 | AC-30, AC-33, AC-44, AC-52, AC-53, AC-58 | TS-12, TS-16, TS-18–TS-20 |

## 12. API inventory

All under `/api/v1`, Zod schemas in `packages/shared/src/schemas/`. Integration tests run against the real `ai_company_test` database with the GitHub client injected as a fake (`apps/api/test/github.ts`).

| Route | Handler | Schema | Status | Integration tests |
|---|---|---|---|---|
| `GET /github/connection` | `apps/api/src/modules/github/routes.ts` (new) | `github.ts` (new) | missing | to add: TS-5, TS-9 |
| `PUT /github/connection` | same | same | missing | TS-5, TS-6, TS-7, TS-9 |
| `POST /github/connection/verify` | same | same | missing | TS-5, TS-9 |
| `DELETE /github/connection` | same | same | missing | TS-5, TS-9 |
| `GET /github/repositories` | same | same | missing | TS-8, TS-9 |
| `GET /github/linkable-projects` | same | same | missing (not in spec, C-31) | TS-8, TS-9 |
| `POST /projects/:id/repository/link` | `apps/api/src/modules/projects/routes.ts` (exists; route missing) | `github.ts` | missing | TS-8, TS-9 |
| `DELETE /projects/:id/repository/link` (SHOULD) | same | — | missing (not in spec, A-5) | TS-8, TS-9 |
| `POST /repositories/:id/link/retry` | `apps/api/src/modules/repositories/routes.ts` (exists, read-only today :15-27) | — | missing (C-30) | TS-8, TS-9 |
| `GET /repositories/:id/branches` | same | `github.ts` | missing | TS-8, TS-9 |
| `POST /repositories/:id/branches` | same | `github.ts` | missing | TS-8, TS-9 |
| `PUT /repositories/:id/target-branch` | same | `github.ts` | missing | TS-8, TS-9 |
| `GET /repositories` | `repositories/routes.ts:18` | `repositories.ts:63-85` | exists but lacks `origin`, `targetBranch`, `pendingTargetBranch`, `githubOwner`, `retargetFailureDetail`, `incompatibleReason`; `templateVersion` non-null | `apps/api/src/modules/repositories/repositories.test.ts`, `isolation.test.ts` (exist; extend) |
| `GET /repositories/:id` | `repositories/routes.ts:22` | `repositoryDetailSchema` | exists but lacks the same fields | same |
| `GET /pull-requests/:id` | `repositories/routes.ts:31` | `repositories.ts:349-355` | exists but lacks `baseBranch` | same |
| `GET /projects/:id` | `projects/routes.ts` | `projects.ts:227-256` | exists but `repository` lacks `origin`, `targetBranch`; no `linkable` | projects tests (exist; extend) |
| `POST /projects/:id/releases` | `projects` module via `createReleaseTask` (`control.ts:626`) | — | exists; add 409 `linked_repository` | release tests (exist; extend) |

## 13. Bug section

Not applicable: this is a feature.

## 14. Success measures

1. AC-11 token-absence sweep passes on every surface (spec Success 1).
2. Isolation and viewer sweeps include every new route (spec Success 2–3).
3. One manual run: link a throwaway repository, create `aico/<project>`, merge one agent PR into it, and `main` of that repository unchanged (spec Success 4–5).
4. All five gates exit 0 (spec Success 6).
5. After rollout: audit counts of `repository.linked` and the share of linked repositories reaching `ready`; run failures with `github_*` details trend to zero after the first connection week.

## 15. Dependencies, conflicts and change impact

**Dependencies**

| Dependency | Status |
|---|---|
| GitHub REST API v2022-11-28 (repos, branches, git refs, git trees, contents, protection, pulls, statuses, users) | ready (external) |
| Phase 4 git provider, Phase 5 quality gate, Phase 6 release pipeline and lane pattern | ready (stack parent) |
| `@fastify/rate-limit` with `keyGenerator`/`hook` | ready (installed; per-route behaviour to verify, C-32) |
| UX spec `docs/superpowers/specs/2026-10-11-github-repository-connection-ux.md` | missing (ux-ui-agent writes it first) |
| Fake GitHub HTTP server for e2e | missing (frontend-agent, `apps/web/e2e/fake-github.ts`) |
| `GIT_CREDENTIALS_KEY` provisioning in dev/test/e2e | missing (test key constant; e2e env in `apps/web/playwright.config.ts`) |

**Conflicts**

| Side A | Side B | Decided by |
|---|---|---|
| ADR 0019: API may call GitHub | `overview.md:55`, `apps/api/eslint.config.js:22`: API never imports git-provider | ADR 0019 is newer and accepted → narrow subpath (C-1); overview updated by master |
| Spec: accept `ghp_` | ADR 0019:10 fine-grained token; owner decision | ADR → `github_pat_` only (C-13) |
| Spec: existing branch "with a warning" | Protection PUT replaces user rules (`github.ts:198-218`) | Safety → refuse protected branches not ours (C-23, A-3) |
| Spec: retarget failure → `failed` | A failed repository blocks every run while the old target is still valid | Availability → `ready` + `retargetFailureDetail` (C-29, A-2) |
| Spec: "Viewer and Member" | `roles.ts:1` | Code (C-2) |
| Spec: `.aico/**` newly protected; template-only paths | `guardrails.ts:68-81` | Code (C-10) |
| Spec: linked repos follow the pipeline unchanged | Release/deploy assume the template runtime | Out of scope; blocked reason (C-20, A-4) |
| Spec Success 4: never push to user branches | Force pushes on `task/*` (`engineering.ts:525,1676`) | Spec → create-only pushes (C-18) |
| ADR 0012 "ESLint with a security plugin, inline disables ignored" | Linked repositories run their own `lint` script | Documented weakening for linked repositories (R-4); no code change |

**Change impact**

| Existing feature | Impact |
|---|---|
| Worker startup and env (`apps/worker/src/env.ts`, `engineering.ts`, `main.ts`) | provider becomes per-repository; key env; repos dir always created; new lane |
| Engineering pipeline (`packages/orchestration/src/engineering.ts`) | resolver, `targetBranch`, linked guard, create-only pushes, `checkSupport`, failure mapping |
| Release pipeline (`packages/orchestration/src/release/pipeline.ts`) | resolver, `targetBranch`, no `ensureRepository` for linked, linked block |
| Orchestrator start and reaper (`orchestrator.ts:743-800, 1189-1194, 1683+`) | deferral, linked description; reaper unchanged but must not see repository jobs (separate queue) |
| Queue (`queue.ts`) | repository claim |
| Repositories API/UI | new fields, routes, sections, copy |
| Project detail API/UI | `repository.origin/targetBranch`, `linkable`, link entry point, release panel copy for linked |
| PR detail | `baseBranch` |
| Settings tabs | new Integrations tab |
| Audit log UI | new action labels (`apps/web` audit action copy map) |
| Releases | blocked reason copy for linked projects (`apps/web/src/lib/projects/format.ts`, `no-release-panel.tsx:33-35`) |
| Copy naming `main` (REQ-49) | `apps/web/src/app/(app)/repositories/page.tsx:18`; `repositories/[repositoryId]/page.tsx:35-37,80`; `settings/quality/page.tsx:33`; `releases/page.tsx:24`; `components/repositories/pull-request-view.tsx:40,49,164-187,243,284`; `pull-request-table.tsx:80-86`; `reviews.tsx:292`; `components/projects/engineering-task.tsx:108`, `status-banner.tsx:75`, `project-controls.tsx:99`, `release-block.tsx:167`, `create-release.tsx:38`; `components/approvals/quality-gate-card.tsx:217,225`, `approval-actions.tsx:226-227,263`, `production-release-card.tsx:233`; `components/releases/release-sections.tsx:96,139`; `components/settings/release-policy.tsx:200`; `components/defects/defect-detail.tsx:81`; `lib/releases/format.ts:263-316` |

## 16. Glossary

| Term | Definition | Code / UI name |
|---|---|---|
| GitHub connection | One organization's GitHub owner and encrypted fine-grained token | `GitHubConnection`; UI "GitHub" on Settings → Integrations |
| Owner (GitHub) | The GitHub user or organization repositories live under | `ownerLogin`, `githubOwner`; UI "GitHub owner" (never "Owner" alone, which is the member role) |
| Created repository | Made by the platform from the project template | `origin = created`; UI "Created" |
| Linked repository | An existing GitHub repository an Owner/Admin attached to a project | `origin = linked`; UI "Linked" |
| Target branch | The branch agents branch from, open PRs against and merge into; protected by the platform | `targetBranch`; UI "Target branch", action "Set as agent base" |
| Default branch | GitHub's default branch; display only | `defaultBranch`; UI "Default branch" |
| Target head | The target branch's commit as last recorded | `mainSha` (column name kept) |
| Compatibility check | The link-time npm check | `checkCompatibility`, `incompatibleReason`; UI "Check again" |
| Agent branch | `task/<key>-<attempt>` branches the worker pushes | UI "Agent branches" |
| Repository job | A `Job` of kind `repository` (`link`, `retarget`) on the `repositories` queue | `RepositoryLane` |
| Env fallback | `WORKER_GIT_PROVIDER=github` + `GITHUB_TOKEN`/`GITHUB_OWNER` | deprecated |

## 17. Risks and assumptions

**Assumptions** (pass into every brief)

| ID | Assumption | Default built |
|---|---|---|
| A-1 | Only fine-grained tokens (`github_pat_`) | classic tokens refused (C-13) |
| A-2 | A failed retarget keeps the old target usable | `ready` + `retargetFailureDetail` |
| A-3 | Never overwrite user branch protection | protected branches not requiring `aico/checks` refused |
| A-4 | No releases/deploys for linked repositories in this work | release task blocked `release_needs_template_repository` (counts complete); manual release 409 |
| A-5 | A failed link must not brick a project | SHOULD: "Remove link" while failed and unused |
| A-6 | GitHub-proxied reads limit | 120/min/org |
| A-7 | API GitHub request deadline | 8 s; web 30 s on these routes |
| A-8 | GitHub configuration failures are not auto-retried | `retryable: false`; admin Retry |
| A-9 | Owner-change rule uses `githubOwner` | env-fallback repositories under another owner do not block |
| A-10 | Linked-repository agent description | note + root scripts + protected patterns |
| A-11 | Missing key outside production | PUT 503 `credentials_key_missing`; reads still work (`connected` only) |
| A-12 | "Searchable" repository list | client-side filter over loaded pages, "Load more", ≤ 10 pages |
| A-13 | `task/` and `refs/` prefixes reserved | refused in create, link and target |
| A-14 | Link uniqueness is per organization | two organizations may link the same GitHub repository (R-5) |
| A-15 | No live event for the connection | pages reflect state on load |
| A-16 | Linkable project statuses | `active`, `paused` |
| A-17 | Worker-side state changes write no audit rows | consistent with provisioning today |

**Risks**

| ID | Risk | Mitigation |
|---|---|---|
| R-1 | The API now holds the credential key and makes outbound calls (ADR 0019 consequence) | single decrypt module, narrow subpath, explicit selects, redaction, sweep test (AC-11) |
| R-2 | Fine-grained token permissions can't be fully probed | read probes (REQ-56); first-use failures mark the connection invalid with the permission named |
| R-3 | Linked repositories' own GitHub Actions run agent-written code with the repository's secrets on agent branches (`.github/**` is protected, but workflow-invoked scripts are not) | REQ-54 warning; README limitation; backlog (GitHub App with restricted workflows) |
| R-4 | Linked repositories' `lint`/`test` scripts are arbitrary: the lint gate no longer guarantees "ESLint with a security plugin, inline disables ignored" (ADR 0012), and `.aico/test-results.json` evidence may be absent for the QA review | README limitation; QA review handles missing evidence as today |
| R-5 | Two organizations linking one GitHub repository would race on the same target branch | per-org unique only (global unique would leak existence across orgs); README note |
| R-6 | Large brownfield repositories (history size) slow workspace fetches or exceed sandbox limits | existing limits fail closed; COULD refuse link when GitHub `size` > 500 MB (future) |
| R-7 | First release of a linked repository would include non-AICO history | moot while A-4 holds |
| R-8 | `enforce_admins` on a user's default branch blocks their own direct pushes | explicit warning (REQ-47) |
| R-9 | Orphan `aico/<slug>` branch when a link loses a race | documented; harmless |

## 18. Stages to run or skip

| Stage | Run? | Reason |
|---|---|---|
| ux-ui-agent | run | new settings tab, dialogs, repository sections, copy sweep |
| backend-agent | run | schema, contract, API routes, worker, orchestration, git-provider |
| frontend-agent | run | `apps/web` pages, components, actions, e2e and fake GitHub |
| security-agent | run (mandatory) | secrets/encryption, external integration, authorization, rate limiting, audit, API outbound calls, sandbox/agent inputs from user repositories |
| performance-agent | run | new job lane and claim, lock scope around network calls, GitHub-proxied reads on page render |
| accessibility-agent | run | new UI |
| qa-agent | run (fixed) | — |
| code-reviewer | run (fixed) | — |
| seo-agent | skip | no public page changes (`/login`, `/signup`, `/invite/[token]` untouched) |

## 19. Agent briefs

Every brief: `REVIEW_BASE=feat/phase6-autonomous-delivery`. Status READY WITH ASSUMPTIONS: assumptions A-1–A-17 (section 17) are decisions; do not reopen them. Read this file's sections 0.1, 5, 11 and the spec, ADR 0019 and plan, with the corrections in 0.1 overriding the plan.

### Brief for: ux-ui-agent

```
Brief for: ux-ui-agent
Goal: Write docs/superpowers/specs/2026-10-11-github-repository-connection-ux.md specifying every screen, state and string for connecting GitHub, linking repositories, GitHub branches and the target branch, before frontend work starts.
Requirements: REQ-43–REQ-54 (web), and the user-visible parts of REQ-1–REQ-7, REQ-12–REQ-24, REQ-33, REQ-41.
Acceptance criteria: AC-48–AC-54, AC-57 (and the copy for every REQ-41 error code).
Files in scope (to describe, not edit): apps/web/src/components/settings/settings-tabs.tsx (add Integrations, manageOnly false); apps/web/src/app/(app)/settings/*/page.tsx (tab page patterns, e.g. release/page.tsx); apps/web/src/app/(app)/repositories/page.tsx (header action, empty state :39-62, table); apps/web/src/components/repositories/repository-table.tsx (Origin, Target branch columns); apps/web/src/app/(app)/repositories/[repositoryId]/page.tsx (StatusNote :32-57 copy for linked provisioning/failure, About :59-64, PR-derived BranchList :186); apps/web/src/components/repositories/pull-request-table.tsx:80-86 ("Agent branches", first row = target); apps/web/src/components/repositories/pull-request-view.tsx:284 ("into <baseBranch>"); project page repository panel and apps/web/src/components/projects/no-release-panel.tsx:33-35 (linked release copy); the "main" copy inventory in section 15.
Decisions already made: tab name "Integrations"; Owner/Admin change, Viewers read; fine-grained tokens only (A-1); default target "Create aico/<slug> from <default>"; existing default branch allowed with warning; protected branches not ours not selectable (A-3); "Set as agent base" is the action name; retarget failure keeps the old target (A-2); "Check again" and (SHOULD) "Remove link" on failed links (A-5); linked projects get no releases (A-4); repository list: Load more + client filter (A-12); no live event for the connection (A-15).
Constraints: WCAG 2.2 AA (docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113); role-aware UI hides or disables with an explanation (same file :112); every data view has loading, empty, error-with-retry and API-unreachable states (:111); phone/tablet/desktop and both themes; branch names, owners and repository names are text (never markup); external GitHub links open with rel="noopener noreferrer"; the existing UX spec style of docs/superpowers/specs/2026-10-11-phase6-ux.md.
Watch for: two "branches" lists on one page (name them distinctly); "Owner" (member role) vs GitHub owner (say "GitHub owner"); token field never re-filled after an error; the permission checklist must say creating repositories needs "All repositories" access (README.md:116) while linking needs only the chosen ones; the GitHub Actions secrets and protection warnings (REQ-54); disabled "Set as agent base" reasons (busy: open pull request or running task; protected by other rules; already the target; repository updating); expiry warning ≤ 14 days and expired states; stale state after another admin disconnects (submit returns 409/404: reload copy); timeouts (REQ-53).
Done when: the UX spec exists with every screen, state, string (including each error code and failure detail: github_not_connected, github_connection_invalid, github_permission_missing, target_branch_missing, link_incompatible + 6 reasons, release_needs_template_repository), focus order and responsive behaviour, and lists the copy changes for every "main" site in section 15.
```

### Brief for: backend-agent

```
Brief for: backend-agent
Goal: Implement the per-organization GitHub connection, linked repositories, GitHub branch routes and a target branch honoured by every pipeline caller, with integration tests on the real test database, applying the corrections in section 0.1 over the plan.
Requirements: REQ-1–REQ-42, REQ-55 (code-facing parts only: env schemas), REQ-56, REQ-58, REQ-60.
Acceptance criteria: AC-1–AC-47, AC-55 (env names), AC-56, AC-58, AC-60.
Files in scope:
- packages/git-provider: src/credentials.ts (new), src/github-client.ts (new, 8 s deadline in API use), src/compatibility.ts (new, C-11 signature), src/github-entry.ts (new subpath export "./github", C-1) + boundary test, package.json exports, src/provider.ts (baseBranch params; linkRepository, protectBranch, branchHead; GitProviderFailureReason += token_rejected | permission_missing | target_branch_missing | branch_exists, with permission), src/github.ts (owner per instance, protectBranch with encoded branch, protected-branch rule C-23, 401 vs 403 mapping C-16, repository-by-id resolution, test-mode transport refusal C-33), src/local.ts (merge asserts baseBranch === 'main'; no hook change, C-9), src/workspace.ts (create-only first push and leased later pushes, C-18).
- packages/orchestration: src/git-providers.ts (GitProviderResolver + StaticGitProviderResolver, C-35), src/engineering.ts (every gitProvider use :303,801,864,1171,1362,1438,1458-1461,1489,1584-1586,1637 via the resolver; targetBranch at :333,1230,1363,1735; ensureRepository linked guard C-8; checkSupport :1490,1511; failure mapping), src/release/pipeline.ts (:145 resolver, :227-231 no ensureRepository for linked + targetBranch, :304,505,660-661 checkSupport, linked block), src/orchestrator.ts (startRun deferral REQ-29 near :777-784; linked description REQ-32 at :1189-1194; release block REQ-33), src/queue.ts (claimRepositoryJobs), src/repositories/lane.ts (new RepositoryLane modelled on deployments/lane.ts), src/control.ts (createReleaseTask 409 linked_repository :626-645).
- apps/worker: src/git-registry.ts (new: loads connection, decrypts AAD = orgId, caches by orgId:updatedAt, compare-and-set invalidation), src/engineering.ts (:40-53,88,111), src/env.ts (GIT_CREDENTIALS_KEY, GIT_CREDENTIALS_KEY_VERSION, GITHUB_API_URL test-only; keep the env-fallback test refusal :181-187), src/main.ts (lane start/stop; startup key check counting connections; log line :158).
- apps/api: src/modules/github/{routes,service}.ts + github.test.ts (new), src/modules/repositories/{routes,service}.ts (+ github-link.ts, github-link.test.ts), src/modules/projects/routes.ts and service (link, cancel link, linkable, detail fields), src/app.ts (register /github; logger redact paths :113-116), src/env.ts (key, version, GITHUB_API_URL), src/lib/audit.ts (no new viewer-visible keys), eslint.config.js (allow only @aico/git-provider/github), src/import-boundary.test.ts, src/isolation.test.ts (every new route), test/github.ts (fake client factory), package.json (dependency).
- packages/database: prisma/schema.prisma (section 8), migrations: <ts>_github_enum_values (enums first) and <ts>_github_connection (columns, backfills incl. githubOwner from externalUrl and PullRequest.baseBranch, NOT NULL, CHECKs C-7, indexes), checked with prisma migrate diff.
- packages/shared: schemas/github.ts (new), schemas/repositories.ts (:63-85, :349-355), schemas/projects.ts (:242-247 + linkable), schemas/common.ts ERROR_CODES (REQ-41), schemas/audit.ts (REQ-42), orchestration.ts (RUN_FAILURE_DETAILS :388, TASK_BLOCKED_REASONS :42 + LATER_PHASE_BLOCKED_REASONS :57, REPOSITORIES_QUEUE near :690), schemas/index.ts; contract tests.
Decisions already made: spec + ADR 0019; corrections C-1–C-36; assumptions A-1–A-17; error contract REQ-41; job kind `repository` on queue `repositories` with payload { repositoryId, operation, branch? }; retarget failure → ready + retargetFailureDetail; linked releases blocked; github_* failures not auto-retried.
Constraints: requireOrg(request, 'ADMIN') for writes (apps/api/src/plugins/auth.ts:33); state change + audit in one transaction (docs/architecture/overview.md:63); lock order organization → project → repository with FOR NO KEY UPDATE (apps/api/src/lib/locks.ts:7-9, packages/orchestration/src/queue.ts:281); no network call inside a transaction (REQ-58); explicit Prisma select without ciphertext in every API read; enum values in a separate migration before use (migrations/20261011200000_phase6_enum_values pattern); response schemas validate every route (ADR 0004); CSRF plugin covers writes automatically (apps/api/src/plugins/csrf.ts); integration tests on ai_company_test including isolation (404) and viewer (403) for every route (.claude/orchestration.md:176-180).
Watch for: the orchestrator reaper dead-letters any job on its queue without taskId (orchestrator.ts:1685-1697) — repository jobs must not be on that queue; ensureRepository creating a template repository for a linked row (engineering.ts:1210-1222, pipeline.ts:228); force pushes over user branches (engineering.ts:525,1676); protection PUT replacing user rules (github.ts:198-218); 401 invalidation racing a token replacement (compare-and-set on updatedAt); BigInt githubRepositoryId serialized as a decimal string; owner comparisons case-insensitive; the rate limit key must be the org, not the IP (C-32); token never in errors (Prisma errors are already logged by name/code only: apps/api/src/lib/error-handler.ts:47-58 — keep it so); existing Phase 4–6 suites must stay green with targetBranch = 'main'.
Done when: pnpm typecheck, pnpm lint, pnpm test (with pnpm db:start) and pnpm build exit 0 with real output; every new or changed route has integration tests incl. isolation and viewer cases; the token-absence sweep (AC-11) passes; migrations apply on a seeded Phase 6 database with no drift; shared contract landed first so frontend-agent consumes it.
```

### Brief for: frontend-agent

```
Brief for: frontend-agent
Goal: Build Settings → Integrations, the Repositories page actions and columns, the link dialog, the repository detail target-branch and GitHub-branches sections, the copy sweep, and the Playwright spec against a local fake GitHub, per the UX spec.
Requirements: REQ-43–REQ-54, REQ-57, REQ-59 (and consume REQ-39–REQ-41).
Acceptance criteria: AC-48–AC-54, AC-57, AC-59.
Files in scope: apps/web/src/components/settings/settings-tabs.tsx; apps/web/src/app/(app)/settings/integrations/page.tsx (+ loading.tsx); apps/web/src/components/settings/github-connection-card.tsx, github-connect-form.tsx; apps/web/src/lib/data/github.ts; apps/web/src/lib/actions/github.ts (Server Actions live here, not under app/, C-12); apps/web/src/lib/actions/state.ts:21 (add 'token' to SECRET_FIELDS, C-25); apps/web/src/lib/data/repositories.ts; apps/web/src/app/(app)/repositories/page.tsx; apps/web/src/components/repositories/repository-table.tsx, link-repository-dialog.tsx, github-branches.tsx, new-branch-dialog.tsx, set-target-branch-button.tsx, pull-request-table.tsx, pull-request-view.tsx:284, parts.tsx; apps/web/src/app/(app)/repositories/[repositoryId]/page.tsx; project page repository panel + no-release-panel.tsx; apps/web/src/lib/repositories/format.ts:342 and apps/web/src/lib/projects/format.ts:173 (failure copy); audit action labels; the "main" copy sites in section 15; apps/web/e2e/fake-github.ts (REST only: users, user, orgs/user repos, repos by id and name, branches, branch protection, git refs, git trees, contents; in-memory; refuses to start unless NODE_ENV=test), apps/web/e2e/github-connection.spec.ts, apps/web/playwright.config.ts (start the fake; set GITHUB_API_URL and the test GIT_CREDENTIALS_KEY for api and worker).
Decisions already made: as in the ux brief; shapes from packages/shared (never invent one; wait for backend's contract change); web calls to GitHub-backed routes pass timeoutMs: 30_000 (apps/web/src/lib/api/request.ts:52 default is 10 s); the branches section streams with Suspense and fails alone (REQ-59).
Constraints: apps/web never imports @aico/database or @aico/git-provider (docs/architecture/overview.md:50); Server Components fetch, Server Actions mutate and revalidate (overview.md:73-79); validate forms with the shared Zod schemas (branchNameSchema, connectGitHubBodySchema); role-aware UI with canManage (apps/web/src/lib/permissions.ts); WCAG 2.2 AA; e2e never runs a coding task on a linked repository (do not approve the technical plan; C-33) and never reaches github.com.
Watch for: the token in any re-rendered form state, URL, log or RSC payload; double submit (pending states); 409 copy for each REASON in REQ-41; stale state after another admin disconnects; templateVersion null in existing components; external links rel="noopener noreferrer"; branch names as text; the existing PR-derived BranchList vs the new GitHub branches list.
Done when: pnpm --filter @aico/web test and lint pass, pnpm e2e passes (desktop + mobile) with axe zero serious/critical in both themes on the new screens, and every AC listed has a component or e2e test.
```

### Brief for: security-agent

```
Brief for: security-agent
Goal: Review the GitHub connection work for secret handling, authorization, isolation, SSRF, injection and pipeline safety, and report findings in the .claude/orchestration.md Findings shape.
Requirements: REQ-2–REQ-11, REQ-14, REQ-16–REQ-18, REQ-21–REQ-26, REQ-28, REQ-30, REQ-32, REQ-37, REQ-41, REQ-42, REQ-54, REQ-56, REQ-60.
Acceptance criteria: AC-3–AC-14, AC-18, AC-19, AC-21, AC-22, AC-26–AC-28, AC-32, AC-34, AC-36, AC-38, AC-43, AC-46, AC-47, AC-56, AC-60.
Files in scope: packages/git-provider/src/{credentials,github-client,compatibility,github-entry,github,workspace,provider}.ts; apps/api/src/modules/github/**, apps/api/src/modules/repositories/**, apps/api/src/modules/projects/** (link routes), apps/api/src/app.ts (logger redaction), apps/api/src/env.ts, apps/api/eslint.config.js, apps/api/src/import-boundary.test.ts; apps/worker/src/{git-registry,env,engineering,main}.ts; packages/orchestration/src/{git-providers,engineering,orchestrator}.ts, release/pipeline.ts; packages/database/prisma/schema.prisma + new migrations; apps/web/src/lib/actions/{github,state}.ts, the connect form, apps/web/e2e/fake-github.ts, apps/web/playwright.config.ts.
Decisions already made: ADR 0019; fine-grained tokens only (A-1); AES-256-GCM with AAD = organizationId and versioned key; API may call GitHub for verify/list/create-branch only, through @aico/git-provider/github; worker keeps every pipeline write; protected branches not ours are refused (A-3); create-only task-branch pushes (C-18); linked repositories never re-provisioned from the template (C-8).
Constraints: README.md security model and known limitations (:181-191); docs/architecture/overview.md:59-71 invariants; OWASP ASVS V6 (stored cryptography), V7 (logging), V4 (access control), V13 (API); OWASP LLM01 for repository content flowing into agent prompts (REQ-32).
Watch for: token in responses, logs, audit, errors, RSC/action state (state.ts:21), agent inputs, sandbox env, git argv/URL; ciphertext selected in any API read; decrypt outside credentials.ts; key length/version validation; AAD actually bound; IV reuse; GITHUB_API_URL honoured outside test (SSRF); owner/repo/branch names not validated or not encoded in URLs; cross-org ids reaching GitHub before the 404; Viewers triggering writes or seeing last4/expiry; rate-limit key by IP instead of org; 401 invalidation race; force-push over user branches; protection overwrite; linked repositories' GitHub Actions running agent code with repository secrets (R-3) and arbitrary lint/test scripts (R-4) — confirm documentation and warnings; the fake GitHub server refusing to start outside NODE_ENV=test.
Done when: a findings report with real gate output and the rule sources read; every Critical/High routed to backend-agent or frontend-agent and revalidated.
```

### Brief for: performance-agent

```
Brief for: performance-agent
Goal: Review the new repository job lane, claim and reaper, lock scope around GitHub calls, and GitHub-proxied reads on page render, with evidence.
Requirements: REQ-23, REQ-24, REQ-29, REQ-36, REQ-53, REQ-58–REQ-60.
Acceptance criteria: AC-28, AC-29, AC-35, AC-42, AC-53, AC-58–AC-60.
Files in scope: packages/orchestration/src/queue.ts (claimRepositoryJobs; compare claimDeployJobs :180-215 and the fair claim :105-176), packages/orchestration/src/repositories/lane.ts (new), packages/orchestration/src/orchestrator.ts (startRun deferral; requeue with refund), apps/worker/src/main.ts (pool size: workerPoolSize vs a third loop), apps/worker/src/git-registry.ts (one connection read per run; cache), apps/api/src/modules/github/**, apps/api/src/modules/repositories/** (transaction scope; GitHub calls outside transactions; 8 s deadlines), apps/web/src/app/(app)/repositories/[repositoryId]/page.tsx (streamed branches section), packages/database migrations (indexes: Repository (organizationId, githubRepositoryId) unique; Job partial indexes cover the new queue).
Decisions already made: repository jobs on their own queue and lane, FIFO, outside fair caps; 30 s deferral with refunded attempt; GitHub request deadline 8 s in the API; proxied-read limit 120/min/org.
Constraints: docs/architecture/overview.md:65 (row locks); docs/backlog.md:27 (Prisma 5 s interactive transaction timeout, pool of 10); .claude/orchestration.md Performance triggers.
Watch for: any GitHub call inside $transaction; deferral loops spinning (30 s minimum); the lane's poll interval and DB pool headroom (worker pool sized to WORKER_CONCURRENCY + 3); the claim index predicates (status IN queued/leased) covering kind = repository; the provider cache never growing unbounded (one entry per org); Viewer page views each calling GitHub.
Done when: a findings report with measurements (query plans or timings) for the claim and the lock-wait test, and every finding routed to the owner and revalidated.
```

### Brief for: accessibility-agent

```
Brief for: accessibility-agent
Goal: Verify WCAG 2.2 AA on Settings → Integrations, the link dialog, the new-branch and set-target confirmations, the GitHub branches table and the changed repository and PR copy.
Requirements: REQ-43–REQ-48, REQ-51, REQ-52, REQ-54.
Acceptance criteria: AC-48–AC-52, AC-54, AC-57.
Files in scope: the frontend-agent's new and changed files under apps/web/src (settings integrations page and components; repositories components; repository detail page), apps/web/e2e/github-connection.spec.ts, the UX spec docs/superpowers/specs/2026-10-11-github-repository-connection-ux.md.
Decisions already made: the UX spec; disabled actions carry a visible and programmatic reason.
Constraints: WCAG 2.2 AA (docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113); axe zero serious/critical in light and dark (Phase 1 spec testing section); keyboard-only operation of dialogs (focus trap, Escape, focus return).
Watch for: password field labelling and its error association (aria-describedby); permission checklist as a real list; status badges conveyed by text, not colour; expiry warnings announced; branch table header cells and sortable/paginated controls named; radio group for the target choice with a legend; warnings inside the dialog reachable before the submit button; live provisioning → ready updates announced politely (existing LiveRegion pattern); long branch names wrapping without loss ([overflow-wrap:anywhere]); 320 px reflow; target size 24×24 (SC 2.5.8).
Done when: a findings report with axe output and a keyboard walk-through of each flow; fixes routed to frontend-agent and revalidated.
```

### Brief for: qa-agent

```
Brief for: qa-agent
Goal: Verify every acceptance criterion with evidence and report PASS, PASS WITH RISK, FAIL or BLOCKED.
Requirements: all REQ-1–REQ-60 (MUST and the built SHOULDs; REQ-50 COULD not built by default).
Acceptance criteria: AC-1–AC-60; test scenarios TS-1–TS-21 (section 11) as the starting point; TS-21 is the manual real-GitHub run (report it as not run if no token is available, with the risk).
Files in scope: everything in REVIEW_BASE=feat/phase6-autonomous-delivery..HEAD; the tests named in TS-1–TS-20.
Decisions already made: assumptions A-1–A-17; corrections C-1–C-36 (the plan is wrong where they say so; test the corrected behaviour).
Constraints: gates per .claude/orchestration.md Completion (pnpm typecheck, lint, test with pnpm db:start, build, e2e) with real exit codes; every touched route has integration tests incl. isolation (404) and viewer (403); nothing simulated.
Watch for: the token-absence sweep covering logs (capture API and worker log streams) and the web action state; concurrency tests really concurrent (Promise.all with separate requests); the orchestrator reaper never touching repository jobs; linked repositories never provisioned from the template (spy); create-only pushes against a pre-existing task branch; existing Phase 4–6 suites unchanged; migrations on seeded Phase 6 data; e2e never contacting github.com.
Done when: a report mapping each AC to its passing test or observed evidence, gate outputs with exit codes, and every gap or risk listed.
```

## 20. Open questions

None blocking. The owner asked for no further decisions; each would-be question is resolved as an assumption in section 17 (A-1–A-17) with its default. If the owner later wants different behaviour, the most consequential to revisit are:

```
Q1: Should linked repositories get releases and deployments (Phase 6) later?
Why it matters: today their release task is blocked (A-4).
Options: keep blocked; tag-and-GitHub-release only; full delivery with a repository-declared runtime contract.
Recommended: keep blocked now; backlog "releases for linked repositories".
If unanswered: A-4.
Blocks: none (REQ-33 built as A-4).

Q2: May the platform take over a branch that already has the user's protection rules?
Why it matters: GitHub's protection PUT replaces existing rules (C-23).
Options: refuse (A-3); merge rules (add aico/checks, keep reviews — merges then need human approval); overwrite with warning.
Recommended: refuse.
If unanswered: A-3.
Blocks: none (REQ-16 built as A-3).
```

## 21. Scope

**In scope:** REQ-1–REQ-49, REQ-51–REQ-60 (REQ-20, REQ-49, REQ-54, REQ-56, REQ-59, REQ-60 as SHOULD, built by default).

**Out of scope (do not build):** GitHub App and OAuth; GitHub Enterprise Server; webhooks; non-npm repositories; more than one repository per project; deleting or renaming branches; unlinking a `ready` linked repository; changing the connected owner while its repositories exist; releases and deployments of linked repositories (A-4); cleanup of orphan branches; global (cross-organization) link uniqueness; a live event for the connection (REQ-50 COULD).

**Future work (backlog, master adds):** remove the env GitHub fallback (one release after this); GitHub App with installation tokens and restricted workflow permissions (R-3); releases for linked repositories (Q1); branch deletion and unlinking; repository-size guard at link time (R-6); live `github_connection.status` event; shared rate-limit store when running more than one API instance (existing Phase 1 follow-up).

## 22. Sources read

`README.md`; `docs/architecture/overview.md`; `docs/backlog.md`; `.claude/orchestration.md`; `docs/architecture/agent-execution-contract.md` (idempotency lines 31, 80, 153); `docs/decisions/0004-fastify-api-with-shared-zod-contract.md`; `docs/decisions/0011-git-provider-local-and-github.md`; `docs/decisions/0019-organization-github-connection.md`; `docs/superpowers/specs/2026-10-11-github-repository-connection-design.md`; `docs/superpowers/plans/2026-10-11-github-repository-connection.md`; `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md` (sections 5–6). Code: `eslint.config.js`; `apps/api/{eslint.config.js,src/app.ts,src/env.ts,src/import-boundary.test.ts,src/isolation.test.ts,src/plugins/auth.ts,src/lib/{audit,control,errors,error-handler,locks,prisma-errors}.ts,src/modules/repositories/{routes,service}.ts,src/modules/projects/service.ts,test/helpers.ts}`; `apps/worker/src/{main,worker,engineering,env}.ts`; `packages/git-provider/{package.json,src/{provider,github,local,workspace,template,guardrails,index}.ts}`; `packages/orchestration/{package.json,src/{engineering,orchestrator,queue,workflow,control}.ts,src/release/pipeline.ts}`; `packages/execution-sandbox/src/deploy-args.ts`; `packages/database/prisma/schema.prisma` and migrations `20261010140100_phase4_repositories`, `20261010180000_phase4_review_fixes`, `20261011100100_phase5_quality`, `20261011200100_phase6_delivery`; `packages/shared/src/{roles,orchestration}.ts`, `src/schemas/{common,audit,events,repositories,projects}.ts`; `apps/web/{playwright.config.ts,src/components/settings/settings-tabs.tsx,src/app/(app)/repositories/page.tsx,src/app/(app)/repositories/[repositoryId]/page.tsx,src/app/(app)/settings/release/page.tsx,src/lib/{permissions.ts,api/request.ts,data/repositories.ts,actions/{state,organization-settings}.ts},src/components/projects/no-release-panel.tsx}`.
