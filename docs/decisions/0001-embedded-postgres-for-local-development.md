# ADR 0001: Embedded PostgreSQL for local development and tests

- **Status:** Accepted (2026-10-09)

## Context
The brief requires PostgreSQL with Prisma. The development machine has no Docker, no system PostgreSQL, and no administrator access. Tests must run against a real database to verify transactions, constraints, triggers and row locks.

## Decision
Use the `embedded-postgres` npm package (PostgreSQL 17 binaries) started by `pnpm db:start`, storing data in `.data/pg`. It creates `ai_company` (dev), `ai_company_test` (integration tests) and `ai_company_e2e` (Playwright). All code connects through `DATABASE_URL`, so any PostgreSQL works unchanged.

## Consequences
- Real PostgreSQL semantics in development, tests and CI; no mocks.
- The package is published under beta version tags; it is pinned exactly and used only for development and CI.
- Developers keep one terminal running `pnpm db:start`. A crash can leave a stale `postmaster.pid` in `.data/pg`, which must be removed before restarting.
- Production must use a managed or containerized PostgreSQL. Swapping it in only requires changing `DATABASE_URL`.
