import { describe, expect, it } from 'vitest';
import {
  apiEquivalentText,
  cardState,
  formatPercent,
  formatResetLocal,
  formatResetUtc,
  limitTypeLine,
  percentOf,
  providerStatusText,
  providerTitle,
  providerWord,
  subscriptionLine,
  windowLabel,
  windowSentence,
  windowShort,
  windowState,
  windowText,
} from './format';

const now = new Date('2026-10-11T13:12:00.000Z');
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();
const win = (utilization: number, resetsAt = later(1), limited = false) => ({ utilization, resetsAt, limited });

describe('names (Phase 7 ux §0.1, §0.2)', () => {
  it('titles providers for headings and words them in sentences; unknown values stay raw', () => {
    expect(providerTitle('anthropic')).toBe('Claude');
    expect(providerTitle('openai')).toBe('OpenAI Codex');
    expect(providerTitle('gemini')).toBeNull();
    expect(providerWord('openai')).toBe('Codex');
    expect(providerWord('gemini')).toBe('gemini');
  });
  it('names windows by position', () => {
    expect(windowLabel('five_hour')).toBe('5-hour window');
    expect(windowLabel('seven_day')).toBe('Weekly window');
    expect(windowSentence('seven_day')).toBe('weekly window');
    expect(windowShort('five_hour')).toBe('5-hour');
    expect(windowShort('seven_day')).toBe('weekly');
  });
});

describe('percentages (ux §0.4)', () => {
  it('rounds down, never rounds 99.6 up, and shows real overage', () => {
    expect(percentOf(0.29)).toBe(29);
    expect(formatPercent(0.996)).toBe('99%');
    expect(formatPercent(1)).toBe('100%');
    expect(formatPercent(1.04)).toBe('104%');
  });
  it('reads a used window below 1% as “Under 1%”, and only a real zero as 0%', () => {
    expect(formatPercent(0.004)).toBe('Under 1%');
    expect(formatPercent(0)).toBe('0%');
  });
});

describe('reset times (ux §0.3)', () => {
  it('omits the weekday on the current UTC day', () => {
    expect(formatResetUtc('2026-10-11T14:00:00.000Z', now)).toBe('14:00 UTC');
    expect(formatResetUtc('2026-10-12T09:00:00.000Z', now)).toBe('Mon 09:00 UTC');
  });
  it('words the local part the same way in the reader’s zone', () => {
    expect(formatResetLocal('2026-10-11T14:00:00.000Z', now, 'Europe/Berlin')).toBe('16:00');
    expect(formatResetLocal('2026-10-11T23:00:00.000Z', now, 'Europe/Berlin')).toBe('Mon 01:00');
  });
});

describe('window state and text (ux §1.2)', () => {
  it('words normal, near, at the limit, stopped and stale windows', () => {
    expect(windowState(win(0.42), now)).toBe('normal');
    expect(windowText(win(0.42, '2026-10-11T14:00:00.000Z'), 'anthropic', now)).toBe('42% used · resets 14:00 UTC');
    expect(windowState(win(0.8), now)).toBe('near');
    expect(windowText(win(1.04, '2026-10-17T09:00:00.000Z'), 'anthropic', now)).toBe('104% used · limit reached · resets Sat 09:00 UTC');
    expect(windowState(win(0.6, later(2), true), now)).toBe('stopped');
    expect(windowText(win(0.6, '2026-10-11T15:00:00.000Z', true), 'openai', now)).toBe('60% used · Codex stopped runs · resets 15:00 UTC');
    expect(windowState(win(1, '2026-10-11T13:00:00.000Z'), now)).toBe('stale');
    expect(windowText(win(1, '2026-10-11T13:00:00.000Z'), 'openai', now)).toBe(
      'Reset at 13:00 UTC, after the last observation. The next Codex run reports the new figure.',
    );
    expect(windowText(win(0.003), 'anthropic', now)).toMatch(/^Under 1% used · resets /);
  });
  it('names model-scoped limits, and stays quiet for the windows themselves', () => {
    expect(limitTypeLine('seven_day_opus', 'anthropic')).toEqual({ text: 'Claude reported its weekly Opus limit as reached.' });
    expect(limitTypeLine('seven_day_sonnet', 'anthropic')).toEqual({ text: 'Claude reported its weekly Sonnet limit as reached.' });
    expect(limitTypeLine('gpt-6-sol', 'openai')).toEqual({ text: 'Codex reported the limit for gpt-6-sol as reached.' });
    expect(limitTypeLine('overage', 'anthropic')).toEqual({ text: 'Claude reported a limit as reached:', code: 'overage' });
    expect(limitTypeLine('five_hour', 'anthropic')).toBeNull();
    expect(limitTypeLine(null, 'anthropic')).toBeNull();
  });
});

describe('card state (ux §1.1)', () => {
  const view = (utilization: number, resetsAt = later(1), limited = false) => ({
    window: 'five_hour' as const,
    utilization,
    resetsAt,
    limited,
    limitType: null,
    status: 'allowed',
    source: 'event' as const,
    observedAt: now.toISOString(),
  });
  it('has no data without windows, and is near at 80% or on the provider’s warning', () => {
    expect(cardState({ windows: null, status: null, exhaustedUntil: null }, now)).toBe('no_data');
    expect(cardState({ windows: { five_hour: view(0.42), seven_day: null }, status: 'allowed', exhaustedUntil: null }, now)).toBe('normal');
    expect(cardState({ windows: { five_hour: view(0.8), seven_day: null }, status: 'allowed', exhaustedUntil: null }, now)).toBe('near');
    expect(cardState({ windows: { five_hour: view(0.2), seven_day: null }, status: 'allowed_warning', exhaustedUntil: null }, now)).toBe('near');
  });
  it('ignores a stale window for “near”, and reaches the limit only while exhaustedUntil is ahead', () => {
    expect(cardState({ windows: { five_hour: view(0.95, later(-1)), seven_day: null }, status: 'allowed', exhaustedUntil: null }, now)).toBe('normal');
    expect(cardState({ windows: { five_hour: view(1), seven_day: null }, status: 'allowed', exhaustedUntil: later(1) }, now)).toBe('limit_reached');
    expect(cardState({ windows: { five_hour: view(1, later(-1)), seven_day: null }, status: 'allowed', exhaustedUntil: later(-1) }, now)).toBe('normal');
  });
});

describe('words for the provider status and the API-equivalent cost', () => {
  it('maps known statuses and keeps unknown ones raw', () => {
    expect(providerStatusText('allowed')).toEqual({ text: 'Allowed', raw: false });
    expect(providerStatusText('allowed_warning')).toEqual({ text: 'Allowed, close to the limit', raw: false });
    expect(providerStatusText('rejected')).toEqual({ text: 'Rejecting runs', raw: false });
    expect(providerStatusText('throttled')).toEqual({ text: 'throttled', raw: true });
  });
  it('never reads a missing cost as $0', () => {
    expect(apiEquivalentText('0.012000', false)).toBe('$0.012000');
    expect(apiEquivalentText('0.012000', true)).toBe('$0.012000 partial');
    expect(apiEquivalentText(null, false)).toBe('Not reported');
  });
});

describe('subscriptionLine (ux §6)', () => {
  const view = (window: 'five_hour' | 'seven_day', utilization: number, resetsAt: string) => ({
    window,
    utilization,
    resetsAt,
    limited: false,
    limitType: null,
    status: null,
    source: 'event' as const,
    observedAt: now.toISOString(),
  });
  const card = (windows: Parameters<typeof cardState>[0]['windows'], exhaustedUntil: string | null = null, provider: 'anthropic' | 'openai' = 'anthropic') => ({
    provider,
    windows,
    status: null,
    observedAt: now.toISOString(),
    exhaustedUntil,
    cliVersion: null,
  });
  it('compacts each state to one line', () => {
    expect(subscriptionLine(card({ five_hour: view('five_hour', 0.42, later(1)), seven_day: view('seven_day', 0.18, later(30)) }), now)).toBe('Claude: 5-hour 42% · weekly 18%');
    expect(subscriptionLine(card({ five_hour: view('five_hour', 0.9, later(1)), seven_day: view('seven_day', 0.004, later(30)) }), now)).toBe(
      'Claude: 5-hour 90% · weekly under 1% (close to the limit)',
    );
    expect(subscriptionLine(card({ five_hour: view('five_hour', 0.9, later(-1)), seven_day: null }), now)).toBe('Claude: 5-hour reset since last run · weekly not reported');
    expect(subscriptionLine(card({ five_hour: view('five_hour', 1, '2026-10-11T14:00:00.000Z'), seven_day: null }, '2026-10-11T14:00:00.000Z', 'openai'), now)).toBe(
      'Codex: limit reached, runs wait until 14:00 UTC',
    );
    expect(subscriptionLine(card(null, null, 'openai'), now)).toBe('Codex: no data yet');
  });
});
