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
  /**
   * A slower refresh for a page whose render is costly and whose figures need not be second-fresh (Usage over 30
   * days): trailing debounce and maximum wait for the refreshes it asks for. Defaults to 300 ms and 2 s.
   */
  timing?: RefreshTiming;
}

export interface RefreshTiming {
  debounceMs: number;
  maxWaitMs: number;
}

export const DEBOUNCE_MS = 300;
export const MAX_WAIT_MS = 2000;
const DEFAULT_TIMING: RefreshTiming = { debounceMs: DEBOUNCE_MS, maxWaitMs: MAX_WAIT_MS };
/** The fastest timing among the subscribers an event matched: one responsive page is never slowed by a slow one. */
const fastest = (subscribers: readonly LiveSubscriber[]): RefreshTiming =>
  subscribers.reduce<RefreshTiming | null>((best, { timing = DEFAULT_TIMING }) => {
    if (!best) return timing;
    return { debounceMs: Math.min(best.debounceMs, timing.debounceMs), maxWaitMs: Math.min(best.maxWaitMs, timing.maxWaitMs) };
  }, null) ?? DEFAULT_TIMING;
export const FAILURES_BEFORE_FALLBACK = 3;
export const FALLBACK_POLL_MS = 10_000;
export const FALLBACK_RETRY_MS = 60_000;
/**
 * A page that subscribes within this long after an event arrived still gets it (R2): a page's server render can read
 * the state just before an update that arrives before the page has mounted and subscribed (a client navigation
 * after a form submit, for example), and the stream is not replayed (ADR 0008).
 */
export const REPLAY_MS = 10_000;
const REPLAY_MAX_EVENTS = 50;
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
 * and refresh once on return. A live page also refreshes once when the stream first opens, since this tab received
 * nothing between the page's server render and that open. After 3 consecutive failures without an open, live pages
 * poll every 10 s and the stream is retried every 60 s (A-20). A page that subscribes shortly after a matching event
 * arrived refreshes once (REPLAY_MS), so an update between its server render and its mount is not lost.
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
  /** The latest time the pending refresh may run (the maximum wait of the most urgent request since the last one). */
  private deadline: number | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  /** Recent events, newest last, for pages that subscribe after they arrived (REPLAY_MS). */
  private recent: { at: number; event: LiveEvent }[] = [];
  /** When this tab last asked for a refresh: events before it are already on screen once that refresh lands. */
  private lastRefreshAt = Number.NEGATIVE_INFINITY;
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

  /**
   * Adds a page's interest. An event it matches that arrived in the last REPLAY_MS, after this tab's last refresh,
   * may predate the page's mount but not its server render, so it asks for one refresh (debounced like any other).
   */
  subscribe(subscriber: LiveSubscriber): () => void {
    this.subscribers.add(subscriber);
    const since = Math.max(this.now() - REPLAY_MS, this.lastRefreshAt);
    if (subscriber.poll && this.openedBeforePage) {
      this.openedBeforePage = false;
      this.requestRefresh();
    } else if (this.recent.some((entry) => entry.at > since && subscriber.matches(entry.event))) this.requestRefresh(subscriber.timing);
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
    this.deadline = null;
    this.recent = [];
    this.openedBeforePage = false;
  }

  handleVisibilityChange(): void {
    if (this.options.isHidden() || !this.dirty) return;
    this.dirty = false;
    this.runRefresh();
  }

  /**
   * Debounced refresh request (300 ms trailing, 2 s maximum wait by default). A slower request never pushes back a
   * pending refresh's maximum wait; a faster one brings it forward.
   */
  requestRefresh(timing: RefreshTiming = DEFAULT_TIMING): void {
    if (!this.running) return;
    const now = this.now();
    this.deadline = Math.min(this.deadline ?? Number.POSITIVE_INFINITY, now + timing.maxWaitMs);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    const wait = Math.max(0, Math.min(timing.debounceMs, this.deadline - now));
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.deadline = null;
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
    this.lastRefreshAt = this.now();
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
    const now = this.now();
    this.recent = [...this.recent.filter((entry) => entry.at > now - REPLAY_MS).slice(-(REPLAY_MAX_EVENTS - 1)), { at: now, event }];
    const matched = [...this.subscribers].filter((subscriber) => subscriber.matches(event));
    if (matched.length > 0) this.requestRefresh(fastest(matched));
  }
}
