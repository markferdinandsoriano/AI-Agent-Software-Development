import { Prisma } from '@aico/database';

export function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

const LOCK_CONFLICT_SQLSTATES = new Set(['40001', '40P01']);

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * Serialization failures (40001) and deadlocks (40P01). Prisma reports them as P2034; raw queries surface
 * P2010 with the SQLSTATE in `meta`, and driver adapter errors carry it as `originalCode` (also nested in `cause`).
 */
export function isLockConflictError(error: unknown, depth = 0): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2034') return true;
    const meta = record(error.meta);
    if (meta && [meta.code, meta.driverAdapterError].some((v) => typeof v === 'string' && LOCK_CONFLICT_SQLSTATES.has(v))) {
      return true;
    }
  }
  const candidate = record(error);
  if (!candidate || depth > 3) return false;
  const codes = [candidate.originalCode, candidate.code];
  if (codes.some((c) => typeof c === 'string' && LOCK_CONFLICT_SQLSTATES.has(c))) return true;
  if (candidate.kind === 'TransactionWriteConflict') return true;
  return isLockConflictError(candidate.cause, depth + 1) || isLockConflictError(candidate.meta, depth + 1);
}
