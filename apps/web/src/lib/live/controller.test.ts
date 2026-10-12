import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@aico/shared';
import { type EventSourceLike, LiveEventsController, REPLAY_MS } from './controller';

class FakeEventSource implements EventSourceLike {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  /** A dropped connection the browser retries itself (CONNECTING) or a refused one (CLOSED, e.g. 401/429/503). */
  fail(closed = false) {
    this.readyState = closed ? 2 : 0;
    this.onerror?.();
  }
  emit(type: string, data: unknown = {}) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) } as MessageEvent);
  }
}

const ORG = '0190a000-0000-7000-8000-000000000001';
const PROJECT = '0190a000-0000-7000-8000-000000000002';
const event = (overrides: Partial<LiveEvent> = {}): LiveEvent => ({
  v: 1,
  organizationId: ORG,
  type: 'task.status',
  projectId: PROJECT,
  status: 'running',
  at: '2026-10-10T09:00:00.000Z',
  ...overrides,
});

let hidden = false;
let refresh: ReturnType<typeof vi.fn<() => void>>;
let controller: LiveEventsController;
const latest = () => FakeEventSource.instances.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.instances = [];
  hidden = false;
  refresh = vi.fn<() => void>();
  controller = new LiveEventsController({
    url: '/api/events',
    createEventSource: (url) => new FakeEventSource(url),
    refresh,
    isHidden: () => hidden,
    now: () => Date.now(),
  });
});
afterEach(() => {
  controller.stop();
  vi.useRealTimers();
});

describe('LiveEventsController', () => {
  it('opens one stream and reports connecting, then live', () => {
    controller.start();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(latest().url).toBe('/api/events');
    expect(controller.getSnapshot().state).toBe('connecting');
    latest().open();
    expect(controller.getSnapshot().state).toBe('live');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes a live page once when the stream first opens, since events before the open were missed', async () => {
    controller.subscribe({ matches: () => false, poll: true });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(299);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes once when a live page subscribes after the stream already opened (the page hydrated late)', async () => {
    controller.subscribe({ matches: () => true, poll: false });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();
    controller.subscribe({ matches: () => false, poll: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
    controller.subscribe({ matches: () => false, poll: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not refresh on first open when only the nav badge listens', async () => {
    controller.subscribe({ matches: () => true, poll: false });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes once, 300 ms after the last matching event, and ignores events no page wants', async () => {
    controller.subscribe({ matches: (e) => e.projectId === PROJECT, poll: true });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(300); // the first-open refresh
    refresh.mockClear();
    latest().emit('task.status', event({ projectId: '0190a000-0000-7000-8000-0000000000ff' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();
    for (let i = 0; i < 10; i += 1) latest().emit('task.status', event());
    await vi.advanceTimersByTimeAsync(299);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('replays a recent event to a page that subscribes after it arrived (render-to-subscribe gap, R2)', async () => {
    // The previous page (e.g. the new-project form) wants nothing; the worker's update lands before the project page
    // mounts, after its server render read the old state.
    const previous = controller.subscribe({ matches: () => false, poll: true });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(301); // the first-open refresh, then the update after it
    refresh.mockClear();
    latest().emit('task.status', event({ status: 'blocked' }));
    await vi.advanceTimersByTimeAsync(400);
    expect(refresh).not.toHaveBeenCalled();
    previous();
    controller.subscribe({ matches: (e) => e.projectId === PROJECT, poll: true });
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not replay events older than the window, events no page wants, or events a refresh already covered', async () => {
    const opening = controller.subscribe({ matches: () => false, poll: true });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(300); // the first-open refresh
    opening();
    refresh.mockClear();
    latest().emit('task.status', event());
    await vi.advanceTimersByTimeAsync(REPLAY_MS + 1);
    controller.subscribe({ matches: (e) => e.projectId === PROJECT, poll: true });
    latest().emit('task.status', event({ projectId: '0190a000-0000-7000-8000-0000000000ff' }));
    controller.subscribe({ matches: (e) => e.projectId === PROJECT, poll: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();

    // A matching event refreshes; re-subscribing afterwards (new task ids after the refresh) does not refresh again.
    latest().emit('task.status', event());
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
    controller.subscribe({ matches: (e) => e.projectId === PROJECT, poll: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('ignores malformed frames', async () => {
    controller.subscribe({ matches: () => true, poll: true });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(300); // the first-open refresh
    refresh.mockClear();
    latest().emit('task.status', { nope: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('still refreshes at least every 2 s during a continuous trickle', async () => {
    controller.start();
    latest().open();
    controller.subscribe({ matches: () => true, poll: true });
    for (let t = 0; t < 2000; t += 200) {
      latest().emit('run.cost', event({ type: 'run.cost' }));
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes on resync and on reconnect, since missed events are unknowable', async () => {
    controller.start();
    latest().open();
    controller.subscribe({ matches: () => false, poll: true });
    latest().emit('resync');
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
    latest().fail();
    latest().open();
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('only marks a hidden tab dirty and refreshes once when it becomes visible', async () => {
    controller.start();
    latest().open();
    controller.subscribe({ matches: () => true, poll: true });
    hidden = true;
    latest().emit('task.status', event());
    latest().emit('task.status', event());
    await vi.advanceTimersByTimeAsync(5000);
    expect(refresh).not.toHaveBeenCalled();
    hidden = false;
    controller.handleVisibilityChange();
    expect(refresh).toHaveBeenCalledTimes(1);
    controller.handleVisibilityChange();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes a slow subscriber 10 s after events settle and at least every 30 s, never at the default pace', async () => {
    const slow = { debounceMs: 10_000, maxWaitMs: 30_000 };
    controller.start();
    latest().open();
    controller.subscribe({ matches: (e) => e.type === 'run.cost', poll: false, timing: slow });
    latest().emit('run.cost', event({ type: 'run.cost' }));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(refresh).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    // A continuous trickle (an event every 2 s) still refreshes once the 30 s maximum wait is reached, not before.
    refresh.mockClear();
    for (let t = 0; t < 29_000; t += 2_000) {
      latest().emit('run.cost', event({ type: 'run.cost' }));
      await vi.advanceTimersByTimeAsync(2_000);
    }
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('uses the fastest timing among the matching pages, and a slow request never delays a pending one', async () => {
    const slow = { debounceMs: 10_000, maxWaitMs: 30_000 };
    controller.start();
    latest().open();
    controller.subscribe({ matches: (e) => e.type === 'run.cost', poll: false, timing: slow });
    controller.subscribe({ matches: (e) => e.type === 'task.status', poll: true });
    // Both match nothing in common: a task event refreshes at the default pace even with a slow page subscribed.
    latest().emit('task.status', event());
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh).toHaveBeenCalledTimes(1);
    // A slow request arriving while a fast refresh is pending keeps that refresh within its 2 s maximum wait.
    refresh.mockClear();
    latest().emit('task.status', event());
    await vi.advanceTimersByTimeAsync(200);
    for (let t = 0; t < 1_800; t += 200) {
      latest().emit('run.cost', event({ type: 'run.cost' }));
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('never polls while the stream is healthy', async () => {
    controller.subscribe({ matches: () => true, poll: true });
    controller.start();
    latest().open();
    await vi.advanceTimersByTimeAsync(300); // the first-open refresh
    refresh.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('falls back to 10 s polling after 3 failures without an open, and retries the stream every 60 s', async () => {
    controller.start();
    controller.subscribe({ matches: () => true, poll: true });
    latest().fail();
    latest().fail();
    expect(controller.getSnapshot().state).toBe('connecting');
    latest().fail();
    expect(controller.getSnapshot().state).toBe('fallback');
    expect(latest().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(FakeEventSource.instances).toHaveLength(2);
    latest().fail(true);
    expect(controller.getSnapshot().state).toBe('fallback');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeEventSource.instances).toHaveLength(3);
    const before = refresh.mock.calls.length;
    latest().open();
    expect(controller.getSnapshot().state).toBe('live');
    await vi.advanceTimersByTimeAsync(300);
    expect(refresh.mock.calls.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh.mock.calls.length).toBe(before + 1);
  });

  it('reopens a refused stream itself (the browser does not), without looping fast', async () => {
    controller.start();
    latest().fail(true);
    expect(FakeEventSource.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(FakeEventSource.instances).toHaveLength(2);
    latest().fail(true);
    await vi.advanceTimersByTimeAsync(3000);
    latest().fail(true);
    expect(controller.getSnapshot().state).toBe('fallback');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(FakeEventSource.instances).toHaveLength(3);
  });

  it('pauses fallback polling while hidden and refreshes once on return', async () => {
    controller.start();
    controller.subscribe({ matches: () => true, poll: true });
    for (let i = 0; i < 3; i += 1) latest().fail();
    hidden = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).not.toHaveBeenCalled();
    hidden = false;
    controller.handleVisibilityChange();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('does not poll when only non-page subscribers listen (the nav badge)', async () => {
    controller.start();
    controller.subscribe({ matches: (e) => e.type === 'approval.status', poll: false });
    for (let i = 0; i < 3; i += 1) latest().fail();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('records when the page was last refreshed, and notifies state listeners', async () => {
    const listener = vi.fn();
    controller.onChange(listener);
    controller.start();
    controller.subscribe({ matches: () => true, poll: true });
    for (let i = 0; i < 3; i += 1) latest().fail();
    expect(listener).toHaveBeenCalled();
    const first = controller.getSnapshot().lastRefreshedAt;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(controller.getSnapshot().lastRefreshedAt).not.toBe(first);
  });

  it('stops everything on stop()', async () => {
    controller.start();
    controller.subscribe({ matches: () => true, poll: true });
    for (let i = 0; i < 3; i += 1) latest().fail();
    controller.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refresh).not.toHaveBeenCalled();
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});
