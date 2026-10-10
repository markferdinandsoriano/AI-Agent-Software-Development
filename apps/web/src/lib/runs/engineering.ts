/**
 * Engineering-run wording shared by run events (Phase 4 ux §10) and failure explanations (§9). Paths are
 * agent-chosen: they are only ever interpolated as text.
 */
import { GUARDRAIL_LIMITS } from '@aico/shared';
import { secretLocation, secretRuleWord } from '../quality/format';
import { formatSizeLimit } from '../repositories/format';

/** A guardrail reason as the API returns it: `secret_detected` adds `line` and `ruleId` (never a value). */
export interface GuardrailReasonInput {
  code: string;
  path?: string | undefined;
  line?: number | undefined;
  ruleId?: string | undefined;
}

/** Limits come from the shared contract (`GUARDRAIL_LIMITS`), the same numbers the orchestrator enforces. */
const GUARDRAIL_PHRASES: Record<string, (path: string | undefined, reason: GuardrailReasonInput) => string> = {
  protected_path: (path) =>
    `it changed a protected file${path ? ` (${path})` : ''}. Agents can’t change CI, dependency or agent-configuration files`,
  symlink: (path) => `it added a symbolic link${path ? ` (${path})` : ''}`,
  file_too_large: (path) => `a file is over ${formatSizeLimit(GUARDRAIL_LIMITS.maxFileBytes)}${path ? ` (${path})` : ''}`,
  too_many_files: () => `it changed more than ${GUARDRAIL_LIMITS.maxFiles} files`,
  diff_too_large: () => `it changed more than ${formatSizeLimit(GUARDRAIL_LIMITS.maxTotalBytes)} in total`,
  empty_diff: () => 'it didn’t change any file',
  invalid_path: () => 'a file path points outside the project or isn’t valid text',
  tests_not_changed: (path) => `a test it listed isn’t part of the change${path ? ` (${path})` : ''}`,
  secret_detected: (path, reason) =>
    `it contains what looks like a secret${reason.ruleId ? ` (${secretRuleWord(reason.ruleId)})` : ''}${path ? ` in ${secretLocation(path, reason.line)}` : ''}. The value isn’t stored or shown`,
  binary_file: (path) => `it added or changed a binary file${path ? ` (${path})` : ''}. Agents may add only png, jpg, gif, webp or ico images`,
  outside_role_scope: (path) => `a QA agent may change only test files and documentation, but it changed ${path ?? 'another file'}`,
};

/** One reason phrase per guardrail code (§9.1); unknown codes read "it broke a change rule". */
export function guardrailPhrase(reason: GuardrailReasonInput): string {
  const phrase = Object.hasOwn(GUARDRAIL_PHRASES, reason.code) ? GUARDRAIL_PHRASES[reason.code] : undefined;
  return phrase ? phrase(reason.path, reason) : 'it broke a change rule';
}

export function guardrailReasonText(reasons: readonly GuardrailReasonInput[]): string {
  return reasons.length === 0 ? 'it broke a change rule' : reasons.map(guardrailPhrase).join('; ');
}

