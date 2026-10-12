# Phase 4 — Autonomous Engineering: Design Spec

**Date:** 2026-10-10
**Branch:** `feat/phase4-autonomous-engineering` (stacked on `feat/phase3-autonomous-planning`)
**Scope:** Phase 4 in `docs/backlog.md`: isolated execution sandboxes, Git hosting integration (repositories, branches, pushes, pull requests, CI status, branch protection), UI/UX, frontend and backend agents, build and test execution, Repositories page.
**Decision mode:** Owner asked for Phases 2–6 end to end without waiting ("follow what you recommend"). Choices are recommendations recorded as assumptions; ADRs 0010 and 0011 hold the reasoning. The owner chose rootless Podman for sandboxes and "a throwaway GitHub sandbox repo + local environments" for Phases 4–6.

## Goal and acceptance

The engineering tasks the Engineering Lead planned in Phase 3 are implemented by AI agents as real code in a real repository, built and tested in isolation, delivered as pull requests, and merged only when checks pass.

**Acceptance:** after the plan and technical-plan approvals, the UI/UX agent writes a design specification artifact; frontend and backend agents each work a task on its own branch, editing only that task's workspace; the orchestrator commits their changes, runs install, build and tests in a locked-down Podman container, opens a pull request with the results as its check, and merges it into `main` when the check passes and dependencies are merged. Dependent tasks start from the updated `main`. The Repositories page shows the repository, branches, pull requests, checks and merge state.

**Success criteria**

1. A coding agent can only read and write inside its task workspace and has no shell, network tools or MCP servers (CLI policy, verified by probe and by a test against the transport's arguments).
2. No agent-authored code runs outside a container that has no network (build, test), a read-only root filesystem, a non-root user, no capabilities, `no-new-privileges`, and CPU, memory, process-count and wall-clock limits.
3. Every change reaches `main` only through a pull request whose checks passed; direct pushes to `main` are refused (local provider) or blocked by branch protection (GitHub provider).
4. Diff guardrails reject changes to protected paths (`.github/**`, `.git/**`, dependency manifests and lockfiles) and oversize diffs before any check runs; the agent gets one corrective attempt with the reasons.
5. The full engineering flow passes end to end on the fake transport with the local Git provider and a stubbed sandbox runner in e2e; integration tests run the real Podman runner; one manual run uses the real `claude` CLI, real Podman and the GitHub provider against a throwaway repository.
6. All gates pass.

## Out of scope

Security and QA agents and quality gates beyond build and test (Phase 5), deployments (Phase 6), agents adding dependencies (Phase 5+ with a dependency-review gate), multi-repository projects, GitHub App installation flows (a fine-grained token is used; the interface allows an App later), merge queues, human code review in the UI.

## Key decisions

| Decision | Choice |
|---|---|
| Coding agent confinement | `claude -p` with `--tools Read,Write,Edit,Glob,Grep`, `--permission-mode acceptEdits`, cwd = the task workspace, no `--add-dir`, `--strict-mcp-config`, `--setting-sources ""`, allowlisted env. Probe 2026-10-10: writes inside the workspace succeed; reads and writes outside are denied (`permission_denials`); no shell tool exists. Policy-level confinement, so all execution is in Podman (ADR 0010). |
| Sandbox | `packages/execution-sandbox` with a `SandboxRunner` interface; `podman` driver (rootless) and `fake` driver (tests/e2e). Steps: `install` (network allowed, `npm ci --ignore-scripts`, no secrets, 5 min), `build` and `test` (`--network=none`, 5 min each). Common flags: `--read-only`, tmpfs `/tmp`, workspace bind-mounted, `--user 1000:1000`, `--cap-drop=all`, `--security-opt no-new-privileges`, `--memory=1g`, `--cpus=2`, `--pids-limit=512`, image `docker.io/library/node:24-alpine` pinned by digest at worker start. |
| Git hosting | `packages/git-provider` with a `GitProvider` interface; `local` driver (bare repositories under `.data/repos`, default, used by tests and e2e) and `github` driver (fine-grained token `GITHUB_TOKEN`, repository per project under `GITHUB_OWNER`, REST API) (ADR 0011). |
| Project template | Every project repository starts from one template committed by the orchestrator: npm workspaces, TypeScript, `api/` (Fastify), `web/` (Vite + React), Vitest, a lockfile, and a CI workflow for the GitHub driver. Agents may not change dependency manifests or lockfiles in Phase 4. |
| Engineering start | New approval kind `technical_plan`: after the Engineering Lead's artifact, engineering tasks wait in `awaiting_approval` until the owner approves (reject cancels them). Uses the 2B approval machinery. |
| Runnable roles | Adds UI_UX (design spec artifact, planning-like), FRONTEND and BACKEND (coding). SECURITY and QA stay blocked until Phase 5. |
| Merge policy | Orchestrator merges a task's pull request (squash) when its sandbox check passed, its dependencies are merged and the branch is up to date with `main` (rebase by the orchestrator; a conflict reruns the task from fresh `main` as a new attempt). Merges are serialized per repository. |

## Data model

- **Repository** — `id`, `organizationId`, `projectId` (unique), `provider` (`local | github`), `name`, `defaultBranch`, `externalUrl?`, `createdAt`.
- **PullRequest** — `id`, `organizationId`, `repositoryId`, `taskId`, `number`, `branch`, `title`, `status` (`open | merged | closed`), `headSha`, `mergedSha?`, `externalUrl?`, `createdAt`, `mergedAt?`.
- **CheckRun** — append-only: `id`, `organizationId`, `pullRequestId`, `runId`, `headSha`, `step` (`install | build | test`), `status` (`passed | failed | timed_out | error`), `durationMs`, `exitCode?`, `logKey` (artifact store object holding the capped log), `summary`.
- **Artifact kind** gains `design_spec` and `code_change` (the agent's structured summary + diff stats; the diff itself lives in Git).
- **Task** gains `branch?`, `pullRequestId?`.
- **Approval kind** gains `technical_plan`.
- **TaskBlockedReason** — FRONTEND, BACKEND and UI_UX no longer use `_phase_4` for new rows.

## Agent outputs

- **`ui_ux.design_spec` v1** — `{ summary, principles[], screens[{ id: SC-n, name, purpose, layout, components[], states[], storyIds[] }], components[{ name, purpose, variants[] }], accessibility[], openQuestions[] }`; `storyIds` must exist in the backlog input.
- **`engineer.code_change` v1** (FRONTEND, BACKEND) — `{ summary, approach, testsAdded[], followUps[] }`. The files changed are taken from the workspace diff, never from the agent's claim; the summary must name at least one test file when the task has acceptance criteria.

## Engineering run (FRONTEND / BACKEND)

1. **Prepare:** clone the project repository at the current `main` into a fresh workspace (`.data/workspaces/<runId>`), create branch `task/<delegationKey>-<attempt>`.
2. **Agent:** CLI with file tools in that workspace; the prompt carries the task, acceptance criteria, trace ids, the design spec and technical plan (as in Phase 3 inputs), and the repository's file list (paths only, capped).
3. **Guardrails:** compute the diff; reject protected paths, symlinks, files > 1 MB, more than 60 files, or more than 400 KB of changes; reject an empty diff. A rejection gets one corrective call with the reasons; a second rejection fails the run (`validation_error`).
4. **Commit and checks:** the orchestrator commits as `AI Company Bot`, then runs `install`, `build`, `test` in the sandbox. Logs are capped (256 KB per step) and stored as artifacts. A failing step gives the agent one corrective call with the tail of the log; a second failure fails the run (retryable through the existing retry rules).
5. **Pull request:** push the branch and open a pull request whose body lists the task, trace ids, the agent's summary, and the check results; record CheckRuns; on the GitHub driver also publish a commit status `aico/checks`.
6. **Merge:** when the checks passed and all dependency tasks are merged: lock the repository, rebase on `main`, rerun `test` if `main` moved, squash-merge, record the merge, mark the task succeeded. Dependent tasks are enqueued from the new `main`.

Cancellation and pause from 2B apply: a cancelled run stops the CLI or the container (`podman kill`), and its workspace is deleted. Workspaces are always deleted after the run; the repository is the record.

## API additions

| Route | Role | Notes |
|---|---|---|
| `GET /repositories` | VIEWER | one per project; provider, name, URL, default branch, open/merged PR counts |
| `GET /repositories/:id` | VIEWER | branches (from PRs), pull requests with check summaries |
| `GET /pull-requests/:id` | VIEWER | PR detail: task, branch, diff stats, check runs, merge state, external URL |
| `GET /check-runs/:id/log` | VIEWER | capped log text (`text/plain`, `nosniff`, attachment) |

All new routes join the isolation and viewer sweeps. The technical-plan approval reuses `/approvals`.

## Web

- **Repositories** (`/repositories`): list; detail with pull requests (status, checks, task link, external link), branch list. **Pull request** page with check steps (status, duration, log download), diff stats by file, merge state, and the agent's summary (text only, with the AI caveat).
- **Project detail:** per engineering task — branch, PR link, check status, merge state; the technical-plan approval card on Approvals and the project page.
- **Design spec** renders on the Artifacts page like the other kinds.
- Nav: Repositories becomes available; no placeholder sections remain except those owned by Phases 5–6 (none in the nav today).

## Security

- Coding agent confinement (above) plus Podman isolation; the worker never executes repository code on the host.
- Install step has network but no credentials or tokens in the container, `--ignore-scripts`, and runs against a lockfile the agent cannot change.
- Git: the orchestrator alone commits, pushes and merges; agents never see tokens; the GitHub token is read from the worker's env only and never logged; the API never holds it.
- Diff guardrails and protected paths stop workflow and dependency tampering; repository paths are validated against traversal and symlinks before commit.
- Logs and PR bodies contain agent text and tool output: rendered as text, size-capped, served with `nosniff`.

## Testing

- Unit: guardrails (paths, sizes, symlinks), branch naming, PR body rendering, merge-readiness rules, Podman argument builder (every isolation flag present), GitHub driver request shapes (mocked fetch).
- Integration: local Git provider end to end (clone, branch, commit, push, PR, rebase, squash-merge, refused direct push to `main`); the Podman runner against a tiny fixture repository (install with lockfile, build, test pass and fail, timeout kill, no network in build/test); the full engineering flow on the fake transport + local provider + fake runner; API routes with isolation and viewer sweeps.
- E2E: plan approval → technical-plan approval → design spec → FE and BE PRs open, checks pass (fake runner), merged in dependency order → Repositories and PR pages; axe on new pages; mobile PR page.
- Manual: one real run — `claude-cli` (haiku), real Podman, GitHub driver against a throwaway repository — cost, duration and PR links recorded.

## Assumptions

1. Rootless Podman on the worker host; image pulled once at worker start and pinned by digest.
2. One fixed project template; agents cannot add dependencies in Phase 4.
3. Install needs the npm registry, so that step has network; build and test never do.
4. Auto-merge on green checks is acceptable in Phase 4; Phase 5 adds security and QA gates before merge, Phase 6 adds release approvals.
5. The GitHub driver uses a fine-grained personal access token scoped to the throwaway owner; a GitHub App is a later change behind the same interface.
6. SECURITY and QA engineering tasks stay blocked until Phase 5.
