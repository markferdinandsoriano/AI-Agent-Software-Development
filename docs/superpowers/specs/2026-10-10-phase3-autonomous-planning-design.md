# Phase 3 — Autonomous Project Planning: Design Spec

**Date:** 2026-10-10
**Branch:** `feat/phase3-autonomous-planning` (stacked on `feat/phase2b-controls-visibility`)
**Scope:** Phase 3 in `docs/backlog.md`, plus the Agent Conversations page deferred from 2B.
**Decision mode:** Owner asked for Phases 2–6 end to end without waiting ("follow what you recommend"). Choices below are recommendations recorded as assumptions; ADR 0009 holds the storage reasoning.

## Goal and acceptance

The AI organization turns a brief into a complete, reviewable plan: requirements, a prioritized backlog of epics and stories, a technical plan, and the engineering tasks Phase 4 will execute — each stored as a versioned artifact and passed from agent to agent by reference.

**Acceptance:** the owner submits a brief and approves the CEO plan; the Business Analyst produces a requirements specification; the Product Manager, given the requirements artifact, produces a prioritized backlog (epics → stories with acceptance criteria and MoSCoW priority); the Engineering Lead, given both artifacts, produces a technical plan and engineering tasks with dependencies. The orchestrator creates those engineering tasks (blocked until Phase 4/5 because their roles cannot run yet), the Artifacts page shows the three documents with versions and a Markdown download, and the Conversations page shows every handoff in order with the artifacts it carried.

**Success criteria**

1. The planning chain runs CEO → BA → PM → Eng Lead in dependency order regardless of the order the CEO lists delegations.
2. Each downstream agent receives the upstream artifacts' content in its handoff (bounded), and its output references them.
3. Artifacts are immutable, content-addressed (sha256 verified on read), versioned per task (the model supports versions; in Phase 3 only failed tasks can be retried and they have no artifact, so every artifact is version 1 until a later phase adds re-runs — analysis A-6), and never stored in the database row.
4. Engineering tasks and their dependencies appear on the project page and Task Board with the reason they are not yet runnable.
5. Plan quality guardrails: every story has ≥ 1 acceptance criterion; every engineering task traces to ≥ 1 story or requirement id; dependency graphs are acyclic. Violations are invalid output (corrective call).
6. All gates pass; e2e covers the acceptance flow on the fake transport; one manual real run (claude-cli, haiku) of the full chain is recorded.

## Out of scope

Running FE/BE/UI-UX/Security/QA roles (Phases 4–5), editing artifacts in the UI (they are agent outputs; the owner comments in Phase 4+ if needed), S3/remote object storage (interface only), artifact retention, free-text agent chat.

## Key decisions

| Decision | Choice |
|---|---|
| Object storage | `ArtifactStore` interface; `filesystem` driver (default `.data/artifacts`, write-once, content-addressed); `s3` reserved (ADR 0009). |
| Artifact content | The validated structured output (canonical JSON) is the artifact; Markdown is rendered from it on demand (download route), not stored. |
| Planning order | Orchestrator enforces role precedence BA → PM → ENGINEERING_LEAD by adding implicit dependencies between planning delegations of those roles (CEO's own `dependsOn` kept and merged). |
| Context passing | The worker resolves `TaskHandoff.context.artifactRefs` (artifacts of succeeded dependency tasks) through the store and passes their content to the runtime as `inputs.artifacts[]`, capped at 48 KB per artifact and 128 KB total (truncated with a marker and the sha256). The runtime still never touches the database. |
| Engineering tasks | The Eng Lead output's `engineeringTasks` become child tasks (role FRONTEND / BACKEND / UI_UX → `role_not_runnable_until_phase_4`; SECURITY / QA → `..._phase_5`), with dependencies, `traceIds` and estimates. No approval gate in Phase 3 (they cannot run). |
| Output size | Planning outputs up to 256 KB (BA, PM, Eng Lead); CEO and others stay at 64 KB. |
| Conversations page | A structured, read-only handoff timeline per project (from → to, objective, artifacts in, status, artifacts out). Not chat. |

## Agent outputs (new / changed, in `@aico/shared`)

- **`business_analyst.requirements` v2** — v1 plus stable ids: user stories `US-n`, functional requirements `FR-n`, non-functional `NFR-n` (ids unique, referenced downstream). v1 outputs from Phase 2 remain readable.
- **`product_manager.backlog` v1** — `{ summary, epics[{ id: EP-n, title, goal, requirementIds[], stories[{ id: ST-n, title, asA, iWant, soThat, acceptanceCriteria[1..10], priority: must|should|could|wont, estimate: xs|s|m|l|xl, requirementIds[] }] }], releasePlan[{ name, storyIds[] }], risks[], assumptions[], openQuestions[] }`. Every story references ≥ 1 requirement id that exists in the input artifact (checked by the orchestrator against the referenced artifact; an unknown id is a validation issue).
- **`engineering_lead.technical_plan` v1** — `{ summary, architecture: { overview, components[{ name, responsibility, technology }], dataModel[{ entity, fields[], notes }], integrations[] }, decisions[{ title, choice, rationale, alternatives[] }], nonFunctional[{ concern, approach }], engineeringTasks[{ key, role: FRONTEND|BACKEND|UI_UX|SECURITY|QA, title, objective, acceptanceCriteria[1..10], traceIds[1..], estimate, dependsOn[] }], risks[], openQuestions[] }`. `engineeringTasks` ≤ 40; graph acyclic; `traceIds` must exist in the input artifacts.
- CEO delegation unchanged; its prompt now states that BA, PM and ENGINEERING_LEAD run in Phase 3.

Cross-artifact id checks run in the orchestrator after schema validation (the runtime validates shape; the orchestrator validates references, because it owns the artifacts). A reference failure becomes the corrective prompt's issue list, exactly like a schema failure.

## Data model

- **Artifact** — `id`, `organizationId`, `projectId`, `taskId`, `runId`, `kind` (`requirements | backlog | technical_plan`), `schemaId`, `schemaVersion`, `version` (per task, starts at 1), `title`, `storageKey`, `sha256`, `sizeBytes`, `contentType` (`application/json`), `createdByAgentId`, `createdAt`. Unique `(taskId, version)`. Append-only (trigger), like AgentEvent.
- **Task** gains `traceIds String[]`, `estimate String?`, `artifactInputIds String[]` (what it was given).
- **TaskBlockedReason** gains `role_not_runnable_until_phase_4`, `role_not_runnable_until_phase_5` (the `_phase_3` value stays for old rows; new rows never use it).
- Notify trigger: `artifact.created` live event (ids only).

## Orchestration changes

1. Runnable roles: CEO, BUSINESS_ANALYST, PRODUCT_MANAGER, ENGINEERING_LEAD.
2. Delegation → tasks: add precedence edges BA → PM → ENGINEERING_LEAD among the delegations present; reject (invalid output) any CEO graph that would then be cyclic.
3. On `startRun`, collect artifact refs from succeeded dependency tasks (latest version each); the worker loads content through `ArtifactStore` (sha256 verified) and builds `inputs.artifacts`.
4. On valid output of a planning role: write the artifact to the store first (write-once key `org/<orgId>/project/<projectId>/artifact/<artifactId>.json`), then in the completion transaction insert the Artifact row and complete the task. A store write that succeeds but whose transaction fails leaves an orphan object, never a row without content; orphans are swept by a maintenance command (`pnpm artifacts:gc`, documented).
5. Eng Lead completion creates engineering tasks (blocked with the phase reason) and their dependency edges in one `createMany`.
6. Project completion treats `role_not_runnable_until_phase_4|5` like the Phase 2 rule (does not fail the project).

## API additions

| Route | Role | Notes |
|---|---|---|
| `GET /artifacts` | VIEWER | filters `projectId`, `kind`; latest version per task by default, `allVersions=true` for history; cursor |
| `GET /artifacts/:id` | VIEWER | metadata + parsed content (verified sha256); 404 cross-org |
| `GET /artifacts/:id/markdown` | VIEWER | `text/markdown; charset=utf-8`, `Content-Disposition: attachment`, rendered server-side from the JSON with Markdown escaping of all agent text |
| `GET /projects/:id/handoffs` | VIEWER | ordered handoff timeline: task, from role/agent, to role/agent, objective, artifact refs in, run status, artifacts out |

All join the isolation and viewer sweeps. Project detail gains `artifacts[]` (id, kind, version, title) per task.

## Web

- **Artifacts** (`/artifacts`): filter by project and kind; list of documents (kind badge, title, project, version, created, agent). Detail `/artifacts/[id]`: rendered sections per kind (requirements: stories and FR/NFR tables; backlog: epics with stories, priority and estimate, release plan; technical plan: architecture, decisions, engineering tasks with dependencies and trace links), version switcher, "Download Markdown", links to the producing task and to referenced ids. The same "AI-generated, review before use" caveat as 2A.
- **Agent Conversations** (`/conversations`): pick a project → handoff timeline (ordered list), each entry showing from → to, objective, artifacts in (links), outcome and artifacts out. Live updates via SSE (`task.status`, `artifact.created`).
- **Project detail**: per task "Artifacts" links; engineering tasks grouped under the Eng Lead task with dependency lists and "Runs in Phase 4/5" notes.
- **Task Board**: engineering tasks appear in Blocked with the phase reason; filter by role.
- Nav: Artifacts and Agent Conversations become available.

## Security

- Artifact content is model output: rendered as text only; Markdown export escapes agent text so it cannot inject links/HTML into a viewer's renderer; `Content-Type` and `Content-Disposition` fixed; `X-Content-Type-Options: nosniff`.
- Store keys are generated server-side from ids only (no agent-controlled path segments); the filesystem driver resolves paths inside its root and refuses traversal; files written `0600` in a `0700` root.
- sha256 mismatch on read = 500 with an operator log, never served.
- Artifact content passed to downstream agents is wrapped as inert data (existing `<handoff>` contract), so an upstream agent's text cannot instruct a downstream one; cross-artifact id checks stop fabricated references.

## Testing

- Unit: new schemas (incl. id uniqueness, graph, cross-reference checks), precedence edges, artifact input assembly and truncation, Markdown renderer escaping, filesystem store (write-once, traversal refusal, sha256 verification).
- Integration: full planning chain on the fake transport (CEO → BA → PM → Eng Lead → engineering tasks blocked), retry adds an artifact version and downstream uses the latest, orphan-safe ordering, artifact routes isolation/viewer sweeps, handoff timeline.
- E2E: acceptance flow (approve plan → all three artifacts appear live → open each, switch version where present, download Markdown → Conversations timeline), axe on new pages, mobile artifact detail.
- Manual: one real claude-cli run of the full chain on `claude-haiku-5-5`, cost recorded.

## Assumptions

The requirements analysis (`docs/superpowers/analysis/2026-10-10-phase3-requirements.md`, C-1–C-14, A-1–A-26) refines this spec; where they differ, the analysis wins.

1. Filesystem object store for this phase; production needs the `s3` driver (interface ready).
2. No owner approval for the technical plan in Phase 3 (engineering tasks cannot run yet); Phase 4 adds an approval before engineering starts.
3. Precedence BA → PM → ENGINEERING_LEAD is enforced by the orchestrator, not left to the CEO.
4. Artifact content limits: 256 KB per planning output; downstream context 48 KB per artifact, 128 KB total.
5. BA output moves to v2 with ids; Phase 2 v1 artifacts don't exist (2A stored outputs on tasks), so no migration of content is needed — old task outputs stay readable through the v1 schema.
