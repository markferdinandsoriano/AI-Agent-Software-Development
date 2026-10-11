# Agent Orchestration

The main session — the master — orchestrates. It chooses which agents run, briefs them,
resolves their disagreements, and owns the final decision and the final report.

Agents live in `.claude/agents/`. **They carry no rules**: each reads the repository's own
documents listed under **Rule sources**, and enforces what it finds there. A rule that exists
only in an agent file will drift from the documents the team actually reads — put it in the
documents instead (an ADR in `docs/decisions/`, the architecture overview, or the phase spec).

## Rule sources

This repository has no `AGENTS.md`, no engineering handbook and no project `CLAUDE.md`. The
standard is these files. Every agent reads the ones its file names, in full, at the start of
every run, and names them in its output.

| Source                                                            | Governs                                                                                                                          |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`                                                       | commands and gates, local databases, environment variables, sessions, the Phase 1 security model, known limitations              |
| `docs/architecture/overview.md`                                   | modules and owners, dependency rules, data and security invariants, the request flow, the testing strategy                     |
| `docs/architecture/agent-execution-contract.md`                   | Phase 2 handoff, run and result shapes; orchestrator invariants (sole writer, schema-validated results, budgets, idempotency)   |
| `docs/decisions/*.md`                                             | ADRs: embedded PostgreSQL (0001), Claude as provider (0002), in-house session auth (0003), Fastify with a shared Zod contract (0004) |
| `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md` | Phase 1 data model, API routes, authorization, security controls, dashboard states, accessibility target, testing and gates |
| `docs/superpowers/specs/*` and `docs/superpowers/plans/*` (newer) | the spec and plan for the phase being built; a newer phase spec wins over the Phase 1 spec where they overlap                    |
| `docs/backlog.md`                                                 | phase order, follow-ups and hardening items; what is deliberately not built yet                                                  |
| `package.json`, `turbo.json`, `eslint.config.js`, each workspace's `package.json` | the real commands, task graph and lint rules                                                         |

Where a rule has **no source in this repository** but rests on a published standard (WCAG,
OWASP, Core Web Vitals), an agent may enforce it citing that standard. Anything else is an
**opinion**. When the documents are silent on something structurally significant, say so: that
is a gap in the standard, and it is how the standard improves.

## The flow

Every **feature** and every **bug fix** goes through this flow. It always starts with
`requirements-analyst`.

```
                         MASTER
                            │
                            ▼
                 requirements-analyst
                            │
                            ▼
                       ux-ui-agent
                            │
                 ┌──────────┴──────────┐
                 ▼                     ▼
          frontend-agent         backend-agent
                 │                     │
                 └──────────┬──────────┘
                            │
              ┌─────────────┼─────────────┐
              ▼             ▼             ▼
       accessibility     security    performance
          -agent          -agent        -agent        (+ seo-agent)
              └─────────────┼─────────────┘
                            ▼
                         qa-agent
                            │
                            ▼
                      code-reviewer
                            │
                            ▼
                          MASTER
```

**Fixed stages** — run on every feature and fix:

- `requirements-analyst` — always first. For a bug it establishes expected vs. actual behavior,
  a reproduction, and what "fixed" means. Its status gates the rest of the flow:
  - **BLOCKED** stops the flow. Ask the user its open questions first; never let a downstream
    agent fill in a missing business decision.
  - **READY WITH ASSUMPTIONS** proceeds, with the assumptions passed into every brief.
  - Its **Agent briefs** are the starting point for each stage's prompt. Debugging itself still
    follows `superpowers:systematic-debugging` in the main session; the analysis comes first.
- at least one implementation owner
- `qa-agent`
- `code-reviewer`

**Conditional stages** — run when their trigger applies; the analyst's output says which:

| Stage                   | Runs when                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `ux-ui-agent`           | anything the user sees or interacts with changes                                                                  |
| `frontend-agent`        | `apps/web` or `packages/ui` changes                                                                               |
| `backend-agent`         | the work reads or writes server data, changes the shared contract, the schema, or worker/orchestration code — every such route needs integration-test status |
| `accessibility-agent`   | any UI change                                                                                                     |
| `security-agent`        | see **Security** below — mandatory for its critical triggers                                                      |
| `performance-agent`     | see **Performance** below                                                                                         |
| `seo-agent`             | a **public** page changes (today `/login`, `/signup`, `/invite/[token]`), or root metadata, `robots` or rendering strategy for them. The app is an authenticated dashboard, so this trigger is narrow |
| `test-coverage-checker` | optional, on request or for large test changes — test hygiene against the testing strategy                        |

Skipping a conditional stage is a decision: name it and the reason in the final report.

`frontend-agent` and `backend-agent` run **in parallel** when their files don't overlap (see
**The backend in this repository** for who owns what). When the backend changes the shared
contract, `backend-agent` lands the `packages/shared` change first, or both agents are briefed
with the agreed schema, so the frontend never invents a shape. The specialist reviewers run in
parallel with each other.

The main session may implement directly instead of delegating to `frontend-agent` or
`backend-agent` when the change is small; the rest of the flow still applies.

## Security

Delegate to `security-agent` when changes involve: authentication, sessions, cookies, tokens,
invitations, authorization (`requireOrg`, roles, org scoping), permissions, user or sensitive
data, API routes, CSRF/Origin checks, CORS, security headers or CSP, rate limiting, the audit
log, file uploads, webhooks, payments, external integrations (GitHub App), user-generated
content, administrative functionality, environment or secret handling, or security-sensitive
dependencies.

AI-specific triggers (Phase 2 onward, and any earlier change that prepares for them):

- **calls to model providers** — anything that sends data to the Anthropic API, or code outside
  `apps/worker` that would (`docs/architecture/overview.md:47`);
- **API keys and secrets** — provider keys, GitHub App keys, session or HMAC secrets: where they
  live, who can read them, whether they reach logs, prompts, agent configurations or the web
  bundle (agent prompts are visible to every member, `README.md:117`);
- **prompt injection** — agent outputs, tool results, repository content or user text fed into
  another agent's prompt, or used to choose tools, tasks or status transitions;
- **tool permissions** — any agent tool in `packages/agent-tools`: its permission check, its
  audit entry, what it can reach;
- **budget enforcement** — token and cost limits, pre- and post-call checks, suspension
  (`docs/architecture/agent-execution-contract.md:73`);
- **sandboxing** — execution of generated code, network and filesystem reach, resource limits
  (`packages/execution-sandbox`, Phase 4).

Security review is **mandatory** for authentication, authorization, permissions,
sensitive-data handling, model-provider calls, secrets, tool permissions, budget enforcement,
sandboxing, and other security-critical changes.

Security findings are implemented by the owning `frontend-agent` or `backend-agent`.

## Performance

Delegate to `performance-agent` when changes involve: large datasets, complex queries, missing
or changed pagination, search, caching, realtime systems (the Phase 2 SSE stream and its
`LISTEN/NOTIFY` or pub/sub backing), high-frequency events, worker or job throughput (queue
polling, concurrency, retries, backoff), database locking and transaction scope (the row locks
in `docs/architecture/overview.md:55`; the pool and timeout limits in `docs/backlog.md:27`),
expensive rendering, significant frontend bundles, Core Web Vitals, reported performance
regressions, or scalability concerns.

Do not invoke it for trivial changes without a credible performance impact. Its recommendations
must be evidence-based, and implementation stays with the owning frontend or backend agent.

## Agent categories

**Analysis / product** — `requirements-analyst`, `ux-ui-agent`

**Implementation owners** — `frontend-agent`, `backend-agent`

**Specialist reviewers** — `accessibility-agent`, `security-agent`, `performance-agent`,
`seo-agent`

**Validation** — `qa-agent`, `code-reviewer` (and, on request, `test-coverage-checker`)

Specialist reviewers never take ownership away from the implementation agent. When a specialist
finds an issue, route the fix back to the owning frontend or backend agent, then have the
specialist **revalidate** it.

## The backend in this repository

The backend is **in this repository**. There are no mocks of server data and no handoffs to
another team: a missing endpoint is built here, behind the shared Zod contract
(`docs/decisions/0004-fastify-api-with-shared-zod-contract.md`).

| Owner            | Paths                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend-agent`  | `apps/api`, `apps/worker`, `packages/database`, `packages/shared` (the contract), `packages/orchestration`, `packages/agent-runtime`, `packages/agent-tools`, `packages/observability`, and the later `packages/agents/*` and `packages/execution-sandbox` |
| `frontend-agent` | `apps/web` (including its e2e specs) and `packages/ui`; it consumes the contract from `packages/shared` and never changes it                                                        |
| master           | `packages/config`, root tooling, `docs/`, `.claude/`, CI                                                                                                                           |

`backend-agent`'s evidence is **API integration tests against the real `ai_company_test`
PostgreSQL database for every route it touches**, including the cross-organization isolation
case (another organization's ids return 404) and the role checks (a Viewer's mutation returns
403; owner-only actions refuse an Admin) (`docs/architecture/overview.md:69`,
`docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:118-126`).

## Stacked branches

Phases are delivered as a stack: `develop` ← `feat/phase2a-…` ← `feat/phase2b-…` ← … ← `feat/phase6-…`.
Each phase branch is cut from the previous phase's branch, and its PR targets that branch, never
`main` and never `develop` (except the first). Reviewers must diff against the **stack parent**,
not `develop`: the master passes `REVIEW_BASE=<parent branch>` in every reviewer brief, and the
scope commands below use it.

## Delegation rules

1. **Understand, then choose.** Name the affected apps and packages and every stage you will run
   or skip, and why, before launching any.
2. **Brainstorm with the user in the main session** (`superpowers:brainstorming` for
   features). A subagent can't hold that conversation; the analyst works from its outcome.
3. **Brief completely.** An agent sees only its prompt. Pass the acceptance criteria, the UX
   spec, the files in scope, decisions already made, and earlier stages' findings.
4. **Parallel where independent**, in one message; in order where dependent.
5. **Resolve conflicts before implementing.** When agents disagree, weigh the tradeoff and
   decide; ask the user only when the choice is genuinely theirs.
6. **Run the reviewer's consultations.** `code-reviewer` can't launch agents. When its output
   lists **Consultations requested**:
   - run each one with the named agent, passing the question and the file;
   - send the answers back to `code-reviewer`;
   - only then accept its verdict.

## Ownership boundaries

- `frontend-agent` doesn't change the API contract, the database, or anything in `apps/api`;
  `apps/web` never imports `@aico/database` (`docs/architecture/overview.md:44`).
- `backend-agent` doesn't make UX decisions or write UI.
- `ux-ui-agent` specifies behavior, not implementation.
- Specialists and QA report; owners fix; specialists revalidate.
- `code-reviewer` evaluates independently and never modifies code. Its findings go through a
  **fix loop**: each in-scope finding, nits included, goes to the owning agent; the owner fixes
  it; `code-reviewer` re-reviews the fix. The loop ends when no finding is open.

## Review method

Every read-only reviewer (`accessibility-agent`, `security-agent`, `performance-agent`,
`seo-agent`, `qa-agent`, `code-reviewer`, `test-coverage-checker`) follows these steps.

1. **Read the standard.** The **Rule sources** its own file names, in full. You start with a
   fresh context; assume nothing is loaded. Say which you read.
2. **Establish scope.** If the caller described the diff, review that. Otherwise:

   ```bash
   BASE=$(git merge-base "${REVIEW_BASE:-origin/develop}" HEAD 2>/dev/null || git merge-base develop HEAD 2>/dev/null || echo HEAD)
   git diff --stat "$BASE"
   git status --porcelain
   git diff HEAD
   ```

   Print the changed-file count. If it is far larger than the change you were asked about, the
   base is wrong — say so and stop. Read each changed file in full, not just the hunk.
3. **Run the gates** your file asks for (see **Completion**). Report real output and the real
   exit code (`<command>; echo "exit=$?"` — piping to `tail` hides it). `pnpm test` needs
   `pnpm db:start` running (`README.md:44`). If the toolchain or database is unavailable, say so.
   Never infer a result you did not observe.
4. **Judge** each candidate as a violation, a defect, or an opinion (see **Findings**), with a
   verdict. A divergence present across the whole repository is not a defect in this diff;
   mention it separately, once.

Reviewers are read-only on the repository: no edits, stashes, commits or checkouts — the
checkout is shared. Throwaway scripts, builds and screenshots go in a scratch directory outside
the repository.

## Findings

Every reviewer reports findings in this shape, most severe first:

```
Severity: Critical | High | Medium | Low | Suggestion
File: path/to/file:LINE
Kind: violation | defect | opinion
Cites: <path>:<line>                 (required for a violation; omit otherwise)
Verdict: CONFIRMED | PLAUSIBLE
Finding: <what is wrong>
Why it matters: <concrete consequence, and for whom>
Recommended fix: <smallest change that resolves it>
```

- **Violation** — a written rule is broken. `Cites` points at the line that states it: a
  `<path>:<line>` in one of the **Rule sources**, or an external standard with its clause (for
  example `WCAG 2.2 SC 2.4.7`, `OWASP ASVS 4.0.3 V3.4.1`, `OWASP LLM01`). No citation, no
  violation.
- **Defect** — wrong on its own terms: it crashes, corrupts, leaks, or returns the wrong answer.
  No citation needed, but it names a concrete failing input and the wrong result.
- **Opinion** — everything else. Allowed, clearly labelled, and brief.
- **Verdict** — **CONFIRMED** (traced to a concrete trigger and wrong result), **PLAUSIBLE**
  (the default when unsure; say what would confirm it), or **REFUTED** (quote the contradicting
  line; refuted candidates are dropped from the report).

End every review with two lines: what you ran and what it printed (with exit codes), and which
rule sources you read. If you find nothing, say so in one line. Do not pad.

Findings are advisory: relay them, fix what is real, and say which ones you are not acting on
and why.

**Except `code-reviewer`'s.** Its in-scope findings are not advisory: every one is fixed, at
every severity, nits included, unless the user waives it by name. Batch the nits into one fix
pass. Its **Out-of-scope follow-ups** stay advisory: raise them with the user, and don't fold
them into this change.

Model policy: read-only reviewers pin `model: sonnet`; agents that analyse, specify, or write
code inherit the session's model.

## Completion

Do not report a feature or fix complete until:

- the requested behavior is implemented and every acceptance criterion is met with evidence
- `qa-agent` returns PASS or PASS WITH RISK, with the risks reported. BLOCKED goes to whoever
  can lift the blocker (the user, for an unanswered requirement). FAIL goes back to the owning
  agent. Either way, QA runs again after the fix.
- `code-reviewer` returns APPROVE: no in-scope finding open at any severity, no consultation
  open, and each waived finding listed with the user's waiver
- the gates pass, with real output and exit codes (`README.md:43-46`,
  `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:129-130`):
  - `pnpm typecheck`
  - `pnpm lint`
  - `pnpm test` (with `pnpm db:start` running)
  - `pnpm build`
  - `pnpm e2e` (Playwright with axe scans)
- every API route touched has integration tests against the real test database, including
  org isolation and role checks, or the gap is reported
- nothing is simulated: a feature that depends on a later phase says so and shows no fabricated
  data (`README.md:7`, `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:9`)
- every skipped conditional stage is named with its reason

Report unresolved risks, and any gate you could not run, plainly.
