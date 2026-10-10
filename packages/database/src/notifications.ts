import { EventEmitter } from 'node:events';
import pg from 'pg';

/** The channel the status triggers (migration `phase2b_live_event_triggers`) notify on (ADR 0008). */
export const LIVE_EVENTS_CHANNEL = 'aico_events';

export interface NotificationListenerOptions {
  channel?: string;
  /** First reconnect delay; doubles up to `maxBackoffMs` (defaults 1 s and 30 s). */
  minBackoffMs?: number;
  maxBackoffMs?: number;
}

interface ListenerEvents {
  notification: [payload: string];
  /** After every successful LISTEN. `reconnect` is true after a lost connection: notifications in between are lost. */
  connect: [info: { reconnect: boolean }];
  disconnect: [error: Error | undefined];
}

/**
 * One dedicated connection, outside the Prisma pool, that LISTENs on a channel and reconnects with backoff.
 * Uses the same UTC session time zone as `createPrismaClient`.
 */
export class NotificationListener extends EventEmitter<ListenerEvents> {
  private client: pg.Client | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private everConnected = false;
  private backoffMs: number;
  private readonly channel: string;
  private readonly minBackoffMs: number;
  private readonly maxBackoffMs: number;

  constructor(
    private readonly connectionString: string,
    options: NotificationListenerOptions = {},
  ) {
    super();
    this.channel = options.channel ?? LIVE_EVENTS_CHANNEL;
    if (!/^[a-z_][a-z0-9_]*$/.test(this.channel)) throw new Error(`Invalid channel name ${this.channel}`);
    this.minBackoffMs = options.minBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.backoffMs = this.minBackoffMs;
  }

  get connected(): boolean {
    return this.client !== null;
  }

  /** Connects once; on failure keeps retrying in the background. Resolves either way. */
  async start(): Promise<void> {
    await this.connect();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    const client = new pg.Client({ connectionString: this.connectionString, options: '-c TimeZone=UTC', connectionTimeoutMillis: 5_000 });
    let lost = false;
    const onLost = (error?: Error) => {
      if (lost) return;
      lost = true;
      client.removeAllListeners('notification');
      void client.end().catch(() => undefined);
      if (this.client === client) this.client = null;
      if (this.closed) return;
      this.emit('disconnect', error);
      this.scheduleReconnect();
    };
    client.on('error', onLost);
    client.on('end', () => onLost());
    try {
      await client.connect();
      await client.query(`LISTEN ${this.channel}`);
    } catch (error) {
      onLost(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (this.closed || lost) {
      await client.end().catch(() => undefined);
      return;
    }
    client.on('notification', (message) => {
      if (message.channel === this.channel && message.payload !== undefined) this.emit('notification', message.payload);
    });
    this.client = client;
    this.backoffMs = this.minBackoffMs;
    const reconnect = this.everConnected;
    this.everConnected = true;
    this.emit('connect', { reconnect });
  }

  private scheduleReconnect(): void {
    if (this.closed || this.timer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, this.maxBackoffMs);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, delay);
    this.timer.unref();
  }
}

export function createNotificationListener(connectionString: string, options: NotificationListenerOptions = {}): NotificationListener {
  return new NotificationListener(connectionString, options);
}
