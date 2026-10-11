import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDateTime } from '@/lib/format';
import { RelativeTime } from './relative-time';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-11T12:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('RelativeTime (§1.4, a11y finding 5)', () => {
  it('shows the relative time and gives the full UTC time to screen readers, not only in title', () => {
    const iso = '2026-10-11T11:58:00.000Z';
    const { container } = render(<RelativeTime iso={iso} />);
    const time = container.querySelector('time')!;
    const absolute = formatDateTime(iso);
    expect(time).toHaveAttribute('dateTime', iso);
    expect(time).toHaveAttribute('title', absolute);
    expect(time).toHaveTextContent(`2 min ago (${absolute})`);
    const hidden = time.querySelector('.sr-only')!;
    expect(hidden).toHaveTextContent(`(${absolute})`);
    // The visible text is the relative time alone.
    expect(time.firstChild?.textContent).toBe('2 min ago');
  });
});
