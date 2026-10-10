import { stepLabel } from '../repositories/format';

/**
 * Engineering-run wording shared by run events (Phase 4 ux §10) and failure explanations (§9). Paths are
 * agent-chosen: they are only ever interpolated as text.
 */

const GUARDRAIL_PHRASES: Record<string, (path: string | undefined) => string> = {
  protected_path: (path) =>
    `it changed a protected file${path ? ` (${path})` : ''}. Agents can’t change CI, dependency or agent-configuration files`,
  symlink: (path) => `it added a symbolic link${path ? ` (${path})` : ''}`,
  file_too_large: (path) => `a file is over 1 MB${path ? ` (${path})` : ''}`,
  too_many_files: () => 'it changed more than 60 files',
  diff_too_large: () => 'it changed more than 400 KB in total',
  empty_diff: () => 'it didn’t change any file',
  invalid_path: () => 'a file path points outside the project or isn’t valid text',
  tests_not_changed: (path) => `a test it listed isn’t part of the change${path ? ` (${path})` : ''}`,
};

/** One reason phrase per guardrail code (§9.1); unknown codes read "it broke a change rule". */
export function guardrailPhrase(reason: { code: string; path?: string | undefined }): string {
  const phrase = Object.hasOwn(GUARDRAIL_PHRASES, reason.code) ? GUARDRAIL_PHRASES[reason.code] : undefined;
  return phrase ? phrase(reason.path) : 'it broke a change rule';
}

export function guardrailReasonText(reasons: readonly { code: string; path?: string | undefined }[]): string {
  return reasons.length === 0 ? 'it broke a change rule' : reasons.map(guardrailPhrase).join('; ');
}

/** "Install", "Build" or "Test" and how it ended, read from the orchestrator's message ("Build failed …"); null when absent. */
export function failedStepFromMessage(message: string | null): { step: string; verb: string } | null {
  const match = /^(Install|Build|Test) (failed|timed out|could not run)\b/.exec(message ?? '');
  if (!match) return null;
  const verb = match[2] === 'could not run' ? 'couldn’t run' : (match[2] as string);
  return { step: stepLabel((match[1] as string).toLowerCase()), verb };
}
