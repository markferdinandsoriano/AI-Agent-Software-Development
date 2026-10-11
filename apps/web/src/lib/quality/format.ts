import {
  AGENT_ROLE_LABELS,
  type AgentRole,
  type DefectSource,
  type DefectStatus,
  type GateStatus,
  QUALITY_GATES,
  type QualityGate,
  type QualityGateStopReason,
  type ReviewVerdict,
  type SecretRuleId,
  SEVERITIES,
  type Severity,
  type TaskGateState,
} from '@aico/shared';
import type { StatusBadge } from '../projects/format';

/**
 * The Phase 5 vocabulary (ux spec §1): gates, severities, gate results, verdicts, defects, categories, secret rules,
 * gate states, run purposes and coverage. Every value carries its word; colour only reinforces. Unknown values (a newer
 * API) show their raw value.
 */

function lookup<K extends string, V>(map: Record<K, V>, value: string): V | undefined {
  return Object.hasOwn(map, value) ? map[value as K] : undefined;
}

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** "is"/"are" style pairs: `agree(1, 'defect is', 'defects are')` → "1 defect is". */
export const agree = plural;

// Gates (§1.1) --------------------------------------------------------------------------------------------------

const GATE_WORDS: Record<QualityGate, { label: string; short: string }> = {
  install: { label: 'Install', short: 'Install' },
  build: { label: 'Build', short: 'Build' },
  lint: { label: 'Lint', short: 'Lint' },
  test: { label: 'Test', short: 'Test' },
  audit: { label: 'Dependency audit', short: 'Audit' },
  secrets: { label: 'Secret scan', short: 'Secrets' },
  security_review: { label: 'Security review', short: 'Security' },
  qa_review: { label: 'QA review', short: 'QA' },
};

export const gateLabel = (gate: string): string => lookup(GATE_WORDS, gate)?.label ?? gate;
export const gateShort = (gate: string): string => lookup(GATE_WORDS, gate)?.short ?? gate;

/** Gates that can't be turned off (install, build, test, secret scan): "Always required". */
export const ALWAYS_REQUIRED_GATES: readonly string[] = ['install', 'build', 'test', 'secrets'];
export const REVIEW_GATES: readonly string[] = ['security_review', 'qa_review'];

const gateRank = (gate: string) => {
  const index = (QUALITY_GATES as readonly string[]).indexOf(gate);
  return index < 0 ? QUALITY_GATES.length : index;
};

/** Fixed gate order; unknown gates after the known ones, in their original order. */
export function orderGates<T extends { gate: string }>(gates: readonly T[]): T[] {
  return gates
    .map((gate, index) => ({ gate, index }))
    .sort((a, b) => gateRank(a.gate.gate) - gateRank(b.gate.gate) || a.index - b.index)
    .map(({ gate }) => gate);
}

// Severity (§1.2) -----------------------------------------------------------------------------------------------

const SEVERITY: Record<Severity, StatusBadge> = {
  critical: { label: 'Critical', variant: 'destructive' },
  high: { label: 'High', variant: 'warning' },
  medium: { label: 'Medium', variant: 'outline' },
  low: { label: 'Low', variant: 'neutral' },
};
export const severityBadge = (severity: string): StatusBadge => lookup(SEVERITY, severity) ?? { label: severity, variant: 'neutral' };
export const severityWord = (severity: string): string => severityBadge(severity).label.toLowerCase();
/** "high severity": the policy's block word inside a sentence. */
export const blockScope = (severity: string): string => `${severityWord(severity)} severity`;

const severityRank = (severity: string) => {
  const index = (SEVERITIES as readonly string[]).indexOf(severity);
  return index < 0 ? SEVERITIES.length : index;
};

/** Critical → low; within a severity blocking first, then newest (§1.2, §5). */
export function sortDefects<T extends { severity: string; blocking?: boolean; createdAt?: string }>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      severityRank(a.severity) - severityRank(b.severity) ||
      Number(b.blocking ?? false) - Number(a.blocking ?? false) ||
      (b.createdAt ?? '').localeCompare(a.createdAt ?? ''),
  );
}

// Gate results (§1.3) -------------------------------------------------------------------------------------------

export interface GateResult extends StatusBadge {
  /** `skipped` and `not_run` never share a word, a variant or an icon (§0.11). */
  family: 'result' | 'skipped' | 'not_run';
}

const GATE_STATUS: Record<string, StatusBadge> = {
  passed: { label: 'Passed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  timed_out: { label: 'Timed out', variant: 'destructive' },
  error: { label: 'Couldn’t run', variant: 'warning' },
  changes_requested: { label: 'Changes requested', variant: 'destructive' },
};

/**
 * One gate's word (§1.3): a recorded result, "Skipped", or one of the two not-run words. A pending gate reads "Not run
 * yet" while the pull request is open and nothing earlier stopped it, otherwise "Didn’t run".
 */
export function gateResult<G extends { status: string }>(gate: G, context: { prStatus: string; stoppedBy?: string | null }): GateResult {
  if (gate.status === 'skipped') return { label: 'Skipped', variant: 'neutral', family: 'skipped' };
  if (gate.status === 'pending') {
    const notYet = context.prStatus === 'open' && !context.stoppedBy;
    return { label: notYet ? 'Not run yet' : 'Didn’t run', variant: 'outline', family: 'not_run' };
  }
  const badge = GATE_STATUS[gate.status];
  return badge ? { ...badge, family: 'result' } : { label: gate.status, variant: 'neutral', family: 'result' };
}

/** "failed", "timed out", "couldn’t run": a stopped gate's verb inside a sentence. */
export const gateFailureVerb = (status: string): string => (status === 'timed_out' ? 'timed out' : status === 'error' ? 'couldn’t run' : 'failed');
export const isStoppingStatus = (status: string): boolean => status === 'failed' || status === 'timed_out' || status === 'error';

// Review verdicts (§1.4) ----------------------------------------------------------------------------------------

const VERDICT: Record<ReviewVerdict, StatusBadge> = {
  passed: { label: 'Passed', variant: 'success' },
  changes_requested: { label: 'Changes requested', variant: 'destructive' },
  skipped: { label: 'Skipped', variant: 'neutral' },
  error: { label: 'Couldn’t complete', variant: 'warning' },
};
export const verdictBadge = (verdict: string): StatusBadge => lookup(VERDICT, verdict) ?? { label: verdict, variant: 'neutral' };
export const reviewKindWord = (kind: string): string => (kind === 'security' ? 'Security' : kind === 'qa' ? 'QA' : kind);

// Defects (§1.5, §1.6) ------------------------------------------------------------------------------------------

const DEFECT_STATUS: Record<DefectStatus, StatusBadge> = {
  open: { label: 'Open', variant: 'outline' },
  fixed: { label: 'Fixed', variant: 'success' },
  accepted: { label: 'Accepted', variant: 'neutral' },
  wont_fix: { label: 'Won’t fix', variant: 'neutral' },
  obsolete: { label: 'Obsolete', variant: 'neutral' },
};
export const defectStatusBadge = (status: string): StatusBadge => lookup(DEFECT_STATUS, status) ?? { label: status, variant: 'neutral' };
export const defectStatusWord = (status: string): string => {
  const label = defectStatusBadge(status).label;
  return label === 'Won’t fix' ? 'won’t fix' : label.toLowerCase();
};

const DEFECT_SOURCE: Record<DefectSource, string> = {
  security_review: 'Security review',
  qa_review: 'QA review',
  secrets: 'Secret scan',
  audit: 'Dependency audit',
  release_security_review: 'Release security review',
  release_qa_verification: 'Release QA verification',
  smoke: 'Smoke test',
};
export const defectSourceWord = (source: string): string => lookup(DEFECT_SOURCE, source) ?? source;

// Categories (§1.7) ---------------------------------------------------------------------------------------------

const CATEGORY: Record<string, string> = {
  injection: 'Injection',
  xss: 'Cross-site scripting',
  authentication: 'Authentication',
  authorization: 'Authorization',
  secrets: 'Secrets',
  cryptography: 'Cryptography',
  ssrf: 'Server-side request forgery',
  path_traversal: 'Path traversal',
  deserialization: 'Unsafe deserialization',
  denial_of_service: 'Denial of service',
  logging: 'Logging',
  configuration: 'Configuration',
  dependency: 'Dependency',
  prompt_injection: 'Instructions aimed at reviewers',
  other: 'Other',
  missing_test: 'Missing test',
  failing_behaviour: 'Behaviour doesn’t match the criteria',
  weak_assertion: 'Weak assertion',
  flaky_test: 'Flaky test',
  test_plan_gap: 'Test plan gap',
  regression_risk: 'Regression risk',
};

export function categoryWord(category: string, source?: string): string {
  if (source === 'audit' && (category === 'dependency' || category === '')) return 'Vulnerable dependency';
  return lookup(CATEGORY, category) ?? category;
}

// Secret rules (§1.8) -------------------------------------------------------------------------------------------

const SECRET_RULE: Record<SecretRuleId, string> = {
  aws_access_key_id: 'AWS access key',
  github_token: 'GitHub token',
  github_fine_grained_token: 'GitHub token',
  anthropic_api_key: 'Anthropic API key',
  openai_api_key: 'OpenAI API key',
  slack_token: 'Slack token',
  stripe_live_key: 'Stripe live key',
  google_api_key: 'Google API key',
  npm_token: 'npm token',
  private_key: 'Private key',
  jwt: 'JSON Web Token',
  url_credentials: 'Password in a URL',
  credential_assignment: 'Credential-like value',
};
/** Unknown rule ids return null so callers can render the raw id in monospace. */
export const knownSecretRuleWord = (id: string): string | null => lookup(SECRET_RULE, id) ?? null;
export const secretRuleWord = (id: string): string => knownSecretRuleWord(id) ?? id;

const AGENT_FIELDS: Record<string, string> = {
  summary: 'the agent’s summary',
  approach: 'the agent’s approach',
  followUps: 'the agent’s follow-ups',
  follow_ups: 'the agent’s follow-ups',
  noChangeRationale: 'the agent’s rationale',
  rationale: 'the agent’s rationale',
  remediation_note: 'the agent’s fix-round note',
  addressed: 'the agent’s fix-round note',
};

/** Where a secret was found: "{path}, line {line}", or an agent text field for `agent:*` paths (§13.2). */
export function secretLocation(path: string, line?: number | null): string {
  if (path.startsWith('agent:')) return lookup(AGENT_FIELDS, path.slice('agent:'.length)) ?? 'the agent’s text';
  return line ? `${path}, line ${line}` : path;
}

// Gate states, purposes, rounds, coverage (§1.11, §1.13, §1.14) -------------------------------------------------

const GATE_STATE: Record<Exclude<TaskGateState, 'not_applicable'>, string> = {
  pending: 'Quality gate: in progress',
  passed: 'Quality gate: passed',
  failed: 'Quality gate: failed',
  awaiting_decision: 'Quality gate: waiting for a decision',
};
/** Null for `not_applicable` (pre-Phase-5 pull requests: omitted). */
export const gateStateText = (state: string): string | null => lookup(GATE_STATE, state) ?? null;

export function runPurposeWord(purpose: string): string | null {
  if (purpose === 'security_review') return 'Security review';
  if (purpose === 'qa_review') return 'QA review';
  return null;
}

/** "First review" for round 0, "Round {r}" otherwise. */
export const roundLabel = (round: number): string => (round === 0 ? 'First review' : `Round ${round}`);
/** "first review" / "round r" inside a sentence. */
export const roundWord = (round: number): string => (round === 0 ? 'first review' : `round ${round}`);

const COVERAGE: Record<string, string> = {
  covered: 'Covered',
  partially_covered: 'Partly covered',
  not_covered: 'Not covered',
  not_testable: 'Can’t be tested automatically',
};
export const coverageWord = (status: string): string => lookup(COVERAGE, status) ?? status;

const CASE_TYPES: Record<string, string> = { unit: 'Unit', integration: 'Integration', manual: 'Manual' };
export const testCaseTypeWord = (type: string): string => lookup(CASE_TYPES, type) ?? type;

// Quality-gate approvals (§7.2 item 3) --------------------------------------------------------------------------

/** "Why it stopped": a bold lead clause and the rest of the sentence. */
export function stopReasonSentence(input: { stoppedBecause: QualityGateStopReason | string; rounds: number; maxRounds: number; count: number; role: AgentRole }): {
  lead: string;
  rest: string;
} {
  const n = input.count;
  const stillOpen = `${plural(n, 'blocking defect is', 'blocking defects are')} still open.`;
  const role = AGENT_ROLE_LABELS[input.role];
  switch (input.stoppedBecause) {
    case 'rounds_exhausted':
      if (input.maxRounds === 0) {
        return { lead: 'Fix rounds are off.', rest: `The quality policy allows 0 fix rounds, so ${plural(n, 'blocking defect comes', 'blocking defects come')} straight to you.` };
      }
      return { lead: 'The fix rounds ran out.', rest: `The ${role} agent used ${input.rounds} of ${input.maxRounds} fix rounds, and ${stillOpen}` };
    case 'not_remediable':
      return {
        lead: `An agent can’t fix ${n === 1 ? 'this' : 'these'}.`,
        rest: `${plural(n, 'blocking defect is', 'blocking defects are')} in the template’s dependencies or in files agents aren’t allowed to change.`,
      };
    case 'agent_budget':
      return { lead: 'The agent hit its budget.', rest: `The ${role} agent reached its limit before a fix round and was suspended, so ${stillOpen}` };
    case 'org_budget':
      return { lead: 'The organization hit its daily limit', rest: `before a fix round, so ${stillOpen}` };
    case 'time_exhausted':
      if (n === 0) return { lead: 'Time ran out.', rest: 'Too little of the run’s time limit was left to review the change.' };
      return { lead: 'Time ran out.', rest: `Too little of the run’s time limit was left for another fix round and its reviews, so ${stillOpen}` };
    default:
      return { lead: '', rest: stillOpen.charAt(0).toUpperCase() + stillOpen.slice(1) };
  }
}

const REVIEW_GATE_NAMES = [
  ['security_review', 'Security'],
  ['qa_review', 'QA'],
] as const;
const COMPLETED_REVIEW: readonly string[] = ['passed', 'failed', 'changes_requested'] satisfies GateStatus[];
const reviewNames = (names: readonly string[]) => `${names.join(' and ')} ${names.length === 1 ? 'review' : 'reviews'}`;

/**
 * R3 (ux §7.2 item 6, §7.3): when time ran out and a review did not run (pending) or did not finish (timed out or
 * error) on the head, the accept text says so plainly. Null otherwise, also for reviews the policy turned off.
 */
export function unreviewedNotice(input: { stoppedBecause: QualityGateStopReason | string; gates: readonly { gate: string; status: string }[] }): string | null {
  if (input.stoppedBecause !== 'time_exhausted') return null;
  const status = (gate: string) => input.gates.find((g) => g.gate === gate)?.status;
  const notRun = REVIEW_GATE_NAMES.filter(([gate]) => status(gate) === 'pending').map(([, name]) => name);
  const unfinished = REVIEW_GATE_NAMES.filter(([gate]) => status(gate) === 'timed_out' || status(gate) === 'error').map(([, name]) => name);
  if (notRun.length === 0 && unfinished.length === 0) return null;
  const clause =
    notRun.length > 0 && unfinished.length > 0
      ? `The ${reviewNames(notRun)} did not run and the ${reviewNames(unfinished)} did not finish`
      : notRun.length > 0
        ? `The ${reviewNames(notRun)} did not run`
        : `The ${reviewNames(unfinished)} did not finish`;
  const reviewed = REVIEW_GATE_NAMES.some(([gate]) => COMPLETED_REVIEW.includes(status(gate) ?? ''));
  const missing = [...notRun, ...unfinished];
  const consequence = reviewed && missing.length === 1 ? `Accepting merges it without a ${missing[0]} review.` : 'Accepting merges it unreviewed.';
  return `${clause} on this change. ${consequence}`;
}
