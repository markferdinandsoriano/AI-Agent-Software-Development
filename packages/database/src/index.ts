import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export * from './generated/prisma/client.ts';

export interface PrismaClientOptions {
  /** Maximum pooled connections (default 10). */
  poolSize?: number;
}

export function createPrismaClient(connectionString: string, options: PrismaClientOptions = {}): PrismaClient {
  const poolConfig = {
    connectionString,
    max: options.poolSize ?? 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // The driver adapter sends timestamps without an offset, which PostgreSQL reads in the session time zone.
    // Pin it to UTC so client-written timestamptz values match the database clock (now()) on any server.
    options: '-c TimeZone=UTC',
  };
  return new PrismaClient({ adapter: serializeTransactionQueries(new PrismaPg(poolConfig)) });
}

type Adapter = Awaited<ReturnType<PrismaPg['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;

/** Proxies `target`, binding its methods to it and replacing the ones in `overrides`. */
function proxy<T extends object>(target: T, overrides: Partial<Record<keyof T, unknown>>): T {
  return new Proxy(target, {
    get(object, property) {
      if (Object.hasOwn(overrides, property)) return overrides[property as keyof T];
      const value: unknown = Reflect.get(object, property, object);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

/**
 * An interactive transaction owns one pg connection, but Prisma's query interpreter loads `include`d relations with
 * concurrent queries (and application code may `Promise.all` over `tx.*`). pg@8 queues those on the client with a
 * deprecation warning; pg@9 removes the queueing. Chaining every statement of a transaction keeps the order pg used
 * to give them, without the overlap; the savepoints of nested transactions take their turn too. Queries outside
 * transactions each check out their own pooled connection.
 */
function serializeTransactionQueries(factory: PrismaPg): PrismaPg {
  const serialized = (tx: Transaction): Transaction => {
    let tail: Promise<unknown> = Promise.resolve();
    const inTurn =
      <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
      (...args: A): Promise<R> => {
        const next = tail.then(() => run(...args));
        tail = next.catch(() => undefined);
        return next;
      };
    return proxy(tx, {
      queryRaw: inTurn(tx.queryRaw.bind(tx)),
      executeRaw: inTurn(tx.executeRaw.bind(tx)),
      commit: inTurn(tx.commit.bind(tx)),
      rollback: inTurn(tx.rollback.bind(tx)),
      // Nested transactions: each runs `this.executeRaw` on the target (outside the queue), so it takes its own turn.
      ...(tx.createSavepoint && { createSavepoint: inTurn(tx.createSavepoint.bind(tx)) }),
      ...(tx.rollbackToSavepoint && { rollbackToSavepoint: inTurn(tx.rollbackToSavepoint.bind(tx)) }),
      ...(tx.releaseSavepoint && { releaseSavepoint: inTurn(tx.releaseSavepoint.bind(tx)) }),
    });
  };
  return proxy(factory, {
    connect: async () => {
      const adapter = await factory.connect();
      return proxy(adapter, {
        startTransaction: async (...args: Parameters<Adapter['startTransaction']>) => serialized(await adapter.startTransaction(...args)),
      });
    },
  });
}

export * from './notifications.ts';
export * from './environments.ts';
