/**
 * Settings → Scheduling copy shared by the owner form (client) and the read-only view (server). No organization cap
 * (null) is not unlimited: the worker applies a default of half its agent-run slots, rounded up (ADR 0017, S6-3;
 * `ceil(WORKER_CONCURRENCY / 2)`). Phase 6 ux §15, V-32.
 */
export const DEFAULT_ORG_CAP_LABEL = 'Default (half of the worker’s slots, rounded up)';
export const ORG_CAP_HINT =
  'Limits this organization’s share of the worker. Without a number it runs at most half of the worker’s agent-run slots, rounded up; a number set here replaces that default. The worker never runs more than its own slots at once.';
