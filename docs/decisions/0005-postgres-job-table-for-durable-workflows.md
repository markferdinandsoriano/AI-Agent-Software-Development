# ADR 0005: PostgreSQL job table for durable workflows

- **Status:** Accepted (2026-10-10)

## Context
Phase 2 needs durable, retryable, resumable agent work. The agent execution contract left Temporal vs a PostgreSQL job table open. This machine has no Docker, development runs on embedded PostgreSQL, and the owner asked for recommendations to be applied without waiting.

## Decision
Durable work is a `Job` table in the existing database. Workers claim jobs with `SELECT … FOR UPDATE SKIP LOCKED`, hold a lease (`leaseExpiresAt`) renewed by heartbeat, and retry with capped exponential backoff. State changes and the jobs they cause are written in the same transaction, so no separate outbox is needed. Workflow logic lives in `packages/orchestration` as explicit steps over `Task`/`AgentRun` state.

## Consequences
- No new infrastructure; jobs, tasks and audit share one transactional store.
- We own lease expiry, backoff and dead-lettering, and test them against real PostgreSQL.
- Throughput is bounded by PostgreSQL polling; fine for one company's agents. Revisit (Temporal, or LISTEN/NOTIFY wakeups) if queue latency or volume grows.
