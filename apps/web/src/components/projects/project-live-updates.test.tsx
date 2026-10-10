import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatusSnapshot } from '@/lib/projects/announce';
import { POLL_INTERVAL_MS, ProjectLiveUpdates } from './project-live-updates';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const snapshot = (project: string, tasks: [string, string, string, string | null][]): StatusSnapshot => ({
  project,
  tasks: tasks.map(([id, title, status, parentTaskId]) => ({ id, title, status, parentTaskId })),
});
const running = () => snapshot('active', [['r', 'Launch plan', 'running', null]]);

let hidden = false;
beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
});
afterEach(() => {
  vi.useRealTimers();
});

async function setHidden(value: boolean) {
  hidden = value;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

describe('ProjectLiveUpdates polling', () => {
  it('refreshes every 3 seconds while the project is active', async () => {
    render(<ProjectLiveUpdates snapshot={running()} />);
    expect(POLL_INTERVAL_MS).toBe(3000);
    await act(async () => vi.advanceTimersByTimeAsync(2999));
    expect(refresh).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('does not poll a finished project, and stops when the project finishes', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    rerender(<ProjectLiveUpdates snapshot={snapshot('completed', [['r', 'Launch plan', 'succeeded', null]])} />);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stops on unmount', async () => {
    const { unmount } = render(<ProjectLiveUpdates snapshot={running()} />);
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('pauses while the tab is hidden and refreshes at once when it returns', async () => {
    render(<ProjectLiveUpdates snapshot={running()} />);
    await setHidden(true);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(refresh).not.toHaveBeenCalled();
    await setHidden(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('stops polling when a refresh renders an error, and resumes when data returns', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    rerender(<ProjectLiveUpdates snapshot={null} />);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(refresh).not.toHaveBeenCalled();
    rerender(<ProjectLiveUpdates snapshot={running()} />);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectLiveUpdates pacing', () => {
  it('never stacks refreshes: the next one waits for the previous one to finish', async () => {
    refresh.mockImplementation(() => new Promise(() => {}));
    render(<ProjectLiveUpdates snapshot={running()} />);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    await setHidden(true);
    await setHidden(false);
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectLiveUpdates announcements', () => {
  it('clears the message a few seconds after announcing it, without announcing again', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    const live = screen.getByRole('status');
    const done = () => snapshot('completed', [['r', 'Launch plan', 'succeeded', null]]);
    rerender(<ProjectLiveUpdates snapshot={done()} />);
    expect(live).toHaveTextContent('“Launch plan” succeeded. Project completed.');
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(live).toHaveTextContent('');
    rerender(<ProjectLiveUpdates snapshot={done()} />);
    expect(live).toHaveTextContent('');
  });

  it('announces nothing on first render or when statuses did not change', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    const live = screen.getByRole('status');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveAttribute('aria-atomic', 'true');
    expect(live).toHaveTextContent('');
    rerender(<ProjectLiveUpdates snapshot={running()} />);
    expect(live).toHaveTextContent('');
  });

  it('announces status changes once, and the completion exactly once', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    const live = screen.getByRole('status');
    const delegated = snapshot('active', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Spec', 'queued', 'r'],
    ]);
    rerender(<ProjectLiveUpdates snapshot={delegated} />);
    expect(live).toHaveTextContent('The CEO delegated 1 task. “Launch plan” succeeded. “Spec” is queued.');
    const done = () =>
      snapshot('completed', [
        ['r', 'Launch plan', 'succeeded', null],
        ['a', 'Spec', 'succeeded', 'r'],
      ]);
    rerender(<ProjectLiveUpdates snapshot={done()} />);
    expect(live).toHaveTextContent('“Spec” succeeded. Project completed.');
    rerender(<ProjectLiveUpdates snapshot={done()} />);
    expect(live).toHaveTextContent('“Spec” succeeded. Project completed.');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('says updates stopped when a refresh fails', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    rerender(<ProjectLiveUpdates snapshot={null} />);
    expect(screen.getByRole('status')).toHaveTextContent('Updates stopped: the page couldn’t refresh.');
  });

  it('keeps the same live region element across refreshes', async () => {
    const { rerender } = render(<ProjectLiveUpdates snapshot={running()} />);
    const live = screen.getByRole('status');
    rerender(<ProjectLiveUpdates snapshot={snapshot('active', [['r', 'Launch plan', 'succeeded', null]])} />);
    expect(screen.getByRole('status')).toBe(live);
  });
});
