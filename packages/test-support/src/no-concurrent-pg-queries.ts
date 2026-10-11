import { afterAll, afterEach } from 'vitest';

/**
 * Vitest setup file: fails the test during which `pg` warned that a query was issued while its client was still
 * executing another one. That happens when queries on one interactive-transaction client run concurrently (for
 * example `Promise.all` over `tx.*` calls); pg@9 removes the queueing, so such code will break on upgrade.
 *
 * `pg` emits the warning through `util.deprecate`, once per process, so the first offender in a worker fails.
 */
export const PG_CONCURRENT_QUERY_WARNING = /already executing a query/;

let pending: Error | null = null;

export function isConcurrentQueryWarning(warning: Error): boolean {
  return warning.name === 'DeprecationWarning' && PG_CONCURRENT_QUERY_WARNING.test(warning.message);
}

process.on('warning', (warning) => {
  if (isConcurrentQueryWarning(warning)) pending ??= warning;
});

function failOnPending(): void {
  if (!pending) return;
  const warning = pending;
  pending = null;
  throw new Error(
    `Concurrent queries on one pg client (run transaction queries sequentially, not with Promise.all): ${warning.message}\n${warning.stack ?? ''}`,
  );
}

// Warnings are emitted on the next tick; let them arrive before checking.
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

afterEach(async () => {
  await settle();
  failOnPending();
});

afterAll(async () => {
  await settle();
  failOnPending();
});
