import { afterEach, describe, expect, it, vi } from 'vitest';
import { focusWhenReady } from './focus';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('focusWhenReady', () => {
  it('focuses the element once it appears', () => {
    vi.useFakeTimers();
    focusWhenReady('later');
    vi.advanceTimersByTime(100);
    const button = document.createElement('button');
    button.id = 'later';
    document.body.append(button);
    vi.advanceTimersByTime(100);
    expect(document.activeElement).toBe(button);
  });

  it('stops quietly when the document is gone before the timer fires (test teardown, unmount)', () => {
    vi.useFakeTimers();
    focusWhenReady('never');
    vi.stubGlobal('document', undefined);
    expect(() => vi.advanceTimersByTime(500)).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('can be cancelled', () => {
    vi.useFakeTimers();
    const find = vi.fn(() => null);
    const cancel = focusWhenReady(find);
    vi.advanceTimersByTime(60);
    cancel();
    vi.advanceTimersByTime(500);
    expect(find).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
