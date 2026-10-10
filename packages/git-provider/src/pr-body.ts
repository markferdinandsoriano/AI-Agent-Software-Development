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
}

/** The body: task, trace ids, the agent's summary (marked as model-written) and the check results. No markup is rendered. */
export function renderPullRequestBody(input: PullRequestBodyInput): string {
  const lines = [
    `Task: ${plainText(input.taskTitle, 200)} (${input.delegationKey}, ${input.taskId})`,
    `Traces to: ${input.traceIds.join(', ') || 'none'}`,
    `Run: ${input.runId} (trace ${input.traceId})`,
    '',
    'Checks (install, build and test in the isolated sandbox):',
    ...(input.checks.length === 0 ? ['- not run yet'] : input.checks.map((c) => `- ${c.step}: ${c.status} (${Math.round(c.durationMs / 100) / 10} s)`)),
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
