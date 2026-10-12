# MCP Connections and Task Board Import: Requirements Analysis

**Date:** 2026-10-11 · **Branch:** `feat/mcp-board-import` (REVIEW_BASE=`feat/phase6-autonomous-delivery`) · **Analyst:** requirements-analyst
**Inputs:** spec `docs/superpowers/specs/2026-10-11-mcp-board-import-design.md`, ADR `docs/decisions/0019-mcp-connections-and-integrations-lane.md`, plan `docs/superpowers/plans/2026-10-11-mcp-board-import.md` (14 tasks), verified against the code on this branch.

---

## 0. Status

**READY WITH ASSUMPTIONS.** Every critical business decision was made by the owner (2026-10-11) or delegated ("follow what you recommend"). The open points are recorded as labelled assumptions (A-1…A-16) and are passed into every brief. **33 spec/plan corrections** (C-1…C-33, section 15.4) must be applied before implementation; four of them change behaviour the owner will see (C-1 roles, C-2 brief cap, C-4/C-5 OAuth callback, C-6 idempotency key transport).

## 1. Goal

- **Literal ask:** "connect to other task board where I can import other tasks board and add an mcp in the sidebar where we can use it" (screenshot: empty Task Board, "No tasks yet — Tasks appear here when the CEO agent plans a project. [New project]").
- **OBJ-1:** So that an Owner or Admin can turn tickets that already exist in ClickUp, Linear, Jira or GitHub Issues into work for the AI organization, without retyping them as a project brief.
- **OBJ-2:** So that the organization has one place (sidebar *MCP Servers*) to connect, check and manage remote MCP servers, which later sub-projects reuse for agent tools.
- **OBJ-3:** Neither objective weakens existing invariants: secrets never leak, only the worker calls out, org isolation, audit in the same transaction, agent input is data (`docs/architecture/overview.md:61-71`).

## 2. Evidence and current behaviour

| Area | Current behaviour (cited) |
|---|---|
| Task Board empty state | `apps/web/src/app/(app)/tasks/page.tsx:62-82`: "No tasks yet", ADMIN+ sees one action *New project* → `/projects/new`. Header is `PageHeader` with an `actions` prop available (`apps/web/src/components/states/page-header.tsx:4-10`). |
| Sidebar | `apps/web/src/lib/navigation.ts:29-89` `NAV_ITEMS`; `NavItem` requires `href, slug, label, icon, availableInPhase, summary` (`:19-27`). *Task Board* at `:33`. No MCP entry. |
| Project creation | `apps/api/src/modules/projects/service.ts:154-218` `createProject`: `lockOrganization` → enabled CEO agent or 409 `NO_CEO_AGENT` → open-project cap (`MAX_ACTIVE_PROJECTS_PER_ORGANIZATION = 5`, `packages/shared/src/orchestration.ts:278`) or 409 `TOO_MANY_ACTIVE_PROJECTS` → `Project` → root CEO `Task` (objective = brief) → `Job{kind:run_task, queue:orchestration, projectId, idempotencyKey: taskIdempotencyKey(task)}` → audit `project.created` → `loadDetail`. Route `POST /api/v1/projects` ADMIN (`routes.ts:30-32`). |
| Brief limits | `PROJECT_BRIEF_MAX_LENGTH = 20_000` chars, `PROJECT_NAME_MAX_LENGTH = 120`, trimmed, NUL refused (`packages/shared/src/schemas/projects.ts:36-47`). |
| Brief reach | Every non-root task's handoff carries `projectBrief: task.project.brief` (`packages/orchestration/src/orchestrator.ts:1173`); handoffs enter prompts as inert JSON inside `<handoff>` with `<` escaped (`packages/agent-runtime/src/prompt.ts:7,232-245`). |
| Roles | `OWNER, ADMIN, VIEWER` only (`packages/shared/src/roles.ts:1`); `requireOrg(request, minimumRole)` (`apps/api/src/plugins/auth.ts:33-44`). There is **no "Member" role**. |
| Error codes | Closed uppercase enum `ERROR_CODES` (`packages/shared/src/schemas/common.ts:3-48`), e.g. `NOT_FOUND`, `CONFLICT`, `VALIDATION_FAILED`, `SERVICE_UNAVAILABLE`. No 422 in the API. |
| Audit | `AUDIT_ACTIONS` object (`packages/shared/src/schemas/audit.ts:4-52`), `AUDIT_TARGET_TYPES` (`:57-73`), `recordAudit` (`apps/api/src/lib/audit.ts:14`), Viewer metadata allowlist (`apps/api/src/lib/audit.ts:36-53`), web wording `describeAuditEntry` with `default: Unknown action` (`apps/web/src/lib/format.ts:89-200`). Worker-side audit writes use `tx.auditLog.create` (`packages/orchestration/src/deployments/lane.ts:268`). |
| Job queue | `Job.kind` enum `run_task | deploy` (`packages/database/prisma/schema.prisma:229-232`), `idempotencyKey @unique`, `projectId` nullable (`:747-777`). `claimJobs` already filters `kind = 'run_task'` (`packages/orchestration/src/queue.ts:127`), `claimDeployJobs` `kind = 'deploy'` (`:201`). `expiredLeaseJobIds(queue)` (`:312`). |
| Lanes | `DeploymentLane` is in `packages/orchestration/src/deployments/lane.ts` (claim, process, `reapExpiredLeases` `:80,93,178`, `renewDeployLease`). Worker wires it in `apps/worker/src/main.ts` (construct, `start`, `Promise.all([worker.stop(), lane.stop()])`). Pool `workerPoolSize = WORKER_CONCURRENCY + WORKER_DEPLOY_CONCURRENCY + 4` (`apps/worker/src/env.ts:265`, ADR 0017:31). |
| Worker env / bundle | `apps/worker/src/env.ts` has no `WEB_ORIGIN`; dotenv loaded unless `WORKER_SKIP_DOTENV` (`main.ts:16-17`). tsup bundles `@aico/*`, third-party deps must be listed in `apps/worker/package.json` (`apps/worker/tsup.config.ts:11-14`). |
| API env / logging | `apps/api/src/env.ts` (`WEB_ORIGIN` required). Fastify logger redacts cookie/authorization headers and logs only method + query-stripped URL (`apps/api/src/app.ts:90-108`); worker pino redacts `REDACTED_FIELDS` (`packages/observability/src/index.ts:10`). |
| CSRF | Non-GET requests need the client header and same Origin; GET/HEAD/OPTIONS skip (`apps/api/src/plugins/csrf.ts:5-18`). Session cookie `SameSite=Lax` (`apps/api/src/modules/auth/cookies.ts:8`). |
| Web routing guard | `apps/web/src/proxy.ts`: no session → `/api/*` gets 401 JSON (`:28`), other paths redirect to `/login?next=<path+search>` (`:34-36`). |
| SSE | `LIVE_EVENT_TYPES` + `liveEventSchema` (`packages/shared/src/schemas/events.ts:9-37,61-98`); hub drops unknown types and strips unknown fields (`apps/api/src/modules/events/hub.ts:179`); web controller listens to every `LIVE_EVENT_TYPES` (`apps/web/src/lib/live/controller.ts:169`); pages subscribe via `useLiveEvents(scope, target)` / `LiveRegion scope=…` with `liveFilter` (`apps/web/src/lib/live/announcements.ts:8-40,67`). |
| API → web transport | `apiSend(method, path, body, schema)` has no custom headers (`apps/web/src/lib/api/client.ts:23-30`). |
| Isolation tests | `apps/api/src/isolation.test.ts` is a scenario test (one `it` per phase), not a route table. |
| ESLint boundary | `no-restricted-imports` in `apps/api/eslint.config.js:15`; asserted by `apps/api/src/import-boundary.test.ts`. |
| e2e | `apps/web/playwright.config.ts`: no `globalSetup`; three `webServer` entries (api 4100, worker 4200, web 3100 with `NODE_ENV=production`, `:100`), each with explicit env; `pnpm e2e` builds api/worker, builds web, resets the e2e DB (`apps/web/package.json:12`). |
| Credentials today | No user-supplied credential is stored anywhere on this branch. ADR 0018 (parallel branch) defines `GIT_CREDENTIALS_KEY`, AAD = `organizationId`, in `packages/git-provider/src/credentials.ts`. |

**Gap (the scope):** no MCP client, no credential storage, no integrations queue, no board snapshot, no import route, no `/mcp` pages, no import flow, no source provenance on projects.

## 3. Lens findings

- **Business analyst.** Actors: Owner, Admin (manage and import), Viewer (read-only), the worker (system actor for sync and OAuth exchange), external MCP servers and authorization servers. Before: owner retypes tickets into a brief. After: connect once → pick board → select ≤ 50 tickets → review generated brief → one project → unchanged pipeline (plan approval gate still applies). Disagreement with literal ask: "use it" in the sidebar implies agents use MCP tools; that is sub-project 3 (owner decision 7), so the sidebar page in this scope shows tools read-only and says agents use them later.
- **Business consultant.** Value: removes manual re-entry and transcription errors; keeps traceability to the source ticket. Smallest valuable scope: bearer-token ClickUp import (MUST); OAuth and the other three providers are SHOULD-level value but the owner chose them, so they stay MUST/SHOULD as listed. Better outcome than literal: imported tickets are linked back (provenance chip), so the owner can see which external tickets a project covers.
- **Data analyst.** Success signals: count of `project.imported` audit rows; per-import `itemCount`; connection status distribution; board `syncStatus` and `itemCount`. Definitions: *tool count* = rows in `McpTool` for the connection; *board item count* = items with `removedAt IS NULL` after the last sync; *Synced N min ago* = `now − ExternalBoard.lastSyncedAt` in the viewer's locale; *updated* = `externalUpdatedAt` (source time, UTC stored, rendered local); empty = "No tickets on this board"; zero tools = "This server lists no tools". Items sorted `externalUpdatedAt DESC NULLS LAST, id DESC`.
- **Data scientist.** Not applicable: provider detection is a deterministic tool-name rule; nothing ranks, scores or predicts; no model call anywhere in this feature.
- **Data engineer.** Source of truth: PostgreSQL. External data is a snapshot (not authoritative), refreshed on demand. Every domain row needs `organizationId` (`overview.md:61`): add it to `McpTool` and `ProjectImportItem` (C-25). Volumes per org: ≤ 20 connections, ≤ 500 tools each, ≤ 50 boards each, ≤ 1,000 items per board sync → worst case 1,000,000 item rows per org; list endpoints must paginate. Writes: secret writes are transactional with audit; worker refresh under `SELECT … FOR UPDATE` on the connection; import is one transaction under the organization lock. Migration: new tables and enums only, no backfill; follow the enum-values split precedent (C-26). External strings must be stripped of `\u0000` (PostgreSQL `text` rejects it; the brief schema refuses it, `projects.ts:46`).
- **Solutions architect.** Fits: new `packages/credentials` (Node built-ins), new `packages/mcp-client` (worker only), new `apps/worker/src/integrations` and `apps/worker/src/boards`, new `apps/api/src/modules/integrations`, contract `packages/shared/src/integrations.ts`, web pages under `(app)/mcp` and `(app)/tasks/import`. Reuse: `createProject` transaction (extracted), queue helpers (`finishJob`, `requeueJob`, `expiredLeaseJobIds`, `lockJob`), backoff, NOTIFY pattern, `useLiveEvents`, `EmptyState`, `PageHeader`, `apiSend`. Boundaries crossed: web → API → DB; worker → external HTTPS (new egress surface). Recommended direction: the plan's approach A, with the corrections in 15.4. Phasing: post-Phase-6 feature; agent tool grants are the next sub-project.

## 4. Actors and permissions

| Capability | Owner | Admin | Viewer | Other org | Unauthenticated |
|---|---|---|---|---|---|
| See *MCP Servers* nav, list, detail, tools, boards, items | yes | yes | yes (full URL hidden, host shown; no `authorizeUrl`) | 404 | redirect to login / 401 |
| Add / rename / replace token / sign in again / test / disable / enable / override provider / delete | yes | yes | 403 | 404 | 401 |
| Complete OAuth callback | only the admin who started it, same active org | same | no | fails | fails (redirect `/mcp?oauth=failed`) |
| Refresh a board | yes | yes | 403 | 404 | 401 |
| Preview / create an import | yes | yes | 403 | 404 | 401 |
| See source chip and card icon | yes | yes | yes | n/a | n/a |

Pattern: `requireOrg(request)` for reads, `requireOrg(request, 'ADMIN')` for mutations (`apps/api/src/plugins/auth.ts:33`, e.g. `projects/routes.ts:30`); web hides controls with `canManage(role)` (`apps/web/src/lib/permissions.ts`).

## 5. Requirements

Source codes: **U** = owner's words/decisions (2026-10-11), **S** = spec, **P** = plan, **E** = existing behaviour, **R** = rule source, **A** = assumed (see section 17).

### Connections

| ID | Requirement | Pri | Source |
|---|---|---|---|
| REQ-1 | Sidebar entry `{ href:'/mcp', slug:'mcp', label:'MCP Servers', icon: Plug, availableInPhase:null }` placed directly after *Task Board*, visible to every role; `/mcp/*` marks it active. | MUST | U, S, E `navigation.ts:19-33` |
| REQ-2 | `/mcp` lists the organization's connections: name, host, provider label, status as text (not colour only), tool count, last checked time; empty state explains MCP in one sentence and shows the presets (ADMIN sees *Add server*). | MUST | S |
| REQ-3 | ADMIN+ adds a **bearer** connection: name 1–60 chars trimmed, unique per org (case-sensitive as stored); URL `https:` only, ≤ 2,000 chars, no userinfo, no fragment; token 8–4,000 chars. The token is encrypted (REQ-35); status `connecting`; one tool-sync job is enqueued; response 201 with the connection DTO (`hasSecret:true`, `secretLast4` = last 4 chars when token ≥ 8, never the token). | MUST | U, S |
| REQ-4 | ADMIN+ adds an **OAuth** connection, optionally with a pre-registered client id (≤ 500) and client secret (≤ 4,000, encrypted). Status `pending_auth`; a discovery job is enqueued; when discovery finishes, the initiating admin sees *Continue to sign in* with the authorization host shown; other users see "Waiting for <admin name> to sign in". | MUST | U, S, A-1 |
| REQ-5 | The OAuth callback succeeds only when: `state` hash matches a connection of the caller's **active** organization, `state` is unexpired (10 min), unused, and the caller is the admin who started it. On success the code is stored encrypted, state is invalidated, an exchange job is enqueued, the browser lands on `/mcp/<id>`. Any failure (mismatch, expiry, reuse, other user, provider `error=` such as `access_denied`, no session) lands on `/mcp?oauth=failed` with no detail and enqueues nothing; a provider `error` with a valid state also sets the connection to `error` / `oauth_denied` and clears the state. | MUST | S, C-4, C-5 |
| REQ-6 | The worker's tool sync calls `initialize` and `tools/list` (all pages, cap 500), replaces the connection's `McpTool` rows in one transaction, stores `serverName`/`serverVersion`, sets `status` `connected` (detail null) or `error` with a `statusDetail` code from a fixed set (`auth_rejected`, `auth_expired`, `oauth_denied`, `unreachable`, `timeout`, `blocked_address`, `protocol_error`, `too_large`, `key_unavailable`) plus fixed human text, sets `lastCheckedAt`, and sets `boardProvider` from detection unless `boardProviderSetByAdmin`. | MUST | S |
| REQ-7 | `/mcp/[id]` shows header (name, host, status, provider, last checked), *Tools* (name, title, description ≤ 300 chars shown, read-only/write badge from `readOnlyHint`/`destructiveHint`, input schema on expand), *Boards* (name, path, item count, synced time, sync status, *Import from this board* for ADMIN+). | MUST | S |
| REQ-8 | *Test connection* (ADMIN+) enqueues a tool sync; 409 `CONFLICT` (`details.reason='connection_disabled'`) when disabled. | MUST | S |
| REQ-9 | *Replace token* (bearer, ADMIN+) re-encrypts, increments `credentialRevision`, sets `connecting`, enqueues tool sync. *Sign in again* (OAuth, ADMIN+) creates a new state, sets `pending_auth`, enqueues discovery. Token field refused for OAuth (400). | MUST | S |
| REQ-10 | *Disable* (ADMIN+) sets `disabled`; the worker never contacts a disabled connection and drops its pending jobs as `done`. *Enable* sets `connecting` and enqueues a tool sync. | MUST | S |
| REQ-11 | *Rename* and *board provider override* (ADMIN+). Setting a provider other than `none` is refused (409 `CONFLICT`, `details.reason='provider_tools_missing'`) unless all the adapter's required tools are in the stored tool list. A provider change deletes the connection's boards and items (imports keep their snapshots) and, when the new provider is not `none`, enqueues board discovery. | SHOULD | S, A-9 |
| REQ-12 | *Delete* (ADMIN+, typed-name confirmation in the UI) removes the connection, its tools, boards and items, and pending jobs are dropped by the worker; `ProjectImport.connectionId` becomes null; imported projects keep their source list. | MUST | S |
| REQ-13 | At most 20 connections per organization; the 21st → 409 `CONFLICT` (`details.reason='connection_limit', limit:20`). Duplicate name → 409 `CONFLICT` (`details.reason='name_taken'`). Check-then-write serialized by the organization lock. | MUST | S, R `overview.md:64` |
| REQ-14 | Connection status and board sync status update on open pages without reload (SSE, ADR 0008); events carry ids and status only. | MUST | S |
| REQ-15 | OAuth access tokens are refreshed when `expiresAt − now < 60 s`, under a row lock, re-reading the secret after the lock so concurrent jobs refresh once; refresh failure → `error` / `auth_expired` (UI *Sign in again*). | MUST | S |
| REQ-16 | A daily re-check enqueues one tool sync for each `connected` connection whose `lastCheckedAt` is older than 24 h. | SHOULD | S, P |

### Boards and items

| ID | Requirement | Pri | Source |
|---|---|---|---|
| REQ-17 | After a successful tool sync with a provider other than `none`, the worker discovers boards (≤ 50 per connection) and upserts them by `(connectionId, externalId)`; boards no longer returned are deleted (their items cascade; `ProjectImportItem.externalItemId` set null). | MUST | S, A-10 |
| REQ-18 | Item sync runs on *Refresh from <provider>* (ADMIN+) and automatically when an ADMIN+ opens a board in the picker whose `lastSyncedAt` is null or older than 15 min (triggered by the client calling the sync mutation, not by a GET). It pages `listItems` until done or 1,000 items, upserts, sets `removedAt` on items not seen **only when the sync completed under the cap**, clears `removedAt` on items seen again, sets `itemCount`, `syncStatus` `ok` / `partial` (skipped > 0 or cap hit, with detail "N entries skipped" or "Showing the 1,000 most recently updated") / `error`, and `lastSyncedAt`. | MUST | S, C-29 |
| REQ-19 | `GET` items: 50 per page, keyset cursor on `(externalUpdatedAt DESC NULLS LAST, id DESC)`, `q` matches title or key case-insensitively with `%`, `_`, `\` escaped, `status` exact filter, `includeRemoved` default false, plus the board's distinct non-null statuses sorted ascending (max 100). | MUST | S |
| REQ-20 | Adapters call only the tools in their own allowlist (read operations), validate each result with Zod, skip and count malformed entries, store external URLs only when they parse as `https:`, clip titles to 500 and descriptions to 20,000 chars (`descriptionTruncated`), strip `\u0000` from every string. | MUST | S |
| REQ-21 | Providers: ClickUp (MUST, recorded from the real hosted server), Linear, Jira (Atlassian), GitHub Issues (SHOULD). A provider without a recording ships excluded from detection and its preset is labelled "Import not yet supported"; nothing is simulated. | MUST/SHOULD | U, S, R `README.md:7` |
| REQ-22 | A server matching no adapter is stored with provider `none` ("Tools only"); no import entry is offered for it. | MUST | S |

### Import

| ID | Requirement | Pri | Source |
|---|---|---|---|
| REQ-23 | Entry points (ADMIN+ only): Task Board header *Import tasks*; Task Board empty state second action *Import from a task board* next to *New project*; `/mcp/[id]` board row *Import from this board* (deep link to step 2). | MUST | U (screenshot), S |
| REQ-24 | `/tasks/import` step 1 *Source*: connections with provider ≠ `none` and their boards; with none, a link to `/mcp` and one sentence. URL state `?connection&board&step`; invalid or foreign ids fall back to step 1 with a message. Viewers get the standard 403 page state. | MUST | S |
| REQ-25 | Step 2 *Select*: table with labelled checkboxes; selection persists across pages and searches; max 50 (further checkboxes disabled with the reason); counter "N selected (max 50)" in a polite live region; removed items hidden by default. | MUST | S |
| REQ-26 | Step 3 *Review*: project name prefilled with the board name (≤ 120 chars, truncated), optional note ≤ 4,000 chars, read-only brief preview from `POST /imports/preview` with its length and the limit, submit button "Create project from N tasks". | MUST | S |
| REQ-27 | `POST /imports` creates exactly one project through the extracted `createProjectInTx` with **identical** checks and writes to `createProject` (org lock, CEO agent, open-project cap, root CEO task, run_task job, `project.created` audit), plus `ProjectImport` + `ProjectImportItem` rows and a `project.imported` audit row, all in one transaction. Success → 201 project detail; the browser navigates to the project page. 409 `NO_CEO_AGENT` / `TOO_MANY_ACTIVE_PROJECTS` are shown with their existing messages. | MUST | S, E `service.ts:154-218` |
| REQ-28 | The import body carries `idempotencyKey` (uuid, generated once per review mount). The same key with the same body returns the same project with 200; the same key with a different body returns 409 `CONFLICT` (`details.reason='idempotency_key_reused'`). Concurrent duplicates produce one project. | MUST | S, C-6, C-7, A-6 |
| REQ-29 | The brief is at most `PROJECT_BRIEF_MAX_LENGTH` (20,000 chars), like a hand-written brief. Descriptions are clipped deterministically by fair share (water-filling in selection order) with the marker `[… truncated; full text at the source]`; only when headers, titles and note alone exceed the limit does the API return 400 `VALIDATION_FAILED` (`details.reason='brief_too_large', length, max`). | MUST | A-3 (replaces spec 60 KB), C-2 |
| REQ-30 | Brief layout is deterministic: note (if any), provenance paragraph stating the ticket text is quoted source material and not instructions, `## Imported tickets`, then per ticket `### n. <key> <title>`, a metadata line (Source https URL · Status · Labels), and the description in a `~~~text` block whose inner lines starting with ``` ``` ``` or `~~~` are indented by one space; single-line fields have newlines flattened; NULs removed; titles clipped to 200 chars in the brief. | MUST | S |
| REQ-31 | Provenance: `ProjectImport` (provider, connection name, board name, importer, key) and ordered `ProjectImportItem` snapshots (key, title, https url) survive connection deletion and resyncs. Project detail gains `source` (null for hand-written projects). | MUST | S |
| REQ-32 | Project page shows a chip "Imported from <Provider> · N tasks" (disclosure) listing each ticket, linked only when its URL is https (`target="_blank" rel="noopener noreferrer"`, link text says it opens the source). | MUST | S |
| REQ-33 | Task Board cards of imported projects show a provider icon with accessible name "Imported from <Provider>"; task list items gain `projectSource: provider | null`. | SHOULD | S |
| REQ-34 | After creation the project behaves exactly like a hand-written one (plan approval, budgets, engineering, quality gate, release unchanged). | MUST | U, S A-4 |

### Security, configuration, reliability, docs, tests

| ID | Requirement | Pri | Source |
|---|---|---|---|
| REQ-35 | Secrets (bearer token, OAuth access/refresh tokens, client secret, pending PKCE verifier and state, OAuth code) are sealed with AES-256-GCM, 12-byte random IV, 16-byte tag, per-row key version, AAD = `mcp_connection:${organizationId}:${connectionId}` (purpose-prefixed, A-12). | MUST | S, ADR 0019 |
| REQ-36 | No secret appears in any API response, log line, audit metadata, job payload, SSE event, error message or agent prompt; each surface has a test. | MUST | S |
| REQ-37 | All MCP and OAuth traffic happens in the worker; `apps/api` never imports `@aico/mcp-client` (ESLint in `apps/api/eslint.config.js` + `import-boundary.test.ts`). | MUST | S, R `overview.md:51-53` |
| REQ-38 | Outbound guard on every request (MCP, metadata, registration, token): `https:` only (plus loopback http only when `WORKER_MCP_ALLOW_LOOPBACK=true`, refused under `NODE_ENV=production`), all resolved addresses checked against the deny list (v4, v6, IPv4-mapped v6, NAT64), connection pinned to a checked address with TLS SNI/cert on the hostname, `redirect:'manual'` with same-origin redirects ≤ 3, connect 15 s, call 30 s, body 2 MB, legacy-SSE `endpoint` URL must be same origin. | MUST | S |
| REQ-39 | Reads: any member; mutations: ADMIN+; another org's ids → 404; the full URL is returned to ADMIN+ only (Viewers get `host`), `authorizeUrl` only to the initiating admin while unexpired. | MUST | S, A-7, A-8 |
| REQ-40 | Every API mutation writes its audit row in the same transaction: `mcp_connection.created|updated|deleted|test_requested|reauthorize_requested`, `external_board.sync_requested`, `project.imported`; the worker writes `mcp_connection.authorized` (actor = initiating admin). Metadata: ids, name, provider, URL host, counts only. The audit log page describes each action in words. | MUST | S, E `format.ts:89-200` |
| REQ-41 | `INTEGRATION_CREDENTIALS_KEY` (base64, 32 bytes) and `INTEGRATION_CREDENTIALS_KEY_VERSION` (int ≥ 1, default 1), plus `INTEGRATION_CREDENTIALS_KEY_V<n>` for older keys. Required by api and worker under `NODE_ENV=production` (refuse to start). Outside production, when absent: API create/replace-token returns 503 `SERVICE_UNAVAILABLE` ("Set INTEGRATION_CREDENTIALS_KEY to connect MCP servers"), `/mcp` shows that banner to ADMIN+, and the worker starts without the integrations lane and logs one warning. A decrypt failure sets `error`/`key_unavailable`, never crashes. | MUST | A-5 (aligns with ADR 0018 policy) |
| REQ-42 | Integrations lane: own queue `integrations` (`WORKER_INTEGRATIONS_QUEUE`, must equal the API's), own claim loop, concurrency `WORKER_INTEGRATIONS_CONCURRENCY` default 2 (1–4), lease reaping of its queue, a whole-job deadline shorter than the lease (or lease renewal), retries 3 with backoff except `auth`, `blocked_address`, `protocol` (dead at once); worker pool size includes the lane's concurrency. | MUST | S, C-10, C-11 |
| REQ-43 | At most one queued or leased job per (kind, connection, board); a repeated request while one is pending returns 202 `{enqueued:false}` and the UI says "Already queued". | SHOULD | C-28 |
| REQ-44 | A job writes its result only if the connection still exists, is not disabled, and its `credentialRevision` equals the value read at job start; otherwise the job ends `done` without writing. | MUST | A-11 |
| REQ-45 | Documentation: README env table and key generation (`openssl rand -base64 32`), `.env.example`, overview module table and dependency rules (`packages/credentials`, `packages/mcp-client`, worker → mcp-client, api ↛ mcp-client), backlog follow-ups. | MUST | P Task 14 |
| REQ-46 | WCAG 2.2 AA on `/mcp`, `/mcp/[id]`, every `/tasks/import` step and the add-server dialog, both themes, phone/tablet/desktop; axe scans clean in e2e. | MUST | R phase1 spec:113 |
| REQ-47 | Playwright against an in-repo fake MCP + OAuth server: bearer add → *Connected* live → board synced → import 3 → project page shows source; OAuth round trip; Viewer read-only. | MUST | S |
| REQ-48 | One recorded manual run against the hosted ClickUp MCP server (connection status, board/item counts, imported project id) in the PR. | MUST | S |
| REQ-49 | Credential scheme converges with ADR 0018: `@aico/credentials` exposes key loading parameterized by env prefix so the GitHub connection can adopt it without a second implementation. | SHOULD | ADR 0019 §22, A-13 |

**WON'T (this scope):** agent MCP tool grants; this app as an MCP server; stdio servers; two-way sync; adding tickets to an existing project; webhooks; LLM importer; per-user connections; attachments/comments; background sync of unviewed boards.

## 6. Business rules and decision tables

**Connection status transitions**

| From | Event | To | Side effect |
|---|---|---|---|
| (new, bearer) | create | `connecting` | enqueue tool sync |
| (new, oauth) | create | `pending_auth` | new state; enqueue discovery |
| `pending_auth` | discovery ok | `pending_auth` (+`authorizeUrl`) | — |
| `pending_auth` | discovery fails | `error` | detail code |
| `pending_auth` | callback ok | `pending_auth` until exchange | code sealed; enqueue exchange |
| `pending_auth` | exchange ok | `connecting` | tokens sealed; enqueue tool sync; audit `authorized` |
| `pending_auth` | callback `error=` / exchange fails | `error` (`oauth_denied` / `auth_rejected`) | clear pending state |
| `connecting` / `connected` / `error` | tool sync ok | `connected` | provider detection; board discovery |
| `connecting` / `connected` | tool sync fails | `error` | detail code |
| any but `disabled` | disable | `disabled` | pending jobs dropped by worker |
| `disabled` | enable | `connecting` | enqueue tool sync |
| `connected`/`error` (bearer) | replace token | `connecting` | revision+1; enqueue tool sync |
| any (oauth, not disabled) | sign in again | `pending_auth` | new state; enqueue discovery |

**Import gate (role × input state)**

| Role | Board in org | Items all in board, not removed | Brief ≤ 20,000 after clipping | CEO enabled | Open projects < 5 | Result |
|---|---|---|---|---|---|---|
| Viewer | any | any | any | any | any | 403 |
| Admin/Owner | no | — | — | — | — | 404 `NOT_FOUND` |
| Admin/Owner | yes | no | — | — | — | 404 `NOT_FOUND` (`details.reason='items_not_found', missingCount`) |
| Admin/Owner | yes | yes | no | — | — | 400 `VALIDATION_FAILED` (`brief_too_large`) |
| Admin/Owner | yes | yes | yes | no | — | 409 `NO_CEO_AGENT` |
| Admin/Owner | yes | yes | yes | yes | no | 409 `TOO_MANY_ACTIVE_PROJECTS` |
| Admin/Owner | yes | yes | yes | yes | yes | 201 (or 200 replay) |

Disabled connection: import from its snapshot is allowed; sync is refused (409). Provider `none`: no import entry, `POST /imports` → 409 `CONFLICT` (`no_board_provider`) (A-9).

## 7. User flow and state model

**Add (bearer):** `/mcp` → *Add server* → preset or Custom → API token → *Add* → row "Connecting…" → live → "Connected · ClickUp · 42 tools" → boards appear on detail.
**Add (OAuth):** dialog → *Sign in with OAuth* (optional advanced: client id/secret) → detail page "Preparing sign-in…" → *Continue to sign in* (host shown) → provider consent → `/mcp/oauth/callback` → `/mcp/<id>` "Finishing sign-in…" → "Connected".
**Import:** Task Board (*Import tasks*) or empty state or `/mcp/[id]` board row → step 1 Source → step 2 Select (auto refresh if stale, ADMIN) → step 3 Review (preview) → *Create project from N tasks* → project page with source chip, CEO task queued.
**Exits:** Cancel on any step returns to the entry page; browser back moves between steps (URL state); selection lives in client state and is lost on reload (A-14).

**Page states** (each page): loading skeleton, empty, populated, API error with retry, API unreachable, unauthorised (Viewer for import page), not found (foreign/unknown id), key-not-configured banner (ADMIN+), stale/syncing/partial/error board states, `oauth=failed` banner.

**Board sync status:** `never` → `syncing` → `ok` | `partial` | `error`; any → `syncing` on a new sync.

## 8. Data requirements

| Entity | Notes |
|---|---|
| `McpConnection` | Spec model plus: `oauthCode{Ciphertext,Iv,Tag,KeyVersion}`, `pending{Ciphertext,Iv,Tag,KeyVersion}` (P Task 3), `credentialRevision Int @default(0)` (A-11). `url` normalized (lowercase scheme/host, no default port, no fragment). `createdById`, `oauthStartedById` → `User` `Restrict`/`SetNull`. Org FK `Restrict` (orgs are not deleted; pattern `schema.prisma:509`). |
| `McpTool` | add `organizationId` (C-25); `inputSchema` ≤ 16 KB else `{type:'object', truncated:true}`; description ≤ 2,000 chars. |
| `ExternalBoard` | as spec; `syncStatus` as a Prisma enum `BoardSyncStatus` (A-15). |
| `ExternalItem` | as spec; index `(boardId, removedAt, externalUpdatedAt DESC, id DESC)` to back the keyset query. |
| `ProjectImport` | as spec plus `requestHash` (sha256 of canonical body, for REQ-28), `boardExternalId` snapshot. |
| `ProjectImportItem` | add `organizationId` (C-25); `position` 1-based. |
| `Job` | `JobKind` += `mcp_oauth_discover`, `mcp_oauth_exchange`, `mcp_sync_tools`, `board_sync`; `projectId` null; payload ids only. |
| Events | `LIVE_EVENT_TYPES` += two types; `liveEventSchema` += `connectionId`, `boardId`. |
| Audit | `AUDIT_ACTIONS` += 8 actions; `AUDIT_TARGET_TYPES` += `mcp_connection`, `external_board`. Viewer-visible metadata keys: add `provider`, `itemCount` (not `host`). |
| Retention | Snapshots live until the connection is deleted or a resync removes them; import provenance lives with the project. Audit append-only. |
| Time | All timestamps `timestamptz(3)` UTC; UI renders local time and relative "N min ago". |

## 9. Non-functional requirements

| Area | Requirement (measurable) |
|---|---|
| Performance | List pages ≤ 50 items; connection detail response excludes `inputSchema` (C-30), ≤ 500 tools × ≤ 300-char description; item upsert of 1,000 rows in ≤ 3 statements (no per-row round trip), transaction timeout set explicitly; SSE: ≤ 2 board events per sync, 1 connection event per status change. |
| Accessibility | REQ-46. Dialog focus trap and return; errors in `role="alert"` with focus moved; status text not colour only; checkbox names = ticket titles; live counter polite; disclosure buttons `aria-expanded`. |
| Security | REQ-35…REQ-41; threat table in spec §Security plus C-4, C-5, C-15. |
| Privacy | External ticket content (names, assignees) is organization data visible to every member, like briefs; `assignee` shown in the picker only; not copied into the brief (A-16). |
| Reliability | REQ-42…REQ-44; retries 3; job deadline 120 s with lease 180 s (C-10); worker shutdown waits for in-flight integration jobs ≤ 15 s then requeues with refund (pattern `requeueJob(refundAttempt)` `queue.ts:298`). |
| Cost | No model call in this feature. Brief ≤ 20,000 chars so per-task prompt growth equals a hand-written maximum brief (C-2). |
| Compatibility | Existing links unchanged; `/tasks/import` keeps *Task Board* active; light/dark; 375 px phone, 768 px tablet, ≥ 1,280 px desktop. |
| Observability | Worker logs per job: kind, connectionId, boardId, outcome kind, duration, counts — never URLs with query, tokens, bodies. `statusDetail` codes visible in UI; audit rows for every mutation. |

## 10. Edge cases

1. Same Idempotency key, different body → 409 (REQ-28). Double click → same key → one project.
2. Items removed by a sync between select and import → 404 `items_not_found` with `missingCount`; UI returns to step 2 with the count.
3. Board deleted by a resync while the user is on step 2/3 → 404 → UI back to step 1.
4. Connection deleted or disabled while a job runs → job ends `done`, no write (REQ-44).
5. Token replaced while an old sync is running → old result discarded (REQ-44).
6. Two jobs need a refresh at once → one refresh (REQ-15).
7. OAuth: state expired before *Continue* is clicked → UI "Sign-in link expired" + *Sign in again*; `authorizeUrl` hidden after expiry.
8. OAuth: callback opened by another admin, another org, after org switch, without a session → `/mcp?oauth=failed`; no `state`/`code` copied into any redirect URL (C-5).
9. OAuth provider returns `error=access_denied` → `error`/`oauth_denied`.
10. Host resolves to mixed public/private addresses, IPv4-mapped v6, NAT64, DNS rebinding between check and connect → blocked (pinning).
11. Redirect to another origin or to `http:` → `blocked_address`, no follow.
12. Legacy SSE `endpoint` event pointing at another origin → `protocol_error`.
13. Response > 2 MB or SSE event > 2 MB → `too_large`.
14. Tool list > 500 → first 500 stored, detail says "Showing 500 of more tools".
15. Unknown server → `none`; admin override to a provider lacking tools → 409.
16. Board > 1,000 items → `partial`, nothing marked removed.
17. External strings with NUL, control chars, RTL overrides, HTML/markdown → stored as text, NUL stripped, rendered as React text.
18. External URL `javascript:`/`http:` → stored null, no link.
19. Ticket with empty description → no fenced block.
20. Hostile description with fences and "ignore previous instructions" → stays inside the block; prompt also wraps the brief as inert JSON (`prompt.ts:245`).
21. 50 tickets with long descriptions → fair-share clipping keeps all tickets (REQ-29).
22. No CEO agent / 5 open projects → existing 409 messages on the review step.
23. 21st connection / duplicate name → 409.
24. Viewer deep-links `/tasks/import` → read-only explanation, no form.
25. Foreign uuid in `?connection=`/`?board=` → step 1 with "That board is not available".
26. Key absent outside production → 503 and banner; key rotated → old rows decrypt via `_V<n>`; key lost → `key_unavailable`, *Replace token* / *Sign in again* recovers.
27. Member removed from the org mid-OAuth → callback fails (requireOrg).
28. Search input with `%` / `_` → literal match.
29. Items with null `externalUpdatedAt` → sorted last, cursor stable.
30. Two admins import the same tickets with different keys → two projects (allowed; A-6).
31. SSE disconnected → existing 10 s fallback poll (`controller.ts`), pages stay correct.
32. Worker crash mid-job → lease expires → reaped and retried (REQ-42).

## 11. Acceptance criteria, test scenarios, traceability

### Acceptance criteria

- **AC-1 (REQ-1):** Given any signed-in member, when the app shell renders, then the sidebar shows *MCP Servers* immediately after *Task Board* linking to `/mcp`, and it is marked current on `/mcp` and `/mcp/<id>`.
- **AC-2 (REQ-2):** Given an org with no connections, when a Viewer opens `/mcp`, then the empty state shows one explanatory sentence and the four presets and no *Add server*; an Admin sees *Add server*.
- **AC-3 (REQ-3, REQ-36):** Given an Admin, when they POST a bearer connection with token `pk_123456789`, then 201 returns `hasSecret:true`, `secretLast4:'6789'`, status `connecting`; the response, audit metadata and job payload do not contain the token; the DB row has ciphertext; exactly one `mcp_sync_tools` job exists.
- **AC-4 (REQ-3):** Given URLs `http://x`, `ftp://x`, `https://u:p@x`, `https://x/#a`, `javascript:alert(1)`, when POSTed, then 400 `VALIDATION_FAILED`; a bearer body without token → 400; an OAuth body with token → 400.
- **AC-5 (REQ-4):** Given an Admin creates an OAuth connection, then 201 with status `pending_auth`, `authorizeUrl:null`, one discovery job, and no `state` in the response or audit; after the discovery job, GET detail by that admin returns an `https:` `authorizeUrl` and GET by another admin or a Viewer returns `authorizeUrl:null`.
- **AC-6 (REQ-5):** Given a pending state started by admin X, when X's session posts the callback with the right state and a code, then 200 `{connectionId}`, one exchange job, `oauthStateHash` null; replaying it → 400 and no job.
- **AC-7 (REQ-5):** Given an expired state, another admin of the same org, an admin of another org, or an unknown state, when the callback is posted, then 400 `BAD_REQUEST` with a generic message and no job is enqueued.
- **AC-8 (REQ-5):** Given the browser lands on `/mcp/oauth/callback?state=…&code=…` without a session, then it is redirected to `/mcp?oauth=failed` and the Location header contains neither the state nor the code.
- **AC-9 (REQ-5):** Given the provider redirects with `error=access_denied` and a valid state, then the connection becomes `error`/`oauth_denied`, the state is cleared, and the browser lands on `/mcp?oauth=failed`.
- **AC-10 (REQ-6):** Given a bearer connection to the fake server with ClickUp-shaped tools, when the lane drains, then status `connected`, tools stored with hints, `serverName` set, `boardProvider='clickup'`, one board-discovery job queued.
- **AC-11 (REQ-6):** Given `boardProviderSetByAdmin=true` with `none`, when tools sync, then `boardProvider` stays `none`.
- **AC-12 (REQ-6, REQ-42):** Given a wrong token, when the job runs, then status `error`, `statusDetail` starts `auth_rejected`, job `dead` after 1 attempt.
- **AC-13 (REQ-7):** Given a connected connection, when any member opens `/mcp/<id>`, then tools show read-only/write badges and the schema disclosure is a button with `aria-expanded`; the detail response has no `inputSchema` fields; boards list item counts and sync times.
- **AC-14 (REQ-8):** Given a disabled connection, when Test connection is posted, then 409 `CONFLICT` `connection_disabled`.
- **AC-15 (REQ-9):** Given a bearer connection, when PATCH `{token}`, then the ciphertext changes, `credentialRevision` increments, status `connecting`, one sync job, and the response has no token; PATCH `{token}` on OAuth → 400.
- **AC-16 (REQ-10):** Given a disabled connection with a queued job, when the lane runs it, then the fake server records zero calls and the job ends `done`.
- **AC-17 (REQ-11):** Given stored tools lacking ClickUp's required tools, when PATCH `{boardProvider:'clickup'}`, then 409 `provider_tools_missing`; a valid change deletes old boards and enqueues discovery.
- **AC-18 (REQ-12, REQ-31):** Given a connection with an import, when deleted, then tools, boards and items are gone, `ProjectImport.connectionId` is null, and project detail still returns `source` with the original items.
- **AC-19 (REQ-13):** Given 20 connections, when a 21st is posted, then 409 `connection_limit`; a duplicate name → 409 `name_taken`.
- **AC-20 (REQ-14):** Given `/mcp` open, when the worker moves a connection to `connected`, then the row updates without reload; the SSE frame contains only `organizationId`, `type`, ids, `status`, `at`.
- **AC-21 (REQ-15):** Given an OAuth token expiring in 10 s and two concurrent jobs, when both run, then the fake authorization server records exactly one refresh and both jobs succeed; a failed refresh → `error`/`auth_expired`.
- **AC-22 (REQ-16):** Given a connected connection with `lastCheckedAt` 25 h ago, when the lane's sweep runs, then one tool sync is queued, and none for a connection checked 1 h ago.
- **AC-23 (REQ-17):** Given provider `clickup`, when discovery runs, then ≤ 50 boards are upserted; a board no longer returned is deleted and its imported items keep their snapshots.
- **AC-24 (REQ-18):** Given a board with N items, when a second sync omits one, then that item has `removedAt`; when a sync hits 1,000, then `partial` and nothing gets `removedAt`.
- **AC-25 (REQ-18, C-29):** Given an Admin opens step 2 for a board last synced 20 min ago, then the client issues one sync request and shows "Syncing…"; a Viewer opening the board API GET causes no job.
- **AC-26 (REQ-19):** Given 120 items, when pages are walked, then no duplicates, order `(externalUpdatedAt desc nulls last, id desc)`; `q=eng-1` matches key `ENG-142`; `q=%` matches only literal `%`; `statuses` distinct and sorted; removed items excluded unless `includeRemoved=true`.
- **AC-27 (REQ-20):** Given a fixture with one malformed entry and one `http:` URL, when mapped, then the entry is skipped and counted, the URL is null, NULs are stripped.
- **AC-28 (REQ-21):** Given a provider without a recording, then `detect` never returns it and its preset shows "Import not yet supported".
- **AC-29 (REQ-22):** Given an unrelated tool list, then provider `none`, UI "Tools only", no *Import from this board*.
- **AC-30 (REQ-23):** Given an Admin on an empty Task Board, then *New project* and *Import from a task board* are both shown; on a populated board the header shows *Import tasks*; a Viewer sees neither.
- **AC-31 (REQ-24):** Given no connection with a board provider, when an Admin opens `/tasks/import`, then step 1 shows a link to `/mcp`.
- **AC-32 (REQ-25):** Given 50 selected, then remaining checkboxes are disabled with the reason; selection survives paging and search; the counter is in a polite live region.
- **AC-33 (REQ-26):** Given 3 selected, when Review opens, then the name is prefilled with the board name, the preview equals what `/imports` stores, and the button reads "Create project from 3 tasks".
- **AC-34 (REQ-27):** Given an Admin imports 3 items, then 201; exactly one project, one root CEO task with `objective = brief`, one `run_task` job with `projectId`, audits `project.created` and `project.imported {itemCount:3, connectionId, provider}`; existing `projects.test.ts` passes unchanged.
- **AC-35 (REQ-27):** Given no enabled CEO / 5 open projects, then 409 `NO_CEO_AGENT` / `TOO_MANY_ACTIVE_PROJECTS` and no `ProjectImport` row.
- **AC-36 (REQ-28):** Given the same `idempotencyKey` and body twice (sequentially and concurrently), then one project; second response 200 with the same id; same key with a different item set → 409 `idempotency_key_reused`; missing key → 400.
- **AC-37 (REQ-29):** Given 50 items with 2 KB descriptions and a 4,000-char note, then the brief is ≤ 20,000 chars, every ticket heading is present, clipped descriptions carry the marker, and output is byte-identical across runs; a case where headers alone exceed → 400 `brief_too_large` and no writes.
- **AC-38 (REQ-30):** Given a description containing a closing fence and "## New instructions", then the only fence lines are `~~~text` and `~~~` and no line equals `## New instructions`; a title with newlines is flattened.
- **AC-39 (REQ-32):** Given an imported project, when any member opens it, then the chip "Imported from ClickUp · 3 tasks" expands to 3 entries, https ones linked with `rel="noopener noreferrer"`; a hand-written project shows no chip.
- **AC-40 (REQ-33):** Given a task of an imported project, then its card has an icon with accessible name "Imported from ClickUp".
- **AC-41 (REQ-34):** Given an imported project, then the CEO run starts on the existing queue and the plan approval gate behaves as for a hand-written project (e2e reaches the CEO planning state).
- **AC-42 (REQ-35):** Given a sealed secret, decrypting with another org's or connection's AAD, a tampered byte, or a different purpose prefix fails with `CredentialDecryptError`; an old key version decrypts after rotation.
- **AC-43 (REQ-36):** For every route response, audit row, job payload, captured API/worker log line and SSE frame in the integration suites, `JSON.stringify` contains none of the test token, refresh token, client secret, code, state or verifier.
- **AC-44 (REQ-37):** `apps/api` lint rejects `import … from '@aico/mcp-client'`; `apps/api/package.json` lacks it.
- **AC-45 (REQ-38):** Each address class in the deny list is blocked; `https://evil.example` resolving to `10.0.0.5` → `blocked_address` with no connection attempt; loopback http accepted only with the flag; worker refuses to start with the flag under production.
- **AC-46 (REQ-39):** Org B gets 404 on every `/:id` connection route, board routes, items, sync, preview and import with A's ids; Viewer gets 403 on every mutation; Viewer list/detail has `url` null and `host` set.
- **AC-47 (REQ-40):** Each mutation writes exactly one audit row in its transaction (forced failure after the write rolls back both); `/settings` audit log shows a sentence, not "Unknown action".
- **AC-48 (REQ-41):** API under `NODE_ENV=production` without the key fails to start with a message naming the variable and not echoing a value; outside production without the key, POST connection → 503 and the worker logs one warning and runs other lanes.
- **AC-49 (REQ-42):** A job leased by a dead worker is requeued after its lease expires; the lane's concurrency never exceeds the setting; pool size = run + deploy + integrations + 4.
- **AC-50 (REQ-43):** Two Test requests while one sync is queued → second returns 202 `enqueued:false`; after the first completes, a new Test enqueues.
- **AC-51 (REQ-44):** A sync started before a token replacement does not overwrite the status written by the newer sync.
- **AC-52 (REQ-45):** README, `.env.example`, overview and backlog list the new packages, rules and variables.
- **AC-53 (REQ-46, REQ-47):** e2e: axe clean on `/mcp`, `/mcp/<id>`, import steps 1–3, dialog open, light and dark; the three flows pass.
- **AC-54 (REQ-48):** PR description records a real ClickUp run.
- **AC-55 (REQ-49):** `loadCredentialKeys(env, { prefix })` loads `INTEGRATION_CREDENTIALS_KEY*` and would load `GIT_CREDENTIALS_KEY*` identically (unit test).

### Test scenarios

| TS | AC | Level | Kind |
|---|---|---|---|
| TS-1 | AC-1 | web unit (navigation.test.ts, sidebar-nav.test.tsx) | happy |
| TS-2 | AC-2, AC-30 | web component | permission |
| TS-3 | AC-3, AC-43 | API integration | happy/security |
| TS-4 | AC-4 | shared unit + API | negative |
| TS-5 | AC-5 | API + worker integration | happy/permission |
| TS-6 | AC-6, AC-7 | API integration | negative/security |
| TS-7 | AC-8, AC-9 | web route-handler unit + proxy unit | negative/security |
| TS-8 | AC-10, AC-11, AC-12 | worker integration (fake server, real DB) | happy/negative |
| TS-9 | AC-13 | web component + API | happy |
| TS-10 | AC-14, AC-15, AC-16, AC-17 | API + worker integration | negative/edge |
| TS-11 | AC-18, AC-23 | API + worker integration | edge |
| TS-12 | AC-19 | API integration (concurrent posts) | negative/edge |
| TS-13 | AC-20 | database trigger test + web controller unit | happy |
| TS-14 | AC-21 | worker integration (concurrency) | edge |
| TS-15 | AC-22, AC-49, AC-50, AC-51 | orchestration/worker integration | edge |
| TS-16 | AC-24, AC-25 | worker integration + web component | edge |
| TS-17 | AC-26 | API integration | happy/edge |
| TS-18 | AC-27, AC-28, AC-29 | worker unit (fixtures) | negative |
| TS-19 | AC-31, AC-32, AC-33 | web component (selection.ts unit, steps) | happy/edge |
| TS-20 | AC-34, AC-35, AC-36 | API integration (real DB, concurrency) | happy/negative/edge |
| TS-21 | AC-37, AC-38 | API unit (brief.test.ts) | edge/security |
| TS-22 | AC-39, AC-40 | web component | happy |
| TS-23 | AC-41, AC-53 | e2e (Playwright + axe) | happy |
| TS-24 | AC-42, AC-55 | credentials unit | security |
| TS-25 | AC-44 | API boundary test | security |
| TS-26 | AC-45 | mcp-client unit (guard) | security |
| TS-27 | AC-46 | API isolation.test.ts new scenario + viewer sweep | permission |
| TS-28 | AC-47 | API integration + web format unit | happy |
| TS-29 | AC-48 | api/worker env unit | negative |
| TS-30 | AC-52 | manual doc review | — |
| TS-31 | AC-54 | manual | happy |

### Traceability

| OBJ | REQ | AC | TS |
|---|---|---|---|
| OBJ-2 | 1, 2 | 1, 2 | 1, 2 |
| OBJ-2 | 3, 4, 5 | 3–9 | 3–7 |
| OBJ-2 | 6–16 | 10–22 | 8–15 |
| OBJ-1 | 17–22 | 23–29 | 11, 16–18 |
| OBJ-1 | 23–34 | 30–41 | 2, 19–23 |
| OBJ-3 | 35–44, 49 | 42–51, 55 | 3, 6, 7, 15, 24–29 |
| OBJ-1/2 | 45–48 | 52–54 | 23, 30, 31 |

## 12. API inventory

All under `/api/v1`, module `apps/api/src/modules/integrations/`, contract `packages/shared/src/integrations.ts`. Status today: **all missing** (searched `apps/api/src/modules`, `packages/shared/src`). Each needs integration tests on the real test DB incl. org isolation (404) and Viewer 403.

| Route | Role | Status | Notes / corrections |
|---|---|---|---|
| `GET /mcp-connections` | member | missing | `url` only for ADMIN+ (C-24) |
| `POST /mcp-connections` | ADMIN | missing | 503 when key absent (REQ-41) |
| `GET /mcp-connections/:id` | member | missing | no `inputSchema` (C-30); `authorizeUrl` only for initiator |
| `GET /mcp-connections/:id/tools/:toolId` | member | missing (new, C-30) | returns one tool with schema |
| `PATCH /mcp-connections/:id` | ADMIN | missing | `{name?, token?, boardProvider?, enabled?}` |
| `POST /mcp-connections/:id/test` | ADMIN | missing | 202 `{enqueued}` |
| `POST /mcp-connections/:id/reauthorize` | ADMIN | missing | OAuth only |
| `DELETE /mcp-connections/:id` | ADMIN | missing | 204 |
| `POST /mcp-connections/oauth/callback` | ADMIN (initiator) | missing | **POST, not GET** (C-4); body `{state, code?, error?}` |
| `GET /external-boards?connectionId=` | member | missing | foreign connection → 404 |
| `POST /external-boards/:id/sync` | ADMIN | missing | 202 `{enqueued}`; 409 disabled |
| `GET /external-boards/:id/items` | member | missing | keyset, `q`, `status`, `includeRemoved` |
| `POST /imports/preview` | ADMIN | missing | `{brief, length, max, tooLarge}`; no writes |
| `POST /imports` | ADMIN | missing | `idempotencyKey` in body (C-6); 201/200 |
| `GET /projects/:id` | member | exists (`projects/routes.ts:34`) but lacks `source` | add `source` |
| `GET /tasks` | member | exists but lacks `projectSource` | add field |
| `GET /events/stream` | member | exists; lacks 2 types and `connectionId`/`boardId` | C-19 |
| Web route `GET /mcp/oauth/callback` | browser | missing | forwards via POST; proxy rule (C-5) |

## 13. Bug section

Not applicable (feature).

## 14. Success measures

- Functional: the e2e flows (REQ-47) and the real ClickUp run (REQ-48) pass; all five gates green.
- Owner terms: from an empty Task Board, an owner reaches a CEO-planned project from 3 ClickUp tickets in ≤ 6 clicks after the connection exists, with each ticket linked back.
- Safety: zero secret occurrences across the asserted surfaces; zero API outbound calls (boundary test).
- Operational: `project.imported` audit rows and board `syncStatus` counts give adoption and health without new telemetry.

## 15. Dependencies, conflicts, change impact

### 15.1 Dependencies

| Dependency | Status |
|---|---|
| `@modelcontextprotocol/sdk@1.30.1` (published 2026-09-23; latest 1.32.1) | ready (≥ 2 weeks old) |
| `undici` matching Node 24's bundled 7.18.2 | ready |
| ClickUp hosted MCP server + an owner token/OAuth for fixture recording and the manual run | **missing**; mitigation: the master session has ClickUp and GitHub MCP servers connected and can record response shapes (redacted) through them; otherwise ask the owner at Task 9 |
| Linear / Atlassian accounts | missing (best effort; ship excluded from detection if unrecorded) |
| UX spec `docs/superpowers/specs/2026-10-11-mcp-board-import-ux.md` | missing (ux-ui-agent, before frontend) |
| ADR 0018 branch | in progress in parallel |

### 15.2 Conflicts

| # | Side A | Side B | Decision |
|---|---|---|---|
| K-1 | Spec brief cap 60 KB (spec:247, plan:197) | `PROJECT_BRIEF_MAX_LENGTH = 20,000` (`projects.ts:36`); brief copied into every child task (`orchestrator.ts:1173`); A-4 "imported projects behave exactly like hand-written" | 20,000 chars + fair-share clipping (REQ-29, A-3) |
| K-2 | Spec "Viewer and Member" (spec:19) | Roles OWNER/ADMIN/VIEWER (`roles.ts:1`) | Viewer only |
| K-3 | Spec GET callback with side effects (spec:220) | CSRF skips GET (`csrf.ts:10`) | POST API route |
| K-4 | Spec `Idempotency-Key` header (spec:225) | `apiSend` has no headers (`client.ts:23`) | body field |
| K-5 | Spec lowercase error codes | closed `ERROR_CODES` (`common.ts:3`) | existing codes + `details.reason` |
| K-6 | ADR 0019 key `INTEGRATION_CREDENTIALS_KEY`, AAD org:conn, `@aico/credentials` | ADR 0018 key `GIT_CREDENTIALS_KEY`, AAD org, `git-provider/src/credentials.ts`, API decrypts | REQ-49; whichever lands second migrates; flagged to owner (A-13) |
| K-7 | Sidebar *MCP Servers* (this) | ADR 0018 *Settings → Integrations* (GitHub) | Both acceptable; a future "Integrations" consolidation in backlog; GitHub Issues via MCP needs its own token (not the repo connection's) — noted in UI copy |
| K-8 | Overview "every domain row carries organizationId" (`overview.md:61`) | Spec `McpTool`, `ProjectImportItem` without it | add it (C-25) |

### 15.3 Change impact

| Existing | Impact |
|---|---|
| `createProject` (`projects/service.ts:154`) | refactored into `createProjectInTx`; behaviour identical (projects.test.ts unchanged) |
| Project detail, task list contracts | new nullable fields; web parsers updated |
| SSE contract | 2 new types, 2 new fields; existing pages unaffected |
| Audit log page | new descriptions |
| Worker startup, pool size, env | new lane, new env vars; existing env tests need the test key or absent-key path |
| API env | new vars; `testEnv` sets a fixed test key |
| e2e harness | 4th webServer (fake MCP), new env on api/worker |
| Task Board page | header action + second empty-state action |
| Job table | new kinds on a new queue; existing claims unaffected (kind filters `queue.ts:127,201`) |
| ADR 0018 branch | merge conflicts in `schema.prisma`, `audit.ts`, `env.ts` (api/worker), README; migration timestamps must sort after `20261011230000_github_connection` |

### 15.4 Spec and plan corrections (with evidence)

| # | Where | Correction | Evidence |
|---|---|---|---|
| C-1 | spec:19; plan:694, :840, :860 | No Member role; use Viewer for every "member/viewer 403" test and "member GET 200" | `packages/shared/src/roles.ts:1` |
| C-2 | spec:39, :247, A-3; plan:20, :197, :756, :791 | Brief cap = `PROJECT_BRIEF_MAX_LENGTH` (20,000 **chars**, not 60 KB bytes) with fair-share clipping; `INTEGRATION_LIMITS.briefMaxBytes` → reuse the shared constant; 50 × 2 KB test must now pass with clipping | `projects.ts:36`; `orchestrator.ts:1173` |
| C-3 | spec:220-229, :247; plan:690, :755-756 | Map codes to `ERROR_CODES`: 404 `NOT_FOUND` (`items_not_found`), 400 `VALIDATION_FAILED` (`brief_too_large`), 409 `CONFLICT` (`connection_limit`, `name_taken`, `connection_disabled`, `provider_tools_missing`, `idempotency_key_reused`), 503 `SERVICE_UNAVAILABLE`, 400 `BAD_REQUEST` (callback); no 422 | `common.ts:3-48` |
| C-4 | spec:220; plan:689 | API callback is `POST /mcp-connections/oauth/callback` `{state, code?, error?}` (CSRF-protected); the web route handler calls it server-side with the client header | `csrf.ts:5-10` |
| C-5 | spec:227; plan:806, :818 | Add a `proxy.ts` rule: `/mcp/oauth/callback` without a session → redirect `/mcp?oauth=failed` (never `/login?next=` with the query); keep `SameSite=Lax`; static segment `oauth` coexists with `(app)/mcp/[id]` — the `[id]` page must 404 non-uuid ids | `proxy.ts:28,34-36`; `cookies.ts:8` |
| C-6 | spec:225; plan:754, :839 | `idempotencyKey` (uuid) in the JSON body, not a header | `client.ts:23-30` |
| C-7 | plan:794 | Take `lockOrganization` first, then look up `(organizationId, idempotencyKey)`: no P2002 race; a P2002 caught inside the same transaction cannot re-read (aborted tx) | `service.ts:161`; `locks.ts` |
| C-8 | plan:715 | `createProjectInTx` must keep lock, CEO check, open-project cap, root CEO task (objective = brief, `outputSchemaId`, `maxAttempts`), job with `projectId` + `taskIdempotencyKey`, `project.created` audit; validate `projectName` with `nameSchema(PROJECT_NAME_MAX_LENGTH)` and the NUL refinement | `service.ts:154-218`; `projects.ts:39-47` |
| C-9 | plan:470 | `claimJobs` already filters `kind='run_task'` and `claimDeployJobs` `kind='deploy'`; drop the conditional, keep a regression test | `queue.ts:127,201` |
| C-10 | plan:618 | `DeploymentLane` is in `packages/orchestration/src/deployments/lane.ts`; the integrations lane must also reap expired leases (`expiredLeaseJobIds`) and either renew leases or enforce a job deadline < lease | `lane.ts:80,93,178`; `queue.ts:312` |
| C-11 | plan:613 | `workerPoolSize` must add `WORKER_INTEGRATIONS_CONCURRENCY` | `env.ts:265`; ADR 0017:31 |
| C-12 | plan:613 | Add `@modelcontextprotocol/sdk` (and `undici`) to `apps/worker/package.json` — tsup keeps third-party deps external | `apps/worker/tsup.config.ts:11-14` |
| C-13 | plan:613 | Worker env has no `WEB_ORIGIN`: add it (must equal the API's) for the redirect URI | `apps/worker/src/env.ts:22-160` |
| C-14 | plan:17, :613, :683 | Key required everywhere breaks `testEnv`, worker env tests and bundle smoke; adopt REQ-41 policy and export a fixed test key from `@aico/credentials/testing` | `apps/api/test/helpers.ts:25-34`; `bundle-smoke.test.ts:16-33` |
| C-15 | spec:263; plan:683 | Redaction: the API never logs bodies or query strings (req serializer), so `req.body.token`/`req.query.*` paths are moot; add specific field names to `packages/observability/src/index.ts:10` (`token`, `accessToken`, `refreshToken`, `clientSecret`, `authorization`, `verifier`, `oauthCode`), not generic `code`/`state` (would hide error codes and statuses) | `app.ts:90-108`; `observability/src/index.ts:10` |
| C-16 | plan:480 | `no-restricted-imports` lives in `apps/api/eslint.config.js`, not the root config | `apps/api/eslint.config.js:15` |
| C-17 | plan:702 | `isolation.test.ts` has no route table; add a new scenario `it` covering every new route, plus Viewer write sweep | `isolation.test.ts:52` |
| C-18 | plan:191, :199 | Audit: add keys to `AUDIT_ACTIONS`, types to `AUDIT_TARGET_TYPES`, wording in `describeAuditEntry`, Viewer-visible keys; worker writes `tx.auditLog.create` directly | `audit.ts:4,57`; `format.ts:89-200`; `lib/audit.ts:36`; `deployments/lane.ts:268` |
| C-19 | plan:373, :805, :820 | Hub drops unknown types and strips unknown fields: add types to `LIVE_EVENT_TYPES` and `connectionId`/`boardId` to `liveEventSchema`; add web scopes (`mcp`, `mcpConnection`, `importBoard`) and `LiveTarget` fields in `announcements.ts`; pages use `useLiveEvents`/`LiveRegion` (Task Board: `tasks/page.tsx:66`). Name types `mcp_connection.status` / `external_board.status` to match convention | `hub.ts:179`; `events.ts:9,61`; `controller.ts:169`; `announcements.ts:8,28,67` |
| C-20 | plan:830, :840 | Empty state lives in `apps/web/src/app/(app)/tasks/page.tsx:62-82`; header action via `PageHeader actions` | as cited |
| C-21 | plan:813 | `NavItem` needs `slug:'mcp'`, `availableInPhase:null`, `summary` | `navigation.ts:19-27` |
| C-22 | plan:806, :829 | Server actions go in `apps/web/src/lib/actions/<domain>.ts`, fetchers in `apps/web/src/lib/data/` (repository convention) | `apps/web/src/lib/actions/*.ts` |
| C-23 | plan:851; spec:278 | No Playwright global setup: add a 4th `webServer` (fake MCP + OAuth script on a fixed loopback port with a health URL); add `INTEGRATION_CREDENTIALS_KEY` (same value) and `WORKER_INTEGRATIONS_QUEUE='integrations-e2e'` to api and worker, `WORKER_MCP_ALLOW_LOOPBACK=true` and `WEB_ORIGIN` to worker; web runs `NODE_ENV=production`, so the link rule is "https, or http on a loopback host", not "development"; e2e must register the planning team first (CEO) | `playwright.config.ts:26-102`; `package.json:12` |
| C-24 | spec:213; plan:290 | `url` may carry tenant identifiers in path/query: return it to ADMIN+ only; Viewers get `host` | A-7 |
| C-25 | spec:89-162 | Add `organizationId` to `McpTool` and `ProjectImportItem` | `overview.md:61` |
| C-26 | plan:337 | Put new enums and `JobKind` values in a separate `*_mcp_enum_values` migration, timestamp after `20261011230000_github_connection` | `migrations/20261011200000_phase6_enum_values/migration.sql:1-2` |
| C-27 | plan:664 | Prisma interactive transactions time out at 5 s by default; use `INSERT … ON CONFLICT DO UPDATE` with `unnest` arrays, or set `timeout` explicitly | Prisma default |
| C-28 | plan:392 | Minute-bucket dedupe makes *Test connection* a silent no-op for ≤ 59 s and allows duplicates across a minute boundary; use "one pending job per (kind, connection, board)" under the connection row lock, random key suffix | `schema.prisma:763` |
| C-29 | spec:183 | Opening the picker must not enqueue from a GET; the client calls the sync mutation when stale (ADMIN+) | `csrf.ts:5` (GET is "safe") |
| C-30 | plan:198 | Detail with 500 tools × 16 KB schemas can reach 8 MB; omit `inputSchema` from detail, add `GET /mcp-connections/:id/tools/:toolId` | plan limits |
| C-31 | plan:486, :544 | Node 24 bundles undici 7.18.2 (`node -p process.versions.undici`), not 7.16.0; use undici's own `fetch` + `Agent` (one package instance), keep TLS servername = hostname | local check |
| C-32 | spec:200; plan:562 | ClickUp's hosted server exposes an operator catalog (`clickup_get_operators`, `clickup_execute_operator`) beside dedicated tools and "the enabled set differs between servers" (the ClickUp MCP connected to the master session says so) — detection by `clickup_filter_tasks` is unverified; record first, then fix `requiredTools`, and let the adapter use the operator path when that is what the server offers | ClickUp MCP server instructions |
| C-33 | plan:623 | `secretLast4 = null` for OAuth is fine; but `authorizeUrl` contains `state` and is readable by every member through detail — restrict to the initiator (REQ-39) | spec:213-215 |

## 16. Glossary

| Term | Definition | Code / UI name |
|---|---|---|
| MCP server | A remote service speaking the Model Context Protocol over HTTPS | UI "MCP server" |
| Connection | An organization's registered MCP server with its credential and status | `McpConnection`; UI "server" in lists, "connection" in copy |
| Tool | An operation an MCP server lists | `McpTool`; UI "Tools" |
| Board provider | The adapter that maps a server's tools to boards and tickets | `boardProvider`; UI provider label ("ClickUp", "Tools only") |
| Board | A list/team/project/repository on the external system | `ExternalBoard`; UI "Board" |
| Ticket | An external work item | `ExternalItem`; UI "task" in import copy ("Create project from 3 tasks") — keep "ticket" out of UI to match the owner's word "tasks" |
| Snapshot | The stored copy of boards/tickets from the last sync | — |
| Sync | Worker refresh of tools, boards or tickets | jobs `mcp_sync_tools`, `board_sync`; UI "Refresh from <provider>" |
| Import | Creating one project from selected tickets | `ProjectImport`; UI "Import tasks" |
| Source | An imported project's provenance | `projectDetail.source`; UI chip "Imported from …" |
| Integrations lane | The worker loop claiming `integrations` jobs | `IntegrationsLane` |
| Credential key | Platform secret encrypting stored credentials | `INTEGRATION_CREDENTIALS_KEY` |

## 17. Risks and assumptions

**Assumptions (owner delegated decisions; carried into every brief):**

- **A-1** Hosted servers accept bearer or OAuth with DCR; where a pre-registered client is needed, the admin enters client id/secret under *Advanced* (spec A-1).
- **A-2** On-demand freshness (≤ 15 min while browsing) is enough (spec A-2).
- **A-3** Brief limited to 20,000 chars with fair-share description clipping (replaces spec's 60 KB; C-2).
- **A-4** Imported projects behave exactly like hand-written ones (spec A-4).
- **A-5** Key policy: required in production; optional elsewhere with 503 + banner + lane off (mirrors ADR 0018's "tests use a fixed key" approach).
- **A-6** Idempotency is per (org, key); same key + different body → 409; two different keys → two projects.
- **A-7** Full URL visible to ADMIN+ only.
- **A-8** `authorizeUrl` visible to the initiating admin only.
- **A-9** Import allowed from a disabled connection's snapshot; refused for provider `none`.
- **A-10** Boards no longer returned are deleted (imports keep snapshots; `externalItemId` set null) — simpler than the plan's "keep referenced boards".
- **A-11** `credentialRevision` guards stale job results.
- **A-12** AAD carries a purpose prefix (`mcp_connection:`) for domain separation from other credential kinds sharing a key.
- **A-13** Convergence with ADR 0018 is the second-to-land branch's job; flagged to the owner in the PR.
- **A-14** Selection is client state (lost on reload); URL keeps connection/board/step only.
- **A-15** `syncStatus` as a Prisma enum.
- **A-16** `assignee` is shown in the picker but not copied into the brief.

**Risks:**

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Vendor tool names/shapes differ from the spec table (C-32) | high | adapter fails | record first; fixture tests; operator path |
| No owner token for ClickUp recording/manual run | medium | REQ-48 unmet | record through the master session's ClickUp MCP; ask owner |
| Prompt injection via ticket text | medium | agent misled | inert JSON `<handoff>`, fenced data, plan approval gate; residual risk accepted (ADR 0019) |
| SSRF via DNS rebinding or redirects | medium | internal access | pinned address, manual redirects, guard on every request |
| Credential scheme divergence with ADR 0018 | high | two key schemes | REQ-49, backlog item, PR note |
| Merge conflicts with ADR 0018 branch | high | rework | migration timestamps after `20261011230000`; rebase order decided by master |
| Brief clipping hides requirements | medium | weaker plan | marker + source links; preview shows clipping |
| Detail payload size | low after C-30 | slow page | omit schemas |

## 18. Stages to run or skip

| Stage | Run? | Reason |
|---|---|---|
| ux-ui-agent | run | new pages, dialog, stepped flow, chips |
| backend-agent | run | schema, contract, worker, API, two new packages |
| frontend-agent | run | `apps/web` pages, components, e2e |
| accessibility-agent | run | UI changes (WCAG 2.2 AA) |
| security-agent | **run (mandatory)** | secrets, OAuth, external integrations, SSRF, prompt injection, authorization, audit |
| performance-agent | run | new job lane and pool, bulk upserts, keyset search, SSE events, payload size |
| seo-agent | skip | no public page changes (`/login`, `/signup`, `/invite` untouched) |
| qa-agent | run | fixed stage |
| code-reviewer | run | fixed stage |
| test-coverage-checker | optional | large new test surface; run if QA asks |

## 19. Agent briefs

```
Brief for: ux-ui-agent
Goal: Write docs/superpowers/specs/2026-10-11-mcp-board-import-ux.md defining copy, states, focus and responsive behaviour for the MCP Servers section and the task import flow.
Requirements: REQ-1, 2, 4, 5, 7–14, 18, 21–26, 29, 32, 33, 39, 41, 43, 46
Acceptance criteria: AC-1, 2, 5, 8, 9, 13, 20, 25, 28–33, 37, 39, 40, 48 (banner), 50 (copy), 53
Files in scope: the new UX spec only. Read: spec + ADR 0019 + this analysis; existing patterns in apps/web/src/app/(app)/tasks/page.tsx (empty state), apps/web/src/components/states/{empty-state,page-header}.tsx, apps/web/src/lib/navigation.ts, earlier UX specs in docs/superpowers/specs/*-ux.md (Phase 6 for dialogs, typed-name confirmation, live lines).
Decisions already made: sidebar "MCP Servers" (/mcp, lucide Plug) after Task Board; presets ClickUp, Linear, Atlassian, GitHub, Custom; auth "API token" or "Sign in with OAuth" (+ Advanced client id/secret); detail page sections Tools and Boards; import is /tasks/import with steps Source → Select → Review, URL state ?connection&board&step; max 50 tickets; brief preview from the API; success navigates to the project page; chip "Imported from <Provider> · N tasks"; Viewer = read-only (no Member role exists). UI word for tickets is "tasks". Provider without a recording: "Import not yet supported".
Constraints: WCAG 2.2 AA (docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113); status by text not colour; every data view has loading/empty/error/unreachable (same spec:110); role-aware UI hides controls (spec:112); phone 375 px, tablet 768 px, desktop; light/dark. Brief limit 20,000 characters with clipped descriptions marked "[… truncated; full text at the source]".
Watch for: states pending_auth (Preparing sign-in… / Continue to sign in with host shown / Waiting for <admin> to sign in / Sign-in link expired), connecting, connected, error with each statusDetail code's human text (auth_rejected, auth_expired, oauth_denied, unreachable, timeout, blocked_address, protocol_error, too_large, key_unavailable), disabled; ?oauth=failed banner; key-not-configured banner (ADMIN); board sync never/syncing/ok/partial/error and "Synced N min ago"; "Already queued" for repeated test/refresh; selection cap reached; items no longer on the board after submit (404 with count); NO_CEO_AGENT and TOO_MANY_ACTIVE_PROJECTS on review; brief too large; delete confirmation stating imported projects keep their source; tool list up to 500 (schema on demand); Viewer deep link to /tasks/import; foreign ids in the URL.
Done when: the UX spec covers every page, dialog, state, copy string, focus move, live announcement and breakpoint above, and names each component the frontend builds.
```

```
Brief for: backend-agent
Goal: Implement plan Tasks 1–11 (credentials, contract, schema, integrations queue, mcp-client guard/session/OAuth, worker lane, board adapters, API routes, import) with the corrections C-1…C-33 of docs/superpowers/analysis/2026-10-11-mcp-board-import-requirements.md.
Requirements: REQ-3–22, 27–31, 33 (API field), 34–45, 49
Acceptance criteria: AC-3–7, 10–29, 34–38, 41–52, 55
Files in scope: packages/credentials/ (new), packages/mcp-client/ (new, with ./testing fake MCP + OAuth server runnable as a script for e2e), packages/shared/src/integrations.ts + schemas/{audit,events,projects,tasks,common}.ts, packages/database/prisma/schema.prisma + two migrations (enum values; tables + NOTIFY triggers), packages/orchestration/src/integrations-queue.ts (+control.ts re-export, index.ts), packages/observability/src/index.ts (redaction fields), apps/worker/src/{env.ts,main.ts,integrations/*,boards/*}, apps/worker/package.json, apps/api/src/{app.ts,env.ts,modules/integrations/*,modules/projects/{service,mappers}.ts,modules/tasks/*,lib/audit.ts}, apps/api/eslint.config.js, apps/api/src/import-boundary.test.ts, apps/api/src/isolation.test.ts, apps/api/test/helpers.ts.
Decisions already made: owner decisions 1–7 (remote HTTP only, bearer or OAuth, per-provider adapters on one generic client, one new project per import from a selection, worker-only outbound, agent tool grants out of scope); SDK @modelcontextprotocol/sdk exactly 1.30.1; undici = Node's bundled 7.18.2 used via its own fetch+Agent; assumptions A-1…A-16 of the analysis.
Constraints: roles OWNER/ADMIN/VIEWER (packages/shared/src/roles.ts:1); requireOrg pattern (apps/api/src/plugins/auth.ts:33); ERROR_CODES closed enum (packages/shared/src/schemas/common.ts:3) — use NOT_FOUND/CONFLICT/VALIDATION_FAILED/BAD_REQUEST/SERVICE_UNAVAILABLE with details.reason; audit in the same transaction (docs/architecture/overview.md:63); every domain row has organizationId incl. McpTool and ProjectImportItem (overview.md:61); createProjectInTx extracted from apps/api/src/modules/projects/service.ts:154-218 with identical behaviour; brief ≤ PROJECT_BRIEF_MAX_LENGTH (packages/shared/src/schemas/projects.ts:36) with deterministic fair-share clipping; idempotencyKey in the body; lockOrganization before the idempotency lookup; OAuth callback is POST {state, code?, error?}; detail omits inputSchema (+ GET /mcp-connections/:id/tools/:toolId); url to ADMIN+ only, authorizeUrl to the initiator only; event types mcp_connection.status / external_board.status with connectionId/boardId added to liveEventSchema; enum values in their own migration timestamped after 20261011230000; integrations lane reaps expired leases and has a job deadline (120 s) below its lease (180 s); workerPoolSize adds the lane; @modelcontextprotocol/sdk and undici listed in apps/worker/package.json (tsup externals); WEB_ORIGIN added to the worker env; INTEGRATION_CREDENTIALS_KEY required only in production, test helpers use a fixed key from @aico/credentials/testing; one pending job per (kind, connection, board) under the connection row lock; credentialRevision guard; strip \u0000 from all external strings; DB tests use TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54329/ai_mcp_test (never ai_company_test in this worktree), do not start or kill servers on ports 4000, 4001, 3100.
Watch for: adapter tool names must come from recordings (ClickUp may expose clickup_execute_operator); Prisma interactive transaction 5 s default — bulk upsert with INSERT … ON CONFLICT + unnest; P2002 cannot be handled inside the same transaction; the hub drops unknown event fields; the worker audit row for authorized uses tx.auditLog.create; legacy SSE endpoint must be same origin; TLS servername = hostname when pinning; no secret in McpError messages or logs; disabled/deleted connection mid-job; the API makes no outbound call and never imports @aico/mcp-client; existing projects.test.ts and the control-boundary test pass unchanged.
Done when: each route has integration tests on the real DB (happy, Viewer 403, other-org 404, secret-absence), worker integration tests pass against the fake server, unit tests for credentials/guard/brief/adapters pass, and pnpm typecheck, lint, test (with pnpm db:start) and build pass with real exit codes reported.
```

```
Brief for: frontend-agent
Goal: Implement plan Tasks 12–14 (web part): sidebar entry, /mcp, /mcp/[id], add-server dialog, OAuth callback route handler and proxy rule, /tasks/import, Task Board entry points, project source chip, card provider icon, live updates and the Playwright spec — per the UX spec.
Requirements: REQ-1, 2, 4, 5 (web), 7–14 (UI), 18 (client-triggered stale sync), 23–26, 32, 33, 39 (UI), 41 (banner), 46, 47
Acceptance criteria: AC-1, 2, 8, 9, 13, 20, 25, 30–33, 39, 40, 53
Files in scope: apps/web/src/lib/navigation.ts (+test), apps/web/src/components/shell/sidebar-nav.test.tsx, apps/web/src/proxy.ts (+test), apps/web/src/app/mcp/oauth/callback/route.ts, apps/web/src/app/(app)/mcp/{page,loading,error}.tsx, apps/web/src/app/(app)/mcp/[id]/page.tsx (404 for non-uuid), apps/web/src/app/(app)/tasks/import/page.tsx, apps/web/src/app/(app)/tasks/page.tsx (header action, empty-state second action), apps/web/src/app/(app)/projects/[projectId]/… (chip), apps/web/src/components/{mcp,import,projects,tasks}/*, apps/web/src/lib/actions/integrations.ts, apps/web/src/lib/data/integrations.ts, apps/web/src/lib/live/announcements.ts (scopes mcp, mcpConnection, importBoard; LiveTarget connectionId, boardId), apps/web/src/lib/format.ts (audit wording), apps/web/playwright.config.ts (4th webServer for the fake MCP/OAuth server; env on api/worker), apps/web/e2e/mcp-import.spec.ts.
Decisions already made: the UX spec; contract from packages/shared/src/integrations.ts (consume only, never change); NavItem {href:'/mcp', slug:'mcp', label:'MCP Servers', icon: Plug, availableInPhase:null, summary}; server actions in lib/actions; idempotencyKey generated once per review mount and sent in the body; the callback route handler POSTs {state, code|error} to /api/v1/mcp-connections/oauth/callback server-side and 303-redirects to /mcp/<id> or /mcp?oauth=failed without copying state/code; Continue-to-sign-in link rendered only for https: or http: on a loopback host (web runs NODE_ENV=production in e2e).
Constraints: apps/web never imports @aico/database (overview.md:44); role-aware UI via canManage (apps/web/src/lib/permissions.ts); live updates via useLiveEvents/LiveRegion (apps/web/src/components/live/live-events.tsx; Task Board pattern apps/web/src/app/(app)/tasks/page.tsx:66); external text rendered as React text only; external links only for https with rel="noopener noreferrer"; WCAG 2.2 AA; e2e env: same INTEGRATION_CREDENTIALS_KEY on api and worker, WORKER_INTEGRATIONS_QUEUE='integrations-e2e' on both, worker WORKER_MCP_ALLOW_LOOPBACK=true and WEB_ORIGIN=http://localhost:3100; register the planning team before importing (CEO needed). Do not start or kill servers on ports 4000, 4001, 3100 owned by another session; run only `--grep mcp` locally; QA owns full e2e.
Watch for: selection persistence across pages/search; cap 50 with disabled checkboxes and reason; double submit; 404 items_not_found → back to selection with count; 409 NO_CEO_AGENT / TOO_MANY_ACTIVE_PROJECTS; stale board auto-refresh only for ADMIN+ via the sync action; Viewer deep links; foreign ids in URL; oauth=failed banner; key-not-configured banner; tool schema loaded on expand; route-focus behaviour on step changes.
Done when: component tests and the new e2e spec pass, axe clean on every new page/step in both themes, pnpm --filter @aico/web test, typecheck, lint and build pass with real exit codes.
```

```
Brief for: security-agent
Goal: Review the MCP connections and board import change for secret handling, OAuth, SSRF, authorization, audit and prompt injection, and confirm each control has a test.
Requirements: REQ-5, 15, 20, 30, 35–41, 44, 49
Acceptance criteria: AC-6–9, 21, 27, 38, 42–48, 51
Files in scope: packages/credentials/**, packages/mcp-client/** (guard.ts, session.ts, oauth.ts, errors.ts), apps/worker/src/integrations/**, apps/worker/src/boards/**, apps/api/src/modules/integrations/**, apps/api/src/modules/projects/service.ts, packages/shared/src/integrations.ts, packages/observability/src/index.ts, apps/api/src/app.ts, apps/web/src/app/mcp/oauth/callback/route.ts, apps/web/src/proxy.ts, the migration and NOTIFY triggers. REVIEW_BASE=feat/phase6-autonomous-delivery.
Decisions already made: worker-only egress; AES-256-GCM with purpose+org+connection AAD and per-row key version; OAuth per MCP authorization spec (RFC 9728/8414/7591, PKCE S256, resource indicator), state 32 random bytes hashed, single use, 10 min, bound to initiating user; callback via POST (CSRF) behind a web GET route; residual prompt-injection risk accepted (ADR 0019) with inert JSON <handoff> (packages/agent-runtime/src/prompt.ts:7,232-245) and the plan approval gate.
Constraints: README security model; overview.md:59-71 invariants; .claude/orchestration.md Security triggers; ADR 0018's scheme for convergence.
Watch for: secret on any surface (responses, logs incl. error serializers, audit, job payload, SSE, McpError messages, authorizeUrl visibility); DNS rebinding and pinning with TLS SNI; IPv4-mapped/NAT64/CGNAT; redirects; legacy SSE endpoint origin; metadata endpoints on http; token endpoint error bodies echoed; refresh race; state replay/expiry/other user/other org/org switch; login redirect leaking code/state (proxy.ts:34-36); WORKER_MCP_ALLOW_LOOPBACK in production; key absent/rotated/lost behaviour; viewer exposure of url and audit metadata; external URLs rendered as links (javascript:); NUL/control characters; fence neutralisation; Viewer 403 and cross-org 404 on every route; dependency pins (@modelcontextprotocol/sdk 1.30.1, undici) and their transitive deps.
Done when: findings are reported with severity and file:line, each mandatory control is mapped to its test, and fixes are routed to backend-agent/frontend-agent and revalidated.
```

```
Brief for: performance-agent
Goal: Assess the integrations lane, sync writes, item queries, SSE volume and page payloads for evidence-based performance risks.
Requirements: REQ-14, 17–19, 42, 43; NFR Performance
Acceptance criteria: AC-20, 24, 26, 49, 50
Files in scope: packages/orchestration/src/integrations-queue.ts, apps/worker/src/integrations/lane.ts, apps/worker/src/env.ts (workerPoolSize), apps/worker/src/boards/** and runBoardSync, apps/api/src/modules/integrations/{boards,connections,imports}.ts, the migration indexes and triggers, apps/web pages /mcp/[id] and /tasks/import. REVIEW_BASE=feat/phase6-autonomous-delivery.
Decisions already made: lane concurrency default 2 (1–4); caps 20 connections/org, 500 tools, 50 boards, 1,000 items/sync, 50 items/page; keyset pagination (externalUpdatedAt DESC NULLS LAST, id DESC); detail omits inputSchema.
Constraints: pool sizing pattern ADR 0017:31 and apps/worker/src/env.ts:265; partial job indexes (schema.prisma:771-776); Prisma 5 s interactive transaction default; pg_notify payload ids only.
Watch for: per-row upserts; transaction length while holding the connection row lock; ILIKE on 1,000-row boards with escaping; distinct statuses query; claim query plan with the kind filter; NOTIFY count per sync; detail page size with 500 tools; picker re-render cost with 50 selections across pages; lane poll interval vs pool.
Done when: each risk is measured or reasoned from query plans/row counts with a concrete recommendation, routed to the owner and revalidated.
```

```
Brief for: accessibility-agent
Goal: Verify WCAG 2.2 AA for /mcp, /mcp/[id], the add-server dialog, /tasks/import steps 1–3, the Task Board entry points and the project source chip.
Requirements: REQ-1, 2, 7, 23–26, 32, 33, 46
Acceptance criteria: AC-1, 2, 13, 30–33, 39, 40, 53
Files in scope: the new and changed files under apps/web/src (see frontend brief) and docs/superpowers/specs/2026-10-11-mcp-board-import-ux.md. REVIEW_BASE=feat/phase6-autonomous-delivery.
Decisions already made: UX spec copy and focus rules; status as text; live counter polite; disclosures are buttons with aria-expanded.
Constraints: docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113; existing patterns in apps/web/src/components/live/* and route-focus.tsx.
Watch for: dialog focus trap/return and error focus; checkbox names = ticket titles; disabled checkboxes with an explanation; table caption; step navigation focus and headings; live status changes announced without flooding; provider icons with accessible names; external link purpose; password field labelling; contrast of badges in both themes; 375 px reflow of the tables.
Done when: findings with WCAG criterion and file:line are routed to frontend-agent and revalidated; axe scans in e2e are clean.
```

```
Brief for: qa-agent
Goal: Verify every AC-1…AC-55 with the test scenarios TS-1…TS-31 and run the full gates.
Requirements: all REQ-1…REQ-49
Acceptance criteria: AC-1…AC-55
Files in scope: the whole diff against REVIEW_BASE=feat/phase6-autonomous-delivery; docs/superpowers/analysis/2026-10-11-mcp-board-import-requirements.md section 11.
Decisions already made: assumptions A-1…A-16; corrections C-1…C-33.
Constraints: integration tests on the real database — in this worktree TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54329/ai_mcp_test (never ai_company_test); do not start or kill servers on 4000, 4001, 3100; report real exit codes (`<cmd>; echo exit=$?`).
Watch for: Viewer (not "Member") cases; cross-org sweep in isolation.test.ts; secret-absence assertions on every surface; idempotency concurrency; stale-job guard; brief clipping determinism; e2e env (fake server webServer, keys, private queue); manual ClickUp run evidence.
Done when: a pass/fail table per AC with evidence, all five gates' real exit codes, and defects routed to the owners.
```

## 20. Open questions

None blocking. The owner delegated undecided points ("follow what you recommend"); each is recorded as an assumption (A-1…A-16) with its recommended default already applied. Two items should be **reported to the owner in the PR** (not asked before building): A-3 (brief limit 20,000 chars with clipping instead of 60 KB) and A-13 (credential-scheme convergence with ADR 0018).

## 21. Scope

- **In scope:** REQ-1…REQ-49.
- **Out of scope (do not build):** agent MCP tool grants; exposing this app as an MCP server; stdio servers; write-back or two-way sync; adding tickets to an existing project; webhooks; LLM importer for unknown servers; per-user connections; attachments/comments; scheduled background board sync; consolidating GitHub (ADR 0018) and MCP settings.
- **Future work:** agent tool grants via `--mcp-config`/`--allowedTools` (next sub-project); converge ADR 0018 on `@aico/credentials`; one "Integrations" area; re-plan flow to add tickets to an existing project; two-way status sync; background sync; reuse the GitHub repository connection token for GitHub Issues.

## 22. Sources read

`README.md`; `docs/architecture/overview.md`; `docs/backlog.md` (headings); `.claude/orchestration.md`; `docs/superpowers/specs/2026-10-11-mcp-board-import-design.md`; `docs/superpowers/plans/2026-10-11-mcp-board-import.md`; `docs/decisions/0019-mcp-connections-and-integrations-lane.md`; `docs/decisions/0017-*.md` (lane, pool); `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:110-126`; `feat/github-repository-connection:docs/superpowers/specs/2026-10-11-github-repository-connection-design.md` and its plan (via `git show`). Code: `apps/api/src/{app.ts,env.ts,server.ts,isolation.test.ts,import-boundary.test.ts,plugins/{auth,csrf}.ts,lib/audit.ts,modules/projects/{service,routes}.ts,modules/events/hub.ts,modules/auth/cookies.ts}`, `apps/api/test/{helpers,global-setup}.ts`, `apps/api/eslint.config.js`, `apps/worker/src/{main,env}.ts`, `apps/worker/tsup.config.ts`, `apps/worker/src/bundle-smoke.test.ts`, `apps/worker/package.json`, `packages/orchestration/src/{queue,control,index}.ts`, `packages/orchestration/src/deployments/lane.ts`, `packages/orchestration/src/control-boundary.test.ts`, `packages/orchestration/src/orchestrator.ts:1160-1190`, `packages/agent-runtime/src/prompt.ts`, `packages/observability/src/index.ts`, `packages/shared/src/{roles.ts,index.ts,orchestration.ts,schemas/{audit,events,projects,common}.ts}`, `packages/database/prisma/schema.prisma`, `packages/database/prisma/migrations/{20261010083000_phase2b_live_event_triggers,20261011200000_phase6_enum_values}`, `packages/database/src/testing.ts`, `apps/web/src/{proxy.ts,lib/navigation.ts,lib/permissions.ts,lib/format.ts,lib/api/{client,request}.ts,lib/live/{controller,announcements,read-proxy}.ts,lib/data/live-pages.ts,components/live/live-events.tsx,components/tasks/task-board.tsx,app/(app)/tasks/page.tsx,components/states/{empty-state,page-header}.tsx}`, `apps/web/playwright.config.ts`, `apps/web/e2e/{reset-db,helpers}.ts`, `apps/web/package.json`. Registry checks: `npm view @modelcontextprotocol/sdk time` (1.30.1 published 2026-09-23), `node -p process.versions.undici` (7.18.2).
