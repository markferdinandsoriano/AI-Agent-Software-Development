import { createHash } from 'node:crypto';
import { isProtectedPath } from '@aico/git-provider';
import {
  type DefectSource,
  type QaReviewOutput,
  type SecurityReviewOutput,
  type Severity,
  SEVERITIES,
  severityAtLeast,
} from '@aico/shared';

/**
 * Defect rules (Phase 5, REQ-40–43, A-6, A-16): fingerprints, remediability, synthesized QA findings and the verdict.
 * Pure: the review completion transaction applies them.
 */

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** A review finding's fingerprint: source, category, path, CWE and the normalized title (A-16). */
export function reviewFingerprint(input: { source: DefectSource; category: string; path: string | null; cwe: string | null; title: string }): string {
  const title = input.title.trim().toLowerCase().replace(/\s+/g, ' ');
  return sha256(`${input.source}|${input.category}|${input.path ?? ''}|${input.cwe ?? ''}|${title}`);
}

/** A secret hit's fingerprint (never the value: its own 12-hex fingerprint). */
export function secretFingerprint(input: { ruleId: string; path: string; fingerprint12: string }): string {
  return sha256(`secrets|${input.ruleId}|${input.path}|${input.fingerprint12}`);
}

/** An advisory's fingerprint, repository-scoped through the unique index (A-5). */
export function auditFingerprint(input: { advisoryId: string; packageName: string }): string {
  return sha256(`audit|${input.advisoryId}|${input.packageName}`);
}

/** The coding agent is asked to fix only what it can: not audit advisories, `dependency` findings or protected paths (A-6). */
export function isRemediable(input: { source: DefectSource; category: string; path: string | null }): boolean {
  if (input.source === 'audit' || input.category === 'dependency') return false;
  return !(input.path && !input.path.startsWith('agent:') && isProtectedPath(input.path));
}

/** One finding as the orchestrator records it (model findings plus synthesized ones). */
export interface RecordedFinding {
  findingId: string;
  severity: Severity;
  category: string;
  cwe: string | null;
  title: string;
  description: string;
  recommendation: string;
  path: string | null;
  line: number | null;
  synthesized: boolean;
  criterionIndex: number | null;
}

/** The findings a review reports: its own, plus a `high` missing-test finding per `not_covered` criterion (REQ-40). */
export function reviewFindings(kind: 'security' | 'qa', output: SecurityReviewOutput | QaReviewOutput, acceptanceCriteria: readonly string[]): RecordedFinding[] {
  const own: RecordedFinding[] = output.findings.map((f) => ({
    findingId: f.id,
    severity: f.severity,
    category: f.category,
    cwe: 'cwe' in f && f.cwe ? f.cwe : null,
    title: f.title,
    description: f.description,
    recommendation: f.recommendation,
    path: f.path ?? null,
    line: f.line ?? null,
    synthesized: false,
    criterionIndex: null,
  }));
  if (kind !== 'qa') return own;
  const synthesized = (output as QaReviewOutput).criteria
    .filter((c) => c.status === 'not_covered')
    .map(
      (c): RecordedFinding => ({
        findingId: `AC-${c.index}`,
        severity: 'high',
        category: 'missing_test',
        cwe: null,
        title: `Acceptance criterion ${c.index} has no test`,
        description: `Criterion ${c.index}: ${acceptanceCriteria[c.index - 1] ?? ''}`.slice(0, 2000),
        recommendation: 'Add a test that covers this acceptance criterion.',
        path: null,
        line: null,
        synthesized: true,
        criterionIndex: c.index,
      }),
    );
  return [...own, ...synthesized];
}

/** Counts by severity. */
export function severityCounts(severities: readonly Severity[]): Record<Severity, number> {
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<Severity, number>;
  for (const s of severities) counts[s] += 1;
  return counts;
}

export function isBlocking(severity: Severity, blockSeverity: Severity): boolean {
  return severityAtLeast(severity, blockSeverity);
}
