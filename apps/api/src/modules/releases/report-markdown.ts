import { RELEASE_LOG_MAX_COMMITS, type ReleaseReport } from '@aico/shared';
import { escapeMarkdownText } from '../artifacts/markdown.ts';

/**
 * Server-side Markdown of a release report (REQ-94). Every string from the document goes through escapeMarkdownText
 * (agent text, titles, reasons, ids), so the file cannot render HTML, links or extra structure; only the headings,
 * labels and table scaffolding written here are Markdown. Viewers get "(hidden)" for every reason.
 */

const e = (value: string | number | null | undefined): string => (value === null || value === undefined ? '-' : escapeMarkdownText(String(value)));
/** A release version is platform-made semver; mid-line it can't open a list, so it is written without the `1\.` escape. */
const version = (value: string): string => (/^\d+\.\d+\.\d+$/.test(value) ? value : e(value));

/** The fixed marker written in place of a reason a Viewer may not see: platform text, so it is not escaped. */
const HIDDEN = Symbol('hidden');
type Cell = string | number | null | typeof HIDDEN;
const cell = (value: Cell): string => (value === HIDDEN ? '(hidden)' : e(value));

function table(headers: string[], rows: Cell[][]): string[] {
  if (rows.length === 0) return ['None.', ''];
  return [`| ${headers.map(e).join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`), ''];
}

export function renderReleaseReportMarkdown(report: ReleaseReport, options: { hideReasons: boolean }): string {
  const reason = (value: string | null): Cell => (options.hideReasons ? HIDDEN : value);
  const h = report.header;
  const lines: string[] = [
    `# Release report: ${e(h.project.name)} ${e(h.finalTag ?? h.tag)}`,
    '',
    `- Report version: ${e(report.reportVersion)} (${e(report.stage)})`,
    `- Generated: ${e(report.generatedAt)}`,
    `- Release: ${version(h.version)} candidate ${e(h.candidate)} (${e(h.tag)})`,
    `- Status: ${e(h.status)}; verdict: ${e(h.verdict)}`,
    `- Commit: ${e(h.commitSha)}`,
    `- Created: ${e(h.createdAt)}; released: ${e(h.releasedAt)}`,
    '',
  ];
  if (h.policy) {
    lines.push(
      '## Policy at cut',
      '',
      `- Production approval: ${e(h.policy.productionApproval)}; approver role: ${e(h.policy.approverRole)}; separation of duties: ${e(String(h.policy.separationOfDuties))}`,
      `- Security review: ${e(String(h.policy.securityReview))}; QA verification: ${e(String(h.policy.qaVerification))}; max fix rounds: ${e(h.policy.maxFixRounds)}; block severity: ${e(h.policy.blockSeverity)}`,
      '',
    );
  }
  lines.push('## Changelog', '', ...table(['Task', 'Role', 'Title', 'Pull request', 'Commit'], report.changelog.entries.map((c) => [c.taskKey, c.role, c.title, c.pullRequestNumber, c.commitSha.slice(0, 7)])));
  if (report.changelog.totalCount > report.changelog.entries.length) lines.push(`And ${e(report.changelog.totalCount - report.changelog.entries.length)} more.`, '');
  if (report.changelog.omittedEarlierCommits) lines.push(`And ${e(report.changelog.omittedEarlierCommits)} earlier commits, not read (a release reads the newest ${e(RELEASE_LOG_MAX_COMMITS)}).`, '');
  lines.push(
    '## Scope',
    '',
    '### Requirements',
    '',
    ...table(['Id', 'Priority', 'Statement', 'Tasks', 'Pull requests'], report.scope.requirements.map((r) => [r.id, r.priority, r.statement, r.taskIds.length, r.pullRequests.map((p) => `#${p.number} ${p.status}`).join(', ')])),
    '### Stories',
    '',
    ...table(['Id', 'Priority', 'Title', 'Tasks'], report.scope.stories.map((s) => [s.id, s.priority, s.title, s.taskIds.length])),
    '### Tasks',
    '',
    ...table(['Key', 'Role', 'Title', 'Status', 'Pull request'], report.scope.tasks.map((t) => [t.key, t.role, t.title, t.status, t.pullRequest ? `#${t.pullRequest.number} ${t.pullRequest.status}` : null])),
    '## Checks',
    '',
    ...table(['Step', 'Status', 'Duration (ms)'], report.checks.map((c) => [c.step, c.status, c.durationMs])),
    '## Staging verification',
    '',
    `- Health: ${e(report.verification.health)}; probes: ${e(report.verification.probes)}; smoke: ${e(report.verification.smoke)}`,
    `- Security review: ${e(report.verification.securityReview)}; QA verification: ${e(report.verification.qaVerification)}`,
  );
  if (report.verification.criteria) {
    const c = report.verification.criteria;
    lines.push(`- Criteria: ${e(c.verified)} verified, ${e(c.partially_verified)} partially verified, ${e(c.not_verified)} not verified, ${e(c.not_testable)} not testable`);
  }
  lines.push(
    '',
    '## Quality',
    '',
    '### Release reviews',
    '',
    ...table(
      ['Candidate', 'Kind', 'Verdict', 'Critical', 'High', 'Medium', 'Low'],
      report.quality.releaseReviews.map((r) => [r.candidate, r.kind, r.verdict, r.counts.critical, r.counts.high, r.counts.medium, r.counts.low]),
    ),
    '### Defects by status',
    '',
    ...table(['Status', 'Count'], Object.entries(report.quality.defects.byStatus).map(([k, v]) => [k, v])),
    '### Accepted risks',
    '',
    ...table(
      ['Severity', 'Source', 'Title', 'Status', 'Resolved by', 'Reason'],
      report.quality.acceptedRisks.map((r) => [r.severity, r.source, r.title, r.status, r.resolvedBy?.name ?? null, reason(r.reason)]),
    ),
    '## Approvals',
    '',
    ...table(['Kind', 'Status', 'Decided by', 'Decided at', 'Reason'], report.approvals.map((a) => [a.kind, a.status, a.decidedBy?.name ?? null, a.decidedAt, reason(a.reason)])),
    '## Deployments',
    '',
    ...table(['Environment', 'Action', 'Trigger', 'Status', 'Duration (ms)', 'Created', 'Reason'], report.deployments.map((d) => [d.environment, d.action, d.trigger, d.status, d.durationMs, d.createdAt, reason(d.reason)])),
    '## Cost (USD)',
    '',
    `- Total: ${e(report.cost.totalUsd)}`,
    `- Planning: ${e(report.cost.byStage.planning)}; engineering: ${e(report.cost.byStage.engineering)}; fix rounds: ${e(report.cost.byStage.fixRounds)}; release reviews: ${e(report.cost.byStage.releaseReviews)}`,
    '',
    ...table(['Role', 'USD'], Object.entries(report.cost.byRole).map(([role, usd]) => [role, usd ?? null])),
    '## Time',
    '',
    `- Project created: ${e(report.time.projectCreatedAt)}; technical plan approved: ${e(report.time.technicalPlanApprovedAt)}; released: ${e(report.time.releasedAt)}`,
    `- Lead time from project (s): ${e(report.time.leadTimeFromProjectSeconds)}; from plan (s): ${e(report.time.leadTimeFromPlanSeconds)}`,
    '',
    ...table(['Stage', 'Duration (ms)'], report.time.stages.map((s) => [s.name, s.durationMs])),
  );
  return `${lines.join('\n').trimEnd()}\n`;
}
