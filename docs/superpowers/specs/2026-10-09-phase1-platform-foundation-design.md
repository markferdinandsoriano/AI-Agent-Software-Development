# Phase 1 — Platform Foundation: Design Spec

**Date:** 2026-10-09
**Source brief:** `MASTER_IMPLEMENTATION_HANDOFF.md` (Autonomous AI Software Development Company Platform)
**Scope:** Phase 1 only. Phases 2–6 each get their own spec → plan → implementation cycle.

## 1. Intent and success criteria

**Intent (from the brief):** a platform where a human company owner creates software projects and delegates them to an organization of specialized AI agents. Every feature must be backed by real functionality; nothing simulated.

**Phase 1 acceptance criterion (from the brief):** the owner can sign in, view the company dashboard, create departments, register AI agents, and persist the configuration.

**Decisions agreed during brainstorming:**

| Topic | Decision |
|---|---|
| Database | Real PostgreSQL via the `embedded-postgres` npm package (no Docker/sudo on the dev machine). Swappable by `DATABASE_URL`. |
| AI provider | Anthropic Claude via the official TypeScript SDK (used from Phase 2). Registry stores `provider` + `model` so other providers can be added behind an interface later. |
| Accounts | Owner self-serve sign-up **plus** invited members with roles `OWNER` / `ADMIN` / `VIEWER`. |
| Structure | Separate Fastify API with in-house auth (argon2id + hashed DB sessions in an httpOnly cookie). |

**Explicitly out of scope for Phase 1:** agent execution, LLM calls, workflows, projects, tasks, budgets enforcement, tool permissions, GitHub integration, sandboxes, worker app, Temporal/Redis/BullMQ, email delivery.

## 2. Repository layout and boundaries

```text
apps/
  web/        Next.js 15 App Router, Tailwind CSS, shadcn/ui, light/dark theme
  api/        Fastify 5, Zod validation, typed routes, session auth, org scoping
packages/
  database/   Prisma schema, migrations, seed, client export, embedded-postgres dev script
  shared/     Zod schemas + DTO types shared by web and api (the API contract)
  ui/         shadcn-based design tokens and primitives used by web
  config/     shared tsconfig, eslint, vitest presets
docs/
  architecture/  overview.md, agent-execution-contract.md (draft, design only)
  decisions/     ADR 0001–0004
  backlog.md     ordered implementation backlog for Phases 1–6
```

- Tooling: pnpm workspaces, Turborepo, strict TypeScript (`strict`, `noUncheckedIndexedAccess`, no `any`), ESLint, Vitest, Playwright.
- **Dependency rules:** `web → shared, ui` (never `database`; all data via `api`). `api → shared, database`. Nothing imports from `apps/*`.
- Directories from the brief that belong to later phases (`apps/worker`, `packages/agents/*`, `orchestration`, `agent-runtime`, `agent-tools`, `execution-sandbox`, `observability`) are **not** created as empty shells; they are listed in `docs/backlog.md`.
- Dev workflow: `pnpm db:start` (embedded Postgres, data in `.data/pg`, gitignored), `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev` (web + api concurrently).

## 3. Data model

All tables: UUID primary keys, `createdAt`, `updatedAt` (except append-only tables, which have only `createdAt`). Every domain table carries `organizationId` (FK, indexed).

| Model | Fields | Rules |
|---|---|---|
| `Organization` | name, slug (unique) | Created at owner sign-up. |
| `User` | email (unique, stored lowercased), name, passwordHash | Global identity; may belong to multiple orgs. |
| `Membership` | userId, organizationId, role (`OWNER` \| `ADMIN` \| `VIEWER`) | Unique `(userId, organizationId)`. Only an Owner may grant/revoke `OWNER`. The last Owner of an org cannot be removed or demoted. |
| `Session` | tokenHash (SHA-256, unique), userId, activeOrganizationId, expiresAt, revokedAt?, createdAt, lastUsedAt | Cookie holds the raw 32-byte random token; DB stores only its hash. 7-day sliding expiry (extended at most once per hour on use). |
| `Invitation` | organizationId, email, role, tokenHash (unique), invitedById, expiresAt, acceptedAt?, revokedAt? | Single-use, 72-hour expiry. Accepting requires the signed-in (or newly registered) user's email to match. |
| `Department` | organizationId, name, description?, parentDepartmentId? | Unique `(organizationId, parentDepartmentId, name)`. Moves that would create a cycle are rejected. A department with agents or child departments cannot be deleted. |
| `Agent` | organizationId, departmentId, name, role (enum), enabled, currentConfigVersionId | Roles: `CEO`, `BUSINESS_ANALYST`, `PRODUCT_MANAGER`, `UI_UX`, `ENGINEERING_LEAD`, `FRONTEND`, `BACKEND`, `SECURITY`, `QA`. At most one `CEO` agent per org (partial unique index). |
| `AgentConfigVersion` | agentId, organizationId, version (int), provider (`anthropic`), model, systemInstructions, capabilities (text[]), maxTokensPerRun?, dailyCostLimitUsd? (decimal), createdById, createdAt | **Immutable.** Unique `(agentId, version)`. Every edit inserts a new version and moves `Agent.currentConfigVersionId`. |
| `AuditLog` | organizationId, actorUserId?, action, targetType, targetId?, metadata (jsonb), ip?, createdAt | **Append-only.** No update/delete code paths; a migration installs a trigger that raises on `UPDATE`/`DELETE`. |

**Seeded department hierarchy for each new org** (from the brief): Executive Office; Business Analysis; Product Management; UI/UX; Engineering → { Frontend Development, Backend Development, Security Engineering, Quality Assurance }. No agents are auto-created — the owner registers them.

**Model catalog** (constant in `shared`): `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1`. Validated server-side.

**Budgets:** `maxTokensPerRun` and `dailyCostLimitUsd` are persisted per config version. The UI labels them "Enforced when agent execution is enabled (Phase 2)". **Tool permissions** are deferred to Phase 2 when real tools exist.

**Transactions:** sign-up (user + org + owner membership + seeded departments + audit) and agent create/edit (agent + config version + pointer + audit) each run in a single transaction. Every mutation writes its audit row in the same transaction as the change.

**Pagination:** cursor-based (`?cursor=<id>&limit=<1..100>`, default 25) for audit logs, agents, members.

## 4. API (`apps/api`)

**Contract:** every route declares Zod schemas (from `shared`) for body, params, query, and response; responses are validated in tests.

**Routes (all under `/api/v1`):**

- `POST /auth/signup` — {name, email, password, organizationName} → creates user+org, sets session cookie.
- `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` (user, memberships, active org, role), `POST /auth/switch-organization`.
- `GET|POST /invitations`, `DELETE /invitations/:id` (revoke), `GET /invitations/lookup/:token` (public: org name, role, email, validity), `POST /invitations/accept` (token; existing signed-in user or new registration in the same call).
- `GET /members`, `PATCH /members/:id` (role), `DELETE /members/:id`.
- `GET|POST /departments`, `GET|PATCH|DELETE /departments/:id` (PATCH covers rename and `parentDepartmentId` move).
- `GET|POST /agents`, `GET|PATCH|DELETE /agents/:id` (PATCH: name, department, enabled), `GET /agents/:id/config-versions`, `POST /agents/:id/config-versions`.
- `GET /overview` — real counts: departments, agents (enabled/disabled), members, pending invitations, last 10 audit events.
- `GET /audit-logs`.
- `GET /health` — process + database connectivity.

**Authorization (single enforcement point):**

- `authenticate` preHandler resolves the session cookie → user + active organization + membership role, attaches an `OrgContext { userId, organizationId, role }`.
- Routes declare a minimum role: `VIEWER` (reads), `ADMIN` (departments, agents, invitations, non-owner member changes), `OWNER` (owner-role changes).
- Services take `OrgContext` and every query filters on `organizationId`. Cross-org resource IDs return **404**, not 403.
- Insufficient role returns **403**.

**Security controls:** httpOnly + SameSite=Lax cookie (Secure in production); mutating requests require the header `x-requested-with: ai-company-web` and an `Origin` matching `WEB_ORIGIN`; `@fastify/rate-limit` on signup/login/invite-accept; argon2id hashing; identical error for unknown email vs wrong password; password policy min 12 chars, max 128; `@fastify/helmet` headers; CORS restricted to the web origin.

**Errors and logging:** uniform `{ error: { code, message, details? } }`; codes include `VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `RATE_LIMITED`, `INTERNAL`. Pino structured logs with request IDs; `password`, `token`, `cookie`, `authorization` redacted.

**Config:** environment validated by Zod at startup (`DATABASE_URL`, `WEB_ORIGIN`, `SESSION_COOKIE_NAME`, `NODE_ENV`, `PORT`); the process exits with a clear message if invalid.

## 5. Dashboard (`apps/web`)

- **Public pages:** `/login`, `/signup`, `/invite/[token]`.
- **App shell:** sidebar with all 11 navigation items from the brief; collapses to a drawer on mobile; org switcher; user menu; theme toggle (light / dark / system via `next-themes`).
- **Built in Phase 1:**
  - **Company Overview** — real counts from `/overview`. Running agents, tasks, approvals, and spend are rendered as a clearly labeled "Not yet active — agent execution arrives in Phase 2" panel, never as zeros.
  - **Organization** — accessible org chart (ARIA `tree` with keyboard navigation); create/rename/move/delete departments; create/edit/enable/disable/delete agents; agent detail with config version history and field-by-field diff between versions.
  - **Settings** — members (role change, remove), invitations (create → copyable link, list, revoke; banner "Email delivery not configured — share the link manually"), audit log (paginated).
- **Not yet built:** the other 8 nav items render a page stating the feature and the phase it arrives in, with no fabricated data. Nav items show a "Phase N" badge.
- **States:** every data view handles loading (skeletons), empty, error with retry, and API-unreachable.
- **Data flow:** Server Components fetch from the API, forwarding the session cookie; mutations go through Server Actions that proxy to the API. The browser never talks to the database.
- **Role-aware UI:** controls the role cannot use are hidden or disabled with an explanation; the API remains the authority.
- **Accessibility:** WCAG 2.2 AA — labeled form controls, visible focus, sufficient contrast in both themes, logical heading order, skip link, focus management in dialogs, errors announced via `aria-live`.

## 6. Testing and quality gates

- **Unit (Vitest):** password hashing, token generation/hashing, role guard, last-owner rule, department cycle detection, config-version diff, Zod schemas.
- **API integration (Vitest + `fastify.inject`)** against a real embedded-Postgres test database (`ai_company_test`), truncated between test files:
  - sign-up transaction creates org, owner membership, seeded departments, audit row;
  - login/logout, expired and revoked sessions rejected;
  - invitation lifecycle (create, lookup, accept, expired, revoked, reuse rejected, email mismatch rejected);
  - **cross-organization isolation**: org B gets 404 on every A resource;
  - Viewer gets 403 on every mutation; Admin cannot grant Owner;
  - agent edit creates a new version, earlier versions unchanged; single-CEO rule;
  - audit row written for each mutation; DB trigger rejects audit UPDATE/DELETE;
  - rate limiting and CSRF/Origin rejection.
- **Web:** component tests (Vitest + Testing Library) for forms and state components.
- **End-to-end (Playwright):** the Phase 1 acceptance flow — sign up → dashboard → create department → register agent → reload and confirm persistence — plus invite accept flow; `@axe-core/playwright` scan on each visited page with zero serious/critical violations.
- **Gates:** `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm e2e` via Turbo. A GitHub Actions workflow file mirrors these (written, not pushed).
- Only results from executed commands are reported.

## 7. Documentation deliverables

- `README.md` — prerequisites, setup, commands, environment variables.
- `docs/architecture/overview.md` — target architecture for all six phases, module responsibilities, dependency rules.
- `docs/architecture/agent-execution-contract.md` — **draft design** of the handoff/run/result schemas for Phase 2 (task context, required inputs, expected outputs, acceptance criteria, artifact references, usage/cost). No code.
- `docs/decisions/0001-embedded-postgres.md`, `0002-claude-provider.md`, `0003-in-house-auth.md`, `0004-fastify-api.md`.
- `docs/backlog.md` — ordered backlog for Phases 1–6.

## 8. Known limitations (documented, not hidden)

- Invitations do not send email; the inviter copies a link. The UI says so.
- `embedded-postgres` is a development convenience; production uses a managed or containerized PostgreSQL via `DATABASE_URL`.
- Budget fields are stored but not enforced until Phase 2.
- No password reset flow in Phase 1 (requires email delivery); listed in the backlog.
