import { minutesOf, type ReleaseWindow, type Weekday, WEEKDAYS } from '@aico/shared';

/**
 * Deploy window text (Phase 6 ux §0.10, §6.3, §14.5). Windows are stored in UTC; the server renders the UTC part and the
 * browser appends the reader's local time after hydration, so nothing above the line moves.
 */

const DAY_WORD: Record<Weekday, string> = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
export const DAY_FULL: Record<Weekday, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
export const dayWord = (day: Weekday): string => DAY_WORD[day];
/** getUTCDay() index (0 = Sunday) of each window day. */
const UTC_INDEX: Record<Weekday, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** "Mon, Tue" in week order. */
export function windowDaysText(days: readonly Weekday[]): string {
  return WEEKDAYS.filter((day) => days.includes(day))
    .map((day) => DAY_WORD[day])
    .join(', ');
}

/** "Mon, Tue · 22:00–02:00 UTC". */
export const windowText = (window: ReleaseWindow): string => `${windowDaysText(window.days)} · ${window.start}–${window.end} UTC`;

const utcSlot = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' });

function slot(format: Intl.DateTimeFormat, date: Date): string {
  const parts = Object.fromEntries(format.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.weekday} ${parts.hour}:${parts.minute}`;
}

/** "Mon 22:00 UTC" (server-rendered, deterministic). */
export const formatUtcSlot = (iso: string): string => `${slot(utcSlot, new Date(iso))} UTC`;

/** "Tue 07:00" in `timeZone` (the browser's zone after hydration). */
export function formatLocalSlot(iso: string, timeZone: string): string {
  return slot(new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }), new Date(iso));
}

/** The next start of `window`'s first day at or after `reference`'s UTC day, and its end. */
function firstOccurrence(window: ReleaseWindow, reference: Date): { start: Date; end: Date } | null {
  const first = WEEKDAYS.find((day) => window.days.includes(day));
  if (!first) return null;
  const midnight = Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth(), reference.getUTCDate());
  const offset = (UTC_INDEX[first] - new Date(midnight).getUTCDay() + 7) % 7;
  const day = midnight + offset * 86_400_000;
  const startMin = minutesOf(window.start);
  const endMin = minutesOf(window.end);
  return { start: new Date(day + startMin * 60_000), end: new Date(day + (endMin > startMin ? endMin : endMin + 1440) * 60_000) };
}

/** "Tue 06:00–10:00" (the first day's occurrence) in `timeZone`; the weekday names the local start day. */
export function windowLocalRange(window: ReleaseWindow, timeZone: string, reference = new Date()): string | null {
  const occurrence = firstOccurrence(window, reference);
  if (!occurrence) return null;
  const end = formatLocalSlot(occurrence.end.toISOString(), timeZone).split(' ')[1];
  return `${formatLocalSlot(occurrence.start.toISOString(), timeZone)}–${end}`;
}

/** The row hint under a window being edited (§14.5); null until a day is chosen. */
export function localWindowHint(window: ReleaseWindow, timeZone: string, reference = new Date()): string | null {
  const occurrence = firstOccurrence(window, reference);
  if (!occurrence) return null;
  const wraps = minutesOf(window.end) < minutesOf(window.start);
  return `In your time (${timeZone}): ${formatLocalSlot(occurrence.start.toISOString(), timeZone)} to ${formatLocalSlot(occurrence.end.toISOString(), timeZone)}.${wraps ? ' Runs past midnight into the next day.' : ''}`;
}

/** A `nextWindowStart` at or before now means a production deploy may start now (REQ-75: the API returns `now`). */
export const opensNow = (nextWindowStart: string, now: Date = new Date()): boolean => new Date(nextWindowStart).getTime() <= now.getTime() + 1000;
