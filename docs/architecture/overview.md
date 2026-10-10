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
   │      ├── execution sandbox (isolated per task)                            [Phase 4]
   │      └── GitHub App (branches, PRs, CI status)                            [Phase 4]
   ├── artifact store (filesystem; s3 reserved, ADR 0009)                       [Phase 3]
   └── SSE live updates (LISTEN/NOTIFY triggers, ADR 0008)                    [Phase 2B]
```

## Modules and responsibilities

| Module | Responsibility | Status |
|---|---|---|
| `packages/shared` | API contract (Zod schemas, DTO types), domain constants (roles, model catalog, default departments), config diff | Phase 1 |
| `packages/database` | Prisma schema and migrations, integrity constraints (append-only audit, events, cost records and artifacts), live-event NOTIFY triggers and the `LISTEN` client, client factory, test DB and e2e artifact-directory reset | Phase 1–3 |
| `packages/ui` | Theme tokens and accessible primitives | Phase 1 |
| `apps/api` | Auth (sessions, signup, login, invitations), org-scoped CRUD for departments/agents/members, overview, audit log; projects, owner controls, approvals, tasks, runs, usage, organization settings, SSE stream; artifacts (verified reads, Markdown export) and the handoff timeline | Phase 1–3 |
| `apps/web` | Dashboard: overview, organization chart, agents, settings, invitation acceptance; projects, Task Board, Agent Activity, Approvals, Budget and Usage, SSE proxy route | Phase 1–2B |
| `apps/worker` | Executes durable workflows and agent runs; the only process that calls model providers and the only writer of artifacts; `artifacts:gc` | Phase 2–3 |
| `packages/orchestration` | Job queue, workflow state machine, dependency-aware scheduling, retries, timeouts, plan approvals, budget enforcement; `control` subpath (pause, resume, cancel, retry, approval decisions) is the only part the API may import | Phase 2 |
| `packages/agent-runtime` | Runs one agent task: prompt assembly (including capped input artifacts), tool loop, structured output validation and acceptance checks, usage accounting | Phase 2–3 |
| `packages/artifact-store` | Content-addressed, write-once artifact storage behind `ArtifactStore` (`put`, sha256-verified `get`, `exists`); `filesystem` driver, `s3` reserved; orphan sweep for `artifacts:gc`. Node built-ins only | Phase 3 |
| `packages/agents/*` | Role definitions (instructions, tools, output schemas) for CEO, BA, PM, UI/UX, Eng Lead, FE, BE, Security, QA | Phases 2–5 |
| `packages/agent-tools` | Typed tools agents may call, each with permission checks and audit | Phase 2+ |
| `packages/execution-sandbox` | Isolated workspaces for generated code: no privileged containers, restricted network, resource limits | Phase 4 |
| `packages/observability` | OpenTelemetry tracing and structured logging shared by api and worker | Phase 2 |

## Dependency rules

- `apps/web` → `@aico/shared`, `@aico/ui`. Never the database. (`@aico/database` is a devDependency used only by the E2E reset script.)
- `apps/api` → `@aico/shared`, `@aico/database`, `@aico/orchestration/control` (control, approval and retry transitions it runs inside its own transactions) and `@aico/artifact-store` (read-only: it is given an `ArtifactReader` and never writes or creates the store root). It never imports `@aico/agent-runtime` or the orchestration root; an ESLint `no-restricted-imports` rule enforces this (Phase 2B), and `import-boundary.test.ts` asserts the store is allowed (Phase 3).
- `apps/worker` → `@aico/orchestration`, `@aico/agent-runtime`, `@aico/artifact-store`, `@aico/database`, `@aico/shared`, `@aico/observability`.
- `@aico/orchestration` (root) → `@aico/agent-runtime`, `@aico/artifact-store`, `@aico/database`, `@aico/shared`, `@aico/observability`. Its `control` subpath must not import `@aico/agent-runtime` or `@aico/artifact-store` (`control-boundary.test.ts`).
- `@aico/artifact-store` depends on Node built-ins only.
- No package imports from `apps/*`.
- From Phase 2: only `apps/worker` talks to model providers and sandboxes; the API enqueues work and reads state.

## Data and security invariants

- Every domain row carries `organizationId`; every API query filters by the caller's active organization. Cross-organization IDs return 404.
- Authorization is enforced in one place (`requireOrg(request, minimumRole)`), never only in the UI.
- State changes and their audit entries are written in the same transaction. The audit table rejects UPDATE/DELETE at the database level.
- Agent configurations are immutable versions; future agent runs will reference the exact version they executed with.
- Check-then-write invariants (unique department names per level, single CEO agent, last owner, sequential config versions) are serialized with row locks (`SELECT … FOR NO KEY UPDATE` on the organization and agent rows).
- The orchestrator (Phase 2) is the sole authority for task ownership and workflow transitions; agents propose, the orchestrator decides. Budget limits are enforced by the orchestrator independently of agent output.
- Artifacts (Phase 3) are immutable: content lives in the store under a key built from ids only (`org/<org>/project/<project>/artifact/<id>.json`), the `Artifact` row holds its sha256 and is append-only (database triggers), and every read verifies the sha256 (a mismatch or missing object is never served: 500 `ARTIFACT_UNAVAILABLE`). The object is written before its row, so a failure leaves an orphan object (swept by `pnpm artifacts:gc` after 24 h), never a row without content.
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
- Orchestration integration tests run the planning chain on the fake transport with a temporary artifact store: write ordering, orphans, sha256 failures, input capping and reference checks.
- Web component tests (jsdom) for interactive components (org tree keyboard navigation, dialogs, forms).
- Playwright end-to-end tests for the Phase 1 acceptance flow, invitations, navigation/theme, and mobile, with axe WCAG A/AA scans.
