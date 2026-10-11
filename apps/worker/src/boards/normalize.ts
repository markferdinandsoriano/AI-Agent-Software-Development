/** Normalization of external text, dates and URLs (REQ-20). */

/** NUL removed (PostgreSQL text refuses it) and lone surrogates replaced (jsonb refuses them). */
export function cleanText(value: string): string {
  const text = value.includes('\u0000') ? value.replaceAll('\u0000', '') : value;
  return (text as string & { toWellFormed(): string }).toWellFormed();
}

/** At most `max` UTF-16 units (so at most `max` characters for PostgreSQL), never splitting a surrogate pair. */
export function clip(value: string, max: number): { text: string; truncated: boolean } {
  const text = cleanText(value);
  if (text.length <= max) return { text, truncated: false };
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return { text: text.slice(0, end), truncated: true };
}

/** A single-line field: NUL removed, whitespace runs (line breaks, tabs) collapsed to one space, trimmed, clipped; null when empty. */
export function lineOrNull(value: unknown, max: number): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = clip(cleanText(String(value)).replace(/\s+/g, ' ').trim(), max).text.trim();
  return text === '' ? null : text;
}

/** Only `https:` URLs without credentials are kept (the web never renders a javascript: or http: link). */
export function httpsUrlOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2_000 || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.hostname === '') return null;
  return url.href.length <= 2_000 ? url.href : null;
}

const MIN_TIME = Date.UTC(1990, 0, 1);
const MAX_TIME = Date.UTC(2200, 0, 1);

/** Epoch milliseconds (number or digit string, seconds when below 1e11) or an ISO string; null when not a sane date. */
export function parseDate(value: unknown): Date | null {
  let time: number;
  if (typeof value === 'number') time = value;
  else if (typeof value === 'string' && /^\d{1,16}$/.test(value)) time = Number(value);
  else if (typeof value === 'string' && value.length <= 40) time = Date.parse(value);
  else return null;
  if (!Number.isFinite(time)) return null;
  if (time < 1e11) time *= 1000;
  return time >= MIN_TIME && time <= MAX_TIME ? new Date(time) : null;
}

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
