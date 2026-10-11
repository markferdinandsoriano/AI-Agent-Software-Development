# ADR 0008: Live updates with SSE over PostgreSQL LISTEN/NOTIFY

- **Status:** Accepted (2026-10-10)

## Context
Phase 2B needs live execution updates on several pages. Phase 2A polled the project detail every 3 s, carrying every task output (backlog follow-up). The agent execution contract listed SSE backed by `LISTEN/NOTIFY` vs Redis pub/sub as open. There is no Redis in this stack, and the browser only talks to the web origin (the API is server to server).

## Decision
Status changes emit `pg_notify('aico_events', …)` from `AFTER UPDATE` triggers on the project, task, run and approval tables (and on cost-record inserts and agent state), so a notification exists only for committed state and no code path can forget one. The one explicit exception is `budget.org_limit`, which the orchestrator sends with `notifyLiveEvent` in the same transaction. Each API process keeps one dedicated `LISTEN` connection and fans notifications out to SSE subscribers filtered by the session's organization. The web app proxies the stream through a Next.js route handler that forwards the session cookie. Payloads carry ids and statuses only; pages refetch their data. Clients do not replay missed events from the server; they refetch on reconnect, on every `resync` frame (sent when the API's `LISTEN` connection drops and again when it returns), and fall back to 10 s polling after three failures. Streams are capped at 10 per session, 20 per user, 100 per organization and 200 per API process (429 with the cap named). Within one tab, the live controller keeps the last 10 s of events it received (at most 50); a page that subscribes after a matching event arrived, and after the tab's last refresh, gets one debounced refresh, so a status change that lands between a page's server render and its subscription is not lost (Phase 5). An event that arrives before the tab's stream first opens is still covered only by the next refetch.

## Consequences
- No new infrastructure; delivery is transactional.
- NOTIFY payloads are limited to 8 KB and are not durable; pages must be state-driven (they are).
- One extra long-lived database connection per API process, outside the Prisma pool.
- Horizontal scaling works without change: every API process listens.
