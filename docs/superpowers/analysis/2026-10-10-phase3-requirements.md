# Requirements analysis: Phase 3, Autonomous Project Planning

## 0. Status: READY WITH ASSUMPTIONS

The spec and ADR 0009 are buildable. I found 14 places where they contradict or don't cover the shipped code (C-1 to C-14 below). Each one is resolved with a labelled assumption (A-1 to A-26), per the owner's standing instruction. Nothing is BLOCKED.

**For every brief:**
- `REVIEW_BASE=feat/phase2b-controls-visibility`.
- Only `qa-agent` runs `pnpm e2e`.
- Any agent that starts a server stops it before finishing.
- Pass A-1 to A-26 into every brief.

## 1. Goal

- **OBJ-1:** The owner submits a brief and approves the CEO plan. With no further input, the AI organization then produces a requirements spec, a prioritized backlog and a technical plan with engineering tasks. Each is a versioned, verifiable artifact passed by reference from agent to agent.
- **OBJ-2:** The owner can review, download (Markdown) and trace every artifact and every handoff: the Artifacts page and the Conversations page.
- **OBJ-3:** Plan quality is enforced by the orchestrator, not trusted from the model:
  - ids are unique;
  - references resolve;
  - graphs are acyclic;
  - every story has at least one acceptance criterion.

The literal ask (the spec) equals the goal. C-1 to C-14 adjust *how*, not *what*.

## 2. Evidence: shipped behaviour the spec changes

| # | Shipped (path:line) | Phase 3 impact |
|---|---|---|
| E1 | Only CEO and BA can run: `RUNNABLE_AGENT_ROLES` (`packages/shared/src/orchestration.ts:111`), `ROLE_OUTPUT_SCHEMA_IDS` (`agent-outputs.ts:124-127`) | Add PM and Eng Lead |
| E2 | `planDelegations` knows only the BA agent; other roles get `role_not_runnable_until_phase_3` (`orchestration/src/delegation.ts:40-47`). `createDelegatedTasks` looks up the BA only (`workflow.ts:154-162`) | Look up the eligible agent per role; use phase 4/5 reasons |
| E3 | `startRun` blocks any role outside `ROLE_OUTPUT_SCHEMA_IDS` with `role_not_runnable_until_phase_3` (`orchestrator.ts:282-283`) | Reason must follow the role |
| E4 | `buildHandoff` puts every succeeded dependency's **full `Task.output`** into `requiredInputs.dependencyOutputs`, uncapped (`orchestrator.ts:450-460`). `artifactRefs: []` (`:471`). It runs **inside** the `startRun` transaction (`:405`) | Replace with capped `inputs.artifacts`. File I/O must not run inside the transaction |
| E5 | Runtime validates Zod plus one global 64 KB cap, with at most 1 corrective call (`run-agent-task.ts:34,38-51,131`). It cannot see the database | Cross-artifact checks must be fed in as data (C-3) |
| E6 | Only the CEO creates child tasks on success (`orchestrator.ts:604-615`); `Task.output` is always written (`:606`) | Eng Lead creates engineering tasks; store the artifact |
| E7 | BA v1 has user stories **without ids**, free-form `FR id text(40)`, and NFRs as plain strings (`agent-outputs.ts:92-110`). The web parses BA output with the current schema and falls back to raw JSON (`task-output.tsx:154-160`) | v2 must not break v1 rendering (C-1) |
| E8 | The fake CEO fixture delegates BA, then PM with `dependsOn: ['requirements']` (`transports/fake.ts:9-49`). `FAKE_USAGE` is a `Record<AgentOutputSchemaId,…>` (`:51`) | New fixtures; every test using the chain changes (C-9) |
| E9 | The project is `completed` only if blocked tasks are `_phase_3` (`project-status.ts:13-18`). `no_eligible_agent` makes it `failed` | Add phase 4/5. A missing PM or Eng Lead agent now fails the project (C-9) |
| E10 | Retry accepts only `failed` and `blocked` with budget, org budget or agent_unavailable (`shared/orchestration.ts:51-57`, `control.ts:203`). A succeeded task can never be retried | No path ever creates artifact version 2 (C-5) |
| E11 | Approval payload `dependsOn` holds the CEO's raw keys. The card renders "After: …" from it (`workflow.ts:204-216`, `components/approvals/plan-details.tsx:40-42`) | Show merged precedence (C-4) |
| E12 | The CLI passes `--system-prompt` and `--json-schema` on **argv** and the prompt on **stdin** (`transports/claude-cli.ts` `buildClaudeArgs`). Linux limits a single argument to 128 KiB | Artifact content goes on stdin (safe). Only the larger output JSON schemas grow argv (C-7) |
| E13 | `LIVE_EVENT_TYPES` has no artifact type. `liveEventSchema` has no `artifactId` and strips unknown keys (`shared/schemas/events.ts`). The hub re-parses (`api/modules/events/hub.ts:179`) | Add the type and the field |
| E14 | AgentEvent type is a DB CHECK list (`migrations/20261010065908…/migration.sql:306`). Append-only trigger function `append_only_reject_mutation()` exists (`:282`) | Reuse it for Artifact; change the CHECK if a new event type is added |
| E15 | `apps/api` may import only shared, database and `orchestration/control`, enforced by ESLint (`apps/api/eslint.config.js`, `import-boundary.test.ts`, `docs/architecture/overview.md:45`) | `@aico/artifact-store` needs a rule change (C-6) |
| E16 | Phase-3 copy is hard-coded in several places: `blocked-note.tsx:25-27` (and the `no_eligible_agent` copy names the BA), `lib/projects/format.ts:107,126`, `lib/tasks/board.ts:51-52`, `readiness-notes.tsx:29-30`, `projects/new/page.tsx:37`, `README.md:140` | All need rewording |
| E17 | `/artifacts` and `/conversations` are served by the `[section]` placeholder through `UPCOMING_SECTIONS` (`navigation.ts:32,34`, `[section]/page.tsx`). `e2e/shell.spec.ts:13` clicks "Agent Conversations, available in Phase 3" | Real routes needed; the test moves to Repositories |
| E18 | e2e runs the fake worker with `WORKER_FAKE_DELAY_MS=2500` and `HEARTBEAT 500` (`playwright.config.ts`). The 2A spec asserts "delegates 1 task", PM "don't run yet", totals `$0.013200` (`e2e/phase2a-projects.spec.ts:57,95,111-113`). `registerCeoAndAnalyst` registers only CEO and BA (`e2e/helpers.ts:115-118`) | Re-baseline required |
| E19 | `ArtifactRef.kind` has no `technical_plan` (`agent-runtime/src/types.ts:82`, contract `:35`) | Add it (C-12) |
| E20 | Task Board query has no role filter (`shared/schemas/tasks.ts` `taskListQuerySchema`) | The spec asks for "filter by role" |

## 3. Lens findings

- **Business analyst.** New actors: PM agent and Eng Lead agent (orchestrator-assigned, oldest eligible per role). The flow becomes brief → CEO → approval (2B) → BA → PM → Eng Lead → engineering tasks blocked until Phase 4 or 5. Owner, Admin and Viewer can all read artifacts and handoffs. There are no new mutations.
- **Business consultant.** Value: a reviewable plan before any code. The MUST core is chain, artifacts, guardrails and the Artifacts page. Conversations and version history are SHOULD. Regenerating an artifact is WON'T (A-6).
- **Data analyst.**
  - Metrics: artifacts per project (3 in the happy path); engineering tasks created (≤ 40); reference-check rejections, as `output.rejected` events.
  - Cost per planning run comes from cost records, never from the agent.
  - The fake transport's costs are labelled "Test transport", as today.
- **Data scientist.** Not applicable. No ranking or scoring. MoSCoW priority is model-authored text and is shown as such.
- **Data engineer.**
  - New `Artifact` table: append-only, org-scoped, unique `(taskId, version)`.
  - Content lives in the store; the sha256 is on the row.
  - `Task` gets `traceIds`, `estimate` and `artifactInputIds`.
  - Two new enum values for blocked reasons, plus `storage_error` (A-15). These enum values must be added in a separate migration before any constraint or trigger uses them (the pattern in `20261010083100…`).
  - No backfill: Phase 2 never wrote artifacts.
  - The artifact version is computed under the project lock already held in `recordCompletion` (`orchestrator.ts:500`).
- **Solutions architect.**
  - New `packages/artifact-store` (Node built-ins only).
  - Worker side: the orchestration root receives the store as an option.
  - API side: reads through it.
  - Reference checks run inside the runtime loop with ids supplied by the orchestrator, plus a re-check at completion.
  - The artifact object is written before the completion transaction (the ADR 0009 orphan model).
  - Docs to update (master-owned): overview module table and dependency rules, agent-execution-contract (Phase 3 section), README env vars and limitations, `.env.example`, backlog.

## 4. Actors and permissions (`requireOrg(request, role)`, `apps/api/src/plugins/auth.ts`)

| Action | Viewer | Admin | Owner | Agent or orchestrator |
|---|---|---|---|---|
| List or read artifacts, download Markdown, read handoffs | ✓ | ✓ | ✓ | – |
| Approve plan (unchanged 2B) | – | ✓ | ✓ | – |
| Retry failed planning task (unchanged rules) | – | ✓ | ✓ | – |
| Create artifact or engineering tasks | – | – | – | orchestrator only |

Another organization's ids return 404. Filter ids from another organization return an empty page (the existing convention, `tasks.ts` comment).

## 5. Requirements

### Agent outputs (shared)

- **REQ-1 (M) — BA v2.** `business_analyst.requirements` v2:
  - `userStories[].id` matches `US-n`, `functionalRequirements[].id` matches `FR-n`, `nonFunctionalRequirements[]` becomes `{ id: NFR-n, statement }`;
  - ids are unique across the whole output;
  - limits stay as v1 (30 / 50 / 30).
  - v1 outputs stay readable (A-1). Source: spec §Agent outputs.
- **REQ-2 (M) — PM backlog.** `product_manager.backlog` v1, with the spec shape and these limits (A-4):
  - epics ≤ 20; stories ≤ 30 per epic and ≤ 150 in total; acceptanceCriteria 1–10;
  - releasePlan ≤ 10; risks, assumptions and openQuestions ≤ 20;
  - `EP-n` and `ST-n` ids unique;
  - every story has ≥ 1 `requirementIds`;
  - every `releasePlan.storyIds` value exists in the same output.
- **REQ-3 (M) — Eng Lead technical plan.** `engineering_lead.technical_plan` v1, with the spec shape and these limits (A-4):
  - components ≤ 30; dataModel ≤ 40 entities with fields ≤ 40 each; decisions ≤ 30; nonFunctional ≤ 30;
  - `engineeringTasks` ≤ 40, with `key` matching `DELEGATION_KEY_PATTERN` and unique;
  - `dependsOn` uses known keys, has no self-dependency and no cycle (reuse `findDelegationGraphIssues`);
  - acceptanceCriteria 1–10; `traceIds` ≥ 1; `estimate` is one of `xs|s|m|l|xl`.
- **REQ-4 (M) — Output size cap.** A per-schema byte cap: 256 KB for BA, PM and Eng Lead; 64 KB for the CEO. It replaces the single `MAX_AGENT_OUTPUT_BYTES` in the runtime check (keep the constant as the default).
- **REQ-5 (M) — Cross-artifact references.** The allowed ids come from the **full** input artifacts, never the truncated text:
  - PM `stories[].requirementIds` and `epics[].requirementIds` must be in the input requirements artifact's US, FR or NFR ids;
  - Eng Lead `traceIds` must be in the US, FR, NFR or ST ids of its input artifacts.
  - An unknown id is an issue in the corrective prompt (C-3).

### Orchestration

- **REQ-6 (M) — Precedence and plan rules.** The orchestrator merges precedence edges BA → PM → ENGINEERING_LEAD among the delegations present with the CEO's `dependsOn`. A CEO output is invalid (it gets the corrective call) when any of these holds (A-3, A-5):
  - the merged graph is cyclic;
  - it delegates more than one task to the same planning role;
  - it delegates PM without BA, or ENGINEERING_LEAD without BA.
- **REQ-7 (M) — Agent assignment.** For runnable roles, assign the oldest eligible agent per role, else `no_eligible_agent`. Delegated roles that cannot run yet:
  - UI_UX, FRONTEND, BACKEND → `role_not_runnable_until_phase_4`;
  - SECURITY, QA → `role_not_runnable_until_phase_5`;
  - new rows never use `_phase_3`.
- **REQ-8 (M) — Approval payload.** It carries the merged `dependsOn`, and `runnable` is true for BA, PM and Eng Lead tasks that have an agent.
- **REQ-9 (M) — Input artifacts.**
  - At `startRun`, inside the transaction, read refs only: the latest version of each succeeded dependency task's artifact. Write `Task.artifactInputIds` and `handoff.context.artifactRefs`.
  - After the commit, load content through the store, verifying the sha256.
  - Build `requiredInputs.artifacts[] = { artifactId, kind, version, title, sha256, ids, truncated, content }`. `ids` is the full stable-id index; `content` is canonical JSON text, capped at 48 KB per artifact and 128 KB in total, cut on a UTF-8 boundary with the marker `…[truncated: <shown> of <total> bytes, sha256 <hex>]`.
  - `dependencyOutputs` is no longer sent for dependencies that have an artifact.
  - `storageKey` and organization ids never reach the prompt.
- **REQ-10 (M) — Completion.** When a planning role's output is valid:
  - write the object first (key `org/<orgId>/project/<projectId>/artifact/<artifactId>.json`, `artifactId` UUIDv7 made in the app);
  - then, in the completion transaction, insert the Artifact row (`version = max + 1`), set `Task.output` (A-2) and complete the task.
  - If the run is not accepted (lost lease, cancelled, budget), no row is written and the orphan object is left for GC.
- **REQ-11 (M) — Engineering tasks.** Eng Lead completion creates its `engineeringTasks` with `createMany`, in the same transaction:
  - `parentTaskId` = Eng Lead task, `createdByAgentId` = Eng Lead agent, `delegationKey` = key;
  - status `blocked` with the phase reason, `assigneeAgentId` null, `outputSchemaId` null;
  - `traceIds`, `estimate`, objective and acceptance criteria copied;
  - dependency edges among themselves.
  - No approval (spec Assumption 2).
- **REQ-12 (M) — Project completion.** `deriveProjectStatus` treats `_phase_4` and `_phase_5` (and the old `_phase_3`) as complete.
- **REQ-13 (M) — Integrity and storage failures.**
  - Input sha256 mismatch, a missing object or a store read error: the run fails `storage_error`, not retryable, with no model call and an operator log naming `artifactId` (A-15). Admin retry is allowed under the existing rules.
  - Store write error: run failed `storage_error`, retryable; the paid calls' cost is still recorded.
- **REQ-14 (M) — Defence in depth.** The orchestrator re-runs Zod, the plan rules and the reference checks on a "succeeded" result before accepting it. A mismatch is `validation_error`, not retryable.
- **REQ-15 (S) — Agent event.** AgentEvent `artifact.created` with `{artifactId, kind, version, sizeBytes, sha256}`. Update the CHECK constraint and add the safe keys to `RUN_EVENT_PREVIEW_FIELDS`.

### Store

- **REQ-16 (M) — `packages/artifact-store`.**
  - Interface: `put(key, bytes) → {sha256, size}`, `get(key, sha256) → bytes`, `exists(key)`.
  - Filesystem driver:
    - root from `ARTIFACT_STORE_DIR`, which must be absolute; the default is `<repo root>/.data/artifacts`, resolved from `import.meta.url` like the worker `.env` (A-8);
    - root `0700`, files `0600`;
    - write-once: temp file → fsync → `link()` to the final name (EEXIST = refuse; never `rename`, which overwrites, C-13) → unlink temp → fsync the directory;
    - keys validated against an id-only pattern, and the resolved path must stay inside the root.
  - `ARTIFACT_STORE_DRIVER=s3` fails fast at startup in both the API and the worker.
- **REQ-17 (M) — Startup check.** The worker verifies at startup that the root exists or can be created, and that it is writable (probe), else it exits 1 with a clear message. The API verifies the driver and the path config at startup. A missing object at read time is a 500 (REQ-22).
- **REQ-18 (S) — GC command.** `pnpm artifacts:gc` (script in `apps/worker`, root alias added by the master) deletes objects with no Artifact row **older than 24 h** (so it never races an in-flight completion). It supports `--dry-run`. Documented in the README.

### Database

- **REQ-19 (M) — Migration.**
  - `Artifact` model per the spec, with `@@index([organizationId, projectId, kind, id])` and `@@index([taskId, version])`;
  - append-only triggers;
  - a notify trigger on INSERT → `artifact.created` with `{organizationId, projectId, taskId, artifactId}`;
  - Task columns; enum values.

### API

- **REQ-20 (M) — `GET /artifacts`.** VIEWER. Filters `projectId`, `kind`, `allVersions`; cursor. Metadata only (no store reads). Default: the latest version per task.
- **REQ-21 (M) — `GET /artifacts/:id`.** VIEWER. Metadata, parsed content (sha256 verified), `versions[]` of the same task, `inputArtifacts[]` (from `Task.artifactInputIds`), and producing task and project refs.
- **REQ-22 (M) — Integrity on read.** Sha256 mismatch or missing object → 500 `ARTIFACT_UNAVAILABLE` (user-safe message, operator log). Content is never served.
- **REQ-23 (M) — `GET /artifacts/:id/markdown`.**
  - Headers: `text/markdown; charset=utf-8`, `Content-Disposition: attachment; filename="<kind>-v<version>.md"` (server-generated, no agent text, A-9), `X-Content-Type-Options: nosniff`.
  - Every agent string is escaped: Markdown metacharacters, HTML `<>&`, table pipes and newlines, and autolink schemes broken.
- **REQ-24 (M) — `GET /projects/:id/handoffs`.**
  - Ordered by task `createdAt, id`.
  - Includes the root task (Owner → CEO) and engineering tasks.
  - Each entry: task (id, title, status, blockedReason), from (role/agent or owner), to (role/agent or null), objective, `artifactsIn[]`, latest run status, `artifactsOut[]`.
  - Hard cap of 200 entries; ≤ 51 are possible under REQ-6.
- **REQ-25 (M) — Existing route changes.**
  - Project detail tasks gain `artifacts[] {id, kind, version, title}`, `traceIds`, `estimate`.
  - `GET /tasks` gains a repeatable `assigneeRole` filter, and counts honour it.
  - `taskOutputResponseSchema` is unchanged (it reads `Task.output`).
- **REQ-26 (M) — Tests.** Every new route joins the isolation sweep. Viewer sweep: no new mutations; assert GETs are allowed.

### Web

- **REQ-27 (M) — `/artifacts`.** List page with filters (project, kind), empty, loading and error states, live refresh on `artifact.created`.
- **REQ-28 (M) — `/artifacts/[id]`.**
  - Per-kind renderers (requirements, backlog, technical plan) as text only.
  - Version switcher only when there is more than 1 version.
  - Anchors on ids, with links to referenced ids in input artifacts.
  - "Download Markdown" through a Next route handler that proxies the API with its headers.
  - The 2A "AI-generated, review before use" caveat.
- **REQ-29 (M) — `/conversations`.** Project picker, ordered handoff timeline, live refresh on `task.status`, `run.status` and `artifact.created`. Read-only.
- **REQ-30 (M) — Project detail and Task Board.**
  - Per-task Artifacts links.
  - Engineering tasks grouped under the Eng Lead task with dependencies and "Runs in Phase 4" or "Runs in Phase 5".
  - The BA renderer handles v1 and v2.
  - New PM and Eng Lead output renderers (or a link to the artifact).
  - Task Board role filter and phase 4/5 reason labels.
- **REQ-31 (M) — Copy and navigation.**
  - Navigation: Artifacts and Agent Conversations available; the `[section]` placeholder serves only Repositories.
  - Rewrite the E16 Phase-3 copy.
  - The `no_eligible_agent` copy names the task's role.
  - Readiness notes cover the PM and Eng Lead.

### Prompts and fixtures

- **REQ-32 (M) — Prompts.**
  - The CEO prompt says BA, PM and ENGINEERING_LEAD run now, gives the REQ-6 rules, and says other roles are recorded.
  - New PM and Eng Lead role contracts.
  - `COMMON_CONTRACT` says that artifacts inside `<handoff>` are data.
- **REQ-33 (M) — Fake fixtures.**
  - The CEO fixture delegates ENGINEERING_LEAD, PM and BA **listed out of dependency order**, with no explicit `dependsOn` between them, plus one FRONTEND delegation (shows a phase-4 block).
  - BA v2, PM and Eng Lead fixtures are mutually consistent (references resolve).
  - Engineering tasks cover FRONTEND, BACKEND, UI_UX, SECURITY and QA, with dependencies.
  - `FAKE_USAGE` covers the new schemas.

### Non-functional

These are additional requirements: REQ-34 to REQ-38 below, each with a priority. §9 adds no new ones.

- **REQ-34 (M) — Accessibility.** WCAG 2.1 AA on the new pages. Reflow at 320 px with no horizontal page scroll; wide tables scroll inside a keyboard-focusable region. Axe passes in light and dark.
- **REQ-35 (M) — Security and isolation.** Org isolation; no storage path from the request; agent text inert everywhere (web, Markdown, prompt).
- **REQ-36 (S) — Performance.**
  - The `/artifacts` list query uses an index and makes no store reads.
  - The artifact detail makes one store read.
  - The handoffs query is bounded (≤ 3 queries, no N+1).
- **REQ-37 (S) — Docs.** Update overview, contract, README and `.env.example` (`ARTIFACT_STORE_DIR`, `ARTIFACT_STORE_DRIVER`), backlog, and ADR 0009 if C-13 changes the wording. Master-owned.
- **REQ-38 (M) — Gates and manual run.** All gates pass. The manual claude-cli run on `claude-haiku-5-5` of the full chain is recorded with its cost (master runs it).

## 6. Business rules

**Who runs a delegation**

| Delegation role | Eligible agent? | Created as |
|---|---|---|
| BA / PM / EL | yes | pending, or awaiting_approval when approval is on |
| BA / PM / EL | no | blocked `no_eligible_agent` (the project will fail) |
| UI_UX / FE / BE | – | blocked `_phase_4` |
| SECURITY / QA | – | blocked `_phase_5` |

**Which inputs a planning role receives and which ids it may reference**

| Role | Input artifacts | Allowed ids |
|---|---|---|
| BA | none (brief and CEO summary, as today) | – |
| PM | requirements | US, FR, NFR |
| EL | requirements, plus backlog if PM present | US, FR, NFR, ST |

**What happens to a run's output**

| Outcome | Artifact row | Object | Task |
|---|---|---|---|
| valid, accepted | yes, version max+1 | yes | succeeded (+ engineering tasks if EL) |
| valid but lease lost, project cancelled, or over budget | no | orphan (GC) | per existing rules |
| store write fails | no | none or partial temp file | failed `storage_error`, retryable |
| input verification fails | – | – | failed `storage_error`, not retryable, no model call |

## 7. Flow and state

1. Owner submits a brief. CEO runs. The approval lists BA, PM and EL as runnable, with merged "After:".
2. Approve. BA is queued (no dependencies) → succeeds → artifact v1, `artifact.created`.
3. PM is queued → its inputs include the requirements artifact → succeeds → artifact.
4. EL → succeeds → artifact, plus ≤ 40 engineering tasks blocked `_phase_4` or `_phase_5`.
5. The project completes.

Task and run state machines are unchanged. The only new terminal reasons are `_phase_4` and `_phase_5`, and the run failure category `storage_error`.

## 8. Data

| Data | Owner and source of truth | Notes |
|---|---|---|
| Artifact metadata | PostgreSQL | append-only |
| Artifact content | store, canonical JSON | `JSON.stringify` of the Zod-parsed output |
| Markdown | derived on request | never stored |
| `Task.output` | kept for every role (A-2) | the task-output route and the 2A/2B renderers depend on it |
| `Task.artifactInputIds` | written at each `startRun` (latest attempt wins) | – |

Volume per project: ≤ 3 artifacts in Phase 3, ≤ 51 tasks.

## 9. Non-functional

Covered by REQ-34 to REQ-38. Additional notes:
- **Prompt and cost.** Input to the Eng Lead can be about 130 KB (about 35k tokens). An agent configured with a small `maxTokensPerRun` will be suspended after the call (existing post-call rule). The readiness note warns, and the manual run uses a null or ≥ 100k limit.
- **Runtime.** The 300 s run timeout may be tight for large real outputs; it is configurable with `WORKER_RUN_TIMEOUT_SECONDS`.
- **Live events.** `artifact.created` carries ids only, far below 8 KB.

## 10. Edge cases

1. **Retry of BA after PM ran.** Impossible: a succeeded BA is not retryable (E10), and PM cannot start before BA succeeds. A failed BA → PM and EL blocked `dependency_not_satisfiable` → retrying BA reopens them (`control.ts:258-271`). No stale downstream in Phase 3 (A-6).
2. **CEO lists PM before BA, or omits dependencies.** Precedence edges fix the order (AC-2).
3. **CEO says BA depends on PM.** Cycle → corrective call. Still invalid → CEO `validation_error`.
4. **CEO delegates PM without BA, or two BAs.** Invalid (REQ-6).
5. **No PM agent registered.** PM blocked `no_eligible_agent`, EL blocked by dependency, the project `failed`. The BA artifact still exists. The new-project page warns beforehand.
6. **PM agent archived, disabled or suspended after delegation.** `agent_unavailable` at claim (existing). Retry refused while archived.
7. **PM references FR-99.** Corrective call lists it. Still wrong → `validation_error`, task failed, retry available.
8. **Requirements artifact over 48 KB.** Content truncated with a marker; the `ids` index is complete, so references still check.
9. **Object missing or tampered before PM runs.** PM run `storage_error`, no call, no cost. API detail 500, never served.
10. **Store root missing or unwritable at worker start.** Exit 1 with a message. Read-only root at API start → reads fail 500; the API does not create the root.
11. **API and worker using different roots.** A-8 resolves the default from the repo root. e2e sets both explicitly.
12. **Crash after the object is written, before the row.** Orphan object; GC removes it after 24 h. A retry writes a new artifactId.
13. **Duplicate completion (late, after reclaim).** No row is written ('late' path). An object may be orphaned.
14. **Very large CEO plan.** CEO capped at 64 KB and ≤ 10 delegations. Approval payload unchanged in size.
15. **Eng Lead with 40 tasks.** Board Blocked column grows by 40 per project (paginated). Handoffs ≤ 51.
16. **Engineering task depending on a missing key.** Graph issue → corrective call.
17. **Project cancelled while EL runs.** Result not accepted, no engineering tasks, orphan object.
18. **Paused project.** Artifact writes happen only on accepted completion; existing rules apply.
19. **Old 2A/2B BA outputs (v1).** Render through the v1 renderer. No artifact exists for them; the Artifacts page shows none for those projects.
20. **Viewer downloads Markdown.** Allowed. A URL with another organization's id → 404.
21. **Agent text containing `</handoff>`, `<script>`, `[x](javascript:…)` or `| --- |`.** Inert in the prompt (existing `inertJson`), the web (text nodes) and Markdown (escaped).
22. **Key or path traversal.** Keys are built from validated uuids only; the driver refuses any resolved path outside the root.
23. **Artifact title.** Equals the task title (CEO-authored text). Rendered as text, never used in filenames.

## 11. Acceptance criteria

| AC | REQ | Given / When / Then |
|---|---|---|
| AC-1 | 1, 2, 3, 4 | Given each schema, when an output has duplicate ids, a story with no AC, an EL cycle, unknown releasePlan or dependsOn keys, or is over 256 KB (64 KB for the CEO), then validation fails with a named issue. Valid fixtures pass. A v1 BA output parses through the legacy parser. |
| AC-2 | 6, 8 | Given a CEO output listing EL, PM, BA with no dependsOn, when accepted, then TaskDependency rows give PM→BA and EL→PM (and EL→BA), and the approval payload `dependsOn` shows them. |
| AC-3 | 6 | Given a CEO output where BA depends on PM, or two PM delegations, or PM without BA, then the runtime makes the corrective call with that issue; if still invalid, the CEO task fails with `validation_error`. |
| AC-4 | 7, 11, 12 | Given the fake chain, then FE, BE and UI_UX tasks are blocked `_phase_4`, SEC and QA `_phase_5`; no new row uses `_phase_3`; the project is `completed`. |
| AC-5 | 9 | Given PM starts, then its prompt (stdin) contains the requirements artifact as inert data with `ids`, `sha256`, `version`; no `storageKey` or org id; no `dependencyOutputs` for that dependency; `Task.artifactInputIds` is set. |
| AC-6 | 9 | Given an input artifact over 48 KB (or total over 128 KB), then content is cut with the marker and the full `ids` index is present. |
| AC-7 | 5, 14 | Given a PM output citing FR-99 (fake `respond`), then call 1 is rejected with an issue naming FR-99, and call 2 (valid) is accepted with 2 cost records. If both cite it: failed `validation_error`, no artifact. |
| AC-8 | 10, 19 | Given an accepted planning output, then exactly 1 object and 1 Artifact row (version 1, sha256 and size match) exist, `artifact.created` is notified after commit (not on rollback), and the row rejects UPDATE and DELETE. |
| AC-9 | 10 | Given a lost lease, cancelled project or budget-exceeded run with a valid planning output, then no Artifact row is written. |
| AC-10 | 13 | Given a tampered or missing input object, then the run fails `storage_error` (not retryable), makes no model call, and logs the artifactId. Given a store write failure, then the run fails retryable and its cost is recorded. |
| AC-11 | 11 | Given the EL fixture, then N engineering tasks are created in one statement with `traceIds`, `estimate`, edges and `parentTaskId`, and no approval is created. |
| AC-12 | 16, 17 | Filesystem store: a put twice on the same key → refused; `../` or a non-id key → refused; a read with a wrong sha256 → error; modes 0600/0700. `s3` driver → startup fails. An unwritable root → worker exits 1. |
| AC-13 | 18 | Given an orphan older than 24 h and one newer, when GC runs, then only the old one is deleted; `--dry-run` deletes none. |
| AC-14 | 20, 21, 22 | `GET /artifacts` returns the latest per task by default; with `allVersions`, all (seeded v2). Detail returns verified content, versions and inputs. A tampered object → 500 `ARTIFACT_UNAVAILABLE`, no content. |
| AC-15 | 23 | Markdown route headers exactly as REQ-23. Agent text with `<b>`, `[a](javascript:x)`, `https://evil`, `|` and newlines in a table cell is escaped, so nothing renders as HTML or a link. |
| AC-16 | 24 | Handoffs return root, delegations and engineering tasks in order, with artifactsIn and artifactsOut. |
| AC-17 | 26 | Each new route returns 404 for another organization's ids; `?projectId=` of another organization returns empty; a viewer gets 200 on every GET. |
| AC-18 | 25 | Project detail tasks include `artifacts`, `traceIds`, `estimate`; `GET /tasks?assigneeRole=FRONTEND` filters, and counts match. |
| AC-19 | 27, 28, 29, 30, 31 | e2e (fake): register CEO, BA, PM, EL → submit → approval shows "3 tasks will run" with merged "After:" → approve → all three artifacts appear on `/artifacts` without reload → open each (sections render) → Download Markdown (header and file name) → `/conversations` shows the ordered timeline → project detail shows engineering tasks under the EL with "Runs in Phase 4/5" → Task Board role filter. |
| AC-20 | 34 | Axe passes on `/artifacts`, `/artifacts/[id]` (each kind), `/conversations`, in light and dark. Phone (Pixel 7) artifact detail has no horizontal page scroll. |
| AC-21 | 1, 30 | A stored v1 BA output renders structured (not raw JSON) on the project page; a v2 output shows ids. |
| AC-22 | 31 | Nav shows Artifacts and Agent Conversations as available; Repositories says Phase 4; blocked-note, board and readiness copy have no "Phase 3" promise. |
| AC-23 | 38 | All gates pass. The manual haiku run of the full chain is recorded with its cost. |

**Test scenarios** (H = happy, N = negative, P = permission, E = edge):

| TS | Proves | Level |
|---|---|---|
| TS-1 | AC-1 | unit, H/N |
| TS-2 | AC-2, AC-3 | unit (shared) + orchestration integration, H/N |
| TS-3 | AC-4, AC-11 | worker/orchestrator integration, fake chain, H |
| TS-4 | AC-5, AC-6 | orchestrator integration (inspect `FakeTransport.requests`), H/E |
| TS-5 | AC-7 | runtime unit + integration, N |
| TS-6 | AC-8, AC-9 | integration incl. NOTIFY after commit, E |
| TS-7 | AC-10 | integration with a store test double or chmod, N |
| TS-8 | AC-12, AC-13 | artifact-store unit + GC integration, N/E |
| TS-9 | AC-14 to AC-18 | API integration, H/N/P (isolation sweep) |
| TS-10 | AC-21, AC-22 | web component (renderers v1/v2/PM/EL, escaping, version switcher with 1 and 2 versions, nav), H/E |
| TS-11 | AC-19, AC-20 | e2e, H/P |
| TS-12 | AC-23 | manual (master) |

**Traceability:**

| OBJ | REQ | AC |
|---|---|---|
| OBJ-1 | 1–17, 19, 32, 33 | 1–13, 21 |
| OBJ-2 | 20–31, 34 | 14–20, 22 |
| OBJ-3 | 1–6, 14 | 1, 3, 7 |

All: REQ-35 to REQ-38 → AC-15, AC-17, AC-23.

## 12. API inventory

| Route | Status | Tests |
|---|---|---|
| `GET /api/v1/artifacts` | missing | add (isolation, viewer) |
| `GET /api/v1/artifacts/:id` | missing | add |
| `GET /api/v1/artifacts/:id/markdown` | missing | add |
| `GET /api/v1/projects/:id/handoffs` | missing | add |
| `GET /api/v1/projects/:id` | exists (`modules/projects/routes.ts`); lacks `artifacts`, `traceIds`, `estimate` | extend `projects.test.ts` |
| `GET /api/v1/tasks` | exists (`modules/tasks/routes.ts`); lacks `assigneeRole` | extend `tasks.test.ts` |
| `GET /api/v1/projects/:id/tasks/:taskId/output` | exists, unchanged | regression for v1/v2 |
| `GET /api/v1/events/stream` | exists; needs the `artifact.created` type and `artifactId` | extend events tests |
| Web route handler `/api/artifacts/[id]/markdown` | missing (frontend) | – |

## 15. Dependencies, conflicts and change impact

**Dependencies.** Phase 2B is merged into this stack and ready. There is no S3 (by design).

**Conflicts, each with its resolution:**

- **C-1. BA v2 vs v1 rendering.** `Task.outputSchemaId` stores no version, and the web parses with the current schema (`task-output.tsx:154-160`). Resolution: a shared `parseAgentOutput(schemaId, output) → {version, data} | null` tries the current version, then legacy v1. Both renderers are kept. (A-1)
- **C-2. Spec "content never in the DB row" vs `Task.output` written for every role** (`orchestrator.ts:606`). Resolution: it applies to the Artifact row. `Task.output` is kept, because the task-output route, renderers and approvals depend on it. (A-2)
- **C-3. Spec "orchestrator validates references after schema validation, issue becomes the corrective prompt" vs the corrective loop living in the DB-free runtime.** Resolution:
  - `StartedRun` and `runAgentTask` gain `acceptanceContext: { referenceIds }`, data computed by the orchestrator from the full input artifacts;
  - a shared pure function `findOutputAcceptanceIssues(schemaId, output, context)` (the REQ-6 plan rules and the REQ-5 references) runs in the runtime after Zod, inside the 2-call loop;
  - the orchestrator re-runs it at completion (REQ-14).
- **C-4. Precedence edges vs `findDelegationGraphIssues` in the CEO Zod `superRefine`.** Resolution: do **not** change the CEO schema; old stored CEO outputs must keep parsing for display. Merged-graph, one-per-role and missing-upstream checks are acceptance issues (C-3 mechanism). `createDelegatedTasks` writes the merged edges, deduplicated as today.
- **C-5. "A retry adds a version" vs the retry rules** (a succeeded task cannot be retried; a failed run writes no artifact). Resolution: Phase 3 always produces version 1. The version machinery (max+1, unique, `allVersions`, switcher when > 1) ships and is tested by **seeding** a second version in API and component tests. e2e does not switch versions; "downstream uses the latest" is tested with a seeded v2. (A-6)
- **C-6. A new package for the API.** It violates `overview.md:45` and `apps/api/eslint.config.js`. Resolution: allow `@aico/artifact-store` in the API rule and `import-boundary.test.ts`. The package depends only on Node built-ins; `@aico/orchestration` (root) depends on it; `orchestration/control` must not import it. The master updates `overview.md`.
- **C-7. 256 KB outputs vs argv.** Content and prompt are on stdin, so there is no limit there. The output JSON schemas go on argv. Resolution: a unit test asserts each `outputJsonSchema(id)` is under 32 KB and the system prompt under 64 KB.
- **C-8. Input loading inside the `startRun` transaction** (`orchestrator.ts:405`). Resolution: refs inside the transaction, I/O after the commit (REQ-9). A load failure completes through `completeRun` with a synthetic failed result.
- **C-9. Every existing chain test changes.** The fake CEO fixture and new runnable roles: with only CEO and BA registered, the project now **fails** (PM `no_eligible_agent`, E9). Affected:
  - orchestration `test/fixtures.ts` `createCompany` (add pm and el, default created);
  - `orchestrator.test.ts`, `controls.test.ts`;
  - API `projects`, `tasks`, `runs`, `approvals`, `usage`, `isolation` tests;
  - e2e `phase2a-projects` ("delegates 1 task", the PM "don't run yet" note, `$0.013200` totals), `phase2b-controls`, `shell.spec:13`, `responsive.spec`;
  - `helpers.registerCeoAndAnalyst` → add `registerPlanningTeam`;
  - `apps/api/scripts/seed.ts` (add PM and EL).
- **C-10. Phase-3 copy and constants** (E16, `README.md:140`). Rewrite all of it.
- **C-11. `liveEventSchema` strips `artifactId`.** Add the optional field and the type (E13).
- **C-12. `ArtifactRef.kind` lacks `technical_plan`** (E19). Add it to the type and the contract doc.
- **C-13. ADR 0009 "exclusive create, then fsync and rename".** `rename` silently overwrites, so it is not write-once. Resolution: use `link()` + EEXIST. The master amends the ADR wording.
- **C-14. Spec "Task Board filter by role" vs no API filter.** Add `assigneeRole` (REQ-25).

**Change impact.**
- Project detail: new groups and links.
- Approvals: more runnable tasks, merged "After:".
- Task Board: about 40 more blocked cards per project.
- Budget: new roles' spend appears automatically.
- Agent Activity: unchanged.
- Worker env and startup: new.
- Bundle smoke tests (worker and API) must set `ARTIFACT_STORE_DIR` to a temp dir.

## 16. Glossary

- **Artifact:** an immutable, versioned document produced by a planning task (DB row plus store object).
- **Kind:** `requirements`, `backlog` or `technical_plan`.
- **Version:** per task, starting at 1.
- **Storage key:** server-generated path built from ids only.
- **Input artifact:** an upstream artifact given to a run.
- **Stable id:** US-n, FR-n, NFR-n, EP-n, ST-n.
- **Trace id (engineering task):** a stable id an engineering task fulfils. Not the W3C `traceId` of runs; the UI says "Traces to".
- **Engineering task:** an Eng Lead–proposed task for FE, BE, UI_UX, SEC or QA, blocked until Phase 4 or 5.
- **Handoff:** one task's delegation edge from → to, shown on Agent Conversations.
- **Precedence edge:** an implicit BA → PM → EL dependency added by the orchestrator.
- **Orphan:** a store object with no row.

## 17. Assumptions (accepted) and risks

- **A-1:** BA v2 replaces v1 for new runs. v1 is read-only through the legacy parser. No content migration.
- **A-2:** `Task.output` is still written for planning roles. The Artifact is the canonical, downloadable, versioned copy.
- **A-3:** At most one delegation per planning role per CEO plan.
- **A-4:** The array caps in REQ-2 and REQ-3.
- **A-5:** PM requires a BA delegation; EL requires a BA delegation (PM optional). Otherwise the CEO output is invalid.
- **A-6:** No regenerate or re-run of a succeeded planning task in Phase 3. Versions above 1 come only in later phases.
- **A-7:** Allowed reference ids: PM → US, FR, NFR; EL → US, FR, NFR, ST.
- **A-8:** The store root default is resolved from the repo root, and must be absolute when set. The API and worker must share it. e2e uses `<repo>/.data/artifacts-e2e`, wiped by the e2e reset.
- **A-9:** The Markdown file name is `<kind>-v<version>.md`.
- **A-10:** Artifact title = task title.
- **A-11:** Handoffs include the root and engineering tasks; no pagination (cap 200).
- **A-12:** Engineering task `estimate` uses the same `xs…xl` scale. Its `key` is stored in `delegationKey`.
- **A-13:** Truncation order follows precedence (requirements, then backlog). Total cap 128 KB.
- **A-14:** `artifact.created` is an SSE type and an AgentEvent type.
- **A-15:** New run failure category `storage_error`.
- **A-16:** GC grace period 24 h; `--dry-run` supported.
- **A-17:** No audit-log rows for artifact creation (system output, recorded as AgentEvents) or for downloads.
- **A-18:** A missing PM or EL agent fails the project, consistent with BA in 2A.
- **A-19:** The fake CEO fixture adds one FRONTEND delegation (REQ-33).
- **A-20:** The UX spec lives at `docs/superpowers/specs/2026-10-10-phase3-ux.md`.
- **A-21:** `/conversations` defaults to the most recently created project when no `?projectId` is given (UX may refine).
- **A-22:** The UI_UX role → phase 4 reason.
- **A-23:** Artifacts are listed newest first.
- **A-24:** The project picker lists at most 100 recent projects.
- **A-25:** No retention or deletion of artifacts.
- **A-26:** The manual real run is done by the master, not QA.

**Risks.**
- Real-model outputs for the Eng Lead may approach timeout or token limits (use haiku, null `maxTokensPerRun`).
- Prompt injection between agents: mitigated by inert data and reference checks; residual risk is misleading but valid text, which is shown with the caveat.
- Single-host store: the API and worker must share a disk. Documented in ADR 0009.
- e2e runtime grows by about 3 sequential runs × 2.5 s per chain test.

## 18. Stages

| Stage | Run? | Reason |
|---|---|---|
| ux-ui-agent | run | two new pages, project-detail and board changes, copy rewrite |
| backend-agent | run | schema, shared contract, store package, orchestration, runtime, worker, API |
| frontend-agent | run | `apps/web` |
| accessibility-agent | run | new UI |
| security-agent | run, **mandatory** | prompt injection between agents, new API routes, file storage and path handling, user-content download |
| performance-agent | run | new list queries, larger prompts and payloads, a new SSE type, board volume, file I/O on the run path |
| qa-agent | run | – |
| code-reviewer | run | – |
| seo-agent | skip | no public page changes |
| test-coverage-checker | skip | not requested |

## 19. Agent briefs

```
Brief for: ux-ui-agent
Goal: Specify /artifacts, /artifacts/[id], /conversations and the project-detail/Task Board/approval/new-project changes so frontend builds without inventing behaviour.
Requirements: REQ-8, 21, 24, 27–31, 34. Assumptions A-1–A-26.
Acceptance criteria: AC-19–22.
Files in scope: write docs/superpowers/specs/2026-10-10-phase3-ux.md, extending 2A §0/§2/§3 and 2B UX conventions (docs/superpowers/specs/2026-10-10-phase2a-ux.md, …-phase2b-ux.md). Read apps/web/src/components/projects/{task-output,blocked-note,task-tree,readiness-notes}.tsx, components/approvals/plan-details.tsx, lib/projects/format.ts, lib/tasks/board.ts, lib/navigation.ts, app/(app)/[section]/page.tsx, packages/ui components (table, badge, select, alert).
Decisions already made: content is text only (no HTML or Markdown rendering of agent text); "AI-generated, review before use" caveat; version switcher only when versions > 1; Download Markdown filename <kind>-v<version>.md; engineering tasks grouped under the Eng Lead task with "Runs in Phase 4" or "Runs in Phase 5"; Conversations is a read-only ordered list, not chat; live refresh via the existing LiveEventsProvider (debounce 300 ms); nothing simulated.
Constraints: WCAG 2.1 AA; 320 px reflow (wide tables scroll in a focusable region, the task-output.tsx RawOutput pattern); existing status vocabulary and tokens; no new colours or animation.
Watch for:
- renderers for requirements v1 and v2, backlog (epics → stories, MoSCoW, estimate, release plan) and technical plan (architecture, decisions, NFRs, engineering tasks with dependencies and "Traces to" links);
- anchors for stable ids and cross-artifact links;
- copy for blocked reasons _phase_4, _phase_5, legacy _phase_3, role-generic no_eligible_agent, and the run failure storage_error ("stored document failed its integrity check" vs "couldn't be saved; retry");
- readiness notes for missing PM and Eng Lead agents and small maxTokensPerRun;
- the approval card with 3 runnable tasks and merged "After:";
- empty, loading, error (ARTIFACT_UNAVAILABLE) and Viewer states;
- live-region rules (an artifact appearing announces once);
- Task Board role filter and the phone layout;
- nav entries (Repositories stays Phase 4);
- "Trace id" wording distinct from run trace ids.
Done when: every page and state has structure, copy, role variants, breakpoints and announcement rules, traced to REQ ids.
```

```
Brief for: backend-agent
Goal: Implement Phase 3 data, store, orchestration, runtime, worker and API per the spec, ADR 0009 and this analysis, with integration tests on real Postgres.
Requirements: REQ-1–26, 32, 33, 35–37 (code side). Assumptions A-1–A-26; conflicts C-1–C-14 as resolved.
Acceptance criteria: AC-1–18, 21 (shared parser), 23 (gates).
Files in scope:
- packages/shared: schemas/agent-outputs.ts (BA v2 plus a legacy v1 export, PM, EL, per-schema maxBytes, id regexes, parseAgentOutput, findOutputAcceptanceIssues, planning precedence merge), orchestration.ts (runnable roles, reasons, storage_error, blockedReasonForRole), schemas/{artifacts (new), projects, tasks, events}.ts.
- packages/artifact-store (new): interface, filesystem driver, key builder, s3 stub.
- packages/database: schema.prisma, migrations (enum values first, separate from their use; Artifact, append-only plus notify trigger, AgentEvent CHECK, Task columns, indexes).
- packages/agent-runtime: run-agent-task.ts (acceptanceContext, per-schema cap), prompt.ts (CEO, PM, EL contracts), types.ts (ArtifactRef kind technical_plan), transports/fake.ts (fixtures, usage).
- packages/orchestration: delegation.ts, workflow.ts (per-role eligibility, merged edges, engineering tasks), orchestrator.ts (refs in tx, load after commit, write before completion tx, re-check, storage_error), project-status.ts, test/fixtures.ts.
- apps/worker: env.ts, main.ts (store options, startup probe), scripts/artifacts-gc.ts, bundle smoke.
- apps/api: modules/artifacts (new: routes, service, markdown.ts), projects (handoffs, detail fields), tasks (assigneeRole), app deps (store), env (ARTIFACT_STORE_DIR/DRIVER), eslint.config.js plus import-boundary.test.ts, isolation.test.ts, scripts/seed.ts (PM, EL).
Decisions already made:
- Task.output kept (A-2); CEO schema unchanged; acceptance checks via shared function run in the runtime loop plus at completion (C-3, C-4);
- link()-based write-once (C-13); keys org/<org>/project/<project>/artifact/<id>.json from validated uuids;
- 48 KB per artifact, 128 KB total, ids index never truncated, no storageKey or org id in the prompt;
- version = max+1 under the project lock;
- engineering tasks via createMany, no approval;
- storage_error semantics REQ-13; 500 ARTIFACT_UNAVAILABLE on read failure.
Constraints:
- invariant 1 (only orchestration writes status), lock order (contract §2B), TX_OPTIONS, no I/O inside transactions;
- overview dependency rules (C-6: control must not import artifact-store);
- NOTIFY ids only;
- the Prisma enum-in-separate-migration rule (migrations/20261010083100…);
- UUIDv7 for artifactId generated in the app.
Watch for:
- an orphan on every non-accepted path; GC 24 h grace;
- the paid cost recorded when the store write fails;
- a late completion writes no row;
- `dependencyOutputs` no longer duplicating artifact content;
- outputJsonSchema size test (C-7);
- all chain tests and fixtures re-baselined (C-9);
- liveEventSchema artifactId (C-11);
- cross-org filter ids give an empty page;
- the Markdown escaping table (REQ-23);
- bundle smoke tests set ARTIFACT_STORE_DIR to a temp dir;
- stop any server you start.
Done when: pnpm typecheck, lint, test (with db:start) and build pass; every new or changed route has isolation and viewer coverage; land packages/shared first and hand frontend the final schemas.
```

```
Brief for: frontend-agent
Goal: Build /artifacts, /artifacts/[id], /conversations and the project, Task Board, approval, new-project and nav changes from the Phase 3 UX spec against the contract backend lands.
Requirements: REQ-27–31, 34; consumes 20–25. Assumptions A-1–A-26.
Acceptance criteria: AC-19–22 (component tests for renderers, escaping, version switcher with 1 and 2 versions, nav; e2e specs updated or added).
Files in scope: apps/web/src/app/(app)/{artifacts,artifacts/[artifactId],conversations}/ (page, loading, not-found), app/api/artifacts/[id]/markdown/route.ts (proxy that preserves Content-Type, Content-Disposition and nosniff; forwards only the session cookie and x-requested-with, like app/api/events), lib/api fetchers, components/{artifacts,conversations}/*, components/projects/{task-output (parseAgentOutput v1/v2, PM, EL), blocked-note, task-tree, readiness-notes}.tsx, lib/projects/format.ts, lib/tasks/board.ts, lib/navigation.ts (Artifacts and Conversations available), e2e/{helpers (registerPlanningTeam), phase2a-projects, phase2b-controls, shell, responsive}.spec.ts plus a new phase3-planning.spec.ts, playwright.config.ts (same absolute ARTIFACT_STORE_DIR for api and worker; wipe in reset).
Decisions already made: agent text renders as React text only; never import @aico/database; never change packages/shared; live refresh on artifact.created, task.status, run.status.
Constraints: the 2A and 2B UX conventions; WCAG 2.1 AA; 320 px; the existing proxyRead pattern; no new dependencies without need.
Watch for:
- v1 BA rows still render structured (AC-21);
- version switcher hidden at 1 version;
- download through the web origin;
- ARTIFACT_UNAVAILABLE state;
- 40 engineering tasks on the board and project page;
- removed Phase-3 copy (C-10);
- e2e timing with 4 sequential fake runs (2.5 s each), so allow at least 45 s for the chain;
- you may write e2e specs but do not run pnpm e2e (qa-agent does); stop any dev server you start.
Done when: typecheck, lint, unit and component tests and build pass, and the UX spec states are implemented.
```

```
Brief for: accessibility-agent
Goal: Verify WCAG 2.1 AA on the new and changed UI.
Requirements: REQ-34, 28–31. Acceptance criteria: AC-20, 22.
Files in scope: the diff in apps/web against REQUIRED REVIEW_BASE=feat/phase2b-controls-visibility (artifacts, conversations, project and task components, nav).
Decisions already made: Phase 3 UX spec; text-only rendering; scrollable focusable regions for wide tables.
Constraints: WCAG 2.1 AA (2.2 AA where axe tags it, e2e/helpers.ts); 320 px reflow; light and dark.
Watch for:
- heading structure of long artifacts;
- table semantics for FR, NFR, stories and engineering tasks;
- anchor links moving focus;
- the version switcher's label and state;
- the download link's name (includes the kind and version);
- live-region spam when three artifacts arrive;
- the project picker label;
- the timeline as a list with meaningful entry names;
- target sizes on phone;
- colour-only priority and estimate badges.
Done when: findings in the standard shape; you do not run pnpm e2e (read e2e/axe results from qa).
```

```
Brief for: security-agent
Goal: Review Phase 3 for injection, isolation, storage and download risks (mandatory: prompt injection between agents, API routes, file handling, user content).
Requirements: REQ-9, 10, 13, 16, 17, 20–24, 26, 35. Acceptance criteria: AC-5, 8, 10, 12, 14, 15, 17.
Files in scope: packages/artifact-store, packages/agent-runtime/src/prompt.ts and run-agent-task.ts, packages/orchestration/src/orchestrator.ts (input assembly, write path), apps/api/src/modules/artifacts (incl. markdown.ts), apps/api eslint dependency rule, apps/web/src/app/api/artifacts/[id]/markdown/route.ts, migrations (Artifact triggers). REVIEW_BASE=feat/phase2b-controls-visibility.
Decisions already made: keys from validated ids only; link()-based write-once; 0600 files, 0700 root; sha256 verified on every read; 500 on mismatch, never served; Content-Disposition server-generated; nosniff; agent text inert in prompt, web and Markdown; storageKey and org ids never in prompts; acceptance re-checked at completion.
Constraints: overview security invariants; OWASP ASVS V5 (output encoding) and V12 (files); OWASP LLM01 (prompt injection).
Watch for:
- path traversal or symlink following in the driver (lstat; refuse symlinks in the root);
- temp-file names inside the root;
- TOCTOU between exists and put;
- Markdown escaping completeness (HTML, links, autolinks, images, tables, code fences, leading #, >, -);
- filename injection;
- the web proxy forwarding arbitrary headers;
- cross-org reads via allVersions, input artifacts or handoffs;
- error messages leaking filesystem paths;
- GC deleting objects of in-flight runs;
- the ARTIFACT_STORE_DIR env being trusted;
- an upstream agent instructing a downstream one through artifact text;
- fabricated references.
Done when: findings in the standard shape; do not run pnpm e2e; stop any server you start.
```

```
Brief for: performance-agent
Goal: Check the new queries, I/O on the run path and payload sizes.
Requirements: REQ-9, 20, 21, 24, 25, 36. Acceptance criteria: AC-14, 16, 18.
Files in scope: apps/api/src/modules/{artifacts,projects,tasks}, the Artifact indexes in the migration, packages/orchestration/src/orchestrator.ts (startRun refs query, post-commit load, pre-completion write), the artifact-store filesystem driver, the web artifact detail renderer. REVIEW_BASE=feat/phase2b-controls-visibility.
Decisions already made: list makes no store reads; one store read per detail; handoffs ≤ 3 queries, cap 200; no I/O inside transactions; outputs ≤ 256 KB, prompt inputs ≤ 128 KB.
Constraints: pool sizing (apps/worker/src/env.ts workerPoolSize); TX_OPTIONS 15 s; ADR 0008 payload rules.
Watch for:
- the "latest version per task" query plan (DISTINCT ON vs subquery) with cursor;
- an N+1 in handoffs and project-detail artifacts;
- fsync cost on the completion path;
- the Task Board with +40 blocked tasks per project (counts query);
- the server-render size of a 256 KB artifact (~150 stories);
- SSE refresh storms when 3 artifacts and 40 tasks are inserted in one transaction (40 task.status notifications), so debounce must coalesce;
- prompt size vs maxTokensPerRun.
Done when: evidence-based findings with query plans or measurements; do not run pnpm e2e.
```

```
Brief for: qa-agent
Goal: Prove AC-1–AC-23 with real evidence and run every gate, including pnpm e2e (you are the only agent that runs it).
Requirements: all. Acceptance criteria: AC-1–23; scenarios TS-1–TS-11 (TS-12, the manual real run, is the master's: do not run claude-cli).
Files in scope: the whole diff vs REVIEW_BASE=feat/phase2b-controls-visibility; test suites in packages/*, apps/api, apps/worker, apps/web (unit, component, e2e).
Decisions already made: A-1–A-26; C-5 means e2e does not switch versions (seeded v2 is covered at API and component level); a missing PM or EL agent fails the project (A-18).
Constraints: pnpm db:start before pnpm test; report each command with its real exit code; Playwright uses the fake transport only and both api and worker share ARTIFACT_STORE_DIR; stop every server you start.
Watch for:
- re-baselined 2A and 2B e2e (C-9) still asserting their original intent (approval, pause, cancel, budget);
- the chain completing inside test timeouts (4 × 2.5 s runs);
- artifacts appearing live without reload;
- Markdown download headers and content;
- axe on all new pages in both themes and the phone layout;
- the regression where v1 BA output renders structured;
- isolation sweep coverage for every new route;
- that no row uses _phase_3 for new delegations.
Done when: PASS, PASS WITH RISK or FAIL with evidence per AC and every gate's output and exit code.
```

```
Brief for: code-reviewer
Goal: Independently review the Phase 3 diff for correctness, adherence to rule sources and the resolutions in this analysis.
Requirements: all; especially C-1–C-14 resolutions and invariants. Acceptance criteria: AC-1–23.
Files in scope: git diff against REVIEW_BASE=feat/phase2b-controls-visibility (stop if the file count is far larger than this change).
Decisions already made: A-1–A-26; spec and ADR 0009 as amended by C-13.
Constraints: docs/architecture/overview.md (dependency rules incl. the new artifact-store allowance), agent-execution-contract invariants 1–6, lock order, ADR 0005–0009, the 2B analysis conventions.
Watch for:
- I/O inside transactions;
- a row without an object (must be impossible);
- acceptance checks duplicated inconsistently between runtime and orchestrator (one shared function);
- the CEO schema changed (must not be);
- legacy v1 parsing;
- enum migration ordering;
- write-once semantics;
- escaping completeness;
- tests updated rather than weakened;
- docs updates owed to the master (overview, contract, README, .env.example, backlog, ADR 0009 wording);
- servers left running.
Done when: APPROVE with no open in-scope finding, or findings in the standard shape (list consultations for security, performance or accessibility as needed).
```

## 20. Open questions

None blocking. All gaps are resolved by A-1 to A-26 under the owner's instruction. Worth surfacing to the owner later:
- A-6: no "regenerate artifact" until Phase 4.
- A-18: projects fail without PM and EL agents.

## 21. Scope

- **In scope:** REQ-1 to REQ-38.
- **Out of scope:**
  - running FE, BE, UI/UX, Security and QA work;
  - editing artifacts;
  - regenerating or re-running succeeded tasks;
  - S3;
  - retention;
  - chat;
  - audit rows for artifacts;
  - downloads other than Markdown.
- **Future work:**
  - Phase 4: owner approval of the technical plan before engineering starts; artifact versions above 1 via rework loops; an S3 driver for multi-host; the `design_spec` and `architecture` kinds.
  - Phase 5: QA and security artifacts.
  - Phase 2B follow-ups: unchanged.

## 22. Sources read

**Docs:**
- `.claude/agents/requirements-analyst.md`, `.claude/orchestration.md`
- `docs/superpowers/specs/2026-10-10-phase3-autonomous-planning-design.md`, `…-phase2a-orchestration-engine-design.md`, `…-phase2b-controls-visibility-design.md` (2B UX spec headings)
- `docs/superpowers/analysis/2026-10-10-phase2b-requirements.md` (structure and briefs)
- `docs/decisions/0005`–`0009`
- `docs/backlog.md`, `docs/architecture/overview.md`, `docs/architecture/agent-execution-contract.md`

**Shared, runtime, orchestration:**
- `packages/shared/src/{orchestration,agents,departments}.ts`
- `packages/shared/src/schemas/{agent-outputs,projects,tasks,runs,events}.ts`
- `packages/agent-runtime/src/{prompt,run-agent-task,types}.ts`, `transports/{fake,claude-cli}.ts`
- `packages/orchestration/src/{orchestrator,workflow,delegation,control,project-status,index}.ts`, `package.json`, `test/fixtures.ts` (exports)

**Database:**
- `packages/database/prisma/schema.prisma` (Project to AgentEvent)
- the migrations `phase2b_live_event_triggers`, `phase2b_task_reason_constraint` and phase2a lines 281–306

**Apps:**
- `apps/worker/src/{main,env,transport}.ts`, `package.json`, `tsup.config.ts`, `bundle-smoke.test.ts`
- `apps/api/eslint.config.js`, `import-boundary.test.ts`, `isolation.test.ts` (structure), `modules/projects/{routes,service}.ts` (parts), `package.json`, `tsup.config.ts`
- `apps/web/src/lib/navigation.ts`, `app/(app)/[section]/page.tsx`, `components/projects/{task-output,blocked-note}.tsx`, the task-output proxy route, `approvals/plan-details.tsx` (grep)
- `playwright.config.ts`, `e2e/{helpers,phase2a-projects,shell}.spec.ts` (parts)

**Root:** root `package.json`, `.gitignore`, `.env.example`, `eslint.config.js`.