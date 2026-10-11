import { neutralizeTrailers, plainText } from './workspace.ts';

/** Pull request bodies are plain text and capped (REQ-20). */
export const PR_BODY_MAX_CHARS = 16 * 1024;

export interface PullRequestBodyInput {
  taskTitle: string;
  taskId: string;
  delegationKey: string;
  traceIds: readonly string[];
  runId: string;
  traceId: string;
  summary: string;
  approach: string;
  testsAdded: readonly string[];
  followUps: readonly string[];
  checks: readonly { step: string; status: string; durationMs: number }[];
  /**
   * Phase 5 (REQ-31): the quality gate, replacing `checks` when present. Gate names, statuses, durations, review
   * verdicts, defect counts and the round only: never finding or defect text, paths or secret previews (A-21).
   */
  quality?: {
    gates: readonly { gate: string; status: string; durationMs: number | null }[];
    reviews: readonly { kind: string; round: number; verdict: string }[];
    openDefects: { critical: number; high: number; medium: number; low: number };
    remediationRound: number;
    maxRemediationRounds: number;
  };
}

const seconds = (ms: number) => `${Math.round(ms / 100) / 10} s`;

/** The body: task, trace ids, the agent's summary (marked as model-written) and the check results. No markup is rendered. */
export function renderPullRequestBody(input: PullRequestBodyInput): string {
  const quality = input.quality;
  const checkLines = quality
    ? [
        'Quality gate (decided by the orchestrator):',
        ...quality.gates.map((g) => `- ${g.gate}: ${g.status}${g.durationMs === null ? '' : ` (${seconds(g.durationMs)})`}`),
        ...(quality.reviews.length > 0 ? ['', 'Reviews:', ...quality.reviews.map((r) => `- ${r.kind} review, round ${r.round}: ${r.verdict}`)] : []),
        '',
        `Open defects: ${quality.openDefects.critical} critical, ${quality.openDefects.high} high, ${quality.openDefects.medium} medium, ${quality.openDefects.low} low (details in AI Company only).`,
        `Remediation round: ${quality.remediationRound} of ${quality.maxRemediationRounds}`,
      ]
    : [
        'Checks (install, build and test in the isolated sandbox):',
        ...(input.checks.length === 0 ? ['- not run yet'] : input.checks.map((c) => `- ${c.step}: ${c.status} (${seconds(c.durationMs)})`)),
      ];
  const lines = [
    `Task: ${plainText(input.taskTitle, 200)} (${input.delegationKey}, ${input.taskId})`,
    `Traces to: ${input.traceIds.join(', ') || 'none'}`,
    `Run: ${input.runId} (trace ${input.traceId})`,
    '',
    ...checkLines,
    '',
    'Agent summary (written by an AI agent; review it as a claim):',
    plainText(input.summary, 4000),
    '',
    'Approach:',
    plainText(input.approach, 4000),
    '',
    `Tests added: ${input.testsAdded.map((t) => plainText(t, 300)).join(', ') || 'none'}`,
    ...(input.followUps.length > 0 ? ['', 'Follow-ups:', ...input.followUps.map((f) => `- ${plainText(f, 1000)}`)] : []),
  ];
  // Neutralize first, then cap: the prefixes neutralizing adds can never push the body past the cap (CR-4).
  return plainText(neutralizeTrailers(lines.join('\n')), PR_BODY_MAX_CHARS);
}

const ZERO_WIDTH_SPACE = '\u200B';

/**
 * Text sent to GitHub, which renders Markdown in titles and bodies (S-L4): mentions (`@`), links and images (`[`, `!`),
 * HTML (`<`), autolinks (`://`, `www.`), references (`#`) and code or emphasis cannot render or notify anyone.
 */
export function escapeForGitHub(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/[[\]!`*_~|#]/g, '\\$&')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@/g, `@${ZERO_WIDTH_SPACE}`)
    .replace(/:\/\//g, `:${ZERO_WIDTH_SPACE}//`)
    .replace(/\bwww\./gi, `www${ZERO_WIDTH_SPACE}.`);
}

/**
 * Phase 6 (REQ-70, REQ-71): the GitHub release body is the changelog only (task key, role, title, pull request number and
 * title), plain text; the provider escapes it for GitHub. Findings, defects, verification and reasons never appear.
 */
export function renderReleaseBody(input: {
  version: string;
  entries: readonly { taskKey: string | null; role: string; title: string; pullRequestNumber: number | null; pullRequestTitle: string | null }[];
  totalCount: number;
  /** First-parent commits before the newest ones the cut read (named, never dropped silently). */
  omittedEarlierCommits?: number;
}): string {
  const lines = [
    `Release v${input.version}`,
    '',
    'Changelog (merged engineering tasks):',
    ...(input.entries.length === 0
      ? ['- no changes']
      : input.entries.map((e) => {
          const pr = e.pullRequestNumber === null ? '' : ` (pull request ${e.pullRequestNumber}${e.pullRequestTitle ? `: ${plainText(e.pullRequestTitle, 200)}` : ''})`;
          return `- ${e.taskKey ? `${plainText(e.taskKey, 60)} ` : ''}[${e.role}] ${plainText(e.title, 200)}${pr}`;
        })),
    ...(input.totalCount > input.entries.length ? [`- and ${input.totalCount - input.entries.length} more`] : []),
    ...((input.omittedEarlierCommits ?? 0) > 0 ? [`- and ${input.omittedEarlierCommits} earlier commits (not read)`] : []),
  ];
  return plainText(neutralizeTrailers(lines.join('\n')), PR_BODY_MAX_CHARS);
}
