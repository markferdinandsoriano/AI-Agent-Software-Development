# ADR 0017: Fair multi-project job claims with per-project and per-organization caps, and a separate deployment lane

- **Status:** Accepted (2026-10-11)

## Context
Phase 6 asks for several projects in flight across the organization. Facts from the code:
- `claimJobs` leases due jobs of one queue in `runAfter, id` order with `FOR UPDATE SKIP LOCKED`; the worker claims up to its free concurrency (`WORKER_CONCURRENCY`, default 2, at most 8). The project is not on the job row; it is reached through `payload.taskId`.
- A technical plan creates up to 40 engineering tasks; many become due together when their dependencies merge. A coding run can last up to two hours (`WORKER_CODING_RUN_TIMEOUT_SECONDS`, default 7,200). FIFO claiming therefore lets one project hold every slot for hours while another project's single due task waits.
- Merges are already serialized per repository (merge lease); sandbox containers are limited per worker (`WORKER_SANDBOX_CONCURRENCY`).
- An organization may have five open projects (`MAX_ACTIVE_PROJECTS_PER_ORGANIZATION`). One worker host serves every organization.
- Phase 6 adds deployment operations (deploy, rollback, stop) that take seconds to a minute and must not wait behind coding runs, and long-lived environments that use host memory.

## Decision
**Fair claim.** `Job` gains `projectId` (backfilled from the task). A claim runs in one transaction under `pg_advisory_xact_lock` keyed by the queue, so concurrent workers apply the caps exactly: it counts leased jobs per project and per organization, ranks due queued jobs within their project and within their organization by `runAfter, id`, drops projects at `Organization.maxConcurrentRunsPerProject` (default 2, range 1–8) and organizations at `Organization.maxConcurrentRuns` (default null: `ceil(WORKER_CONCURRENCY / 2)`, see S6-3 below), and takes the free slots in `(project rank, organization rank, runAfter, id)` order, so each project's oldest due job goes before any project's second one. The ranking query cannot lock rows (window functions forbid `FOR UPDATE`), so it selects candidate ids and a second statement leases them with `FOR UPDATE SKIP LOCKED`. A partial index on queued jobs by `(queue, projectId, runAfter)` keeps it cheap. Paused projects keep their deferred `runAfter` and are skipped as today.

**Deployment lane.** Manual and reconcile deployment operations are jobs of kind `deploy` on their own queue, `deployments`, claimed by a separate loop in the same worker with its own concurrency (`WORKER_DEPLOY_CONCURRENCY`, default 1, range 1–4) and pool headroom. A rollback or stop therefore starts within one poll interval even when every run slot is busy. Deployment jobs are outside the run caps; the environment lease keeps one operation per environment. Release-pipeline deployments run inside the release task's run (they hold the environment lease from that job) and count as that project's run.

**Host capacity.** `WORKER_MAX_RUNNING_ENVIRONMENTS` (default 6) bounds environments whose desired state is running; a manual deploy beyond it is refused (409 `ENVIRONMENT_CAPACITY`) and a release run waits (requeued in 5 minutes with its attempt refunded, release phase `waiting_for_capacity`). The five-open-projects cap per organization stays as it is.

**Portfolio view.** The Releases and Environments pages list across projects by default (filter by project); the overview gains delivery tiles. No new scheduling UI beyond the two caps in Settings.

## Consequences
- A second project starts within one run slot's turnover instead of after the first project's queue drains; with the default per-project cap of 2 and worker concurrency 2, two projects split the worker evenly.
- The advisory lock serializes claims per queue (milliseconds each, one per poll per worker), acceptable at the scale of one host; a busier deployment would move to per-organization queues.
- Caps are organization settings (owner-editable, audited); the worker's concurrency stays the physical bound and the per-project cap only reorders and limits, never adds capacity.
- Deployment operations need a little extra database pool (`WORKER_DEPLOY_CONCURRENCY` connections) and a second poll loop.
- Rejected: per-project queues (the queue name is the worker's routing key; many queues would need dynamic polling); weighted fair queuing by spend (needs a cost model per job before it runs); raising the open-projects cap (host memory, not the job queue, is the binding constraint for environments); running deployment operations as ordinary jobs on the orchestration queue (a rollback could wait two hours behind coding runs).

## Amendments (2026-10-11, Phase 6 fix pass)
- **Default organization cap (S6-3).** An organization whose `maxConcurrentRuns` is null runs at most `ceil(WORKER_CONCURRENCY / 2)` jobs at once (1 at the default concurrency of 2), so one organization cannot hold every run slot of the shared host; an owner sets a higher cap in Settings. Environments are limited per organization too: `WORKER_MAX_ENVIRONMENTS_PER_ORG` (default 3, never above `WORKER_MAX_RUNNING_ENVIRONMENTS`; the API and the worker must match). A refusal is `ENVIRONMENT_CAPACITY` with `details.limit` `host` or `organization`, and a release run waits for a slot of both.
- **Deployment lane (F4).** `WORKER_DEPLOY_CONCURRENCY` defaults to 2 and the claim takes rollbacks and stops before deploys, so a slow deploy (a health probe can wait a minute) never delays a rollback by more than a poll interval. The worker's pool follows (`WORKER_CONCURRENCY + WORKER_DEPLOY_CONCURRENCY + 4`).
- **Claim index (F8).** The partial index on queued jobs by `(queue, projectId, runAfter)` was dropped: the ranking window partitions by `COALESCE(projectId, id)`, which it cannot order, and the planner reads the existing claim index either way (EXPLAIN ANALYZE, 1,200 queued jobs: 1.3 ms with or without it). A per-project `LATERAL` rewrite that could use such an index is in `docs/backlog.md` for when queues grow.
