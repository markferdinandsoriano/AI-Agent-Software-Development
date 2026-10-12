import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Worker } from './worker.ts';

export interface HealthServer {
  port: number;
  close(): Promise<void>;
}

/** GET /health → 200 while the worker polls successfully, 503 otherwise (e.g. during shutdown). */
export function startHealthServer(input: { worker: Worker; host: string; port: number }): Promise<HealthServer> {
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/health') {
      response.writeHead(404).end();
      return;
    }
    const ready = input.worker.ready;
    response
      .writeHead(ready ? 200 : 503, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify({ status: ready ? 'ok' : 'unavailable', inFlight: input.worker.inFlight }));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(input.port, input.host, () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
