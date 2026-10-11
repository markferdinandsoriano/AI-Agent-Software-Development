import { LIVE_EVENT_TYPES, type LiveEvent, liveEventSchema } from '@aico/shared';

/** The subset of EventSource the controller uses (a fake in tests). */
export interface EventSourceLike {
  readyState: number;
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
}

export type ConnectionState = 'connecting' | 'live' | 'fallback';
export interface LiveSnapshot {
  state: ConnectionState;
  /** ISO time of the last refresh this tab ran (or of page load). */
  lastRefreshedAt: string;
}

export interface LiveSubscriber {
  /** Whether this event changes what the page shows. `resync` and reconnects always refresh. */
  matches: (event: LiveEvent) => boolean;
  /** True for live pages: they poll while the stream is unavailable. The nav badge alone never polls. */
  poll: boolean;
}

export const DEBOUNCE_MS = 300;
export const MAX_WAIT_MS = 2000;
export const FAILURES_BEFORE_FALLBACK = 3;
export const FALLBACK_POLL_MS = 10_000;
export const FALLBACK_RETRY_MS = 60_000;
/** Matches the stream's `retry:` for a refused connection, which the browser itself never reopens. */
export const REOPEN_MS = 3000;
const CLOSED = 2;

interface Options {
  url: string;
  createEventSource: (url: string) => EventSourceLike;
  refresh: () => void;
  isHidden: () => boolean;
  now?: () => number;
}

/**
 * One EventSource per tab (REQ-30, ADR 0008). Events carry ids and statuses only, so a matching event just asks the
 * page to re-render from the server: 300 ms trailing debounce with a 2 s maximum wait. Hidden tabs are marked dirty
 * and refresh once on return. A live page also refreshes once when the stream first opens, to catch what changed since its
 * server render. After 3 consecutive failures without an open, live pages poll every 10 s and the
 * stream is retried every 60 s (A-20).
 */
export class LiveEventsController {
  private source: EventSourceLike | null = null;
  private subscribers = new Set<LiveSubscriber>();
  private listeners = new Set<() => void>();
  private snapshot: LiveSnapshot;
  private failures = 0;
  private everOpened = false;
  /** The stream opened before any live page subscribed (a page can hydrate after the open): its first one refreshes. */
  private openedBeforePage = false;
  private dirty = false;
  private running = false;
  private firstRequestAt: number | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
    this.snapshot = { state: 'connecting', lastRefreshedAt: new Date(this.now()).toISOString() };
  }

  getSnapshot = (): LiveSnapshot => this.snapshot;

  onChange = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribe(subscriber: LiveSubscriber): () => void {
    this.subscribers.add(subscriber);
    if (subscriber.poll && this.openedBeforePage) {
      this.openedBeforePage = false;
      this.requestRefresh();
    }
    return () => this.subscribers.delete(subscriber);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.open();
  }

  stop(): void {
    this.running = false;
    this.source?.close();
    this.source = null;
    for (const timer of [this.debounceTimer, this.reopenTimer]) if (timer) clearTimeout(timer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.debounceTimer = this.reopenTimer = this.pollTimer = null;
    this.firstRequestAt = null;
    this.openedBeforePage = false;
  }

  handleVisibilityChange(): void {
    if (this.options.isHidden() || !this.dirty) return;
    this.dirty = false;
    this.runRefresh();
  }

  /** Debounced refresh request (300 ms trailing, 2 s maximum wait). */
  requestRefresh(): void {
    if (!this.running) return;
    const now = this.now();
    this.firstRequestAt ??= now;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, this.firstRequestAt + MAX_WAIT_MS - now));
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.firstRequestAt = null;
      this.flush();
    }, wait);
  }

  private flush(): void {
    if (this.options.isHidden()) {
      this.dirty = true;
      return;
    }
    this.runRefresh();
  }

  private runRefresh(): void {
    this.setSnapshot({ ...this.snapshot, lastRefreshedAt: new Date(this.now()).toISOString() });
    this.options.refresh();
  }

  private setSnapshot(next: LiveSnapshot): void {
    if (next.state === this.snapshot.state && next.lastRefreshedAt === this.snapshot.lastRefreshedAt) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  private open(): void {
    if (!this.running) return;
    const source = this.options.createEventSource(this.options.url);
    this.source = source;
    source.onopen = () => this.handleOpen(source);
    source.onerror = () => this.handleError(source);
    for (const type of LIVE_EVENT_TYPES) source.addEventListener(type, (message) => this.handleEvent(String(message.data)));
    source.addEventListener('resync', () => this.requestRefresh());
  }

  private handleOpen(source: EventSourceLike): void {
    if (source !== this.source) return;
    const reconnect = this.everOpened || this.snapshot.state === 'fallback';
    this.everOpened = true;
    this.failures = 0;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
    if (this.reopenTimer) clearTimeout(this.reopenTimer);
    this.reopenTimer = null;
    this.setSnapshot({ ...this.snapshot, state: 'live' });
    // The first open also refreshes a live page: events between its server render and this open were never received.
    // The nav badge alone (no polling subscriber) skips it, so plain page views cost no extra render.
    const page = [...this.subscribers].some((subscriber) => subscriber.poll);
    if (!reconnect) this.openedBeforePage = !page;
    if (reconnect || page) this.requestRefresh();
  }

  private handleError(source: EventSourceLike): void {
    if (source !== this.source || !this.running) return;
    if (this.snapshot.state === 'fallback') {
      source.close();
      this.scheduleReopen(FALLBACK_RETRY_MS);
      return;
    }
    this.failures += 1;
    if (this.failures >= FAILURES_BEFORE_FALLBACK) {
      source.close();
      this.enterFallback();
      return;
    }
    if (this.snapshot.state === 'live') this.setSnapshot({ ...this.snapshot, state: 'connecting' });
    // A refused connection (401, 429, 503) is CLOSED and never reopened by the browser.
    if (source.readyState === CLOSED) this.scheduleReopen(REOPEN_MS);
  }

  private scheduleReopen(delay: number): void {
    if (this.reopenTimer) clearTimeout(this.reopenTimer);
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null;
      this.open();
    }, delay);
  }

  private enterFallback(): void {
    this.setSnapshot({ ...this.snapshot, state: 'fallback' });
    this.pollTimer = setInterval(() => {
      if ([...this.subscribers].some((subscriber) => subscriber.poll)) this.flush();
    }, FALLBACK_POLL_MS);
    this.scheduleReopen(FALLBACK_RETRY_MS);
  }

  private handleEvent(data: string): void {
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = liveEventSchema.safeParse(json);
    if (!parsed.success) return;
    const event = parsed.data;
    if ([...this.subscribers].some((subscriber) => subscriber.matches(event))) this.requestRefresh();
  }
}
