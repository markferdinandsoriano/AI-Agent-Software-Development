# Architecture Overview

This describes the target architecture for all six phases and marks what exists today. Phase-specific decisions are recorded in `docs/decisions/`.

## System context

```text
Owner (browser)
   │  HTTPS (session cookie on the web origin)
   ▼
apps/web  ── Next.js: renders UI, runs Server Actions, forwards the session to the API
   │  HTTP (server-to-server, x-requested-with header)
   ▼
apps/api  ── Fastify: authentication, authorization, domain services, audit       [Phase 1]
   │
   ├── PostgreSQL (Prisma)                                                     [Phase 1]
   ├── apps/worker ── durable workflows + agent runs                           [Phase 2]
   │      ├── agent runtime → model transport (claude CLI; API reserved)        [Phase 2]
   │      ├── execution sandbox (rootless Podman per step, ADR 0010)            [Phase 4]
   │      ├── git provider (local bare repositories or GitHub, ADR 0011)       [Phase 4]
   │      │   per-organization GitHub connection, linked repositories, target
   │      │   branch, repository lane (link/retarget jobs, ADR 0020)
   │      └── quality gate: secret scan, lint, audit, Security/QA reviews,
   │          defects and remediation (ADRs 0012–0014)                        [Phase 5]
   │      └── delivery: release task, release image, local staging/production
   │          environments, deployments lane, fair scheduling (ADRs 0015–0017) [Phase 6]
   ├── artifact store (filesystem; s3 reserved, ADR 0009)                       [Phase 3]
   ├── SSE live updates (LISTEN/NOTIFY triggers, ADR 0008)                    [Phase 2B]
   └── worker integrations lane → remote MCP servers (ClickUp, …): tool sync,
       OAuth, board snapshot, ticket details; import → new project (ADR 0019)  [MCP]
```

## Modules and responsibilities

| Module | Responsibility | Status |
|---|---|---|
| `packages/shared` | API contract (Zod schemas, DTO types), domain constants (roles, model catalog, default departments), config diff | Phase 1 |
| `packages/database` | Prisma schema and migrations, integrity constraints (append-only audit, events, cost records and artifacts), live-event NOTIFY triggers and the `LISTEN` client, client factory, test DB and e2e artifact-directory reset | Phase 1–3 |
| `packages/ui` | Theme tokens and accessible primitives | Phase 1 |
| `apps/api` | Auth (sessions, signup, login, invitations), org-scoped CRUD for departments/agents/members, overview, audit log; projects, owner controls, approvals (project and technical plans), tasks, runs, usage, organization settings, SSE stream; artifacts (verified reads, Markdown export) and the handoff timeline; repositories, pull requests and check logs (read-only, from the database and the store) | Phase 1–4 |
| `apps/web` | Dashboard: overview, organization chart, agents, settings, invitation acceptance; projects, Task Board, Agent Activity, Approvals, Usage (subscription windows and API-equivalent cost; `/budget` redirects there since Phase 7), SSE proxy route | Phase 1–7 |
| `apps/worker` | Executes durable workflows and agent runs; the only process that calls model providers, runs git and runs sandboxes, and the only writer of artifacts and check logs; startup checks and sweeps (containers, workspaces); `artifacts:gc` | Phase 2–4 |
| `packages/orchestration` | Job queue, workflow state machine, dependency-aware scheduling, retries, timeouts, plan and technical-plan approvals, run limits and usage-window deferral; the engineering pipeline (workspace, guardrails, commit, checks, pull request, merge lease, squash merge); `control` subpath (pause, resume, cancel, retry, approval decisions) is the only part the API may import | Phase 2–4 |
| `packages/agent-runtime` | Runs one agent task: prompt assembly (including capped input artifacts), tool loop, structured output validation and acceptance checks, usage accounting | Phase 2–3 |
| `packages/artifact-store` | Content-addressed, write-once artifact storage behind `ArtifactStore` (`put`, sha256-verified `get`, `exists`); `filesystem` driver, `s3` reserved; orphan sweep for `artifacts:gc`. Node built-ins only | Phase 3 |
| `packages/agents/*` | Role definitions (instructions, tools, output schemas) for CEO, BA, PM, UI/UX, Eng Lead, FE, BE, Security, QA | Phases 2–5 |
| `packages/agent-tools` | Typed tools agents may call, each with permission checks and audit | Phase 2+ |
| `packages/execution-sandbox` | `SandboxRunner`: install, build and test of agent code in rootless Podman (read-only root, non-root user, no capabilities, no network for build and test, CPU/memory/process/time limits, image pinned by digest) or a fake; capped logs; container sweeps. Node built-ins only | Phase 4 |
| `packages/git-provider` | `GitProvider` (local bare repositories with a pre-receive hook; GitHub with a fine-grained token), hardened git workspaces with the git dir outside the agent's directory, diff guardrails, PR bodies, the versioned project template (`template/`, outside the monorepo's tooling). Node built-ins only | Phase 4 |
| `packages/observability` | OpenTelemetry tracing and structured logging shared by api and worker | Phase 2 |
| `packages/credentials` | AES-256-GCM secret box for credentials stored in the database (`INTEGRATION_CREDENTIALS_KEY`, versioned keys, AAD bound to purpose, organization and record). Node built-ins only | MCP (ADR 0019) |
| `packages/mcp-client` | Remote MCP sessions (Streamable HTTP, SSE fallback) behind an SSRF-guarded fetch (https only, resolved-address deny list with the connection pinned to the checked address, no cross-origin redirects, time and size caps); OAuth discovery, dynamic registration, PKCE exchange and refresh; a fake MCP and OAuth server for tests (`./testing`). Worker only | MCP (ADR 0019) |

## Dependency rules

- `apps/web` → `@aico/shared`, `@aico/ui`. Never the database. (`@aico/database` is a devDependency used only by the E2E reset script.)
- `apps/api` → `@aico/shared`, `@aico/database`, `@aico/orchestration/control` (control, approval and retry transitions it runs inside its own transactions) and `@aico/artifact-store` (read-only: it is given an `ArtifactReader` and never writes or creates the store root). It never imports `@aico/agent-runtime` or the orchestration root; an ESLint `no-restricted-imports` rule enforces this (Phase 2B), and `import-boundary.test.ts` asserts the store is allowed (Phase 3).
- `apps/worker` → `@aico/orchestration`, `@aico/agent-runtime`, `@aico/artifact-store`, `@aico/execution-sandbox`, `@aico/git-provider`, `@aico/mcp-client`, `@aico/credentials`, `@aico/database`, `@aico/shared`, `@aico/observability`.
- `@aico/orchestration` (root) → `@aico/agent-runtime`, `@aico/artifact-store`, `@aico/execution-sandbox`, `@aico/git-provider`, `@aico/database`, `@aico/shared`, `@aico/observability`. Its `control` subpath must not import any of the runtime, store, sandbox or git packages (`control-boundary.test.ts`).
- `@aico/artifact-store` and `@aico/execution-sandbox` depend on Node built-ins only, and `@aico/git-provider` on Node built-ins and `@aico/shared` (guardrail limits, secret rule ids) (`git-provider` uses `execution-sandbox` in a test only).
- `apps/api` never imports `@aico/mcp-client` (ESLint `no-restricted-imports`, `import-boundary.test.ts`): every MCP and OAuth request, including sign-in discovery and code exchange, runs in the worker's integrations lane (ADR 0019); the API encrypts submitted tokens with `@aico/credentials`, enqueues jobs and reads the board snapshot.
- `apps/api` never imports `@aico/execution-sandbox` or `@aico/git-provider` (ESLint `no-restricted-imports`, `import-boundary.test.ts`): only the worker runs git and podman; the API reads repository, pull request and check state from the database and logs from the store. One exception (ADR 0020): `@aico/git-provider/github` (credential encryption, the GitHub REST client and the compatibility check, no git or workspace code) for interactive GitHub calls — verify a token, list repositories and branches, create a branch. Every pipeline write (push, pull request, status, merge, protection, tag, release) stays in the worker (`github-entry-boundary.test.ts`).
- No package imports from `apps/*`.
- From Phase 2: only `apps/worker` talks to model providers and sandboxes; the API enqueues work and reads state.

## Data and security invariants

- Every domain row carries `organizationId`; every API query filters by the caller's active organization. Cross-organization IDs return 404. **Documented exception (Phase 7, ADR 0018):** `ProviderUsageWindow` is host-scoped, one row per (provider, window) for the worker host's CLI logins, with no organization id. Only the worker writes it (from what its own calls observed, newest observation wins); the API serves it read-only to Owners and Admins of each organization (`GET /usage/subscriptions`), and only for the providers that organization's agents use. It holds no account identifier, email, token, plan name or credit balance.
- Authorization is enforced in one place (`requireOrg(request, minimumRole)`), never only in the UI.
- State changes and their audit entries are written in the same transaction. The audit table rejects UPDATE/DELETE at the database level.
- Agent configurations are immutable versions; future agent runs will reference the exact version they executed with.
- Check-then-write invariants (unique department names per level, single CEO agent, last owner, sequential config versions) are serialized with row locks (`SELECT … FOR NO KEY UPDATE` on the organization and agent rows).
- The orchestrator (Phase 2) is the sole authority for task ownership and workflow transitions; agents propose, the orchestrator decides. Run limits (tokens per run, timeouts, run caps) and usage-window deferral are enforced by the orchestrator independently of agent output; there are no dollar limits (Phase 7, ADR 0018).
- Artifacts (Phase 3) are immutable: content lives in the store under a key built from ids only (`org/<org>/project/<project>/artifact/<id>.json`), the `Artifact` row holds its sha256 and is append-only (database triggers), and every read verifies the sha256 (a mismatch or missing object is never served: 500 `ARTIFACT_UNAVAILABLE`). The object is written before its row, so a failure leaves an orphan object (swept by `pnpm artifacts:gc` after 24 h), never a row without content.
- Engineering (Phase 4): agents only edit files in their run's workspace (CLI file tools, confined by policy); the orchestrator alone commits, pushes and merges, under diff guardrails (protected paths, symlinks, sizes) computed from git, never from the agent's claim. No agent-written code runs on the host: install, build and test run in rootless Podman. `main` changes only through the orchestrator's merge (local: compare-and-swap `update-ref`, pushes to `main` refused by a hook; GitHub: protected branch, required status `aico/checks`). Merges are serialized per repository by a lease, and every squash commit carries `AICO-Task: <taskId>` so a retry after a crash records the merge instead of repeating it. `CheckRun` rows are append-only; check logs live in the store (`check-log/<id>.log`, sha256-verified on read).
- Quality (Phase 5): a pull request merges only when its quality gate passes (ADR 0012): an in-house secret scan of the diff before anything is committed or pushed, install, build, lint (ESLint with a security plugin, inline disables ignored) and test in the sandbox, a dependency audit in a manifest-only container, and Security and QA reviews by read-only agents (`Read,Glob,Grep` in a clean export of the head; ADR 0013). The model reports findings; the orchestrator decides the verdict. Blocking findings become defects that go back to the coding agent for a bounded number of rounds, then to an owner decision (`quality_gate` approval). Findings never leave the app: GitHub sees gate names, statuses and counts only.
- GitHub credentials (ADR 0020): one fine-grained token per organization, encrypted with AES-256-GCM under `INTEGRATION_CREDENTIALS_KEY` with the organization id as additional authenticated data; never selected by API read paths, never returned, logged, audited or given to agents. The worker chooses the git provider per repository (the organization's connection, else `local`; no GitHub credential lives in the environment); a 401 from GitHub, or a missing permission found by "Verify again", marks the connection not working, while a 403 during an agent run fails only that run.
- Delivery (Phase 6): a project's release task reruns the gates at the release commit and builds a COPY-only image with no network; staging and production are hardened rootless Podman pods on per-environment internal networks with no egress and no host access, reachable only through a platform edge on `127.0.0.1` that strips platform cookies. Deploys switch blue/green after health, probes and smoke tests, with automatic rollback; production approval follows the organization's release policy. Deploy operations run on their own queue and worker lane, one per environment under a lease; job claims are fair across projects and organizations with per-project and per-organization caps.
- Repositories (ADR 0020): linking an existing GitHub repository and changing a project's target branch are `repository` jobs on their own `repositories` queue, run by the worker's repository lane (own claim, lease and reaper; a retarget holds the repository's merge lease). Coding and release runs wait while a repository is being checked or retargeted, for at most 15 minutes. Every pull request, merge and release uses the repository's target branch. Linked repositories are never provisioned from the template and have no releases or environments.
- Agent text is data everywhere: inert JSON inside `<handoff>` in prompts (including upstream artifacts), React text nodes in the web app, and fully escaped text in Markdown exports. Cross-artifact id references are checked by the orchestrator, not trusted from the model.

## Request flow (Phase 1)

1. The browser submits a form → Next.js Server Action validates with the shared Zod schema.
2. The action calls the API with the session cookie value, `x-requested-with`, and, only when `WEB_TRUST_PROXY=true`, the client IP in `x-forwarded-for` (overwritten, never appended).
3. Fastify hooks: CSRF/Origin check → session resolution (sliding expiry, active-organization fallback) → route Zod validation.
4. The route calls `requireOrg`, then a service that runs a transaction (lock → checks → write → audit).
5. The response is validated against the response schema, and the action revalidates the affected pages.

## Testing strategy

- Unit tests for pure logic (tokens, hashing, cycle detection, diff, parsing, navigation).
- API integration tests against a real PostgreSQL database (`ai_company_test`), including a cross-organization isolation sweep and a viewer write sweep (and, from Phase 3, a viewer read sweep of artifacts and handoffs).
- Orchestration integration tests run the planning chain on the fake transport with a temporary artifact store: write ordering, orphans, sha256 failures, input capping and reference checks; from Phase 4 the engineering flow on the fake transport, the local git provider and the fake sandbox (approvals, corrections, conflicts, crash recovery, cancel).
- Sandbox and git integration tests run the real rootless Podman driver (isolation flags, timeouts, aborts, no network, the project template) and real git (bare repositories, hooks, compare-and-swap merges); the Podman tests skip with a message where Podman is absent.
- Web component tests (jsdom) for interactive components (org tree keyboard navigation, dialogs, forms).
- Playwright end-to-end tests for the Phase 1 acceptance flow, invitations, navigation/theme, and mobile, with axe WCAG A/AA scans.
