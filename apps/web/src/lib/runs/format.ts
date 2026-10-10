import { artifactRefLabel } from '../artifacts/format';
import { formatTokens, formatUsd, runStatusBadge } from '../projects/format';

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
      const parts = [input !== null && output !== null ? `${formatTokens(input)} in / ${formatTokens(output)} out` : null, cost ? formatUsd(cost) : null].filter(Boolean);
      return parts.length > 0 ? `Model call finished: ${parts.join(', ')}.` : 'Model call finished.';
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
      return p.scope === 'organization' ? 'Not run: the organization reached its daily cost limit.' : `Not run: ${agentName} reached a budget limit.`;
    case 'artifact.created': {
      const kind = str(p.kind);
      const version = num(p.version);
      return kind && version !== null ? `Document saved: ${artifactRefLabel({ kind, version })}.` : 'Document saved.';
    }
    case 'run.finished': {
      const status = str(p.status);
      return status ? `Run finished: ${runStatusBadge(status).label.toLowerCase()}.` : 'Run finished.';
    }
    default:
      return event.type;
  }
}
