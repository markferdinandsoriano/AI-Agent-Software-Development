import net from 'node:net';

/** Phase 6 environment ports (ADR 0015, REQ-39): a range validated at worker start, bind-tested at allocation. */

export interface PortRange {
  from: number;
  to: number;
}

/** The platform's own ports, never inside the environment range (README, playwright config). */
export const PLATFORM_PORTS: readonly number[] = [3100, 4000, 4001, 4100, 4200, 54329];
/** Below the Linux ephemeral range (32768–60999), so the kernel never hands one out as a client port. */
export const ENV_PORT_MIN = 1024;
export const ENV_PORT_MAX = 32767;

export function parsePortRange(text: string): PortRange | null {
  const match = /^([0-9]{1,5})-([0-9]{1,5})$/.exec(text.trim());
  if (!match) return null;
  const from = Number(match[1]);
  const to = Number(match[2]);
  return from <= to ? { from, to } : null;
}

/** The first problem with a range, naming the offending port; null when it is usable. */
export function portRangeProblem(range: PortRange, forbidden: readonly { port: number; name: string }[]): string | null {
  if (range.from < ENV_PORT_MIN || range.to > ENV_PORT_MAX) return `must lie within ${ENV_PORT_MIN}-${ENV_PORT_MAX} (got ${range.from}-${range.to})`;
  for (const { port, name } of forbidden) {
    if (port >= range.from && port <= range.to) return `contains ${port} (${name})`;
  }
  return null;
}

/** True when `port` can be bound on 127.0.0.1 right now (the listener is closed again at once). */
export function canBindLoopback(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      server.close(() => resolve(true));
    });
  });
}
