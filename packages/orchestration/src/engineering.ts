import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type AgentRunResult,
  type CallRecord,
  capRepositoryFileList,
  type ModelTransport,
  type PostValidateResult,
  type RunFailure,
  runAgentTask,
  type RuntimeEvent,
  type TaskHandoff,
} from '@aico/agent-runtime';
import { type ArtifactStore, auditLogStorageKey, checkLogStorageKey, uuidv7 } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import { CappedLog, logTail, type SandboxRunner } from '@aico/execution-sandbox';
import {
  agentTextLines,
  branchNameFor,
  checkGuardrails,
  describeGuardrailReasons,
  describeSecretFindings,
  type GitProvider,
  GitProviderError,
  GitWorkspace,
  type GuardrailReason,
  pathScanLines,
  removeWorkspace,
  renderPullRequestBody,
  scanSecrets,
  type SecretFinding,
  secretScanReport,
  squashMessage,
  TEMPLATE_VERSION,
  workspacePaths,
} from '@aico/git-provider';
import { capEventPayload, type Logger, runLogger } from '@aico/observability';
import {
  AGENT_OUTPUT_SCHEMAS,
  type AgentSuspendedReason,
  type CheckRunStatus,
  type CheckRunTrigger,
  type CheckStep,
  type CodeChangeQuality,
  type CodingRole,
  deriveGate,
  type DerivedGate,
  type DiffStat,
  type EngineerCodeChangeOutput,
  type EngineerRemediationOutput,
  findOutputAcceptanceIssues,
  isDocumentationPath,
  type OutputAcceptanceContext,
  type PullRequestClosedReason,
  type PullRequestPhase,
  type QualityGatePayload,
  type QualityGateStopReason,
  type QualityPolicy,
  QUALITY_GATE_MAX_LISTED_DEFECTS,
  qualityPolicySchema,
  type ReviewKind,
  type RunFailureDetail,
  SANDBOX_STEPS,
  type SandboxCheckStep,
  SEVERITIES,
  severityAtLeast,
  type TestCase,
} from '@aico/shared';
import { checkPreCall, orgLimitReached, runBudgetUsd } from './budget.ts';
import { lockProject, orgSpentTodayUsd, spentTodayUsd } from './queue.ts';
import { type Advisory, parseAuditReport } from './quality/audit.ts';
import { auditFingerprint, secretFingerprint, severityCounts } from './quality/defects.ts';
import { capText, LOG_TAIL_FOR_QA_BYTES, parseTestResults, REVIEW_DIFF_MAX_BYTES, type TestEvidence, TEST_RESULTS_MAX_BYTES } from './quality/evidence.ts';
import { type ReviewOutcome, type ReviewerPick, ReviewRunner } from './quality/reviews.ts';
import { suspendAgent, writeEvents } from './workflow.ts';

/** Worker configuration of engineering (coding) runs: Phase 4 (ADRs 0010, 0011) and Phase 5 (ADRs 0012, 0013). */
export interface EngineeringOptions {
  gitProvider: GitProvider;
  sandbox: SandboxRunner;
  /** Absolute root of run checkouts (`ws/<runId>`), their git dirs (`git/<runId>`) and review exports (`rv/<runId>`). */
  workspaceRoot: string;
  /** Limit of one sandbox step (WORKER_SANDBOX_STEP_TIMEOUT_SECONDS, default 300 s); also the audit container's. */
  stepTimeoutMs?: number;
  /** Cap of one model call inside the run deadline (WORKER_CODING_CALL_TIMEOUT_SECONDS, default 900 s). */
  callTimeoutMs?: number;
  /** Cap of one review call (WORKER_REVIEW_CALL_TIMEOUT_SECONDS, default 600 s), within the run deadline. */
  reviewCallTimeoutMs?: number;
  /**
   * P-1: a review or remediation round starts only with 2 × reviewCallTimeoutMs + this left before the run deadline;
   * otherwise the run stops for the owner (`time_exhausted`). Default 300 s (tests set it shorter).
   */
  decisionReserveMs?: number;
  /** Merge lease length (renewed while held; expiry recovers a crashed holder, A-10). Default 120 s. */
  mergeLeaseMs?: number;
  /** How often a waiting run retries the lease. Default 1 s. */
  mergePollMs?: number;
  /** How often a held lease is renewed. Default a third of the lease, at least 1 s (tests set it shorter). */
  leaseRenewMs?: number;
  /** A change is rejected before `git add` when the workspace's changed files exceed this (S-M1). Default 2 GiB. */
  maxWorkspaceBytes?: number;
}

/** Budget defaults and the organization-limit hook the orchestrator gives the pipeline (Phase 5 nested calls). */
export interface PipelineBudget {
  defaultRunBudgetUsd: string;
  defaultDailyLimitUsd: string | null;
  enforceOrganizationLimit: (organizationId: string, calls: readonly CallRecord[]) => Promise<unknown>;
}

/** Only an error's name and message reach logs: git stderr and response bodies never do (S-Sug3). */
function describeError(error: unknown): { name: string; message: string } {
  return error instanceof Error ? { name: error.name, message: error.message.slice(0, 300) } : { name: 'Error', message: String(error).slice(0, 300) };
}

/** The quality-gate decision a coding run ends with (REQ-46): written atomically with the run's end by completion. */
export interface QualityGateDecision {
  pullRequestId: string;
  headSha: string;
  payload: QualityGatePayload;
}

/** What a coding run delivered, for completion (the code_change artifact and the run's failure detail). */
export interface CodingOutcome {
  pullRequestId: string | null;
  merged: { sha: string; number: number; branch: string; diffStats: DiffStat[]; alreadyMerged: boolean } | null;
  failureDetail: RunFailureDetail | null;
  guardrailReasons: GuardrailReason[];
  /** The check step whose failure ended the run. */
  failedStep: CheckStep | null;
  /** Phase 5: a SECURITY or QA result with no change (ADR 0014): success with no pull request. */
  noChange: { rationale: string } | null;
  /** Phase 5: the run stopped for an owner decision (awaiting_decision, needs_input). */
  decision: QualityGateDecision | null;
  /** Phase 5: a reviewer or the organization could not pay: the task is blocked with this reason (REQ-41). */
  block: 'agent_unavailable' | 'org_budget_exceeded' | null;
  /** Phase 5: the merged change's quality record (REQ-50). */
  quality: CodeChangeQuality | null;
}

/** The parts of a started run the pipeline needs. */
export interface CodingRunInput {
  runId: string;
  traceId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  attempt: number;
  role: CodingRole;
  model: string;
  systemInstructions: string;
  budgetUsd: string;
  handoff: TaskHandoff;
  acceptanceContext: OutputAcceptanceContext;
  timeoutMs: number;
  /** The coding agent (its pre-call checks before each remediation round, REQ-51). */
  agentId: string;
  agentConfigVersionId: string;
  dailyLimitUsd: string | null;
  /** The organization's quality policy snapshot taken when the run started (REQ-9). */
  policy: QualityPolicy;
  /** The reviewers chosen at preflight (REQ-32); a kind off by policy is absent. */
  reviewers: Partial<Record<ReviewKind, ReviewerPick>>;
  /** Set when the run resumes an accepted quality gate (REQ-48): no model call, merge only. */
  resume: { pullRequestId: string } | null;
  /** The test cases of the task's key (REQ-12), also given to the QA review. */
  testCases: TestCase[];
  testCasesTruncated: boolean;
}

const DEFAULT_STEP_TIMEOUT_MS = 300_000;
const DEFAULT_CALL_TIMEOUT_MS = 900_000;
const DEFAULT_REVIEW_CALL_TIMEOUT_MS = 600_000;
/**
 * P-1: the time kept back before a review or remediation round, besides twice the review call timeout: the
 * remediation's checks, the merge (lease wait, rebase, rerun checks) and the decision's writes. 300 s by default.
 */
const DEFAULT_DECISION_RESERVE_MS = 300_000;
const DEFAULT_MERGE_LEASE_MS = 120_000;
const LOG_TAIL_BYTES = 8 * 1024;
const AUDIT_CACHE_HOURS = 24;
const AUDIT_STALE_DAYS = 7;
const AUDIT_LOG_MAX_BYTES = 256 * 1024;
/** The audit container's own cap (P-5): a manifest-only `npm audit` needs seconds; a hung registry must not take 5 min. */
export const AUDIT_TIMEOUT_MAX_MS = 60_000;
const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

class Fatal extends Error {
  constructor(
    readonly failure: RunFailure,
    readonly detail: RunFailureDetail | null,
    readonly status: 'failed' | 'cancelled' | 'timed_out' = 'failed',
    readonly failedStep: CheckStep | null = null,
    readonly block: CodingOutcome['block'] = null,
  ) {
    super(failure.message);
  }
}

const cancelled = () => new Fatal({ category: 'model_error', message: 'The run was stopped.', retryable: true }, null, 'cancelled');

function providerFatal(error: unknown, fallback: string): Fatal {
  if (error instanceof GitProviderError) {
    return new Fatal({ category: 'tool_error', message: error.message, retryable: error.retryable }, error.failure);
  }
  return new Fatal({ category: 'tool_error', message: fallback, retryable: true }, 'provider_unavailable');
}

const STEP_WORDS: Record<CheckStep, string> = { install: 'Install', build: 'Build', lint: 'Lint', test: 'Test', audit: 'The dependency audit', secrets: 'The secret scan' };

/** Strips `addressed` from a remediation output: what remains is a code change. */
function codeChangeOf(output: EngineerCodeChangeOutput | EngineerRemediationOutput): EngineerCodeChangeOutput {
  const { summary, approach, testsAdded, followUps } = output;
  const rationale = 'noChangeRationale' in output ? output.noChangeRationale : undefined;
  return { summary, approach, testsAdded, followUps, ...(rationale !== undefined ? { noChangeRationale: rationale } : {}) };
}

interface CheckResults {
  results: { step: CheckStep; status: CheckRunStatus; durationMs: number }[];
  failed: { step: CheckStep; status: CheckRunStatus; exitCode: number | null; tail: string; command: string } | null;
  testEvidence: TestEvidence | null;
  testLogTail: string | null;
}

/**
 * The test results file only when it really is `<workspace>/.aico/test-results.json` (S5-8): `.aico` must be a real
 * directory (lstat, not a symlink a container planted), and the file's real path must stay inside it. Null otherwise.
 */
export async function containedResultsFile(workspaceDir: string, resultsFile: string): Promise<string | null> {
  const dir = path.join(workspaceDir, '.aico');
  const stat = await lstat(dir).catch(() => null);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return null;
  const [realDir, realFile] = await Promise.all([realpath(dir).catch(() => null), realpath(resultsFile).catch(() => null)]);
  if (!realDir || !realFile) return null;
  const relative = path.relative(realDir, realFile);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? realFile : null;
}

/** Removes stale results before the test step (S5-8): a `.aico` symlink is removed itself, never followed. */
async function removeResults(workspaceDir: string): Promise<void> {
  const dir = path.join(workspaceDir, '.aico');
  const stat = await lstat(dir).catch(() => null);
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    await rm(dir, { force: true });
    return;
  }
  const file = path.join(dir, 'test-results.json');
  const fileStat = await lstat(file).catch(() => null);
  if (fileStat) await rm(file, { force: true, recursive: fileStat.isDirectory() });
}

/**
 * Runs one coding task (FRONTEND, BACKEND, SECURITY, QA; spec "Quality-gated engineering run"): repository, workspace,
 * agent with file tools, diff guardrails and the secret scan before any commit, commit, push, pull request, the
 * mechanical gates (install, build, lint, test, audit, secrets), the security and QA reviews as nested runs, bounded
 * remediation, the owner decision or the serialized merge. The orchestrator alone commits, pushes and merges; agents
 * only edit their workspace. Writes PullRequest, CheckRun, review and defect rows as it goes (short transactions, no
 * git, podman or model work inside one); task and run status stay with completeRun.
 */
export class EngineeringPipeline {
  private readonly stepTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly reviewCallTimeoutMs: number;
  private readonly decisionReserveMs: number;
  private readonly mergeLeaseMs: number;
  private readonly mergePollMs: number;
  private readonly reviews: ReviewRunner;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly artifactStore: ArtifactStore,
    private readonly logger: Logger,
    readonly options: EngineeringOptions,
    private readonly budget: PipelineBudget = { defaultRunBudgetUsd: '0.50', defaultDailyLimitUsd: '5.00', enforceOrganizationLimit: async () => 0 },
  ) {
    this.stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.reviewCallTimeoutMs = options.reviewCallTimeoutMs ?? DEFAULT_REVIEW_CALL_TIMEOUT_MS;
    this.decisionReserveMs = options.decisionReserveMs ?? DEFAULT_DECISION_RESERVE_MS;
    this.mergeLeaseMs = options.mergeLeaseMs ?? DEFAULT_MERGE_LEASE_MS;
    this.mergePollMs = options.mergePollMs ?? 1_000;
    this.reviews = new ReviewRunner({
      prisma,
      artifactStore,
      logger,
      defaultRunBudgetUsd: this.budget.defaultRunBudgetUsd,
      defaultDailyLimitUsd: this.budget.defaultDailyLimitUsd,
      reviewCallTimeoutMs: this.reviewCallTimeoutMs,
      enforceOrganizationLimit: this.budget.enforceOrganizationLimit,
    });
  }

  async run(input: CodingRunInput, transport: ModelTransport, signal: AbortSignal): Promise<{ result: AgentRunResult; outcome: CodingOutcome }> {
    const deadline = Date.now() + input.timeoutMs;
    const log = runLogger(this.logger, { organizationId: input.organizationId, runId: input.runId, traceId: input.traceId });
    const pre: RuntimeEvent[] = [];
    const post: RuntimeEvent[] = [];
    const emitTo = (list: RuntimeEvent[]) => (type: RuntimeEvent['type'], payload: Record<string, unknown>) =>
      list.push({ type, payload: capEventPayload(payload), at: new Date().toISOString() });
    const outcome: CodingOutcome = {
      pullRequestId: null,
      merged: null,
      failureDetail: null,
      guardrailReasons: [],
      failedStep: null,
      noChange: null,
      decision: null,
      block: null,
      quality: null,
    };
    const provider = this.options.gitProvider;
    // Every agent call of the run (initial, corrective, remediation rounds) accumulates here.
    const acc: { calls: CallRecord[]; events: RuntimeEvent[]; costUnknown: boolean } = { calls: [], events: [], costUnknown: false };
    const absorb = (r: AgentRunResult) => {
      acc.calls.push(...r.calls);
      acc.events.push(...r.events);
      acc.costUnknown ||= r.costUnknown;
    };
    const pendingCost = () => acc.calls.reduce((sum, call) => sum.plus(call.costUsd), new Prisma.Decimal(0));
    let workspace: GitWorkspace | null = null;
    let result: AgentRunResult = { status: 'failed', calls: [], events: [], costUnknown: false };
    const finish = (r: AgentRunResult) => ({
      result: { ...r, calls: acc.calls, events: [...pre, ...acc.events, ...post], costUnknown: acc.costUnknown || r.costUnknown },
      outcome,
    });
    const ownerCancelled = () => signal.aborted && signal.reason === 'owner_cancel';
    try {
      const task = await this.prisma.task.findUniqueOrThrow({
        where: { id: input.taskId },
        select: { title: true, delegationKey: true, traceIds: true, objective: true, acceptanceCriteria: true, project: { select: { name: true } } },
      });
      const repository = await this.ensureRepository(input, task.project.name, signal);
      if (signal.aborted) throw cancelled();
      workspace = await GitWorkspace.create({
        root: this.options.workspaceRoot,
        runId: input.runId,
        remoteUrl: provider.remoteUrl(repository.name),
        protocol: provider.protocol,
        defaultBranch: repository.defaultBranch,
        authEnv: provider.gitAuthEnv(),
        signal,
      }).catch((error: unknown) => {
        if (signal.aborted) throw cancelled();
        throw providerFatal(error, 'The repository could not be fetched.');
      });
      const ws = workspace;
      // GitWorkspace.create fetched the default branch already (P7).
      const base = await ws.resolve(ws.remoteMainRef);

      // Crash recovery (REQ-21): the task's squash commit is already on main, or GitHub reports its PR merged.
      const recovered = await this.recoverMerged(input, ws, repository, base);
      if (recovered) {
        emitTo(post)('merge.finished', { mergedSha: recovered.sha, number: recovered.number, alreadyMerged: true });
        outcome.merged = recovered.merged;
        outcome.pullRequestId = recovered.pullRequestId;
        outcome.quality = await this.qualityRecord(recovered.pullRequestId);
        return finish({ status: 'succeeded', output: recovered.output, calls: [], events: [], costUnknown: false });
      }

      const delegationKey = task.delegationKey ?? 'task';
      // ---- Resume after an accepted quality gate (REQ-48): no model call, the open pull request merges. ----
      if (input.resume) {
        const pr = await this.prisma.pullRequest.findFirst({
          where: { id: input.resume.pullRequestId, taskId: input.taskId, status: 'open' },
          select: { id: true, branch: true, headSha: true, baseSha: true, codeChange: true, diffStats: true },
        });
        if (!pr) throw new Fatal({ category: 'tool_error', message: 'The accepted pull request is no longer open.', retryable: false }, null);
        outcome.pullRequestId = pr.id;
        const head = await ws.fetchBranch(pr.branch).catch((error: unknown) => {
          throw providerFatal(error, 'The pull request branch could not be fetched.');
        });
        await ws.checkoutBranch(pr.branch, head);
        emitTo(pre)('workspace.prepared', { baseSha: pr.baseSha });
        const codeChange = pr.codeChange as unknown as EngineerCodeChangeOutput;
        outcome.merged = await this.merge(input, ws, repository, {
          pullRequestId: pr.id,
          branch: pr.branch,
          head: pr.headSha,
          base: pr.baseSha,
          title: task.title,
          delegationKey,
          traceIds: task.traceIds,
          codeChange,
          diffStats: pr.diffStats as unknown as DiffStat[],
          deadline,
          signal,
          emit: emitTo(post),
          rebaseTrigger: 'resumed',
        });
        outcome.quality = await this.qualityRecord(pr.id);
        return finish({ status: 'succeeded', output: codeChange, calls: [], events: [], costUnknown: false });
      }

      const branch = branchNameFor(delegationKey, input.attempt);
      await ws.checkoutBranch(branch, base);
      await this.supersedeOlderPullRequests(input);
      emitTo(pre)('workspace.prepared', { baseSha: base });
      const files = capRepositoryFileList((await ws.listFiles(100_000)).paths);
      const handoff: TaskHandoff = {
        ...input.handoff,
        requiredInputs: { ...input.handoff.requiredInputs, repositoryFiles: files.paths, repositoryFilesTruncated: files.truncated },
      };

      // Written by the postValidate hook (a closure), read after the agent finished.
      const state: {
        head: string | null;
        diffStats: DiffStat[];
        codeChange: EngineerCodeChangeOutput | null;
        hookFailure: RunFailure | null;
        noChange: boolean;
        /** The last remediation left the head unchanged (every defect disputed): gates are not rerun. */
        unchanged: boolean;
        testEvidence: TestEvidence | null;
        testLogTail: string | null;
        /** Audit defects that block this pull request (this run's audit, A-5). */
        auditBlockingIds: string[];
        /** The coder's latest `addressed` entry per defect (shown to the next review as data, REQ-38). */
        addressed: Map<string, { resolution: 'fixed' | 'disputed'; note: string }>;
      } = {
        head: null,
        diffStats: [],
        codeChange: null,
        hookFailure: null,
        noChange: false,
        unchanged: false,
        testEvidence: null,
        testLogTail: null,
        auditBlockingIds: [],
        addressed: new Map(),
      };

      type HookContext = { callIndex: number; lastCall: boolean; emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void };
      const checkChange = async (output: unknown, ctx: HookContext, mode: 'code' | 'remediation'): Promise<PostValidateResult> => {
        try {
          const raw = output as EngineerCodeChangeOutput | EngineerRemediationOutput;
          const codeChange = codeChangeOf(raw);
          state.codeChange = codeChange;
          state.unchanged = false;
          const changes = await ws.collectChanges(base, { maxWorkspaceBytes: this.options.maxWorkspaceBytes ?? 2 * 1024 * 1024 * 1024 });
          const wantsNoChange = mode === 'code' && codeChange.noChangeRationale !== undefined;
          if (wantsNoChange && changes.length > 0) {
            // A-22: a rationale is for leaving the code as it is.
            outcome.failureDetail = null;
            ctx.emit('output.rejected', { callIndex: ctx.callIndex, schemaId: 'engineer.code_change', issues: ['noChangeRationale'] });
            return {
              ok: false,
              issues: ['noChangeRationale: Either change files or explain why no change is needed, not both. Remove noChangeRationale or revert your changes.'],
              failure: { category: 'validation_error', message: 'The agent both changed files and said no change was needed.', retryable: false },
            };
          }
          const reasons = checkGuardrails(changes, { testsAdded: codeChange.testsAdded, role: input.role, allowEmpty: wantsNoChange || (mode === 'remediation' && state.head !== null) });
          if (reasons.length > 0) {
            outcome.guardrailReasons = reasons;
            outcome.failureDetail = 'guardrail_rejected';
            outcome.failedStep = null;
            ctx.emit('diff.rejected', { reasons, second: ctx.callIndex > 0, fileCount: changes.length });
            return {
              ok: false,
              issues: describeGuardrailReasons(reasons),
              failure: { category: 'validation_error', message: `The change broke the change rules (${reasons.map((r) => r.code).join(', ')}).`, retryable: false },
            };
          }
          outcome.guardrailReasons = [];
          if (mode === 'code' && !wantsNoChange) {
            // With acceptance criteria the change names a test, unless git shows only documentation changed (R-3).
            const testIssues = findOutputAcceptanceIssues('engineer.code_change', codeChange, {
              requireTests: handoff.acceptanceCriteria.length > 0,
              changedPaths: changes.map((c) => c.path ?? c.rawPath),
            });
            if (testIssues.length > 0) {
              outcome.failureDetail = null;
              outcome.failedStep = null;
              ctx.emit('output.rejected', { callIndex: ctx.callIndex, schemaId: 'engineer.code_change', issues: testIssues });
              return {
                ok: false,
                issues: testIssues,
                failure: { category: 'validation_error', message: 'The change names no test file although it changes code.', retryable: false },
              };
            }
          }
          // ---- Secret scan, before any commit or push (REQ-18–20, ADR 0012). ----
          const lines = wantsNoChange ? [] : await ws.addedLines(base);
          const texts = [
            { field: 'summary', text: codeChange.summary },
            { field: 'approach', text: codeChange.approach },
            ...codeChange.followUps.map((text, i) => ({ field: `followUps.${i}`, text })),
            ...(codeChange.noChangeRationale !== undefined ? [{ field: 'noChangeRationale', text: codeChange.noChangeRationale }] : []),
            ...('addressed' in raw ? raw.addressed.map((a, i) => ({ field: `addressed.${i}.note`, text: a.note })) : []),
          ];
          // Added lines, the changed paths themselves (S5-2) and the agent's text; fingerprints keyed by the repository (S5-6).
          const paths = wantsNoChange ? [] : pathScanLines(changes.filter((c) => c.change !== 'deleted' && c.path !== null).map((c) => c.path as string));
          const findings = scanSecrets([...lines, ...paths, ...agentTextLines(texts)], { salt: repository.secretSalt });
          const blocking = findings.filter((f) => severityAtLeast(f.severity, input.policy.blockSeverity));
          ctx.emit('secrets.scanned', { hits: findings.length, blockingHits: blocking.length, second: ctx.callIndex > 0 });
          if (blocking.length > 0) {
            // A path finding (line 0) carries the masked path and no line.
            outcome.guardrailReasons = blocking.slice(0, 50).map((f) => ({ code: 'secret_detected' as const, path: f.path, ...(f.line > 0 ? { line: f.line } : {}), ruleId: f.ruleId }));
            outcome.failureDetail = 'guardrail_rejected';
            outcome.failedStep = null;
            ctx.emit('diff.rejected', { reasons: outcome.guardrailReasons, second: ctx.callIndex > 0, fileCount: changes.length });
            return {
              ok: false,
              issues: describeSecretFindings(blocking),
              failure: { category: 'validation_error', message: 'A secret was found in the change or the agent text; nothing was committed or pushed.', retryable: false },
            };
          }
          if (wantsNoChange) {
            state.noChange = true;
            outcome.failureDetail = null;
            return { ok: true };
          }
          const diffStats: DiffStat[] = changes.map((c) => ({
            path: c.path ?? c.rawPath,
            change: c.change,
            additions: c.additions,
            deletions: c.deletions,
            bytes: c.bytes,
            binary: c.binary,
          }));
          state.diffStats = diffStats;
          const unchanged = state.head !== null && !(await ws.hasStagedChanges());
          if (mode === 'remediation' && unchanged) {
            // REQ-44: every defect disputed and nothing changed: the mechanical gates are not rerun.
            state.unchanged = true;
            return { ok: true };
          }
          // A corrective call may leave the change as it was (e.g. a flaky check): then the same commit is checked again.
          const head = unchanged && state.head ? state.head : await ws.commit(`${task.title.replace(/\s+/g, ' ').slice(0, 200)}\n\nAICO-Run: ${input.runId}\n`);
          state.head = head;
          ctx.emit('commit.created', { sha: head, fileCount: changes.length });
          await ws.pushBranch(branch, head, { force: true }).catch((error: unknown) => {
            throw providerFatal(error, 'Pushing the branch failed.');
          });
          const pr = await this.upsertPullRequest(input, repository, { branch, head, base, title: task.title, diffStats, codeChange, traceIds: task.traceIds, delegationKey });
          if (pr.opened) ctx.emit('pr.opened', { pullRequestId: pr.id, number: pr.number });
          outcome.pullRequestId = pr.id;
          const trigger: CheckRunTrigger = mode === 'remediation' ? 'remediation' : ctx.callIndex === 0 ? 'initial' : 'corrected';
          // The secrets record of this head: passed (blocking hits never get here), non-blocking hits tracked as defects.
          await this.recordSecrets(input, { pullRequestId: pr.id, repositoryId: repository.id, head, trigger, findings, emit: ctx.emit });
          const checks = await this.runChecks(input, ws, repository.name, {
            pullRequestId: pr.id,
            head,
            trigger,
            deadline,
            signal,
            emit: ctx.emit,
            templateVersion: repository.templateVersion,
          });
          state.testEvidence = checks.testEvidence;
          state.testLogTail = checks.testLogTail;
          if (checks.failed) {
            await this.updateBody(pr.id, input, repository.name, { title: task.title, delegationKey, traceIds: task.traceIds, codeChange }, signal);
            const failed = checks.failed;
            outcome.failedStep = failed.step;
            if (failed.status === 'error') {
              outcome.failureDetail = 'check_infrastructure';
              return { ok: false, fatal: true, failure: { category: 'tool_error', message: `${STEP_WORDS[failed.step]} could not run in the sandbox.`, retryable: true } };
            }
            outcome.failureDetail = 'checks_failed';
            if (!ctx.lastCall) await this.setPhase(pr.id, 'fixing');
            const verb = failed.status === 'timed_out' ? 'timed out' : `failed (exit code ${failed.exitCode ?? 'none'})`;
            return {
              ok: false,
              issues: [`checks: ${STEP_WORDS[failed.step]} ${verb} on your change (${failed.command}). The end of its log follows.`, `log: ${failed.tail}`],
              failure: { category: 'tool_error', message: `${STEP_WORDS[failed.step]} ${verb} on the agent's change, also after the correction.`, retryable: true },
            };
          }
          // The dependency audit (REQ-26, REQ-27): not the agent's fault when it fails, so never a corrective issue (A-4).
          await this.setPhase(pr.id, 'scanning');
          const audit = await this.runAudit(input, ws, { pullRequestId: pr.id, repositoryId: repository.id, head, trigger, deadline, signal, emit: ctx.emit });
          if (audit.error) {
            outcome.failureDetail = 'check_infrastructure';
            outcome.failedStep = 'audit';
            return { ok: false, fatal: true, failure: { category: 'tool_error', message: 'The dependency audit could not run and no recent result exists; the task will be retried.', retryable: true } };
          }
          state.auditBlockingIds = audit.blockingIds;
          await this.updateBody(pr.id, input, repository.name, { title: task.title, delegationKey, traceIds: task.traceIds, codeChange }, signal);
          outcome.failureDetail = null;
          outcome.failedStep = null;
          return { ok: true };
        } catch (error) {
          if (error instanceof Fatal) {
            outcome.failureDetail = error.detail;
            if (error.failedStep) outcome.failedStep = error.failedStep;
            return { ok: false, fatal: true, failure: error.failure, status: error.status };
          }
          if (signal.aborted) return { ok: false, fatal: true, failure: cancelled().failure, status: 'cancelled' };
          log.error({ error: describeError(error) }, 'Engineering step failed');
          return { ok: false, fatal: true, failure: { category: 'tool_error', message: 'A git or sandbox step failed.', retryable: true } };
        }
      };

      const hook = (mode: 'code' | 'remediation') => async (output: unknown, ctx: HookContext): Promise<PostValidateResult> => {
        const checked = await checkChange(output, ctx, mode);
        state.hookFailure = checked.ok ? null : checked.failure;
        return checked;
      };
      const endOnFailure = (r: AgentRunResult) => {
        // The run ended on something else than the hook's last report (e.g. the corrective call's output failed its
        // schema, or the model call failed): the hook's details do not describe this failure (CR-6).
        if (!state.hookFailure || r.failure !== state.hookFailure) {
          outcome.failureDetail = null;
          outcome.guardrailReasons = [];
          outcome.failedStep = null;
        }
        return finish(r);
      };

      result = await runAgentTask({
        handoff,
        role: input.role,
        systemInstructions: input.systemInstructions,
        model: input.model,
        transport,
        maxBudgetUsd: input.budgetUsd,
        timeoutMs: Math.max(0, deadline - Date.now()),
        callTimeoutMs: this.callTimeoutMs,
        signal,
        acceptanceContext: input.acceptanceContext,
        workspace: { dir: ws.dir },
        postValidate: hook('code'),
      });
      absorb(result);
      if (result.status !== 'succeeded') return endOnFailure(result);
      if (state.noChange) {
        // ADR 0014: no commit, no push, no pull request, no reviews.
        outcome.noChange = { rationale: state.codeChange?.noChangeRationale ?? '' };
        return finish({ ...result, output: state.codeChange });
      }
      const prId = outcome.pullRequestId;
      if (!state.head || !state.codeChange || !prId) throw new Fatal({ category: 'tool_error', message: 'The run produced no commit.', retryable: true }, null);

      // ---- Reviews, defects and bounded remediation (REQ-32–46). ----
      for (let round = 0; ; round++) {
        if (this.reviewsNeeded(input, state.diffStats) && !this.timeForRound(deadline)) {
          // P-1: too little time for a review round: the owner decides now instead of the run timing out mid-review.
          const blocking = await this.blockingDefects(prId, state.auditBlockingIds);
          outcome.decision = await this.decision(input, { pullRequestId: prId, stoppedBecause: 'time_exhausted', task, blocking });
          return finish({ ...result, output: state.codeChange });
        }
        const reviewed = await this.reviewRound(input, ws, transport, {
          round,
          pullRequestId: prId,
          base,
          head: state.head,
          change: state.codeChange,
          diffStats: state.diffStats,
          task: { title: task.title, key: task.delegationKey, objective: task.objective, acceptanceCriteria: task.acceptanceCriteria },
          testEvidence: state.testEvidence,
          testLogTail: state.testLogTail,
          addressed: state.addressed,
          pendingCost: pendingCost(),
          deadline,
          signal,
          ownerCancelled,
          emit: emitTo(post),
        });
        if (reviewed) await this.updateBody(prId, input, repository.name, { title: task.title, delegationKey, traceIds: task.traceIds, codeChange: state.codeChange }, signal);
        const blocking = await this.blockingDefects(prId, state.auditBlockingIds);
        if (blocking.length === 0) break;
        const pr = await this.prisma.pullRequest.findUniqueOrThrow({ where: { id: prId }, select: { remediationRounds: true } });
        const remediable = blocking.filter((d) => d.remediable && d.source !== 'audit');
        let stopped: QualityGateStopReason | null = null;
        if (remediable.length === 0) stopped = 'not_remediable';
        else if (pr.remediationRounds >= input.policy.maxRemediationRounds) stopped = 'rounds_exhausted';
        // P-1: a remediation round is followed by a review round; without time for it, stop for the owner now.
        else if (!this.timeForRound(deadline)) stopped = 'time_exhausted';
        else stopped = await this.remediationBudgetBlock(input, pendingCost());
        if (stopped) {
          outcome.decision = await this.decision(input, { pullRequestId: prId, stoppedBecause: stopped, task, blocking });
          return finish({ ...result, output: state.codeChange });
        }
        // ---- One remediation round (REQ-44): the coding agent fixes the open remediable blocking defects. ----
        const nextRound = pr.remediationRounds + 1;
        await this.prisma.pullRequest.updateMany({ where: { id: prId, status: 'open' }, data: { remediationRounds: nextRound, phase: 'remediating' } });
        await provider
          .publishStatus({ name: repository.name, sha: state.head, state: 'pending', description: `remediation round ${nextRound} of ${input.policy.maxRemediationRounds}` })
          .catch((error: unknown) => {
            throw providerFatal(error, 'Publishing the check status failed.');
          });
        emitTo(post)('remediation.started', { round: nextRound, defectCount: remediable.length });
        await ws.resetTo(state.head);
        const remediationHandoff: TaskHandoff = {
          ...handoff,
          requiredInputs: {
            ...handoff.requiredInputs,
            round: nextRound,
            openDefects: remediable.map((d) => ({
              id: d.id,
              source: d.source,
              severity: d.severity,
              category: d.category,
              cwe: d.cwe,
              title: d.title,
              description: d.description,
              recommendation: d.recommendation,
              path: d.path,
              line: d.line,
            })),
          },
          expectedOutput: { schemaId: 'engineer.remediation', schemaVersion: AGENT_OUTPUT_SCHEMAS['engineer.remediation'].version },
        };
        state.hookFailure = null;
        const remediation = await runAgentTask({
          handoff: remediationHandoff,
          role: input.role,
          systemInstructions: input.systemInstructions,
          model: input.model,
          transport,
          maxBudgetUsd: await this.remediationBudgetUsd(input, pendingCost()),
          timeoutMs: Math.max(0, deadline - Date.now()),
          callTimeoutMs: this.callTimeoutMs,
          signal,
          acceptanceContext: { remediationDefectIds: remediable.map((d) => d.id) },
          workspace: { dir: ws.dir },
          postValidate: hook('remediation'),
        });
        absorb(remediation);
        result = remediation;
        if (remediation.status !== 'succeeded') return endOnFailure(remediation);
        for (const entry of (remediation.output as EngineerRemediationOutput).addressed) state.addressed.set(entry.defectId, { resolution: entry.resolution, note: entry.note });
      }

      // ---- Merge (REQ-49): every gate passed on the head; serialized per repository; rebased on current main. ----
      outcome.merged = await this.merge(input, ws, repository, {
        pullRequestId: prId,
        branch,
        head: state.head,
        base,
        title: task.title,
        delegationKey,
        traceIds: task.traceIds,
        codeChange: state.codeChange,
        diffStats: state.diffStats,
        deadline,
        signal,
        emit: emitTo(post),
        rebaseTrigger: 'rebased',
      });
      outcome.quality = await this.qualityRecord(prId);
      return finish({ ...result, output: state.codeChange });
    } catch (error) {
      const fatal =
        error instanceof Fatal
          ? error
          : signal.aborted
            ? cancelled()
            : new Fatal({ category: 'tool_error', message: 'A git or sandbox step failed.', retryable: true }, null);
      if (!(error instanceof Fatal)) log.error({ error: describeError(error) }, 'Engineering run failed');
      if (fatal.detail) outcome.failureDetail = fatal.detail;
      if (fatal.failedStep) outcome.failedStep = fatal.failedStep;
      if (fatal.block) outcome.block = fatal.block;
      outcome.decision = null;
      return finish({ ...result, status: fatal.status, output: undefined, failure: fatal.failure });
    } finally {
      // A pull request waiting for an owner decision stays open (REQ-46); every other unmerged one closes.
      if (outcome.pullRequestId && !outcome.merged && !outcome.decision) {
        await this.closeIfOpen(outcome.pullRequestId, this.closedReasonFor(outcome, signal)).catch((error: unknown) =>
          log.warn({ error: describeError(error) }, 'Could not close the pull request'),
        );
      }
      const removal = workspace ? workspace.remove() : removeWorkspace(this.options.workspaceRoot, input.runId);
      await removal.catch((error: unknown) => log.warn({ error: describeError(error) }, 'Could not remove the workspace'));
    }
  }

  /**
   * Removes what a run abandoned by a stopped worker left behind (QA-1): its workspace, git dir and review export, and
   * its containers. Safe to call for any run; errors are logged, never thrown.
   */
  async cleanupRun(runId: string): Promise<void> {
    await removeWorkspace(this.options.workspaceRoot, runId).catch((error: unknown) =>
      this.logger.warn({ runId, error: describeError(error) }, 'Could not remove an abandoned workspace'),
    );
    await this.options.sandbox.killRun?.(runId).catch((error: unknown) => this.logger.warn({ runId, error: describeError(error) }, 'Could not kill abandoned containers'));
  }

  /** After the decision commits (REQ-46): `aico/checks` failure "awaiting owner decision". Best effort. */
  async publishDecision(decision: QualityGateDecision, repositoryName?: string): Promise<void> {
    const name =
      repositoryName ??
      (await this.prisma.pullRequest.findUnique({ where: { id: decision.pullRequestId }, select: { repository: { select: { name: true } } } }))?.repository.name;
    if (!name) return;
    await this.options.gitProvider
      .publishStatus({ name, sha: decision.headSha, state: 'failure', description: 'awaiting owner decision' })
      .catch((error: unknown) => this.logger.warn({ pullRequestId: decision.pullRequestId, error: describeError(error) }, 'Could not publish the decision status'));
  }

  private closedReasonFor(outcome: CodingOutcome, signal: AbortSignal): PullRequestClosedReason {
    if (outcome.failureDetail === 'merge_conflict') return 'conflict';
    if (outcome.failureDetail === 'checks_failed') return 'checks_failed';
    if (signal.aborted && signal.reason === 'owner_cancel') return 'cancelled';
    return 'run_failed';
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Reviews, defects, remediation budget and the decision (Phase 5).

  private async reviewRound(
    input: CodingRunInput,
    ws: GitWorkspace,
    transport: ModelTransport,
    ctx: {
      round: number;
      pullRequestId: string;
      base: string;
      head: string;
      change: EngineerCodeChangeOutput;
      diffStats: DiffStat[];
      task: { title: string; key: string | null; objective: string; acceptanceCriteria: string[] };
      testEvidence: TestEvidence | null;
      testLogTail: string | null;
      addressed: Map<string, { resolution: 'fixed' | 'disputed'; note: string }>;
      pendingCost: Prisma.Decimal;
      deadline: number;
      signal: AbortSignal;
      ownerCancelled: () => boolean;
      emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void;
    },
  ): Promise<boolean> {
    const kinds = (['security', 'qa'] as const).filter((kind) => (kind === 'security' ? input.policy.securityReview : input.policy.qaReview));
    if (kinds.length === 0) return false;
    const docsOnly = ctx.diffStats.length > 0 && ctx.diffStats.every((d) => isDocumentationPath(d.path));
    await this.setPhase(ctx.pullRequestId, 'reviewing');
    if (docsOnly) {
      // REQ-33: a documentation-only change is not reviewed; one skipped row per enabled kind.
      for (const kind of kinds) {
        await this.prisma.pullRequestReview.create({
          data: {
            id: uuidv7(),
            organizationId: input.organizationId,
            projectId: input.projectId,
            pullRequestId: ctx.pullRequestId,
            parentRunId: input.runId,
            kind,
            round: ctx.round,
            headSha: ctx.head,
            verdict: 'skipped',
            counts: severityCounts([]),
            summary: '',
            skipReason: 'docs_only',
          },
        });
      }
      return true;
    }
    const provider = this.options.gitProvider;
    const repo = await this.prisma.pullRequest.findUniqueOrThrow({ where: { id: ctx.pullRequestId }, select: { repository: { select: { name: true } } } });
    await provider
      .publishStatus({ name: repo.repository.name, sha: ctx.head, state: 'pending', description: `security and QA reviews are running (round ${ctx.round})` })
      .catch((error: unknown) => {
        throw providerFatal(error, 'Publishing the check status failed.');
      });
    const missing = kinds.filter((kind) => !input.reviewers[kind]);
    if (missing.length > 0) {
      throw new Fatal({ category: 'tool_error', message: 'A required reviewer was not chosen when the run started.', retryable: false }, 'review_unavailable', 'failed', null, 'agent_unavailable');
    }
    const { reviewDir } = workspacePaths(this.options.workspaceRoot, input.runId);
    await rm(reviewDir, { recursive: true, force: true });
    let trackedFiles: Map<string, number>;
    try {
      trackedFiles = await ws.exportTree(ctx.head, reviewDir);
      const diff = capText(await ws.diffText(ctx.base, ctx.head), REVIEW_DIFF_MAX_BYTES);
      const gate = await this.gateFor(ctx.pullRequestId);
      const gates = gate.gates.filter((g) => g.gate !== 'security_review' && g.gate !== 'qa_review').map((g) => ({ gate: g.gate, status: g.status }));
      const role = input.role;
      // P-2: when one review cannot give a usable result (unavailable, invalid, failed), its sibling is stopped: the
      // run fails or blocks either way, so the second review's model time is not spent.
      const siblings = new AbortController();
      const reviewSignal = AbortSignal.any([ctx.signal, siblings.signal]);
      const outcomes: ReviewOutcome[] = await Promise.all(
        kinds.map(async (kind) => {
          ctx.emit('review.started', { purpose: kind === 'security' ? 'security_review' : 'qa_review', round: ctx.round });
          const outcome = await this.reviews.run(
            kind,
            input.reviewers[kind] as ReviewerPick,
            {
              codingRunId: input.runId,
              traceId: input.traceId,
              organizationId: input.organizationId,
              projectId: input.projectId,
              taskId: input.taskId,
              attempt: input.attempt,
              pullRequestId: ctx.pullRequestId,
              headSha: ctx.head,
              round: ctx.round,
              policy: input.policy,
              task: { ...ctx.task, role },
              change: ctx.change,
              diffStats: ctx.diffStats,
              diff: diff.text,
              diffTruncated: diff.truncated,
              gates,
              testCases: input.testCases,
              testCasesTruncated: input.testCasesTruncated,
              testEvidence: ctx.testEvidence,
              testLogTail: ctx.testLogTail,
              addressed: ctx.addressed,
              exportDir: reviewDir,
              trackedFiles,
              pendingCostUsd: ctx.pendingCost,
              deadline: ctx.deadline,
              signal: reviewSignal,
              ownerCancelled: ctx.ownerCancelled,
              siblingStopped: () => siblings.signal.aborted && !ctx.signal.aborted,
            },
            transport,
          );
          if (outcome.kind === 'unavailable' || outcome.kind === 'invalid' || outcome.kind === 'failed' || outcome.kind === 'too_large') siblings.abort('sibling_review_failed');
          return outcome;
        }),
      );
      if (ctx.signal.aborted) throw cancelled();
      const tooLarge = outcomes.find((o) => o.kind === 'too_large');
      if (tooLarge) {
        throw new Fatal(
          { category: 'validation_error', message: "The change is too large for the reviewer's token limit, even with only the changed-file list.", retryable: false },
          'review_unavailable',
        );
      }
      const blocked = outcomes.find((o): o is Extract<ReviewOutcome, { kind: 'unavailable' }> => o.kind === 'unavailable');
      if (blocked) {
        throw new Fatal(
          { category: 'tool_error', message: blocked.block === 'org_budget_exceeded' ? "The organization's daily cost limit was reached before a review." : 'A reviewer was unavailable or over its budget.', retryable: false },
          'review_unavailable',
          'failed',
          null,
          blocked.block,
        );
      }
      if (outcomes.some((o) => o.kind === 'invalid')) {
        throw new Fatal({ category: 'validation_error', message: 'A review output was invalid, also after its correction.', retryable: false }, 'review_invalid');
      }
      if (outcomes.some((o) => o.kind === 'failed')) {
        throw new Fatal({ category: 'tool_error', message: 'A review call failed; the task will be retried.', retryable: true }, 'review_unavailable');
      }
      if (outcomes.some((o) => o.kind === 'cancelled')) throw cancelled();
      return true;
    } finally {
      await rm(reviewDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Whether a review round would call reviewers (some kind on by policy, and not a documentation-only change). */
  private reviewsNeeded(input: CodingRunInput, diffStats: readonly DiffStat[]): boolean {
    const anyKind = input.policy.securityReview || input.policy.qaReview;
    const docsOnly = diffStats.length > 0 && diffStats.every((d) => isDocumentationPath(d.path));
    return anyKind && !docsOnly;
  }

  /**
   * P-1: a review or remediation round starts only with at least twice the review call timeout (the parallel reviews
   * with their corrective calls) plus the decision reserve left before the run's deadline.
   */
  private timeForRound(deadline: number): boolean {
    return deadline - Date.now() >= 2 * this.reviewCallTimeoutMs + this.decisionReserveMs;
  }

  /** Open blocking defects of the pull request (not audit), plus the audit defects that block it in this run. */
  private async blockingDefects(pullRequestId: string, auditBlockingIds: readonly string[]) {
    return this.prisma.defect.findMany({
      where: {
        status: 'open',
        blocking: true,
        OR: [{ pullRequestId, source: { not: 'audit' } }, ...(auditBlockingIds.length > 0 ? [{ id: { in: [...auditBlockingIds] } }] : [])],
      },
      select: { id: true, source: true, severity: true, category: true, cwe: true, title: true, description: true, recommendation: true, path: true, line: true, remediable: true },
      orderBy: { id: 'asc' },
    });
  }

  /**
   * The pre-call checks before a remediation call (REQ-51, A-8): the coding agent's daily limit (the run's unrecorded
   * calls count) suspends it like the existing pre-call rule; the organization's limit blocks without suspension.
   */
  private async remediationBudgetBlock(input: CodingRunInput, pending: Prisma.Decimal): Promise<QualityGateStopReason | null> {
    return this.prisma.$transaction(async (tx) => {
      const organization = await tx.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { dailyCostLimitUsd: true } });
      if (organization.dailyCostLimitUsd !== null) {
        const orgSpent = (await orgSpentTodayUsd(tx, input.organizationId)).plus(pending);
        if (orgLimitReached(orgSpent, organization.dailyCostLimitUsd)) return 'org_budget';
      }
      await lockProject(tx, input.projectId);
      const spent = (await spentTodayUsd(tx, input.organizationId, input.agentId)).plus(pending);
      const limit = input.dailyLimitUsd === null ? null : new Prisma.Decimal(input.dailyLimitUsd);
      const reason: AgentSuspendedReason | null = checkPreCall({ spentTodayUsd: spent, dailyLimitUsd: limit });
      if (!reason) return null;
      await writeEvents(tx, { organizationId: input.organizationId, runId: input.runId, traceId: input.traceId }, [
        { type: 'budget.blocked', payload: { phase: 'pre', scope: 'agent', reason, spentTodayUsd: spent.toFixed(6), dailyLimitUsd: input.dailyLimitUsd } },
      ]);
      await suspendAgent(tx, { organizationId: input.organizationId, agentId: input.agentId, reason, runId: input.runId, projectId: input.projectId });
      return 'agent_budget';
    }, TX_OPTIONS);
  }

  /** The transport cap of a remediation call, recomputed from what the agent and the organization have left (REQ-44). */
  private async remediationBudgetUsd(input: CodingRunInput, pending: Prisma.Decimal): Promise<string> {
    const [spent, organization] = await Promise.all([
      spentTodayUsd(this.prisma as unknown as Prisma.TransactionClient, input.organizationId, input.agentId),
      this.prisma.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { dailyCostLimitUsd: true } }),
    ]);
    const orgSpent = organization.dailyCostLimitUsd === null ? null : (await orgSpentTodayUsd(this.prisma as unknown as Prisma.TransactionClient, input.organizationId)).plus(pending);
    const config = await this.prisma.agentConfigVersion.findUniqueOrThrow({ where: { id: input.agentConfigVersionId }, select: { dailyCostLimitUsd: true } });
    return runBudgetUsd({
      spentTodayUsd: spent.plus(pending),
      dailyLimitUsd: config.dailyCostLimitUsd,
      defaultRunBudgetUsd: this.budget.defaultRunBudgetUsd,
      defaultDailyLimitUsd: this.budget.defaultDailyLimitUsd,
      orgRemainingUsd: organization.dailyCostLimitUsd !== null && orgSpent !== null ? organization.dailyCostLimitUsd.minus(orgSpent) : null,
    });
  }

  /** The decision payload (REQ-7): a snapshot of the pull request, rounds, gates and every blocking defect (≤ 100 listed). */
  private async decision(
    input: CodingRunInput,
    ctx: { pullRequestId: string; stoppedBecause: QualityGateStopReason; task: { title: string; delegationKey: string | null }; blocking: Awaited<ReturnType<EngineeringPipeline['blockingDefects']>> },
  ): Promise<QualityGateDecision> {
    const pr = await this.prisma.pullRequest.findUniqueOrThrow({
      where: { id: ctx.pullRequestId },
      select: { id: true, number: true, headSha: true, reviewedHeadSha: true, branch: true, externalUrl: true, remediationRounds: true },
    });
    const gate = await this.gateFor(pr.id);
    const sorted = [...ctx.blocking].sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
    const reviewed = pr.reviewedHeadSha ?? pr.headSha;
    return {
      pullRequestId: pr.id,
      headSha: pr.headSha,
      payload: {
        taskId: input.taskId,
        taskTitle: ctx.task.title,
        taskKey: ctx.task.delegationKey,
        role: input.role,
        pullRequest: { id: pr.id, number: pr.number, headSha: reviewed, branch: pr.branch, externalUrl: pr.externalUrl },
        rounds: pr.remediationRounds,
        maxRounds: input.policy.maxRemediationRounds,
        stoppedBecause: ctx.stoppedBecause,
        gates: gate.gates.map((g) => ({ gate: g.gate, status: g.status })),
        blockingDefects: sorted.slice(0, QUALITY_GATE_MAX_LISTED_DEFECTS).map((d) => ({
          defectId: d.id,
          source: d.source,
          severity: d.severity,
          category: d.category,
          title: d.title,
          path: d.path,
          line: d.line,
        })),
        blockingDefectCount: sorted.length,
      },
    };
  }

  /** deriveGate over the pull request's rows (REQ-28): the merge guard, the decision payload and the body use it. */
  async gateFor(pullRequestId: string): Promise<DerivedGate> {
    const pr = await this.prisma.pullRequest.findUniqueOrThrow({
      where: { id: pullRequestId },
      select: {
        id: true,
        taskId: true,
        headSha: true,
        reviewedHeadSha: true,
        gatePolicy: true,
        diffStats: true,
        repository: { select: { templateVersion: true } },
        checkRuns: { select: { id: true, step: true, status: true, headSha: true, durationMs: true, createdAt: true } },
        reviews: { select: { id: true, kind: true, round: true, headSha: true, verdict: true, skipReason: true, createdAt: true } },
      },
    });
    const policy = qualityPolicySchema.safeParse(pr.gatePolicy);
    const blockingOpenCount = await this.prisma.defect.count({ where: { pullRequestId, status: 'open', blocking: true, source: { not: 'audit' } } });
    const approval = await this.prisma.approval.findFirst({
      where: { kind: 'quality_gate', subjectType: 'task', subjectId: pr.taskId, status: 'approved' },
      orderBy: { id: 'desc' },
      select: { payload: true },
    });
    const approvedPr = (approval?.payload as { pullRequest?: { id?: unknown; headSha?: unknown } } | undefined)?.pullRequest;
    const diffStats = Array.isArray(pr.diffStats) ? (pr.diffStats as unknown as DiffStat[]) : [];
    return deriveGate({
      policy: policy.success ? policy.data : { v: 1, lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 0 },
      templateVersion: pr.repository.templateVersion,
      headSha: pr.headSha,
      reviewedHeadSha: pr.reviewedHeadSha,
      checkRuns: pr.checkRuns,
      reviews: pr.reviews,
      blockingOpenCount,
      approvedQualityGateHeadSha: approvedPr?.id === pr.id && typeof approvedPr.headSha === 'string' ? approvedPr.headSha : null,
      docsOnly: diffStats.length > 0 && diffStats.every((d) => isDocumentationPath(d.path)),
    });
  }

  /** The merged change's quality record (REQ-50). */
  private async qualityRecord(pullRequestId: string): Promise<CodeChangeQuality | null> {
    const pr = await this.prisma.pullRequest.findUnique({ where: { id: pullRequestId }, select: { gatePolicy: true, remediationRounds: true, reviews: { select: { id: true }, orderBy: { id: 'asc' } } } });
    if (!pr || pr.gatePolicy === null) return null;
    const gate = await this.gateFor(pullRequestId);
    const counts = await this.prisma.defect.groupBy({ by: ['status'], where: { pullRequestId }, _count: { _all: true } });
    const count = (status: string) => counts.find((c) => c.status === status)?._count._all ?? 0;
    return {
      rounds: pr.remediationRounds,
      gates: gate.gates.map((g) => ({ gate: g.gate, status: g.status })),
      reviewIds: pr.reviews.map((r) => r.id).slice(0, 16),
      defectCounts: { open: count('open'), fixed: count('fixed'), accepted: count('accepted') },
    };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Secrets and audit records (Phase 5, ADR 0012).

  private async storeCheckRun(
    input: CodingRunInput,
    row: {
      pullRequestId: string;
      head: string;
      step: CheckStep;
      status: CheckRunStatus;
      trigger: CheckRunTrigger;
      durationMs: number;
      exitCode: number | null;
      timeoutSeconds: number | null;
      log: Buffer;
      logTruncated: boolean;
      summary: string;
    },
    emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void,
  ): Promise<string> {
    const checkRunId = uuidv7();
    const logKey = checkLogStorageKey({ organizationId: input.organizationId, projectId: input.projectId, checkRunId });
    let stored: { sha256: string; size: number };
    try {
      stored = await this.artifactStore.put(logKey, row.log);
    } catch {
      throw new Fatal({ category: 'storage_error', message: 'A check log could not be saved; the task will be retried.', retryable: true }, null);
    }
    const limit = Math.max(1, Math.round(this.stepTimeoutMs / 1000));
    await this.prisma.checkRun.create({
      data: {
        id: checkRunId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        pullRequestId: row.pullRequestId,
        runId: input.runId,
        headSha: row.head,
        step: row.step,
        status: row.status,
        trigger: row.trigger,
        durationMs: Math.max(0, Math.round(row.durationMs)),
        exitCode: row.exitCode,
        // The time this step got, and the configured limit (CR-8); none for orchestrator-run or skipped steps.
        timeoutSeconds: row.timeoutSeconds === null ? null : Math.min(Math.max(1, row.timeoutSeconds), limit),
        stepLimitSeconds: row.timeoutSeconds === null ? null : limit,
        logKey,
        logSha256: stored.sha256,
        logSizeBytes: stored.size,
        logTruncated: row.logTruncated,
        summary: row.summary.slice(0, 500),
      },
    });
    emit('check.finished', { checkRunId, step: row.step, status: row.status, durationMs: row.durationMs, exitCode: row.exitCode, trigger: row.trigger, sha: row.head });
    return checkRunId;
  }

  /** The `secrets` record (REQ-20): passed, the redacted report as its log, non-blocking hits as open defects. */
  private async recordSecrets(
    input: CodingRunInput,
    ctx: { pullRequestId: string; repositoryId: string; head: string; trigger: CheckRunTrigger; findings: SecretFinding[]; emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void },
  ): Promise<void> {
    await this.storeCheckRun(
      input,
      {
        pullRequestId: ctx.pullRequestId,
        head: ctx.head,
        step: 'secrets',
        status: 'passed',
        trigger: ctx.trigger,
        durationMs: 0,
        exitCode: null,
        timeoutSeconds: null,
        log: Buffer.from(secretScanReport(ctx.findings, input.policy.blockSeverity), 'utf8'),
        logTruncated: false,
        summary: ctx.findings.length === 0 ? 'No secrets found.' : `${ctx.findings.length} non-blocking finding(s), tracked as defects.`,
      },
      ctx.emit,
    );
    if (ctx.findings.length === 0) return;
    const existing = new Set(
      (await this.prisma.defect.findMany({ where: { pullRequestId: ctx.pullRequestId, source: 'secrets', status: 'open' }, select: { fingerprint: true } })).map((d) => d.fingerprint),
    );
    const fresh = ctx.findings
      .map((f) => ({ f, fingerprint: secretFingerprint({ ruleId: f.ruleId, path: f.path, fingerprint12: f.fingerprint12 }) }))
      .filter(({ fingerprint }) => !existing.has(fingerprint) && existing.add(fingerprint));
    if (fresh.length === 0) return;
    await this.prisma.defect.createMany({
      data: fresh.map(({ f, fingerprint }) => ({
        organizationId: input.organizationId,
        projectId: input.projectId,
        repositoryId: ctx.repositoryId,
        taskId: input.taskId,
        pullRequestId: ctx.pullRequestId,
        runId: input.runId,
        source: 'secrets' as const,
        severity: f.severity,
        category: 'secrets',
        title: `Possible secret (${f.ruleId}) in ${f.path.slice(0, 150)}`.slice(0, 200),
        description: `The secret scanner matched rule ${f.ruleId} ${f.line === 0 ? `in the file name ${f.path} (masked)` : `at ${f.path}:${f.line}`}. The value is never stored.`.slice(0, 2000),
        recommendation: 'Move the value to configuration read at runtime, or confirm it is not a secret.',
        path: f.path.startsWith('agent:') ? null : f.path,
        line: f.path.startsWith('agent:') || f.line < 1 ? null : f.line,
        fingerprint,
        blocking: false,
        remediable: false,
        round: 0,
        ruleId: f.ruleId,
        preview: f.preview.slice(0, 100),
      })),
    });
  }

  /**
   * The dependency audit (REQ-26, REQ-27): `lockfileSha256` from git; a result under 24 h old is reused; otherwise the
   * manifest-only container runs; a failed run falls back to a result up to 7 days old (stale), else `error` (fail
   * closed). Advisories at or above the policy's severity become repository-scoped defects; an accepted or won't-fix one
   * does not block; a fixed or obsolete one that is reported again becomes a new open defect (S5-3); an open one missing
   * from this audit becomes fixed. The container gets min(step timeout, 60 s) (P-5).
   */
  private async runAudit(
    input: CodingRunInput,
    ws: GitWorkspace,
    ctx: { pullRequestId: string; repositoryId: string; head: string; trigger: CheckRunTrigger; deadline: number; signal: AbortSignal; emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void },
  ): Promise<{ error: boolean; blockingIds: string[] }> {
    const record = (status: CheckRunStatus, summary: string, log: Buffer, durationMs: number, timeoutSeconds: number | null, exitCode: number | null = null) =>
      this.storeCheckRun(input, { pullRequestId: ctx.pullRequestId, head: ctx.head, step: 'audit', status, trigger: ctx.trigger, durationMs, exitCode, timeoutSeconds, log, logTruncated: false, summary }, ctx.emit);
    if (!input.policy.audit) {
      await record('skipped', 'Off by policy.', Buffer.from('The dependency audit is off in the quality policy snapshot.\n'), 0, null);
      return { error: false, blockingIds: [] };
    }
    const started = Date.now();
    const lockfile = await ws.readBlob(ctx.head, 'package-lock.json');
    if (!lockfile) {
      await record('error', 'The commit has no package-lock.json.', Buffer.from('No package-lock.json at the head.\n'), 0, null);
      return { error: true, blockingIds: [] };
    }
    const lockfileSha256 = (await import('node:crypto')).createHash('sha256').update(lockfile).digest('hex');
    const newest = async (hours: number) =>
      (
        await this.prisma.$queryRaw<{ id: string; advisories: unknown; ranAt: Date }[]>`
          SELECT id, advisories, "ranAt" FROM "DependencyAudit"
          WHERE "repositoryId" = ${ctx.repositoryId}::uuid AND "lockfileSha256" = ${lockfileSha256} AND status <> 'error'
            AND "ranAt" > now() - ${hours} * interval '1 hour'
          ORDER BY "ranAt" DESC LIMIT 1`
      )[0] ?? null;
    let advisories: Advisory[] | null = null;
    let cached = false;
    let stale: Date | null = null;
    let containerSeconds: number | null = null;
    let exitCode: number | null = null;
    let log: Buffer = Buffer.alloc(0);
    const hit = await newest(AUDIT_CACHE_HOURS);
    if (hit) {
      advisories = hit.advisories as Advisory[];
      cached = true;
    } else {
      const scratch = await mkdtemp(path.join(tmpdir(), 'aico-audit-'));
      try {
        // Only the manifests and the lockfile of the head commit, from git (never the workspace, REQ-26).
        const manifests = (await ws.treeEntries(ctx.head)).filter((e) => (e.path === 'package.json' || e.path.endsWith('/package.json') || e.path === 'package-lock.json') && !e.path.includes('node_modules/') && (e.mode === '100644' || e.mode === '100755'));
        for (const manifest of manifests) {
          const bytes = await ws.readBlob(ctx.head, manifest.path);
          if (!bytes) continue;
          const target = path.join(scratch, manifest.path);
          await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
          await writeFile(target, bytes, { mode: 0o644 });
        }
        const remaining = ctx.deadline - Date.now();
        if (remaining <= 0) throw new Fatal({ category: 'timeout', message: 'The coding run timed out.', retryable: true }, null, 'timed_out');
        const timeoutMs = Math.min(this.stepTimeoutMs, AUDIT_TIMEOUT_MAX_MS, remaining);
        containerSeconds = Math.max(1, Math.round(timeoutMs / 1000));
        const run = await this.options.sandbox.audit({ manifestDir: scratch, runId: input.runId, signal: ctx.signal, timeoutMs }).catch(() => null);
        if (run?.aborted || ctx.signal.aborted) throw cancelled();
        exitCode = run?.exitCode ?? null;
        log = run?.log ?? Buffer.alloc(0);
        const parsed = run?.status === 'completed' ? parseAuditReport(run.report.toString('utf8')) : null;
        if (parsed) {
          advisories = parsed;
          const auditId = uuidv7();
          const key = auditLogStorageKey({ organizationId: input.organizationId, projectId: input.projectId, auditId });
          const capped = new CappedLog(AUDIT_LOG_MAX_BYTES);
          capped.write(run?.report ?? Buffer.alloc(0));
          const stored = await this.artifactStore.put(key, capped.toBuffer()).catch(() => null);
          if (stored) {
            await this.prisma.dependencyAudit.create({
              data: {
                id: auditId,
                organizationId: input.organizationId,
                repositoryId: ctx.repositoryId,
                lockfileSha256,
                status: parsed.length > 0 ? 'failed' : 'passed',
                advisories: parsed as unknown as Prisma.InputJsonValue,
                counts: severityCounts(parsed.map((a) => a.severity)),
                logKey: key,
                logSha256: stored.sha256,
                logSizeBytes: stored.size,
              },
            });
          }
        } else {
          const fallback = await newest(AUDIT_STALE_DAYS * 24);
          if (fallback) {
            advisories = fallback.advisories as Advisory[];
            stale = fallback.ranAt;
          }
        }
      } finally {
        await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    const durationMs = Date.now() - started;
    if (!advisories) {
      await record('error', 'The dependency audit could not run and no result from the last 7 days exists.', log.length > 0 ? log : Buffer.from('npm audit failed.\n'), durationMs, containerSeconds, exitCode);
      ctx.emit('audit.finished', { status: 'error', cached: false, stale: false });
      return { error: true, blockingIds: [] };
    }
    const blockingAdvisories = advisories.filter((a) => severityAtLeast(a.severity, input.policy.blockSeverity));
    const blockingIds = await this.prisma.$transaction(async (tx) => {
      await lockProject(tx, input.projectId);
      const ids: string[] = [];
      const fingerprints = advisories.map((a) => auditFingerprint({ advisoryId: a.id, packageName: a.package }));
      for (const advisory of blockingAdvisories) {
        const fingerprint = auditFingerprint({ advisoryId: advisory.id, packageName: advisory.package });
        // S5-3: only an accepted or won't-fix decision suppresses an advisory; one whose defect was fixed or made obsolete
        // and that is reported again blocks again, as a new open defect (the unique index allows only one live row).
        const live = await tx.defect.findFirst({
          where: { repositoryId: ctx.repositoryId, source: 'audit', fingerprint, status: { in: ['open', 'accepted', 'wont_fix'] } },
          select: { id: true, status: true },
        });
        if (live) {
          if (live.status === 'open') ids.push(live.id);
          continue;
        }
        const created = await tx.defect.create({
          data: {
            organizationId: input.organizationId,
            projectId: input.projectId,
            repositoryId: ctx.repositoryId,
            taskId: input.taskId,
            pullRequestId: ctx.pullRequestId,
            runId: input.runId,
            source: 'audit',
            severity: advisory.severity,
            category: 'dependency',
            title: `${advisory.package}: ${advisory.title}`.slice(0, 200),
            description: `npm advisory ${advisory.id} affects ${advisory.package} ${advisory.range}.${advisory.fixAvailable ? ' A fix is available upstream.' : ''}`.slice(0, 2000),
            recommendation: 'Update the dependency in the project template (people, not agents, change dependencies), or accept the risk.',
            fingerprint,
            blocking: true,
            remediable: false,
            findingId: advisory.id,
            advisoryUrl: advisory.url,
          },
          select: { id: true },
        });
        ids.push(created.id);
      }
      // An open audit defect this audit no longer reports is fixed (REQ-27, A-5).
      await tx.defect.updateMany({
        where: { repositoryId: ctx.repositoryId, source: 'audit', status: 'open', fingerprint: { notIn: fingerprints } },
        data: { status: 'fixed', resolvedAt: new Date(), resolvedByRunId: input.runId },
      });
      return ids;
    }, TX_OPTIONS);
    const summary = [
      `${advisories.length} advisor${advisories.length === 1 ? 'y' : 'ies'}, ${blockingIds.length} blocking at or above ${input.policy.blockSeverity}`,
      cached ? '(cached result)' : null,
      stale ? `(stale result from ${stale.toISOString().slice(0, 10)})` : null,
    ]
      .filter(Boolean)
      .join(' ');
    const reportLog = Buffer.from(
      `${summary}\n\n${advisories.map((a) => `- ${a.severity} ${a.package} ${a.range} advisory ${a.id}${a.url ? ` ${a.url}` : ''}`).join('\n')}\n`,
      'utf8',
    );
    await record(blockingIds.length > 0 ? 'failed' : 'passed', summary, reportLog, durationMs, cached || stale ? null : containerSeconds, cached || stale ? null : exitCode);
    ctx.emit('audit.finished', { status: blockingIds.length > 0 ? 'failed' : 'passed', cached, stale: stale !== null, advisoryCount: advisories.length, blockingAdvisoryCount: blockingIds.length });
    return { error: false, blockingIds };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Repository provisioning (A-8): lazily, once, serialized by the repository row (unique projectId) and its lease.

  private async ensureRepository(input: CodingRunInput, projectName: string, signal: AbortSignal) {
    const provider = this.options.gitProvider;
    await this.prisma.repository.createMany({
      data: [
        {
          organizationId: input.organizationId,
          projectId: input.projectId,
          provider: provider.kind,
          name: input.projectId,
          templateVersion: TEMPLATE_VERSION,
          provisioningTaskId: input.taskId,
        },
      ],
      skipDuplicates: true,
    });
    let row = await this.prisma.repository.findUniqueOrThrow({ where: { projectId: input.projectId } });
    // A repository made with another provider (the worker's configuration changed) is never used with this one (CR-3).
    if (row.provider !== provider.kind) {
      throw new Fatal(
        {
          category: 'tool_error',
          message: `This project's repository was created with the ${row.provider} Git provider, but the worker now uses ${provider.kind}.`,
          retryable: false,
        },
        'provider_mismatch',
      );
    }
    if (row.status === 'ready') return row;
    // Wait for the lease, but stop waiting as soon as another run has finished provisioning.
    const deadline = Date.now() + 10 * 60_000;
    let token: string | null = null;
    while (!token) {
      if (signal.aborted) throw cancelled();
      const candidate = randomUUID();
      if (await this.tryLease(row.id, candidate)) {
        token = candidate;
        break;
      }
      row = await this.prisma.repository.findUniqueOrThrow({ where: { projectId: input.projectId } });
      if (row.status === 'ready') return row;
      if (Date.now() >= deadline) throw new Fatal({ category: 'timeout', message: 'The run timed out waiting for the repository to be created.', retryable: true }, null, 'timed_out');
      await new Promise((resolve) => setTimeout(resolve, this.mergePollMs));
    }
    // Renewed like the merge lease while the provider works (P5).
    const held = this.holdLease(row.id, token);
    try {
      row = await this.prisma.repository.findUniqueOrThrow({ where: { projectId: input.projectId } });
      if (row.status === 'ready') return row;
      if (row.status === 'failed') {
        await this.prisma.repository.update({ where: { id: row.id }, data: { status: 'provisioning', failureDetail: null, provisioningTaskId: input.taskId } });
      }
      // Stops when the run is cancelled or this run loses the lease (CR-1).
      const providerSignal = AbortSignal.any([signal, held.lost]);
      try {
        const info = await provider.ensureRepository({ projectId: input.projectId, projectName, signal: providerSignal });
        return await this.prisma.repository.update({
          where: { id: row.id },
          data: {
            status: 'ready',
            name: info.name,
            defaultBranch: info.defaultBranch,
            externalUrl: info.externalUrl,
            mainSha: info.mainSha,
            // An adopted repository keeps the version it was created with (template v1 repositories skip lint).
            ...(info.created ? { templateVersion: TEMPLATE_VERSION } : {}),
            failureDetail: null,
          },
        });
      } catch (error) {
        // A cancel, a worker shutdown or a lost lease is not a provisioning failure: the row stays `provisioning` for the
        // next attempt (or for the run that took the lease).
        if (signal.aborted) throw cancelled();
        if (held.lost.aborted) {
          throw new Fatal({ category: 'tool_error', message: 'Another run took over creating the repository; the task will be retried.', retryable: true }, null);
        }
        const fatal = providerFatal(error, 'The repository could not be created.');
        await this.prisma.repository.update({ where: { id: row.id }, data: { status: 'failed', failureDetail: fatal.detail } });
        throw fatal;
      }
    } finally {
      held.stop();
      await this.releaseLease(row.id, token);
    }
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Merge lease (A-10): DB columns on the repository, taken with the database clock, renewed while held.

  /**
   * Takes the lease when it is free and, for a merge (`pullRequestId`), only when no older waiter of this repository is
   * still waiting (FIFO by `mergeQueuedAt`, P2). A waiter counts only while its run is running, so a crashed run never
   * blocks the queue.
   */
  private async tryLease(repositoryId: string, token: string, pullRequestId?: string): Promise<boolean> {
    const fifo = pullRequestId
      ? Prisma.sql`AND NOT EXISTS (
          SELECT 1 FROM "PullRequest" w JOIN "AgentRun" r ON r.id = w."runId"
          WHERE w."repositoryId" = ${repositoryId}::uuid AND w.status = 'open' AND w."mergeQueuedAt" IS NOT NULL
            AND r.status = 'running' AND w.id <> ${pullRequestId}::uuid
            AND (w."mergeQueuedAt", w.id) < ((SELECT "mergeQueuedAt" FROM "PullRequest" WHERE id = ${pullRequestId}::uuid), ${pullRequestId}::uuid))`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "Repository" SET "mergeLeaseToken" = ${token}::uuid,
        "mergeLeaseExpiresAt" = now() + ${this.mergeLeaseMs} * interval '1 millisecond', "updatedAt" = now()
      WHERE id = ${repositoryId}::uuid AND ("mergeLeaseToken" IS NULL OR "mergeLeaseExpiresAt" < now()) ${fifo}
      RETURNING id`;
    return rows.length === 1;
  }

  /** Renews a held lease on an interval; `lost` aborts when a renewal finds it taken (P5, P6). */
  private holdLease(repositoryId: string, token: string): { lost: AbortSignal; stop: () => void } {
    const controller = new AbortController();
    const timer = setInterval(() => {
      void this.renewLease(repositoryId, token)
        .then((held) => {
          if (!held) controller.abort('merge_lease_lost');
        })
        .catch(() => undefined);
    }, this.options.leaseRenewMs ?? Math.max(1_000, Math.floor(this.mergeLeaseMs / 3)));
    return { lost: controller.signal, stop: () => clearInterval(timer) };
  }

  private async acquireLease(repositoryId: string, deadline: number, signal: AbortSignal, onWait?: () => Promise<void>, pullRequestId?: string): Promise<string> {
    const token = randomUUID();
    let waited = false;
    for (;;) {
      if (signal.aborted) throw cancelled();
      if (await this.tryLease(repositoryId, token, pullRequestId)) return token;
      if (!waited && onWait) await onWait();
      waited = true;
      if (Date.now() >= deadline) {
        throw new Fatal({ category: 'timeout', message: 'The run timed out waiting for another merge in this repository.', retryable: true }, null, 'timed_out');
      }
      await new Promise((resolve) => setTimeout(resolve, this.mergePollMs));
    }
  }

  private async renewLease(repositoryId: string, token: string): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "Repository" SET "mergeLeaseExpiresAt" = now() + ${this.mergeLeaseMs} * interval '1 millisecond'
      WHERE id = ${repositoryId}::uuid AND "mergeLeaseToken" = ${token}::uuid`;
    return count === 1;
  }

  private async releaseLease(repositoryId: string, token: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "Repository" SET "mergeLeaseToken" = NULL, "mergeLeaseExpiresAt" = NULL
      WHERE id = ${repositoryId}::uuid AND "mergeLeaseToken" = ${token}::uuid`.catch(() => undefined);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Pull requests and checks.

  private async supersedeOlderPullRequests(input: CodingRunInput): Promise<void> {
    const open = await this.prisma.pullRequest.findMany({ where: { taskId: input.taskId, status: 'open' }, select: { id: true, number: true } });
    // closeIfOpen also closes it on GitHub; the close makes its open non-audit defects obsolete (trigger).
    for (const pr of open) await this.closeIfOpen(pr.id, 'superseded');
  }

  private async upsertPullRequest(
    input: CodingRunInput,
    repository: { id: string; name: string; defaultBranch: string },
    pr: { branch: string; head: string; base: string; title: string; diffStats: DiffStat[]; codeChange: EngineerCodeChangeOutput; traceIds: string[]; delegationKey: string },
  ): Promise<{ id: string; number: number; opened: boolean }> {
    const body = renderPullRequestBody({
      taskTitle: pr.title,
      taskId: input.taskId,
      delegationKey: pr.delegationKey,
      traceIds: pr.traceIds,
      runId: input.runId,
      traceId: input.traceId,
      ...pr.codeChange,
      checks: [],
    });
    const existing = await this.prisma.pullRequest.findFirst({ where: { runId: input.runId, status: 'open' }, select: { id: true, number: true } });
    if (existing) {
      await this.prisma.pullRequest.update({
        where: { id: existing.id },
        data: {
          headSha: pr.head,
          reviewedHeadSha: pr.head,
          diffStats: pr.diffStats as Prisma.InputJsonValue,
          codeChange: pr.codeChange as Prisma.InputJsonValue,
          phase: 'checks_running',
          body,
        },
      });
      return { ...existing, opened: false };
    }
    const opened = await this.options.gitProvider
      .openPullRequest({ name: repository.name, branch: pr.branch, title: pr.title, body, defaultBranch: repository.defaultBranch })
      .catch((error: unknown) => {
        throw providerFatal(error, 'Opening the pull request failed.');
      });
    const row = await this.prisma.$transaction(async (tx) => {
      // Local numbers: max + 1 under the repository row lock.
      await tx.$queryRaw`SELECT id FROM "Repository" WHERE id = ${repository.id}::uuid FOR NO KEY UPDATE`;
      const number =
        opened.number ?? ((await tx.pullRequest.aggregate({ where: { repositoryId: repository.id }, _max: { number: true } }))._max.number ?? 0) + 1;
      return tx.pullRequest.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          repositoryId: repository.id,
          taskId: input.taskId,
          runId: input.runId,
          attempt: input.attempt,
          number,
          branch: pr.branch,
          title: pr.title.slice(0, 500),
          headSha: pr.head,
          baseSha: pr.base,
          externalUrl: opened.externalUrl,
          body,
          codeChange: pr.codeChange as Prisma.InputJsonValue,
          diffStats: pr.diffStats as Prisma.InputJsonValue,
          phase: 'checks_running',
          // REQ-9: the policy snapshot of this run, and the head its scans and reviews run on.
          gatePolicy: input.policy as unknown as Prisma.InputJsonValue,
          reviewedHeadSha: pr.head,
        },
        select: { id: true, number: true },
      });
    });
    return { ...row, opened: true };
  }

  /**
   * Renders the body with the quality gate into the pull request row and onto the provider (GitHub keeps the body it
   * was opened with otherwise). Gate names, statuses and counts only (A-21). The provider update is best effort.
   */
  private async updateBody(
    pullRequestId: string,
    input: CodingRunInput,
    repositoryName: string,
    data: { title: string; delegationKey: string; traceIds: string[]; codeChange: EngineerCodeChangeOutput },
    signal?: AbortSignal,
  ): Promise<void> {
    const gate = await this.gateFor(pullRequestId);
    const pr = await this.prisma.pullRequest.findUniqueOrThrow({
      where: { id: pullRequestId },
      select: { remediationRounds: true, reviews: { select: { kind: true, round: true, verdict: true }, orderBy: { id: 'asc' } } },
    });
    const open = await this.prisma.defect.groupBy({ by: ['severity'], where: { pullRequestId, status: 'open' }, _count: { _all: true } });
    const openCount = (severity: string) => open.find((o) => o.severity === severity)?._count._all ?? 0;
    const body = renderPullRequestBody({
      taskTitle: data.title,
      taskId: input.taskId,
      delegationKey: data.delegationKey,
      traceIds: data.traceIds,
      runId: input.runId,
      traceId: input.traceId,
      ...data.codeChange,
      checks: [],
      quality: {
        gates: gate.gates.map((g) => ({ gate: g.gate, status: g.status, durationMs: g.durationMs })),
        reviews: pr.reviews,
        openDefects: { critical: openCount('critical'), high: openCount('high'), medium: openCount('medium'), low: openCount('low') },
        remediationRound: pr.remediationRounds,
        maxRemediationRounds: input.policy.maxRemediationRounds,
      },
    });
    const { count } = await this.prisma.pullRequest.updateMany({ where: { id: pullRequestId, status: 'open' }, data: { body } });
    if (count === 0) return;
    const { number } = await this.prisma.pullRequest.findUniqueOrThrow({ where: { id: pullRequestId }, select: { number: true } });
    await this.options.gitProvider
      .updatePullRequestBody({ name: repositoryName, number, body, ...(signal ? { signal } : {}) })
      .catch((error: unknown) => this.logger.warn({ runId: input.runId, pullRequestId, error: describeError(error) }, 'Could not update the pull request body on the provider'));
  }

  private async setPhase(pullRequestId: string, phase: PullRequestPhase): Promise<void> {
    await this.prisma.pullRequest.updateMany({ where: { id: pullRequestId, status: 'open' }, data: { phase } });
  }

  private async closeIfOpen(pullRequestId: string, reason: PullRequestClosedReason): Promise<void> {
    const { count } = await this.prisma.pullRequest.updateMany({
      where: { id: pullRequestId, status: 'open' },
      data: { status: 'closed', closedReason: reason, closedAt: new Date(), phase: null },
    });
    if (count === 0) return;
    const pr = await this.prisma.pullRequest.findUnique({ where: { id: pullRequestId }, select: { number: true, repository: { select: { name: true } } } });
    if (pr && this.options.gitProvider.kind === 'github') {
      await this.options.gitProvider
        .closePullRequest({ name: pr.repository.name, number: pr.number })
        .catch((error: unknown) => this.logger.warn({ pullRequestId, error: describeError(error) }, 'Could not close the pull request on GitHub'));
    }
  }

  /**
   * install, build, lint and test on `head` in the sandbox (stops at the first step that does not pass; lint is recorded
   * `skipped` without a container on template v1 or off by policy). The workspace is reset to exactly the commit first,
   * and again after, so the container never sees uncommitted files. `.aico/test-results.json` is deleted before the test
   * step and read back after it (untrusted evidence for the QA review). Each step's capped log goes to the store; each
   * result is an append-only CheckRun. `aico/checks` stays pending: only the merge publishes success (REQ-30).
   */
  private async runChecks(
    input: CodingRunInput,
    ws: GitWorkspace,
    repositoryName: string,
    run: {
      pullRequestId: string;
      head: string;
      trigger: CheckRunTrigger;
      deadline: number;
      signal: AbortSignal;
      emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void;
      templateVersion: number;
      /** Steps run while holding the merge lease go first (P3). */
      priority?: 'high' | 'normal';
    },
  ): Promise<CheckResults> {
    const provider = this.options.gitProvider;
    const lintOn = input.policy.lint && run.templateVersion >= 2;
    const steps = lintOn ? 'install, build, lint and test are running' : 'install, build and test are running';
    await provider.publishStatus({ name: repositoryName, sha: run.head, state: 'pending', description: steps }).catch((error: unknown) => {
      throw providerFatal(error, 'Publishing the check status failed.');
    });
    await ws.resetTo(run.head);
    const results: CheckResults['results'] = [];
    let failed: CheckResults['failed'] = null;
    let testEvidence: TestEvidence | null = null;
    let testLogTail: string | null = null;
    try {
      for (const step of SANDBOX_STEPS as readonly SandboxCheckStep[]) {
        if (step === 'lint' && !lintOn) {
          const summary = !input.policy.lint ? 'Off by policy.' : 'Template v1: this repository has no linter.';
          await this.storeCheckRun(
            input,
            { pullRequestId: run.pullRequestId, head: run.head, step, status: 'skipped', trigger: run.trigger, durationMs: 0, exitCode: null, timeoutSeconds: null, log: Buffer.from(`${summary}\n`), logTruncated: false, summary },
            run.emit,
          );
          results.push({ step, status: 'skipped', durationMs: 0 });
          continue;
        }
        const remaining = run.deadline - Date.now();
        if (remaining <= 0) throw new Fatal({ category: 'timeout', message: 'The coding run timed out.', retryable: true }, null, 'timed_out');
        const timeoutMs = Math.min(this.stepTimeoutMs, remaining);
        const resultsFile = path.join(ws.dir, '.aico', 'test-results.json');
        // A-29: the results the QA review reads are the orchestrator's, never left over. S5-8: never through a link.
        if (step === 'test') await removeResults(ws.dir);
        const outcome = await this.options.sandbox
          .run({ step, workspaceDir: ws.dir, runId: input.runId, signal: run.signal, timeoutMs, priority: run.priority ?? 'normal' })
          .catch(() => null);
        if (!outcome) throw new Fatal({ category: 'tool_error', message: 'The sandbox could not start.', retryable: true }, 'sandbox_unavailable');
        if (outcome.aborted || run.signal.aborted) throw cancelled();
        await this.storeCheckRun(
          input,
          {
            pullRequestId: run.pullRequestId,
            head: run.head,
            step,
            status: outcome.status,
            trigger: run.trigger,
            durationMs: outcome.durationMs,
            exitCode: outcome.exitCode,
            timeoutSeconds: Math.round(timeoutMs / 1000),
            log: outcome.log,
            logTruncated: outcome.logTruncated,
            summary: outcome.summary,
          },
          run.emit,
        );
        results.push({ step, status: outcome.status, durationMs: outcome.durationMs });
        if (step === 'test') {
          const contained = await containedResultsFile(ws.dir, resultsFile);
          const stat = contained ? await lstat(contained).catch(() => null) : null;
          const bytes = contained && stat?.isFile() && stat.size <= TEST_RESULTS_MAX_BYTES ? await readFile(contained).catch(() => null) : null;
          testEvidence = parseTestResults(bytes);
          testLogTail = testEvidence ? null : logTail(outcome.log, LOG_TAIL_FOR_QA_BYTES);
        }
        if (outcome.status !== 'passed') {
          failed = { step, status: outcome.status, exitCode: outcome.exitCode, tail: logTail(outcome.log, LOG_TAIL_BYTES), command: outcome.summary };
          break;
        }
      }
    } finally {
      if (!run.signal.aborted) await ws.resetTo(run.head).catch(() => undefined);
    }
    if (failed) {
      await provider
        .publishStatus({ name: repositoryName, sha: run.head, state: failed.status === 'error' ? 'error' : 'failure', description: `${failed.step} ${failed.status}` })
        .catch((error: unknown) => {
          throw providerFatal(error, 'Publishing the check status failed.');
        });
    }
    return { results, failed, testEvidence, testLogTail };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Merge.

  /** A previous attempt already merged this task (its trailer is on main, or GitHub reports its PR merged). */
  private async recoverMerged(
    input: CodingRunInput,
    ws: GitWorkspace,
    repository: { id: string; name: string },
    mainSha: string,
  ): Promise<{ sha: string; number: number; pullRequestId: string; output: unknown; merged: NonNullable<CodingOutcome['merged']> } | null> {
    const prs = await this.prisma.pullRequest.findMany({
      where: { taskId: input.taskId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, number: true, branch: true, status: true, mergedSha: true, codeChange: true, diffStats: true },
    });
    if (prs.length === 0) return null;
    let mergedSha = await ws.findTaskCommit(ws.remoteMainRef, input.taskId);
    let pr = prs.find((p) => p.status === 'merged') ?? prs[0];
    if (!mergedSha && this.options.gitProvider.kind === 'github') {
      for (const candidate of prs) {
        const state = await this.options.gitProvider.mergedState({ name: repository.name, number: candidate.number }).catch(() => null);
        if (state?.merged && state.mergedSha) {
          mergedSha = state.mergedSha;
          pr = candidate;
          break;
        }
      }
    }
    if (!mergedSha || !pr) return null;
    await this.recordMerge(pr.id, repository.id, mergedSha, mainSha);
    return {
      sha: mergedSha,
      number: pr.number,
      pullRequestId: pr.id,
      output: pr.codeChange,
      merged: { sha: mergedSha, number: pr.number, branch: pr.branch, diffStats: pr.diffStats as unknown as DiffStat[], alreadyMerged: true },
    };
  }

  /** Records the merge as truth (REQ-24) and the default branch's commit as last seen. */
  private async recordMerge(pullRequestId: string, repositoryId: string, mergedSha: string, mainSha: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.pullRequest.updateMany({
        where: { id: pullRequestId, status: { not: 'merged' } },
        data: { status: 'merged', mergedSha, mergedAt: new Date(), closedReason: null, closedAt: null, phase: null },
      }),
      this.prisma.repository.update({ where: { id: repositoryId }, data: { mainSha } }),
    ]);
  }

  private async merge(
    input: CodingRunInput,
    ws: GitWorkspace,
    repository: { id: string; name: string; defaultBranch: string; templateVersion: number },
    pr: {
      pullRequestId: string;
      branch: string;
      head: string;
      base: string;
      title: string;
      delegationKey: string;
      traceIds: string[];
      codeChange: EngineerCodeChangeOutput;
      diffStats: DiffStat[];
      deadline: number;
      signal: AbortSignal;
      emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void;
      /** Why sandbox checks rerun when main moved: a normal merge (`rebased`) or a resumed one (`resumed`). */
      rebaseTrigger: 'rebased' | 'resumed';
    },
  ): Promise<NonNullable<CodingOutcome['merged']>> {
    const provider = this.options.gitProvider;
    // Dependents start only after their dependencies succeeded (merged); kept as a guard (REQ-21).
    await this.setPhase(pr.pullRequestId, 'waiting_for_dependencies');
    const unmerged = await this.prisma.taskDependency.count({ where: { taskId: input.taskId, dependsOn: { status: { not: 'succeeded' } } } });
    if (unmerged > 0) throw new Fatal({ category: 'tool_error', message: 'A dependency of this task is not merged.', retryable: true }, null);
    const number = (await this.prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.pullRequestId }, select: { number: true } })).number;
    await this.prisma.pullRequest.updateMany({ where: { id: pr.pullRequestId, mergeQueuedAt: null }, data: { mergeQueuedAt: new Date() } });
    const token = await this.acquireLease(repository.id, pr.deadline, pr.signal, () => this.setPhase(pr.pullRequestId, 'waiting_for_merge'), pr.pullRequestId);
    const held = this.holdLease(repository.id, token);
    // Losing the lease (a renewal found it expired and taken) stops the merge at once (P6).
    const signal = AbortSignal.any([pr.signal, held.lost]);
    const leaseLost = () =>
      new Fatal({ category: 'tool_error', message: 'The merge lease was lost (renewal failed); the merge was not applied and the task will be retried.', retryable: true }, null);
    try {
      const main = await ws.fetchDefaultBranch();
      const already = await ws.findTaskCommit(ws.remoteMainRef, input.taskId);
      if (already) {
        await this.recordMerge(pr.pullRequestId, repository.id, already, main);
        pr.emit('merge.finished', { mergedSha: already, number, alreadyMerged: true });
        return { sha: already, number, branch: pr.branch, diffStats: pr.diffStats, alreadyMerged: true };
      }
      const message = squashMessage({ title: pr.title, summary: pr.codeChange.summary, taskId: input.taskId, pullRequestNumber: number });
      let head = pr.head;
      let squash: string;
      if (main === pr.base) {
        squash = await ws.commitTree(await ws.treeOf(head), main, message);
      } else {
        // Main moved since the branch was cut: rebase in memory; a conflict reruns the task from fresh main (A-15).
        await this.setPhase(pr.pullRequestId, 'rebasing');
        const merged = await ws.mergeTree(main, head);
        if (merged.conflict) {
          pr.emit('merge.conflict', { number, baseSha: main });
          throw new Fatal(
            { category: 'tool_error', message: 'The change conflicted with work merged into main while this task ran; it reruns from the latest main.', retryable: true },
            'merge_conflict',
          );
        }
        squash = await ws.commitTree(merged.tree, main, message);
        head = squash;
        await ws.pushBranch(pr.branch, head, { force: true }).catch((error: unknown) => {
          throw providerFatal(error, 'Pushing the updated branch failed.');
        });
        // The reviewed head stays as it was: only install, build, lint and test rerun on the rebased head (REQ-49).
        await this.prisma.pullRequest.updateMany({ where: { id: pr.pullRequestId, status: 'open' }, data: { headSha: head, baseSha: main, phase: 'rerunning_checks' } });
        let checks: CheckResults;
        try {
          checks = await this.runChecks(input, ws, repository.name, {
            pullRequestId: pr.pullRequestId,
            head,
            trigger: pr.rebaseTrigger,
            deadline: pr.deadline,
            signal,
            emit: pr.emit,
            priority: 'high',
            templateVersion: repository.templateVersion,
          });
        } catch (error) {
          if (held.lost.aborted && !pr.signal.aborted) throw leaseLost();
          throw error;
        }
        // The rerun checks are the results the merge rests on: the body shows them, here and on the provider.
        await this.updateBody(pr.pullRequestId, input, repository.name, { title: pr.title, delegationKey: pr.delegationKey, traceIds: pr.traceIds, codeChange: pr.codeChange }, signal);
        if (checks.failed) {
          throw new Fatal(
            { category: 'tool_error', message: `${STEP_WORDS[checks.failed.step]} ${checks.failed.status === 'timed_out' ? 'timed out' : 'failed'} after updating the branch with main.`, retryable: true },
            checks.failed.status === 'error' ? 'check_infrastructure' : 'checks_failed',
            'failed',
            checks.failed.step,
          );
        }
      }
      if (pr.signal.aborted) throw cancelled();
      // REQ-29: the gate is derived again, under the lease, right before main moves; never merged otherwise.
      const gate = await this.gateFor(pr.pullRequestId);
      if (!gate.mergeReady) {
        this.logger.error(
          { organizationId: input.organizationId, runId: input.runId, pullRequestId: pr.pullRequestId, gates: gate.gates.map((g) => `${g.gate}:${g.status}`), blockingOpen: gate.blockingOpenCount },
          'Invariant breach: a merge was attempted while the quality gate is not merge-ready; refused',
        );
        throw new Fatal({ category: 'tool_error', message: 'The quality gate is not merge-ready; the merge was refused.', retryable: false }, null);
      }
      // The lease must still be ours right before main moves (P6).
      if (held.lost.aborted || !(await this.renewLease(repository.id, token))) throw leaseLost();
      // REQ-30: `aico/checks` success only now, on the exact head GitHub merges.
      await provider.publishStatus({ name: repository.name, sha: head, state: 'success', description: 'quality gate passed' }).catch((error: unknown) => {
        throw providerFatal(error, 'Publishing the check status failed.');
      });
      // From here the merge is the truth (REQ-24): no abort is honoured until it is recorded.
      let mergedSha: string;
      try {
        ({ mergedSha } = await provider.merge({
          name: repository.name,
          number,
          headSha: head,
          squashSha: squash,
          expectedMainSha: main,
          title: pr.title,
          message,
          defaultBranch: repository.defaultBranch,
          workspace: ws,
        }));
      } catch (error) {
        throw providerFatal(error, 'Merging the pull request failed.');
      }
      await this.recordMerge(pr.pullRequestId, repository.id, mergedSha, mergedSha);
      pr.emit('merge.finished', { mergedSha, number, alreadyMerged: false });
      // The merged branch is no longer needed (P7); the pull request row keeps its name.
      await provider.deleteBranch({ name: repository.name, branch: pr.branch, workspace: ws }).catch(() => undefined);
      return { sha: mergedSha, number, branch: pr.branch, diffStats: pr.diffStats, alreadyMerged: false };
    } finally {
      held.stop();
      await this.releaseLease(repository.id, token);
    }
  }
}
