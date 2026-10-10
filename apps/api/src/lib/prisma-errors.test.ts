import { describe, expect, it } from 'vitest';
import { Prisma } from '@aico/database';
import { isLockConflictError } from './prisma-errors.ts';

function known(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError('boom', { code, clientVersion: 'test', meta });
}

describe('isLockConflictError', () => {
  it('recognises Prisma P2034 write conflicts', () => {
    expect(isLockConflictError(known('P2034'))).toBe(true);
  });
  it('recognises serialization and deadlock SQLSTATEs surfaced through raw queries and adapters', () => {
    expect(isLockConflictError(known('P2010', { code: '40001' }))).toBe(true);
    expect(isLockConflictError(known('P2010', { code: '40P01' }))).toBe(true);
    expect(isLockConflictError({ cause: { originalCode: '40P01', kind: 'TransactionWriteConflict' } })).toBe(true);
    expect(isLockConflictError(Object.assign(new Error('deadlock detected'), { code: '40P01' }))).toBe(true);
  });
  it('ignores unrelated errors', () => {
    expect(isLockConflictError(known('P2002'))).toBe(false);
    expect(isLockConflictError(known('P2010', { code: '23505' }))).toBe(false);
    expect(isLockConflictError(new Error('nope'))).toBe(false);
    expect(isLockConflictError(null)).toBe(false);
  });
});
