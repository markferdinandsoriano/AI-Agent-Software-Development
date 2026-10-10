import type { ServerResponse } from 'node:http';
import type { PrismaClient } from '@aico/database';
import {
  LIVE_STREAM_LIMITS,
  liveEventSchema,
  SESSION_ABSOLUTE_LIFETIME_MS,
  type StreamCloseEvent,
  streamCloseEventSchema,
  type StreamCloseReason,
  type StreamControlEvent,
} from '@aico/shared';
import { AppError } from '../../lib/errors.ts';

/** What the hub needs from the LISTEN connection (`NotificationListener` from @aico/database). */
export interface LiveEventSource {
  readonly connected: boolean;
  on(event: 'notification', listener: (payload: string) => void): unknown;
  on(event: 'connect', listener: (info: { reconnect: boolean }) => void): unknown;
  on(event: 'disconnect', listener: (error: Error | undefined) => void): unknown;
  off(event: 'notification', listener: (payload: string) => void): unknown;
  off(event: 'connect', listener: (info: { reconnect: boolean }) => void): unknown;
  off(event: 'disconnect', listener: (error: Error | undefined) => void): unknown;
}

export interface EventHubOptions {
  source: LiveEventSource;
  prisma: PrismaClient;
  heartbeatMs?: number;
  revalidateMs?: number;
  perSession?: number;
  perUser?: number;
  perOrganization?: number;
  perProcess?: number;
  retryMs?: number;
}

export interface StreamOwner {
  sessionId: string;
  userId: string;
  organizationId: string;
}

interface Stream extends StreamOwner {
  raw: ServerResponse;
  heartbeat: NodeJS.Timeout;
  revalidate: NodeJS.Timeout;
  closed: boolean;
}

/**
 * Backpressure bound (perf F5): frames are tiny (≤ ~1 KB), so a stream with more than 1 MB queued in its socket
 * buffer belongs to a client that stopped reading. It is destroyed rather than buffered without bound; the worst
 * case per process is perProcess × 1 MB (200 MB) only if every client stalls at once, and the client reconnects
 * and refetches.
 */
const MAX_BUFFERED_BYTES = 1024 * 1024;

/**
 * Fans the one process-wide LISTEN connection out to SSE streams (ADR 0008). Every stream belongs to one session
 * and one organization (from the session, never the request); a notification goes only to streams of its
 * organization. Streams are capped per session, user, organization and process, kept alive with comment frames, and re-checked
 * read-only every `revalidateMs` (no sliding expiry, REQ-28).
 */
export class EventHub {
  private readonly streams = new Set<Stream>();
  /** Open streams per session, user and organization (keys prefixed by kind). */
  private readonly counts = new Map<string, number>();
  private sequence = 0;
  private readonly heartbeatMs: number;
  private readonly revalidateMs: number;
  private readonly perSession: number;
  private readonly perUser: number;
  private readonly perOrganization: number;
  private readonly perProcess: number;
  private readonly retryMs: number;

  private readonly onNotification = (payload: string) => this.dispatch(payload);
  private readonly onConnect = ({ reconnect }: { reconnect: boolean }) => {
    // Notifications sent while the connection was down are lost: tell every page to refetch.
    if (reconnect) this.resyncAll();
  };
  // Also on loss: pages refetch at once instead of showing state that may already be stale (sec suggestion).
  private readonly onDisconnect = () => this.resyncAll();

  constructor(private readonly options: EventHubOptions) {
    this.heartbeatMs = options.heartbeatMs ?? LIVE_STREAM_LIMITS.heartbeatMs;
    this.revalidateMs = options.revalidateMs ?? LIVE_STREAM_LIMITS.revalidateMs;
    this.perSession = options.perSession ?? LIVE_STREAM_LIMITS.perSession;
    this.perUser = options.perUser ?? LIVE_STREAM_LIMITS.perUser;
    this.perOrganization = options.perOrganization ?? LIVE_STREAM_LIMITS.perOrganization;
    this.perProcess = options.perProcess ?? LIVE_STREAM_LIMITS.perProcess;
    this.retryMs = options.retryMs ?? LIVE_STREAM_LIMITS.retryMs;
    options.source.on('notification', this.onNotification);
    options.source.on('connect', this.onConnect);
    options.source.on('disconnect', this.onDisconnect);
  }

  get size(): number {
    return this.streams.size;
  }

  /** Refuses a stream that cannot be served: 503 while LISTEN is down, 429 over a cap. Call right before `open`. */
  admit(owner: StreamOwner): void {
    if (!this.options.source.connected) {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Live updates are temporarily unavailable.');
    }
    // Session, user and organization caps sit under the process cap, so one account cannot exhaust it (sec M2).
    const caps = [
      { cap: 'session', limit: this.perSession, open: this.counts.get(`s:${owner.sessionId}`) ?? 0 },
      { cap: 'user', limit: this.perUser, open: this.counts.get(`u:${owner.userId}`) ?? 0 },
      { cap: 'organization', limit: this.perOrganization, open: this.counts.get(`o:${owner.organizationId}`) ?? 0 },
      { cap: 'process', limit: this.perProcess, open: this.streams.size },
    ] as const;
    const reached = caps.find((entry) => entry.open >= entry.limit);
    if (reached) {
      throw new AppError(429, 'RATE_LIMITED', 'Too many live update connections. Close other tabs and try again.', {
        reason: 'stream_limit',
        cap: reached.cap,
        limit: reached.limit,
      });
    }
  }

  private static keys(owner: StreamOwner): string[] {
    return [`s:${owner.sessionId}`, `u:${owner.userId}`, `o:${owner.organizationId}`];
  }

  /** Takes over a hijacked response: writes the SSE head and keeps the stream until either side closes it. */
  open(owner: StreamOwner, raw: ServerResponse): void {
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
      connection: 'keep-alive',
    });
    const stream: Stream = {
      ...owner,
      raw,
      closed: false,
      heartbeat: setInterval(() => this.write(stream, ': keepalive\n\n'), this.heartbeatMs),
      revalidate: setInterval(() => void this.revalidate(stream), this.revalidateMs),
    };
    this.streams.add(stream);
    for (const key of EventHub.keys(owner)) this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    raw.on('close', () => this.release(stream));
    this.write(stream, `retry: ${this.retryMs}\n\n`);
  }

  /** Ends every stream with a `close` frame (server shutdown); the clients reconnect elsewhere or later. */
  closeAll(reason: StreamCloseReason = 'server_shutdown'): void {
    for (const stream of [...this.streams]) this.end(stream, reason);
  }

  /** Ends all streams and stops listening to the source (the caller closes the source itself). */
  stop(): void {
    this.closeAll();
    this.options.source.off('notification', this.onNotification);
    this.options.source.off('connect', this.onConnect);
    this.options.source.off('disconnect', this.onDisconnect);
  }

  private resyncAll(): void {
    for (const stream of this.streams) this.writeControl(stream, 'resync', {});
  }

  /** Control frames (`resync`, `close`) share the stream with live events but carry no id: they are not events. */
  private writeControl(stream: Stream, event: StreamControlEvent, data: StreamCloseEvent | Record<string, never>): void {
    this.write(stream, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private dispatch(payload: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch {
      return;
    }
    const event = liveEventSchema.safeParse(parsed);
    if (!event.success) return;
    const data = JSON.stringify(event.data);
    for (const stream of this.streams) {
      if (stream.organizationId !== event.data.organizationId) continue;
      this.write(stream, `id: ${++this.sequence}\nevent: ${event.data.type}\ndata: ${data}\n\n`);
    }
  }

  private write(stream: Stream, frame: string): void {
    if (stream.closed) return;
    if (stream.raw.writableLength > MAX_BUFFERED_BYTES) {
      stream.raw.destroy();
      return;
    }
    stream.raw.write(frame);
  }

  private end(stream: Stream, reason: StreamCloseReason): void {
    if (stream.closed) return;
    this.writeControl(stream, 'close', streamCloseEventSchema.parse({ reason }));
    this.release(stream);
    stream.raw.end();
  }

  private release(stream: Stream): void {
    if (stream.closed) return;
    stream.closed = true;
    clearInterval(stream.heartbeat);
    clearInterval(stream.revalidate);
    this.streams.delete(stream);
    for (const key of EventHub.keys(stream)) {
      const count = (this.counts.get(key) ?? 1) - 1;
      if (count <= 0) this.counts.delete(key);
      else this.counts.set(key, count);
    }
  }

  /** Read-only session check: never slides expiry or writes lastUsedAt (E15). */
  private async revalidate(stream: Stream): Promise<void> {
    if (stream.closed) return;
    try {
      const reason = await checkStreamSession(this.options.prisma, stream);
      if (reason) this.end(stream, reason);
    } catch {
      // A database blip keeps the stream; the next check decides.
    }
  }
}

export async function checkStreamSession(prisma: PrismaClient, owner: StreamOwner, now = new Date()): Promise<StreamCloseReason | null> {
  const session = await prisma.session.findUnique({
    where: { id: owner.sessionId },
    select: { revokedAt: true, expiresAt: true, createdAt: true, activeOrganizationId: true },
  });
  if (
    !session ||
    session.revokedAt !== null ||
    session.expiresAt <= now ||
    session.createdAt.getTime() + SESSION_ABSOLUTE_LIFETIME_MS <= now.getTime()
  ) {
    return 'session_ended';
  }
  const membership = await prisma.membership.findFirst({
    where: { userId: owner.userId, organizationId: owner.organizationId },
    select: { id: true },
  });
  if (!membership) return 'membership_removed';
  if (session.activeOrganizationId !== owner.organizationId) return 'organization_switched';
  return null;
}
