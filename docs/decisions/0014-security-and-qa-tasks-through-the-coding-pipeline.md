# ADR 0014: Planned SECURITY and QA tasks run through the coding pipeline; QA plans tests up front

- **Status:** Accepted (2026-10-11)

## Context
The Engineering Lead already plans SECURITY and QA engineering tasks (the 2026-10-10 real run: 32 tasks across BACKEND, FRONTEND, UI_UX, SECURITY and QA); they are blocked `role_not_runnable_until_phase_5`, and their dependents `dependency_not_runnable_until_phase_5`. Phase 5 adds automatic security and QA reviews of every pull request (ADR 0013), so a planned task that only "reviews X" would duplicate them. Two execution models were possible for the planned tasks: a read-only assessment that produces a report, or a code change through the existing pipeline.

## Decision
- **SECURITY tasks are hardening changes** and **QA tasks write tests**, both as coding runs with the Phase 4 pipeline and the Phase 5 gates (`CODING_ROLES` = FRONTEND, BACKEND, SECURITY, QA; output `engineer.code_change` v1). QA changes are limited to test files and documentation by a new guardrail, `outside_role_scope`: `*.test.*` and `*.spec.*` files, `__tests__`, `__fixtures__`, `__mocks__` and `test-utils` directories (the template's `vitest.config.ts`, now protected, decides which tests run).
- The Engineering Lead's contract says reviews are automatic and asks for SECURITY and QA tasks only when they change code; the CEO may not delegate SECURITY or QA (a plan rule with a corrective call, as for UI_UX, FRONTEND and BACKEND in Phase 4).
- **Test plan:** when the Eng Lead's plan is accepted, the orchestrator adds one QA task, `qa-test-plan` (planning-like, no tools, `qa.test_plan` v1, artifact kind `test_plan`), and makes every coding task depend on it. Coding runs and QA reviews receive the test cases traced to their task key.
- **Existing projects:** rows blocked for Phase 5 stay as they are (they count as complete). `retryTask` now accepts tasks blocked `no_eligible_agent`, `role_not_runnable_until_phase_5` or `dependency_not_runnable_until_phase_5` once an eligible agent of the role exists, assigning it; that is how an owner runs them, and it closes the Phase 4 follow-up on `no_eligible_agent`.

## Consequences
- One execution model, one set of gates, one remediation loop: no second path for findings without a pull request.
- A planned SECURITY or QA task that finds nothing to change may end with an empty diff when its output sets `noChangeRationale` (a reason of at least 40 characters, untrusted text): the task succeeds with no pull request and the rationale is stored on its `code_change` artifact, so a correct "already safe" finding is not punished as a failure. For FRONTEND and BACKEND an empty diff is still rejected, and a `noChangeRationale` from them is a validation error. The Eng Lead prompt still steers away from no-op tasks; a repository-wide security assessment of `main` belongs to Phase 6 release readiness.
- The test plan adds one planning call and one serial step before coding starts; in exchange engineers and the QA reviewer share test case ids (`TC-n`), which is what "test plan execution" is measured against.
- A SECURITY task's pull request may be reviewed by the same SECURITY agent that wrote it when only one is registered (a fresh call with its own context); a second agent of the role is preferred when available.
