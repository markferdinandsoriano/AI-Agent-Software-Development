import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusSnapshot } from '@/lib/projects/announce';
import { LiveEventsProvider, NavLiveSubscription, RefreshAt } from './live-events';
import { SLOW_USAGE_LIVE } from '@/lib/usage/schedule';
import { FALLBACK_NO_POLL_TEXT, FALLBACK_TEXT, LiveLine } from './live-line';
import { LiveRegion } from './live-region';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, ((event: { data: string }) => void)[]>();
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data) });
  }
}

const PROJECT = '0190a000-0000-7000-8000-000000000002';
const snapshot = (project: string, tasks: [string, string, string, string | null][]): StatusSnapshot => ({
  project,
  tasks: tasks.map(([id, title, status, parentTaskId]) => ({ id, title, status, parentTaskId, blockedReason: null })),
});
const running = () => snapshot('active', [['r', 'Launch plan', 'running', null]]);
const latest = () => FakeEventSource.instances.at(-1)!;

function Page({ snap }: { snap: StatusSnapshot | null }) {
  return (
    <LiveEventsProvider>
      <LiveRegion scope="project" projectId={PROJECT} snapshot={snap} />
      <LiveLine />
    </LiveEventsProvider>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('live updates on a page', () => {
  it('opens one stream for the tab and shows the live line once it is open', async () => {
    render(<Page snap={running()} />);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(latest().url).toBe('/api/events');
    expect(screen.queryByText('Updates appear here as they happen.')).not.toBeInTheDocument();
    await act(async () => latest().onopen?.());
    expect(screen.getByText('Updates appear here as they happen.')).toBeInTheDocument();
  });

  it('refreshes after a matching event and not for another project', async () => {
    render(<Page snap={running()} />);
    await act(async () => latest().onopen?.());
    // The first open refreshes once: events between the server render and the open were missed.
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(refresh).toHaveBeenCalledTimes(1);
    const base = { v: 1, organizationId: '0190a000-0000-7000-8000-000000000001', type: 'task.status', at: '2026-10-10T09:00:00.000Z' };
    await act(async () => latest().emit('task.status', { ...base, projectId: '0190a000-0000-7000-8000-0000000000ff' }));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => latest().emit('task.status', { ...base, projectId: PROJECT }));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('shows the exact fallback copy and announces it once, then announces the restore once', async () => {
    render(<Page snap={running()} />);
    const live = screen.getByRole('status');
    for (let i = 0; i < 3; i += 1) await act(async () => latest().onerror?.());
    expect(screen.getByText(FALLBACK_TEXT)).toBeInTheDocument();
    expect(screen.getByText(FALLBACK_TEXT).parentElement).toHaveTextContent(/^Live updates unavailable — refreshing every 10 seconds\. Last refreshed \d\d:\d\d:\d\d UTC\.$/);
    expect(live).toHaveTextContent('Live updates are unavailable. The page refreshes every 10 seconds.');
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(live).toHaveTextContent('');
    await act(async () => vi.advanceTimersByTimeAsync(50_000));
    await act(async () => latest().onopen?.());
    expect(live).toHaveTextContent('Live updates restored.');
    expect(screen.getByText('Updates appear here as they happen.')).toBeInTheDocument();
  });

  it('Usage over 30 days: refreshes 10 s after a run event, never polls, and never promises polling', async () => {
    const base = { v: 1, organizationId: '0190a000-0000-7000-8000-000000000001', at: '2026-10-10T09:00:00.000Z' };
    render(
      <LiveEventsProvider>
        <LiveRegion scope="usage" snapshot={{ providers: [] }} live={SLOW_USAGE_LIVE} />
        <LiveLine polling={false} />
      </LiveEventsProvider>,
    );
    await act(async () => latest().onopen?.());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    refresh.mockClear();
    await act(async () => latest().emit('run.cost', { ...base, type: 'run.cost', projectId: PROJECT }));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(8000));
    expect(refresh).toHaveBeenCalledTimes(1);
    // Stream down: the page says reload instead of promising a 10-second refresh, and doesn't poll.
    const live = screen.getByRole('status');
    for (let i = 0; i < 3; i += 1) await act(async () => latest().onerror?.());
    expect(screen.getByText(FALLBACK_NO_POLL_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(FALLBACK_TEXT)).not.toBeInTheDocument();
    expect(live).toHaveTextContent('Live updates are unavailable. Reload the page to see the latest figures.');
    refresh.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps one live region for the page next to the nav subscription', async () => {
    render(
      <LiveEventsProvider>
        <NavLiveSubscription />
        <LiveRegion scope="tasks" snapshot={{ cards: [] }} />
      </LiveEventsProvider>,
    );
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe('RefreshAt (Phase 7 ux §2.3: one refresh at a usage-window reset)', () => {
  const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();

  it('refreshes once at the reset plus the offset, and never for a reset beyond 24 hours', async () => {
    const at = inMs(60_000);
    const far = inMs(25 * 3_600_000);
    render(
      <LiveEventsProvider>
        <RefreshAt at={at} offsetMs={10_000} />
        <RefreshAt at={far} offsetMs={10_000} />
        <RefreshAt at={null} offsetMs={10_000} />
      </LiveEventsProvider>,
    );
    await act(async () => vi.advanceTimersByTimeAsync(69_000));
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1_400));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(3 * 3_600_000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('marks a hidden tab dirty and refreshes when it becomes visible', async () => {
    let hidden = true;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    render(
      <LiveEventsProvider>
        <RefreshAt at={inMs(1_000)} offsetMs={70_000} />
      </LiveEventsProvider>,
    );
    await act(async () => vi.advanceTimersByTimeAsync(80_000));
    expect(refresh).not.toHaveBeenCalled();
    hidden = false;
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe('LiveRegion announcements', () => {
  it('announces nothing on first render or when statuses did not change', async () => {
    const { rerender } = render(<Page snap={running()} />);
    const live = screen.getByRole('status');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveAttribute('aria-atomic', 'true');
    expect(live).toHaveTextContent('');
    rerender(<Page snap={running()} />);
    expect(live).toHaveTextContent('');
  });

  it('announces a change once, clears it, and keeps the same element', async () => {
    const { rerender } = render(<Page snap={running()} />);
    const live = screen.getByRole('status');
    const paused = () => snapshot('paused', [['r', 'Launch plan', 'running', null]]);
    rerender(<Page snap={paused()} />);
    expect(live).toHaveTextContent('Project paused.');
    rerender(<Page snap={paused()} />);
    expect(live).toHaveTextContent('Project paused.');
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(live).toHaveTextContent('');
    rerender(<Page snap={paused()} />);
    expect(live).toHaveTextContent('');
    expect(screen.getByRole('status')).toBe(live);
  });

  it('says updates stopped when a refresh fails, in the same region', async () => {
    const { rerender } = render(<Page snap={running()} />);
    const live = screen.getByRole('status');
    rerender(<Page snap={null} />);
    expect(screen.getByRole('status')).toBe(live);
    expect(live).toHaveTextContent('Updates stopped: the page couldn’t refresh.');
  });

  it('merges a second change inside the clear window instead of replacing the first', async () => {
    const { rerender } = render(<Page snap={running()} />);
    const live = screen.getByRole('status');
    rerender(<Page snap={snapshot('paused', [['r', 'Launch plan', 'running', null]])} />);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    rerender(<Page snap={snapshot('paused', [['r', 'Launch plan', 'succeeded', null]])} />);
    expect(live).toHaveTextContent('Project paused. “Launch plan” succeeded.');
  });
});

describe('LiveRegion filter changes', () => {
  const board = (ids: string[]) => ({ cards: ids.map((id) => ({ id, title: id, column: 'pending' })) });
  function Board({ ids, filter }: { ids: string[]; filter: string }) {
    return (
      <LiveEventsProvider>
        <LiveRegion scope="tasks" snapshot={board(ids)} resetKey={filter} resetMessage={`${ids.length} tasks.`} />
      </LiveEventsProvider>
    );
  }

  it('announces the filter result instead of treating the new cards as new tasks', () => {
    const { rerender } = render(<Board ids={['a']} filter="" />);
    const live = screen.getByRole('status');
    rerender(<Board ids={['b', 'c']} filter="project=p" />);
    expect(live).toHaveTextContent('2 tasks.');
    expect(live).not.toHaveTextContent('new');
  });

  it('still diffs live changes within the same filters', () => {
    const { rerender } = render(<Board ids={['a']} filter="project=p" />);
    rerender(<Board ids={['a', 'b']} filter="project=p" />);
    expect(screen.getByRole('status')).toHaveTextContent('1 new task.');
  });

  it('announces nothing for the first render of a filtered page', () => {
    render(<Board ids={['a']} filter="project=p" />);
    expect(screen.getByRole('status')).toHaveTextContent('');
  });
});
