import {
  type EnvironmentName,
  type ProductionApprovalMode,
  type ProductionAskedBecause,
  RELEASE_FIX_TASK_PREFIX,
  type ReleaseWindow,
  type Weekday,
  WEEKDAYS,
} from './orchestration.ts';

/**
 * Phase 6 pure rules shared by the worker (release pipeline, deployment lane) and the API (manual deploy requests run
 * through `@aico/orchestration/control` in its transaction): deploy windows, the production approval decision, versions
 * and tags. No I/O.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** getUTCDay() (0 = Sunday) → the window day names. */
const UTC_DAY: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Minutes since midnight of an `HH:MM` value (validated by the policy schema). */
export function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/**
 * When a production deploy may start (REQ-75): `now` when there are no windows or `now` is inside one (start inclusive,
 * end exclusive, UTC); otherwise the next window start, which is within the next 7 days. A window whose `end` is before
 * its `start` wraps past midnight and its `days` name the day it starts.
 */
export function nextWindowStart(windows: readonly ReleaseWindow[], now: Date): Date {
  if (windows.length === 0) return now;
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let next: number | null = null;
  for (let offset = -1; offset <= 7; offset++) {
    const dayStart = midnight + offset * DAY_MS;
    const weekday = UTC_DAY[new Date(dayStart).getUTCDay()] as Weekday;
    for (const window of windows) {
      if (!window.days.includes(weekday)) continue;
      const startMin = minutesOf(window.start);
      const endMin = minutesOf(window.end);
      const start = dayStart + startMin * 60_000;
      const end = dayStart + (endMin > startMin ? endMin : endMin + 24 * 60) * 60_000;
      if (start <= now.getTime() && now.getTime() < end) return now;
      if (start > now.getTime() && (next === null || start < next)) next = start;
    }
  }
  return next === null ? now : new Date(next);
}

/** True when a deploy may start now (no windows, or inside one). */
export function insideWindow(windows: readonly ReleaseWindow[], now: Date): boolean {
  return nextWindowStart(windows, now).getTime() === now.getTime();
}

/** Every day name, for clients building window editors. */
export const WINDOW_DAYS = WEEKDAYS;

/**
 * Whether a production deploy needs a `production_release` approval (REQ-65, analysis section 6). `openBlocking`: open
 * blocking release defects of the cycle plus open blocking audit defects of this release's audit; `otherRisk`: accepted
 * or won't-fix defects in scope and accepted advisories still present.
 */
export function approvalNeeded(
  mode: ProductionApprovalMode,
  scope: { openBlocking: number; otherRisk: number },
): { needed: false } | { needed: true; askedBecause: ProductionAskedBecause } {
  if (scope.openBlocking > 0) return { needed: true, askedBecause: 'open_release_defects' };
  if (mode === 'never') return { needed: false };
  if (scope.otherRisk > 0) return { needed: true, askedBecause: 'accepted_risk' };
  return mode === 'always' ? { needed: true, askedBecause: 'always' } : { needed: false };
}

export const SEMVER_PATTERN = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

/**
 * The next version (ADR 0016, A-38): `0.1.0` for a project with no released release; the next patch when every
 * changelog entry is a release-fix task; otherwise the next minor (patch 0).
 */
export function nextReleaseVersion(lastReleased: string | null, onlyFixTasks: boolean): string {
  if (lastReleased === null) return '0.1.0';
  const match = SEMVER_PATTERN.exec(lastReleased);
  if (!match) throw new Error(`Not a release version: ${lastReleased}`);
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return onlyFixTasks ? `${major}.${minor}.${patch + 1}` : `${major}.${minor + 1}.0`;
}

export function isReleaseFixTaskKey(key: string | null): boolean {
  return key !== null && key.startsWith(RELEASE_FIX_TASK_PREFIX);
}

/** `v<version>-rc.<n>` (created at cut). */
export function candidateTag(version: string, candidate: number): string {
  return `v${version}-rc.${candidate}`;
}

/** `v<version>` (created on promotion). */
export function finalTag(version: string): string {
  return `v${version}`;
}

const UUID_HEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * An environment's own hostname (S6-2): `<project id, 32 hex digits>-<staging|production>.localhost`. Stable (ids never
 * change), DNS-safe (one label of 40 or 43 characters: lowercase hex digits, a hyphen and the name) and unique per
 * project and environment, so browsers keep each environment's cookies and storage apart. `*.localhost` resolves to the
 * loopback address in browsers; the edge answers only this name on its port (it also defeats DNS rebinding).
 */
export function environmentHostname(projectId: string, name: EnvironmentName): string {
  const id = projectId.toLowerCase();
  if (!UUID_HEX.test(id)) throw new Error('Not a project id.');
  return `${id.replace(/-/g, '')}-${name}.localhost`;
}

/** `http://<environmentHostname>:<port>`: the environment's URL (S6-2), served by its edge on 127.0.0.1:<port>. */
export function environmentUrl(projectId: string, name: EnvironmentName, port: number): string {
  return `http://${environmentHostname(projectId, name)}:${port}`;
}

/** What environmentUrl returns. */
export const ENVIRONMENT_URL_PATTERN = /^http:\/\/[0-9a-f]{32}-(?:staging|production)\.localhost:[0-9]{4,5}$/;
