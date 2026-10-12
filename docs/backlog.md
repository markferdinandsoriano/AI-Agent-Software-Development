# Implementation Backlog

Ordered by dependency. Each phase gets its own spec, plan and implementation cycle.

## Phase 1: Platform Foundation (done)

Monorepo, shared contract, PostgreSQL and Prisma with integrity constraints, session authentication, organizations, members and invitations, departments, agent registry with versioned configurations, dashboard shell, overview, organization chart, settings, audit log, and end-to-end tests with accessibility scans.

### Phase 1 follow-ups
- Email delivery (invitations, password reset, email verification). Needs a provider decision.
- Password reset flow.
- Session management UI (list and revoke sessions).
- Organization settings (rename organization).
- Shared rate-limit store (Redis) when running more than one API instance.
- Manual screen-reader pass (NVDA or VoiceOver) on the org chart and dialogs.
- Archive agents instead of deleting them once agent runs reference configuration versions. Required before Phase 2 ships.

### Phase 1 hardening
- Nonce-based Content-Security-Policy. Today it is a static header with `script-src 'self' 'unsafe-inline'`; move to nonces generated in `proxy.ts`.
- Use an HMAC for the failed-login `emailHash` in logs. Today it is an unsalted SHA-256 prefix; an HMAC needs a new server secret.
- Plan audit-log retention and partitioning before production.
- Set a database `statement_timeout` on the application role.
- Add an agent summary API endpoint. The org chart pages through all agents today, capped at `MAX_AGENT_PAGES`.
- Dynamic-import the organization dialogs.
- Optimistic concurrency for agent configuration versions, plus a server-side guard against no-op versions.
- Invitations: cursor pagination (the list is capped at 200), and have the create response say whether it superseded a pending invitation. The web app currently lists invitations first to detect this.
- Interactive transactions use Prisma's default 5 s timeout with a pool of 10, so bursts of more than about 10 concurrent mutations on one organization queue on the organization row lock. Tune the timeout and pool, or add retry on `CONFLICT`, before production.
- Redact `actor.id` in audit entries returned to Viewers (it is not rendered today).
- Next.js trailing-slash 308 redirects carry no security headers. The bodies are empty, so this is low priority.
- The dev database collects test users because the API has no user deletion. Consider an account-deletion flow, with audit implications.

## Phase 2A follow-ups
- Retention for `Job` (done/dead rows), `AgentEvent` and `CostRecord`. Events and cost records are append-only by trigger, so retention needs an archival/partitioning plan (e.g. monthly partitions dropped by a privileged role) rather than DELETE. The claim and reaper indexes are already partial, so finished jobs do not slow polling.
- ~~Project detail payload and 3 s polling~~ — done in Phase 2B (SSE via LISTEN/NOTIFY, outputs on demand).
- ~~`createMany` for delegated tasks~~ — done in Phase 2B.
- Re-probe the `claude` CLI on every upgrade to confirm user memory (`~/.claude/CLAUDE.md`) stays out of agent prompts (ADR 0007).
- Load agent skill links during agent execution: fetch and snapshot the linked SKILL.md at run time, with SSRF protections and size limits. Today links are stored and shown only.

## Phase 2B follow-ups
- SSE has no replay; pages refetch on reconnect. Add replay (event ids backed by a table) only if a consumer needs history.
- Cancel waits up to one heartbeat (30 s) to abort an in-flight run. A worker `LISTEN` on project status would make it instant.
- Cancelling a project leaves its cancelled tasks' `queued` job rows until a later claim drains them; clean them up in `cancelProject`.
- Pages don't refresh when organization settings or an agent's configuration change (no live event for those yet).
- Concurrency tests for a control racing `startRun` / `completeRun`; lock order is verified by review only.
- Agent Conversations page moves to Phase 3 (structured handoffs between more than two roles).

## Phase 3 follow-ups
- The latest-per-task artifact list (`GET /artifacts`) uses a NOT EXISTS over newer versions; its cost grows with superseded versions. Past about 5 versions per task, add a `latest` marker (a separate table or a partial index) instead.
- The API sends no response compression. Add it at the reverse proxy if the API is ever exposed beyond the web server.
- `GET /projects/:id/handoffs` carries every task's full objective (up to 4,000 characters, ≤ 51 tasks). Truncate objectives in the list if projects grow.
- The filesystem artifact store checks intermediate directories by path, not by file descriptor (ADR 0009 Consequences); a hardened driver would use descriptor-relative operations. Fold in `artifacts:gc --apply`: it lists the store twice (plan, then delete) and applies the 50% rail only to the first listing; the hardened driver should delete from one snapshot.
- Real-model run, 2026-10-10 (master, `claude-cli`, `claude-haiku-5-5`, fake-free): the full chain CEO → BA → PM → Eng Lead succeeded on the first try for $0.038820 in total. The PM produced 9 epics with 29 stories; the Eng Lead produced 32 engineering tasks, and its call took 194 s, within the 300 s default then in force, which is why PM and Eng Lead runs now default to 900 s (`WORKER_PLANNING_RUN_TIMEOUT_SECONDS`). Per agent: CEO $0.000931 / 13 s (BA, PM and Eng Lead delegated in the right order); BA $0.003645 / 34 s (46 stable ids); PM $0.007259 / 51 s; Eng Lead $0.026985 / 194 s (6 components, 7 decisions, 32 tasks across BACKEND, FRONTEND, UI_UX, SECURITY and QA). Every output passed schema and reference checks with no corrective call.

## Phase 2: Functional Agent Orchestration (2A and 2B done)
1. Spike and ADR: durable workflow engine (Temporal vs a PostgreSQL job table with an outbox).
2. Spike and ADR: agent loop (Anthropic SDK tool runner vs a thin in-house loop).
3. `apps/worker`, `packages/orchestration`, `packages/agent-runtime`, `packages/observability`.
4. Data model: projects, workflows, workflow runs, tasks, task dependencies, agent runs, agent events, cost records, budget policies, approvals.
5. Finalize the agent execution contract; structured outputs validated before acceptance.
6. Budget enforcement in the orchestrator (pre-call and post-call checks, automatic suspension).
7. ~~Retries with limits, timeouts, cancellation, pause and resume.~~ Done (2A retries/timeouts, 2B cancel/pause/resume).
8. ~~SSE live updates; Agent Activity, Projects, Task Board, Approvals, Budget and Usage pages.~~ Done in 2B (Conversations moved to Phase 3).
9. Acceptance: the owner submits a brief, the CEO agent delegates a real task to the Business Analyst, and the result is stored and shown.

## Phase 3: Autonomous Project Planning
Business Analyst, Product Manager and Engineering Lead workflows; requirements specification, prioritized backlog, epics and tasks with acceptance criteria, technical plan, dependency tracking; artifacts in object storage; Artifacts page.

## Phase 4 follow-ups
- A task blocked `no_eligible_agent` is not reassigned when an agent of its role is registered later; retry needs an assignee (the analysis's future work).
- Cancelling a project closes the open pull requests of its non-running tasks in the database only; on GitHub those (crash leftovers) stay open until the next attempt supersedes them or someone closes them.
- Install has registry network (`npm ci --ignore-scripts`): a registry mirror or a vendored cache would remove it (ADR 0010).
- Coding runs are slow and costly compared to planning; measure the manual real run (cost, duration) and consider per-project caps.
- Bare repositories under `WORKER_GIT_REPOS_DIR` are never deleted; add retention with project deletion when that exists.
- The project detail carries the full pending technical_plan payload (about 60 KB typical, bounded near 1 MB by 40 tasks): move it to `GET /approvals/:id` and send only the approval id and kind with the project.
- Shared npm caches under `WORKER_NPM_CACHE_DIR` (one per lockfile) are never pruned.

## Phase 4: Autonomous Engineering
Isolated execution sandboxes; GitHub App integration (repositories, branches, pushes, PRs, CI status, branch protection); frontend and backend coding agents; build and test execution; Repositories page.

## Phase 4 code-review follow-ups
- `findTaskCommit` scans only the newest 500 commits on `main`; with the local driver a retry after more than 500 later merges would rerun an already merged task. Theoretical today (retries follow within minutes).
- `escapeForGitHub` backslash-escapes characters in PR titles that GitHub then renders literally (cosmetic).

## Phase 5: Security and Quality Assurance
Security and QA agents; dependency, secret and static scanning; test plan generation and execution; defect creation and remediation loops with retry limits; PR quality gates.

Spec: [`docs/superpowers/specs/2026-10-11-phase5-security-quality-design.md`](superpowers/specs/2026-10-11-phase5-security-quality-design.md); ADRs 0012 (quality gates and scanning), 0013 (review agents and the remediation loop), 0014 (SECURITY and QA tasks through the coding pipeline). In short:
1. Quality gate per pull request: install, build, test and secrets always; lint, audit, security review and QA review by organization policy (on by default, high and critical block). One required GitHub status, `aico/checks`.
2. In-house secret scanner before push; ESLint in the sandbox from project template v2 (`--no-inline-config`, protected config); `npm audit` in a manifest-only container with registry network, cached per lockfile.
3. Security and QA reviews as nested read-only agent runs (`Read`, `Glob`, `Grep`) with validated findings; the orchestrator decides the verdict.
4. Defects, remediation by the coding agent (at most 2 rounds by default), then a `quality_gate` approval (accept the risk and merge, or reject).
5. QA test plan before coding; planned SECURITY tasks are hardening changes and QA tasks write tests; retry runs tasks blocked for Phase 5 or for a missing agent (closes the Phase 4 `no_eligible_agent` follow-up).
6. Pull request gate panel, Defects page, quality-gate approval card, test plan artifact, Quality settings. UX spec next (`2026-10-11-phase5-ux.md`).

## Phase 5 follow-ups
- Live updates: an event that arrives during a full page load, before the tab's SSE stream first opens, is not replayed (the in-tab 10 s replay covers only pages that subscribe after the stream is open). Refreshing on first open would break the idle no-refresh checks; a server-side `since` cursor would close it.
- A resume run whose rebased checks fail while `main` has not moved is refused as not merge-ready on retry and its pull request closes (never merged): the owner must retry the task.
- The approvals list carries each `quality_gate` card's full payload with up to 100 listed defects (plus their current statuses), page after page (performance P-7): send a summary in the list and load the defects with `GET /approvals/:id` or `GET /defects?pullRequestId=…` when the card opens.
- A coding run that fails because one review failed reruns everything on retry (coding call, gates, both reviews): a resume path that reruns only the reviews of the unchanged head would save the coding call and the gates (performance P-2 follow-up).
- The secret scanner is line-based: split, concatenated and encoded secrets are not detected (ADR 0012); the security review is the second line.

## Phase 6 follow-ups
- Port reclamation (A-17): an environment keeps its port for life, and a port another process held at allocation is moved and never given back. Ports of environments that will never run again (a cancelled project, a deleted one when that exists) are never reclaimed; reclaim them, with an audit entry, when the range runs low.
- The release report adds up cost records in the worker (one row per model call of the project). Past about 5,000 calls per project, move the by-stage and by-role sums into one SQL aggregate (performance F10).
- The fair claim ranks a queue's due jobs with a window function over `COALESCE("projectId", id)`, which no index orders, so it reads every due job of the queue (1.3 ms for 1,200 queued jobs). The unused fair-claim index was dropped (F8). If queues grow to tens of thousands of due jobs, rewrite the candidates query as a per-project `LATERAL` (`SELECT DISTINCT "projectId"` by a recursive skip scan, then the oldest eight due jobs of each) over an index on `(queue, "projectId", "runAfter", id) WHERE status = 'queued'`.

## MCP connections and board import follow-ups (ADR 0019)
- **Agent MCP tool grants (next sub-project):** per-role allowlists of a connection's tools, write tools off by default, passed to the CLI transport as a generated `--mcp-config` plus `--allowedTools` while keeping `--strict-mcp-config`; audit per call; budget and prompt-injection review.
- Record real responses for Linear, Jira (Atlassian) and GitHub Issues MCP servers and enable their adapters (`importSupported`); verify the preset URLs.
- Add imported tickets to an existing project (needs a re-plan flow); two-way sync (status and comments back to the source); webhooks instead of on-demand refresh.
- Converge the GitHub repository connection (ADR 0018, `GIT_CREDENTIALS_KEY` inside `packages/git-provider`) onto `@aico/credentials` so the platform has one credential scheme and one key to rotate; consolidate the sidebar *MCP Servers* and *Settings → Integrations* entry points.
- Integrations lane: a minimum interval between jobs on one connection (security S1 follow-up; the per-organization in-flight cap of 1 and sign-in-first ordering already stop cross-tenant starvation). Purge of item tombstones is bounded per sync (1,000 rows older than 30 days).
- Check pre-existing Server Components that import constants from `'use client'` modules (`environments/[environmentId]/page.tsx`, `environment-detail.tsx`, `approvals/page.tsx`, `settings/release/page.tsx`, `defect-detail.tsx`): in a production build such imports are client references, not values (the same bug crashed `/mcp`, fixed in fb1cf29).
- An importer for unknown MCP servers (model-assisted, read-only tools only) if adapters become the bottleneck.
## Phase 7 follow-ups
- **Per-organization usage cap before any multi-tenant host** (security S2). Usage windows belong to the host's `claude` and `codex` logins, and the dollar limits that used to bound each organization are gone (ADR 0018), so one organization's runs can exhaust the shared subscription for every organization on the host; only the run caps (Settings → Scheduling, half the worker by default) slow it down. Before the platform serves more than one owner's organizations on one host, add a per-organization daily cap on tokens and/or runs (checked before each model call like the old budget check, audited when changed, owner-only), or one login per organization.
- **Model-scoped Claude limits and stale exhaustion** (security S5). A `rejected` report naming a model-scoped limit (`seven_day_opus`) is stored on the `seven_day` window and marks the whole `anthropic` provider exhausted, so agents on other Claude models wait too. And because nothing probes a provider (a probe spends the window), an exhausted row holds the provider until its `resetsAt` even when the provider has recovered earlier (a plan upgrade, a reset moved forward). Options: track model-scoped limits per model family and defer only agents on that family; an audited Owner/Admin "clear exhaustion" action on the Usage page; or one capped re-check (a single real run let through at most every N minutes while exhausted).
- **Codex `developer_instructions` on argv** (security S6). The system prompt reaches `codex exec` as `-c developer_instructions="…"`: visible in the host's process list (`ps`, `/proc/<pid>/cmdline`) to local users for the call's duration, and bounded by the kernel's per-argument limit (128 KiB on Linux, `MAX_ARG_STRLEN`). codex-cli 0.154.0 has no file form of this key (only `model_instructions_file`, which replaces Codex's base instructions rather than adding developer instructions, and `--profile`, which reads `$CODEX_HOME` and is forbidden); the prompt itself already goes over stdin. Move it to a file in the per-call I/O directory when Codex supports one, and keep system prompts free of secrets meanwhile (they are shown to every member anyway).

## Phase 6: Autonomous Delivery
Release orchestration, staging deployment and verification, approval policies, production deployment controls, release reports, multi-project execution.

Spec: [`docs/superpowers/specs/2026-10-11-phase6-autonomous-delivery-design.md`](superpowers/specs/2026-10-11-phase6-autonomous-delivery-design.md); ADRs 0015 (local environments, release image and deployment runtime), 0016 (release lifecycle and production approval policy), 0017 (fair multi-project scheduling and the deployment lane). In short:
1. A `release` task per project (after the technical plan, depending on every engineering task): versions from 0.1.0, candidates tagged `v<version>-rc.<n>`, the final tag on promotion; changelog from `AICO-Task:` trailers.
2. Release checks at the release commit (install, build, lint, test, audit), then a COPY-only release image built with no network and deployed by image id.
3. Local `staging` and `production` per project: hardened rootless Podman pods (app + platform gateway) on a per-environment internal network with no egress, behind a platform edge publishing `127.0.0.1:<port>` from `WORKER_ENV_PORT_RANGE`; blue/green switch, kept previous pod, automatic rollback; reconcile at worker start; image retention.
4. Staging verification before the switch (health, platform probes, template v3 smoke tests), then read-only Security release review and QA release verification; blocking findings become release defects, bounded fix rounds (default 1) create gated fix tasks and a new candidate.
5. Release policy (production approval risk_accepted (default) / always / never, approver role, separation of duties, freeze and UTC windows) and the `production_release` approval; production deploy, rollback, stop, start with one operation per environment.
6. Release report (JSON, Markdown on request, Viewer redaction), never sent to GitHub; fair job claims with per-project and per-organization caps and a separate `deployments` lane; Releases and Environments pages, release approval card, Release and Scheduling settings. UX spec next (`2026-10-11-phase6-ux.md`).

## GitHub repository connection follow-ups
Spec: [`docs/superpowers/specs/2026-10-11-github-repository-connection-design.md`](superpowers/specs/2026-10-11-github-repository-connection-design.md), ADR 0020.
- When PR #12 (MCP board import) lands, move the GitHub connection's encryption onto `@aico/credentials` (same `INTEGRATION_CREDENTIALS_KEY`); existing tokens re-encrypt on "Verify again".
- GitHub App installation (short-lived installation tokens, webhooks) behind the same connection row and `GitProvider` interface; GitHub Enterprise Server.
- Releases and environments for linked repositories (today release and deployment depend on the project template's runtime).
- Unlinking a ready repository, deleting and renaming branches from the UI, more than one repository per project.
- Taking over a branch whose protection was set by someone else (today it is refused rather than overwritten).
- The API's GitHub read limiter (120 per minute per organization) and the connect limiter are in memory, per API process.
- `packages/execution-sandbox/test/deploy.integration.test.ts` is flaky when several checkouts run it at once or the host is loaded (2026-10-11/12: 5 of 7 failed with `ECONNRESET` at the edge probe and 30 s edge timeouts, on this branch and on an untouched `feat/phase6-autonomous-delivery` worktree, then 7/7 on re-runs). It picks edge ports at random from a 40-port window (`20900 + random(40)`, `PORT_B = PORT_A + 50`), so concurrent runs collide, and it probes the edge once without waiting for it to accept connections. Allocate ports by binding port 0 (or a per-run lock file), wait for the edge with a bounded retry before the first assertion, and remove the test's own pods, edges and networks in `afterAll`. Stopped `aico-*` pods from real-run databases (`ai_company_realrun_*`) are kept on purpose for start and rollback; don't clean them up as test leftovers.
- `packages/git-provider/src/secrets.test.ts` "scans a 1 MB single line … under a second" fails under host load (1.3–1.9 s); give it a CPU-relative budget or move the timing check to a benchmark.
