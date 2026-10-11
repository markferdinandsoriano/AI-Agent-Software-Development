import { SMOKE_TEMPLATE_VERSION } from '@aico/git-provider';
import type { GateSkipReason, RepositoryOrigin } from '@aico/shared';

/** The optional check steps a repository supports, and why one is skipped (ADR 0020, REQ-31). */
export interface CheckSupport {
  lint: boolean;
  smoke: boolean;
  /** The lint gate's skip reason when unsupported (`template_v1` or `script_missing`). */
  lintSkipReason: Extract<GateSkipReason, 'template_v1' | 'script_missing'> | null;
  /** The skipped lint check run's summary. */
  lintSkipSummary: string;
  /** The skipped smoke tests' summary. */
  smokeSkipSummary: string;
}

/** `checkCapabilities` as stored (a JSON object `{ lint, smoke }`); anything else counts as no optional step. */
export function capabilitiesOf(value: unknown): { lint: boolean; smoke: boolean } {
  const object = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return { lint: object.lint === true, smoke: object.smoke === true };
}

/**
 * Created repositories follow their template version (lint from v2, smoke from SMOKE_TEMPLATE_VERSION); linked ones the
 * scripts their compatibility check found (`checkCapabilities`): a missing `lint` or `smoke` script is a skipped step.
 */
export function checkSupport(repository: { origin: RepositoryOrigin; templateVersion: number | null; checkCapabilities: unknown }): CheckSupport {
  if (repository.origin === 'linked' || repository.templateVersion === null) {
    const capabilities = capabilitiesOf(repository.checkCapabilities);
    return {
      lint: capabilities.lint,
      smoke: capabilities.smoke,
      lintSkipReason: capabilities.lint ? null : 'script_missing',
      lintSkipSummary: 'This repository has no "lint" script.',
      smokeSkipSummary: 'This repository has no "smoke" script.',
    };
  }
  const version = repository.templateVersion;
  return {
    lint: version >= 2,
    smoke: version >= SMOKE_TEMPLATE_VERSION,
    lintSkipReason: version >= 2 ? null : 'template_v1',
    lintSkipSummary: 'Template v1: this repository has no linter.',
    smokeSkipSummary: `Template v${version}: this repository has no smoke tests.`,
  };
}

/** At most this many root scripts are kept for the agents' description of a linked repository (REQ-32). */
export const LINKED_SCRIPTS_MAX = 50;
/** Each script name and command is cut to this many characters. */
export const LINKED_SCRIPT_MAX_CHARS = 500;

/** The root `scripts` of a linked repository as stored (`linkedScripts`), capped; anything else is no scripts. */
export function scriptsOf(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
      .slice(0, LINKED_SCRIPTS_MAX)
      .map(([name, command]) => [name.slice(0, 100), command.slice(0, LINKED_SCRIPT_MAX_CHARS)]),
  );
}
