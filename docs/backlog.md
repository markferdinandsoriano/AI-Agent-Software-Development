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
- `GET /projects/:id` returns every task output (worst case about 0.7 MB with 11 tasks at the 64 KB cap) and the project page polls it every 3 s while work is active. Phase 2B replaces polling with SSE (LISTEN/NOTIFY) and a status-only payload, loading outputs on demand.
- Create delegated tasks with `createMany` instead of one insert per delegation (at most 10 today).
- Re-probe the `claude` CLI on every upgrade to confirm user memory (`~/.claude/CLAUDE.md`) stays out of agent prompts (ADR 0007).
- Load agent skill links during agent execution: fetch and snapshot the linked SKILL.md at run time, with SSRF protections and size limits. Today links are stored and shown only.

## Phase 2: Functional Agent Orchestration
1. Spike and ADR: durable workflow engine (Temporal vs a PostgreSQL job table with an outbox).
2. Spike and ADR: agent loop (Anthropic SDK tool runner vs a thin in-house loop).
3. `apps/worker`, `packages/orchestration`, `packages/agent-runtime`, `packages/observability`.
4. Data model: projects, workflows, workflow runs, tasks, task dependencies, agent runs, agent events, cost records, budget policies, approvals.
5. Finalize the agent execution contract; structured outputs validated before acceptance.
6. Budget enforcement in the orchestrator (pre-call and post-call checks, automatic suspension).
7. Retries with limits, timeouts, cancellation, pause and resume.
8. SSE live updates; Agent Activity, Projects, Task Board, Approvals, Budget and Usage pages.
9. Acceptance: the owner submits a brief, the CEO agent delegates a real task to the Business Analyst, and the result is stored and shown.

## Phase 3: Autonomous Project Planning
Business Analyst, Product Manager and Engineering Lead workflows; requirements specification, prioritized backlog, epics and tasks with acceptance criteria, technical plan, dependency tracking; artifacts in object storage; Artifacts page.

## Phase 4: Autonomous Engineering
Isolated execution sandboxes; GitHub App integration (repositories, branches, pushes, PRs, CI status, branch protection); frontend and backend coding agents; build and test execution; Repositories page.

## Phase 5: Security and Quality Assurance
Security and QA agents; dependency, secret and static scanning; test plan generation and execution; defect creation and remediation loops with retry limits; PR quality gates.

## Phase 6: Autonomous Delivery
Release orchestration, staging deployment and verification, approval policies, production deployment controls, release reports, multi-project execution.
