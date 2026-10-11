/** Read thunks resolving to the tuple `T`. */
type Reads<T extends readonly unknown[]> = { [K in keyof T]: () => PromiseLike<T[K]> };

/**
 * Runs independent reads on `db`: concurrently on the root client (each query takes its own pooled connection), one
 * after another on an interactive-transaction client, which owns a single connection — pg queues concurrent queries
 * on one client with a deprecation warning and pg@9 removes that queueing.
 */
export async function readAll<T extends readonly unknown[]>(db: object, reads: Reads<T>): Promise<T> {
  if ('$transaction' in db) return (await Promise.all(reads.map((read) => read()))) as unknown as T;
  const results: unknown[] = [];
  for (const read of reads) results.push(await read());
  return results as unknown as T;
}
