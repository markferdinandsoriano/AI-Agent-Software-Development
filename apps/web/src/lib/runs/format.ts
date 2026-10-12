import { deploymentActionWord, deploymentStatusWord, environmentWord } from '../environments/format';
import { formatImageSize } from '../releases/format';
import { artifactRefLabel } from '../artifacts/format';
import { formatTokens, formatUsd, runStatusBadge } from '../projects/format';
import { formatStepDuration, shortSha, stepLabel } from '../repositories/format';
import { plural, reviewKindWord, roundWord } from '../quality/format';
import { type GuardrailReasonInput, guardrailReasonText } from './engineering';
import { formatResetUtc, providerWord, windowSentence } from '../usage/format';

/** "under 1 min", "7 min", "2 h 5 min": whole minutes, so the figure changes at most once a minute. */
export function formatElapsed(startedAt: string, now: number): string {
  const minutes = Math.floor(Math.max(0, now - Date.parse(startedAt)) / 60_000);
  if (minutes < 1) return 'under 1 min';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const CALL_FAILURES: Record<string, string> = {
  model_error: 'The model call failed.',
  timeout: 'The run took too long and was stopped.',
  rate_limited: 'The model provider asked to slow down.',
  auth: 'The model provider refused the credentials.',
};

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
const num = (value: unknown) => (typeof value === 'number' ? value : null);
const str = (value: unknown) => (typeof value === 'string' ? value : null);
const sha7 = (value: unknown) => {
  const text = str(value);
  return text && /^[0-9a-f]{7,40}$/.test(text) ? shortSha(text) : null;
};

const CHECK_VERBS: Record<string, string> = { passed: 'passed', failed: 'failed', timed_out: 'timed out', error: 'couldn’t run', skipped: 'skipped' };

function guardrailReasons(value: unknown): GuardrailReasonInput[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const reason = object(item);
    const code = str(reason.code);
    if (!code) return [];
    const path = str(reason.path);
    const line = num(reason.line);
    const ruleId = str(reason.ruleId);
    return [{ code, ...(path ? { path } : {}), ...(line !== null ? { line } : {}), ...(ruleId ? { ruleId } : {}) }];
  });
}

const purposeKind = (purpose: string | null) => (purpose === 'security_review' ? reviewKindWord('security') : purpose === 'qa_review' ? reviewKindWord('qa') : null);

function totalCount(value: unknown): number | null {
  const counts = object(value);
  const values = Object.values(counts).filter((v): v is number => typeof v === 'number');
  return values.length === 0 ? null : values.reduce((sum, v) => sum + v, 0);
}

/** " The agent tried to reach {n} {file|files} outside its workspace and was refused." (a footprint, never alarming). */
function denials(payload: Record<string, unknown>): string {
  const count = num(payload.permissionDenials);
  if (count === null || count <= 0) return '';
  return ` The agent tried to reach ${count} ${count === 1 ? 'file' : 'files'} outside its workspace and was refused.`;
}

/**
 * One sentence per run event, built only from the preview fields the API returns (RUN_EVENT_PREVIEW_FIELDS). Never
 * shows prompts, outputs or diagnostics; there are no tool-call events (REQ-40).
 */
export function describeRunEvent(event: { type: string; payload: Record<string, unknown> }, agentName: string): string {
  const p = event.payload;
  switch (event.type) {
    case 'run.started': {
      const attempt = num(p.attempt);
      return attempt === null ? 'Run started.' : `Run started (attempt ${attempt}).`;
    }
    case 'model.call': {
      const model = str(p.model);
      return model ? `Model call sent to ${model}.` : 'Model call sent.';
    }
    case 'model.result': {
      const error = object(p.error);
      // Phase 7 ux §7.4: the provider's rate-limit signal stops the call; the run is deferred, never failed.
      if (p.rateLimited === true) {
        const provider = str(p.provider);
        return provider ? `Model call stopped: ${providerWord(provider)} reported its usage limit as reached.` : 'Model call stopped: the provider reported its usage limit as reached.';
      }
      if (Object.keys(error).length > 0 || p.costUnknown === true) {
        if (error.category === 'aborted' && p.costUnknown === true) {
          return 'Model call stopped mid-way because the project was cancelled. Its cost isn’t known and isn’t included.';
        }
        const category = str(error.category);
        const text = category !== null && Object.hasOwn(CALL_FAILURES, category) ? CALL_FAILURES[category] : null;
        return text ? `Model call failed. ${text}` : 'Model call failed.';
      }
      const usage = object(p.usage);
      const input = num(usage.inputTokens);
      const output = num(usage.outputTokens);
      const cost = str(p.costUsd);
      const parts = [input !== null && output !== null ? `${formatTokens(input)} in / ${formatTokens(output)} out` : null, cost ? `API-equivalent ${formatUsd(cost)}` : null].filter(Boolean);
      return `${parts.length > 0 ? `Model call finished: ${parts.join(', ')}.` : 'Model call finished.'}${denials(p)}`;
    }
    case 'output.validated':
      return 'Output accepted: it matches the required format.';
    case 'output.rejected': {
      const count = num(p.issueCount);
      return count === null ? 'Output didn’t match the required format.' : `Output didn’t match the required format (${count} ${count === 1 ? 'problem' : 'problems'}).`;
    }
    case 'budget.blocked':
      if (p.phase === 'pre' && p.reason === 'max_tokens_per_run') {
        const estimated = num(p.estimatedTokens);
        const limit = num(p.maxTokensPerRun);
        return `Stopped before calling the model: the prompt${estimated === null ? '' : ` (~${formatTokens(estimated)} tokens)`} exceeds this agent’s per-run token limit${limit === null ? '' : ` (${formatTokens(limit)})`}.`;
      }
      // Legacy (Phase 7 ux §1.7): dollar-limit stops were written before the limits were removed.
      return p.scope === 'organization' ? 'Not run: the organization had reached its daily cost limit.' : `Not run: ${agentName} reached a run limit.`;
    case 'run.deferred': {
      const provider = str(p.provider);
      const window = str(p.window);
      const resetsAt = str(p.resetsAt);
      const who = provider ? `${providerWord(provider)} ` : '';
      if (window === 'five_hour' || window === 'seven_day') {
        return resetsAt ? `Waiting for the ${who}${windowSentence(window)}: it resets at ${formatResetUtc(resetsAt, new Date())}.` : `Waiting for the ${who}${windowSentence(window)} to reset.`;
      }
      return `Waiting for the ${who}usage window to reset.`;
    }
    case 'artifact.created': {
      const kind = str(p.kind);
      const version = num(p.version);
      return kind && version !== null ? `Document saved: ${artifactRefLabel({ kind, version })}.` : 'Document saved.';
    }
    case 'workspace.prepared': {
      const base = sha7(p.baseSha);
      return base ? `Workspace prepared from ${str(p.baseBranch) ?? 'the target branch'} at commit ${base}.` : 'Workspace prepared.';
    }
    case 'diff.rejected': {
      const reason = guardrailReasonText(guardrailReasons(p.reasons));
      return p.second === true ? `Change rejected again: ${reason}.` : `Change rejected before commit: ${reason}. The agent gets one chance to fix it.`;
    }
    case 'commit.created': {
      const count = num(p.fileCount);
      const sha = sha7(p.sha);
      if (count === null) return sha ? `Committed as ${sha}.` : 'Committed the change.';
      return `Committed ${count} ${count === 1 ? 'file' : 'files'}${sha ? ` as ${sha}` : ''}.`;
    }
    case 'check.finished': {
      const step = str(p.step);
      const status = str(p.status);
      const verb = status !== null && Object.hasOwn(CHECK_VERBS, status) ? CHECK_VERBS[status] : status;
      const duration = num(p.durationMs);
      if (!step || !verb) return 'A check finished.';
      return `${stepLabel(step)} ${verb}${duration === null ? '' : ` in ${formatStepDuration(duration)}`}.`;
    }
    case 'pr.opened': {
      const number = num(p.number);
      return number === null ? 'Pull request opened.' : `Pull request #${number} opened.`;
    }
    case 'merge.finished': {
      const merged = sha7(p.mergedSha);
      // ADR 0020: the event names its base branch; older events don't (GitHub ux §13 #42–44).
      const base = str(p.baseBranch) ?? 'the target branch';
      if (p.alreadyMerged === true) return merged ? `Already merged into ${base} as ${merged}; recorded.` : `Already merged into ${base}; recorded.`;
      return merged ? `Merged into ${base} as ${merged}.` : `Merged into ${base}.`;
    }
    case 'merge.conflict':
      return `Couldn’t update the branch with ${str(p.baseBranch) ?? 'the target branch'}: it conflicts. The pull request was closed.`;
    case 'secrets.scanned': {
      const hits = num(p.hits) ?? 0;
      const blocking = num(p.blockingHits) ?? 0;
      if (blocking > 0) return `Secret scan blocked the change: ${plural(blocking, 'possible secret', 'possible secrets')}. Nothing was pushed.`;
      if (hits > 0) return `Secret scan: ${plural(hits, 'low-severity finding', 'low-severity findings')}, tracked as defects.`;
      return 'Secret scan: nothing found.';
    }
    case 'audit.finished': {
      const saved = p.stale === true ? ' (saved result)' : '';
      if (p.status === 'error') return 'Dependency audit couldn’t run.';
      if (p.status === 'failed') {
        const n = num(p.blockingAdvisoryCount);
        return n === null ? `Dependency audit found blocking advisories${saved}.` : `Dependency audit found ${plural(n, 'blocking advisory', 'blocking advisories')}${saved}.`;
      }
      return `Dependency audit passed${saved}.`;
    }
    case 'review.started': {
      const kind = purposeKind(str(p.purpose));
      const round = num(p.round);
      return `${kind ?? 'A'} review started${round === null ? '' : ` (${roundWord(round)})`}.`;
    }
    case 'review.finished': {
      const kind = purposeKind(str(p.purpose)) ?? 'A';
      if (p.verdict === 'passed') return `${kind} review: passed.`;
      if (p.verdict === 'error') return `${kind} review: output invalid.`;
      if (p.verdict === 'skipped') return `${kind} review: skipped.`;
      if (p.verdict === 'changes_requested') {
        const n = totalCount(p.counts);
        return n === null ? `${kind} review: changes requested.` : `${kind} review: changes requested, ${plural(n, 'finding', 'findings')}.`;
      }
      return `${kind} review finished.`;
    }
    case 'defects.recorded': {
      const n = num(p.defectCount) ?? 0;
      const fixed = num(p.fixedCount) ?? 0;
      return `${plural(n, 'defect', 'defects')} recorded${fixed > 0 ? `; ${plural(fixed, 'earlier defect', 'earlier defects')} reported fixed` : ''}.`;
    }
    case 'remediation.started': {
      const round = num(p.round);
      const n = num(p.defectCount);
      return `Fix round${round === null ? '' : ` ${round}`} started${n === null ? '' : ` for ${plural(n, 'defect', 'defects')}`}.`;
    }
    case 'gate.decided': {
      const n = num(p.defectCount);
      return n === null ? 'Waiting for an owner or admin decision.' : `Waiting for an owner or admin decision: ${plural(n, 'blocking defect', 'blocking defects')}.`;
    }
    // Phase 6 release runs (§13.2).
    case 'release.cut': {
      const tag = str(p.tag);
      if (!tag) return 'Cut a release candidate.';
      const commit = sha7(p.commitSha);
      const entries = num(p.entryCount);
      return `Cut ${tag}${commit ? ` at commit ${commit}` : ''}${entries === null ? '' : ` (${plural(entries, 'changelog entry', 'changelog entries')})`}.`;
    }
    case 'release.checks_finished': {
      const step = str(p.step);
      return p.status === 'passed' ? 'Release checks passed.' : step ? `Release checks failed at ${stepLabel(step)}.` : 'Release checks failed.';
    }
    case 'release.packaged': {
      const size = num(p.sizeBytes);
      return size === null ? 'Release image built.' : `Release image built (${formatImageSize(size)}).`;
    }
    case 'deployment.started': {
      const action = str(p.action);
      const environment = str(p.environment);
      return action && environment ? `${deploymentActionWord(action)} on ${environment} started.` : 'Deployment started.';
    }
    case 'deployment.switched': {
      const environment = str(p.environment);
      const tag = str(p.tag);
      return environment ? `${environmentWord(environment)} switched${tag ? ` to ${tag}` : ''}.` : 'Traffic switched.';
    }
    case 'deployment.finished': {
      const action = str(p.action);
      const environment = str(p.environment);
      const status = str(p.status);
      if (!action || !environment) return 'Deployment finished.';
      return `${deploymentActionWord(action)} on ${environment}${status ? `: ${deploymentStatusWord(status)}` : ''}.`;
    }
    case 'release.verified':
      return p.verdict === 'passed' ? 'Verified: passed.' : p.verdict === 'risk' ? 'Verified: open findings.' : 'Verified.';
    case 'release.fix_round': {
      const round = num(p.fixRound);
      const tasks = num(p.taskCount);
      const defects = num(p.defectCount);
      const head = `Fix round${round === null ? '' : ` ${round}`}`;
      return tasks === null || defects === null ? `${head} started.` : `${head}: ${plural(tasks, 'fix task', 'fix tasks')} for ${plural(defects, 'defect', 'defects')}.`;
    }
    case 'release.released': {
      const tag = str(p.tag);
      return tag ? `Released ${tag}.` : 'Released.';
    }
    case 'release.skipped':
      return 'No release: releases were turned off when this run started.';
    case 'run.finished': {
      const status = str(p.status);
      return status ? `Run finished: ${runStatusBadge(status).label.toLowerCase()}.` : 'Run finished.';
    }
    default:
      return event.type;
  }
}
