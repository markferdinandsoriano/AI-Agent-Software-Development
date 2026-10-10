import {
  type AgentRunResult,
  type CallRecord,
  estimatePromptTokens,
  MAX_MODEL_CALLS,
  type ModelTransport,
  runAgentTask,
  type TaskHandoff,
  totalTokens,
} from '@aico/agent-runtime';
import { type ArtifactStore, reviewStorageKey, uuidv7 } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import { agentValueLines, redactSecretsDeep, scanSecrets } from '@aico/git-provider';
import { type Logger, runLogger } from '@aico/observability';
import {
  AGENT_OUTPUT_SCHEMAS,
  type AgentRole,
  type DiffStat,
  type EngineerCodeChangeOutput,
  type GateStatus,
  type QaReviewOutput,
  type QualityGate,
  type QualityPolicy,
  type ReviewKind,
  type ReviewVerdict,
  type SecurityReviewOutput,
  type TestCase,
  taskIdempotencyKey,
} from '@aico/shared';
import { checkPostCall, checkPreCall, effectiveDailyLimit, orgLimitReached, runBudgetUsd } from '../budget.ts';
import { lockAgentRow, lockOrganizationRow, lockProject, orgSpentTodayUsd, spentTodayUsd } from '../queue.ts';
import { runtimeEvents, suspendAgent, writeEvents } from '../workflow.ts';
import { isBlocking, isRemediable, type RecordedFinding, reviewFindings, reviewFingerprint, severityCounts } from './defects.ts';
import { capText, type TestEvidence } from './evidence.ts';

/**
 * Security and QA reviews as nested agent runs (Phase 5, ADR 0013). Each review is its own AgentRun of the reviewer
 * agent (`parentRunId` = the coding run, `purpose`, `round`), started and completed in short transactions of its own
 * (no model call inside one), with the reviewer's own pre-call and post-call budget checks and cost records. The model
 * returns findings; the orchestrator computes the verdict, the defects and their transitions.
 */

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

export interface ReviewerPick {
  agentId: string;
}

/** What a review needs from the coding run (all data; nothing here is trusted as an instruction). */
export interface ReviewContext {
  codingRunId: string;
  traceId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  attempt: number;
  pullRequestId: string;
  /** The head under review (PullRequest.reviewedHeadSha). */
  headSha: string;
  round: number;
  policy: QualityPolicy;
  task: { title: string; key: string | null; role: AgentRole; objective: string; acceptanceCriteria: string[] };
  change: EngineerCodeChangeOutput;
  diffStats: DiffStat[];
  diff: string;
  diffTruncated: boolean;
  gates: { gate: QualityGate; status: GateStatus }[];
  testCases: TestCase[];
  testCasesTruncated: boolean;
  testEvidence: TestEvidence | null;
  testLogTail: string | null;
  /** The coding agent's latest `addressed` note per defect (data for the reviewer, REQ-38). */
  addressed: ReadonlyMap<string, { resolution: 'fixed' | 'disputed'; note: string }>;
  exportDir: string;
  trackedFiles: Map<string, number>;
  /** Coding calls of this run not yet recorded (they count against the organization's remaining budget). */
  pendingCostUsd: Prisma.Decimal;
  deadline: number;
  signal: AbortSignal;
  /** True when the abort is the owner's cancel (not a shutdown). */
  ownerCancelled: () => boolean;
  /** True when the abort stopped this review because its sibling review failed (P-2). */
  siblingStopped?: () => boolean;
}

export type ReviewOutcome =
  | { kind: 'done'; reviewId: string; verdict: ReviewVerdict; runId: string }
  | { kind: 'invalid'; reviewId: string; runId: string }
  /** The reviewer or the organization cannot pay for the review: the task is blocked (REQ-41, A-33). */
  | { kind: 'unavailable'; block: 'agent_unavailable' | 'org_budget_exceeded' }
  /** A model, transport or timeout failure of the review call: the coding run fails retryable. */
  | { kind: 'failed' }
  /**
   * P-3: the review prompt exceeds 80% of the reviewer's per-run token limit even with only the changed-file list and
   * no diff. The pull request is at fault, not the reviewer: no model call, no suspension; the coding run fails.
   */
  | { kind: 'too_large' }
  | { kind: 'cancelled' };

export interface ReviewRunnerOptions {
  prisma: PrismaClient;
  artifactStore: ArtifactStore;
  logger: Logger;
  defaultRunBudgetUsd: string;
  defaultDailyLimitUsd: string | null;
  reviewCallTimeoutMs: number;
  /** After a paid nested run commits (REQ-51). */
  enforceOrganizationLimit: (organizationId: string, calls: readonly CallRecord[]) => Promise<unknown>;
}

const PURPOSE: Record<ReviewKind, 'security_review' | 'qa_review'> = { security: 'security_review', qa: 'qa_review' };
/** P-3: the share of the reviewer's maxTokensPerRun the prompt may take (the rest is the output and the file reads). */
export const REVIEW_PROMPT_TOKEN_SHARE = 0.8;
const SCHEMA: Record<ReviewKind, 'security.review' | 'qa.review'> = { security: 'security.review', qa: 'qa.review' };
const SOURCE: Record<ReviewKind, 'security_review' | 'qa_review'> = PURPOSE;

interface StartedReview {
  runId: string;
  agentId: string;
  agentConfigVersionId: string;
  role: AgentRole;
  model: string;
  systemInstructions: string;
  maxTokensPerRun: number | null;
  dailyLimitUsd: string | null;
  budgetUsd: string;
}

export class ReviewRunner {
  constructor(private readonly options: ReviewRunnerOptions) {}

  async run(kind: ReviewKind, reviewer: ReviewerPick, ctx: ReviewContext, transport: ModelTransport): Promise<ReviewOutcome> {
    const start = await this.start(kind, reviewer, ctx, transport.name);
    if ('unavailable' in start) return { kind: 'unavailable', block: start.unavailable };
    const started = start.started;
    const openDefects = await this.openDefects(kind, ctx);
    let handoff = this.handoff(kind, started, ctx, openDefects);
    if (started.maxTokensPerRun !== null) {
      const budget = Math.floor(started.maxTokensPerRun * REVIEW_PROMPT_TOKEN_SHARE);
      const estimate = (h: TaskHandoff) => estimatePromptTokens({ role: started.role, systemInstructions: started.systemInstructions, handoff: h });
      const estimatedTokens = estimate(handoff);
      if (estimatedTokens > budget) {
        // P-3: the pull request is too large for the reviewer, not the reviewer over budget: no suspension. The changed
        // file list stays and the diff shrinks to what fits (the reviewer reads the files in its export).
        const fitted = this.fitDiff(handoff, ctx.diff, budget, estimate);
        if (!fitted) {
          await this.finishTooLarge(kind, started, ctx, { estimatedTokens: estimate(this.withDiff(handoff, '', true)), budget });
          return { kind: 'too_large' };
        }
        handoff = fitted;
      }
    }
    const remaining = ctx.deadline - Date.now();
    const schemaId = SCHEMA[kind];
    const result = await runAgentTask({
      handoff,
      role: started.role,
      systemInstructions: started.systemInstructions,
      model: started.model,
      transport,
      maxBudgetUsd: started.budgetUsd,
      timeoutMs: Math.max(0, Math.min(this.options.reviewCallTimeoutMs * MAX_MODEL_CALLS, remaining)),
      callTimeoutMs: Math.max(0, Math.min(this.options.reviewCallTimeoutMs, remaining)),
      signal: ctx.signal,
      acceptanceContext: {
        review: {
          trackedFiles: ctx.trackedFiles,
          criteriaCount: ctx.task.acceptanceCriteria.length,
          testCaseIds: ctx.testCases.map((c) => c.id),
          openDefectIds: openDefects.map((d) => d.id),
        },
      },
      workspace: { dir: ctx.exportDir, mode: 'read' },
      // S5-4: a review that reproduces a secret value gets the corrective call; after it, the value is masked (complete).
      postValidate: async (output, pv) => {
        const hits = scanSecrets(agentValueLines(output));
        if (hits.length === 0 || pv.lastCall) return { ok: true };
        pv.emit('output.rejected', { callIndex: pv.callIndex, schemaId, issues: hits.map((h) => `secrets: ${h.path}`) });
        return {
          ok: false,
          issues: hits
            .slice(0, 20)
            .map((h) => `secrets: ${h.path.replace(/^agent:/, '')} (line ${h.line} of that text) reproduces a secret value (rule ${h.ruleId}). Cite the file path and line instead; never repeat the value.`),
          failure: { category: 'validation_error', message: 'The review text reproduced a secret value.', retryable: false },
        };
      },
    });
    try {
      return await this.complete(kind, started, ctx, result, openDefects);
    } finally {
      if (result.calls.length > 0) await this.options.enforceOrganizationLimit(ctx.organizationId, result.calls).catch(() => undefined);
    }
  }

  /** The open defects of this pull request for the reviewer's source, with the coder's notes (inert JSON, REQ-38). */
  private async openDefects(kind: ReviewKind, ctx: ReviewContext) {
    return this.options.prisma.defect.findMany({
      where: { organizationId: ctx.organizationId, pullRequestId: ctx.pullRequestId, source: SOURCE[kind], status: 'open' },
      select: { id: true, severity: true, category: true, cwe: true, title: true, description: true, recommendation: true, path: true, line: true, blocking: true, fingerprint: true, round: true },
      orderBy: { id: 'asc' },
    });
  }

  /** Locks project then agent, re-checks the reviewer and both budgets, and opens the nested run (REQ-34). */
  private start(
    kind: ReviewKind,
    reviewer: ReviewerPick,
    ctx: ReviewContext,
    transportName: string,
  ): Promise<{ started: StartedReview } | { unavailable: 'agent_unavailable' | 'org_budget_exceeded' }> {
    const { prisma } = this.options;
    return prisma.$transaction(async (tx) => {
      const orgPeek = await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: { dailyCostLimitUsd: true } });
      if (orgPeek.dailyCostLimitUsd !== null) await lockOrganizationRow(tx, ctx.organizationId);
      await lockProject(tx, ctx.projectId);
      await lockAgentRow(tx, reviewer.agentId);
      const agent = await tx.agent.findFirst({ where: { id: reviewer.agentId, organizationId: ctx.organizationId }, include: { currentConfigVersion: true } });
      const config = agent?.currentConfigVersion ?? null;
      if (!agent || !config || !agent.enabled || agent.archivedAt !== null || agent.suspendedAt !== null) return { unavailable: 'agent_unavailable' as const };
      const orgLimit = orgPeek.dailyCostLimitUsd;
      const orgSpent = orgLimit === null ? null : (await orgSpentTodayUsd(tx, ctx.organizationId)).plus(ctx.pendingCostUsd);
      if (orgLimit !== null && orgSpent !== null && orgLimitReached(orgSpent, orgLimit)) return { unavailable: 'org_budget_exceeded' as const };
      const runBase = {
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        taskId: ctx.taskId,
        agentId: agent.id,
        agentConfigVersionId: config.id,
        attempt: ctx.attempt,
        idempotencyKey: taskIdempotencyKey(ctx.taskId),
        traceId: ctx.traceId,
        model: config.model,
        transport: transportName,
        parentRunId: ctx.codingRunId,
        purpose: PURPOSE[kind],
        round: ctx.round,
      };
      const spent = await spentTodayUsd(tx, ctx.organizationId, agent.id);
      const limit = effectiveDailyLimit(config.dailyCostLimitUsd, this.options.defaultDailyLimitUsd);
      const now = new Date();
      const preBlocked = checkPreCall({ spentTodayUsd: spent, dailyLimitUsd: limit });
      if (preBlocked) {
        const run = await tx.agentRun.create({
          data: { ...runBase, status: 'budget_exceeded', startedAt: now, finishedAt: now, failureMessage: "The reviewer's daily cost limit was already reached; no model call was made.", retryable: false },
        });
        await writeEvents(tx, { organizationId: ctx.organizationId, runId: run.id, traceId: ctx.traceId }, [
          { type: 'budget.blocked', payload: { phase: 'pre', scope: 'agent', reason: preBlocked, spentTodayUsd: spent.toFixed(6), dailyLimitUsd: limit?.toString() ?? null } },
          { type: 'run.finished', payload: { status: 'budget_exceeded', accepted: false, purpose: PURPOSE[kind], round: ctx.round } },
        ]);
        await suspendAgent(tx, { organizationId: ctx.organizationId, agentId: agent.id, reason: preBlocked, runId: run.id, projectId: ctx.projectId });
        return { unavailable: 'agent_unavailable' as const };
      }
      const run = await tx.agentRun.create({ data: { ...runBase, status: 'running', startedAt: now } });
      // The two reviews run in parallel: each may use half of what the organization limit leaves (A-27).
      const budgetUsd = runBudgetUsd({
        spentTodayUsd: spent,
        dailyLimitUsd: config.dailyCostLimitUsd,
        defaultRunBudgetUsd: this.options.defaultRunBudgetUsd,
        defaultDailyLimitUsd: this.options.defaultDailyLimitUsd,
        orgRemainingUsd: orgLimit !== null && orgSpent !== null ? orgLimit.minus(orgSpent).dividedBy(2).toDecimalPlaces(6, Prisma.Decimal.ROUND_DOWN) : null,
      });
      await writeEvents(tx, { organizationId: ctx.organizationId, runId: run.id, traceId: ctx.traceId }, [
        {
          type: 'run.started',
          payload: { attempt: ctx.attempt, agentConfigVersionId: config.id, model: config.model, transport: transportName, maxBudgetUsd: budgetUsd, purpose: PURPOSE[kind], round: ctx.round },
        },
      ]);
      return {
        started: {
          runId: run.id,
          agentId: agent.id,
          agentConfigVersionId: config.id,
          role: agent.role,
          model: config.model,
          systemInstructions: config.systemInstructions,
          maxTokensPerRun: config.maxTokensPerRun,
          dailyLimitUsd: limit?.toString() ?? null,
          budgetUsd,
        },
      };
    }, TX_OPTIONS);
  }

  /** The review handoff (REQ-38): every field is inert JSON data inside `<handoff>`. */
  private handoff(kind: ReviewKind, started: StartedReview, ctx: ReviewContext, openDefects: Awaited<ReturnType<ReviewRunner['openDefects']>>): TaskHandoff {
    const schemaId = SCHEMA[kind];
    const requiredInputs: Record<string, unknown> = {
      task: { title: ctx.task.title, key: ctx.task.key, role: ctx.task.role },
      change: { summary: ctx.change.summary, approach: ctx.change.approach, testsAdded: ctx.change.testsAdded, followUps: ctx.change.followUps },
      changedFiles: ctx.diffStats.map((d) => ({ path: d.path, change: d.change, additions: d.additions, deletions: d.deletions, binary: d.binary })),
      diff: ctx.diff,
      diffTruncated: ctx.diffTruncated,
      gates: ctx.gates,
      round: ctx.round,
      openDefects: openDefects.map((d) => ({
        id: d.id,
        severity: d.severity,
        category: d.category,
        cwe: d.cwe,
        title: d.title,
        description: d.description,
        recommendation: d.recommendation,
        path: d.path,
        line: d.line,
        round: d.round,
        addressed: ctx.addressed.get(d.id) ?? null,
      })),
    };
    if (kind === 'qa') {
      requiredInputs.testCases = ctx.testCases;
      requiredInputs.testCasesTruncated = ctx.testCasesTruncated;
      if (ctx.testEvidence) requiredInputs.testResults = ctx.testEvidence;
      else if (ctx.testLogTail) requiredInputs.testLogTail = ctx.testLogTail;
    }
    return {
      handoffId: started.runId,
      organizationId: ctx.organizationId,
      projectId: ctx.projectId,
      taskId: ctx.taskId,
      fromAgentId: null,
      toAgentId: started.agentId,
      agentConfigVersionId: started.agentConfigVersionId,
      objective: ctx.task.objective,
      context: { summary: `${kind === 'security' ? 'Security' : 'QA'} review, round ${ctx.round}, of the change for "${ctx.task.title}".`, artifactRefs: [] },
      requiredInputs,
      expectedOutput: { schemaId, schemaVersion: AGENT_OUTPUT_SCHEMAS[schemaId].version },
      acceptanceCriteria: ctx.task.acceptanceCriteria,
      limits: { maxIterations: MAX_MODEL_CALLS, timeoutSeconds: Math.round(this.options.reviewCallTimeoutMs / 1000), maxTokens: started.maxTokensPerRun, maxCostUsd: started.budgetUsd },
      idempotencyKey: taskIdempotencyKey(ctx.taskId),
    };
  }

  /** The handoff with another diff (and its truncation flag). */
  private withDiff(handoff: TaskHandoff, diff: string, truncated: boolean): TaskHandoff {
    return { ...handoff, requiredInputs: { ...handoff.requiredInputs, diff, diffTruncated: truncated } };
  }

  /**
   * P-3: the largest prefix of the diff (by bytes, at a character boundary) whose prompt fits `budget` tokens; null when even no
   * diff does not fit. Binary search over the byte length: about 17 estimates for the 128 KB review diff.
   */
  private fitDiff(handoff: TaskHandoff, diff: string, budget: number, estimate: (h: TaskHandoff) => number): TaskHandoff | null {
    const empty = this.withDiff(handoff, '', true);
    if (estimate(empty) > budget) return null;
    let low = 0;
    let high = Buffer.byteLength(diff, 'utf8');
    let best = empty;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const capped = capText(diff, mid);
      const candidate = this.withDiff(handoff, capped.text, true);
      if (estimate(candidate) <= budget) {
        best = candidate;
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    return best;
  }

  /** P-3: the review is not run because the pull request is too large for the reviewer; the reviewer is not suspended. */
  private async finishTooLarge(kind: ReviewKind, started: StartedReview, ctx: ReviewContext, preflight: { estimatedTokens: number; budget: number }): Promise<void> {
    await this.options.prisma.$transaction(async (tx) => {
      await lockProject(tx, ctx.projectId);
      await tx.agentRun.update({
        where: { id: started.runId },
        data: {
          status: 'failed',
          finishedAt: new Date(),
          failureCategory: 'validation_error',
          failureMessage: `The review prompt is about ${preflight.estimatedTokens} tokens even with only the changed-file list, over ${preflight.budget} (80% of the reviewer's limit of ${started.maxTokensPerRun} per run); no model call was made. The pull request is too large to review.`,
          retryable: false,
        },
      });
      await writeEvents(tx, { organizationId: ctx.organizationId, runId: started.runId, traceId: ctx.traceId }, [
        { type: 'run.finished', payload: { status: 'failed', accepted: false, purpose: PURPOSE[kind], round: ctx.round, reason: 'prompt_too_large', estimatedTokens: preflight.estimatedTokens, maxTokensPerRun: started.maxTokensPerRun } },
      ]);
    }, TX_OPTIONS);
  }

  /**
   * One short completion transaction (REQ-34): cost records, events, the reviewer's post-call check (suspension), the
   * run status, the review row and the defect writes. The document is stored before its row (an orphan on failure).
   */
  private async complete(
    kind: ReviewKind,
    started: StartedReview,
    ctx: ReviewContext,
    result: AgentRunResult,
    openDefects: Awaited<ReturnType<ReviewRunner['openDefects']>>,
  ): Promise<ReviewOutcome> {
    const { prisma } = this.options;
    const log = runLogger(this.options.logger, { organizationId: ctx.organizationId, runId: started.runId, traceId: ctx.traceId });
    const reviewId = uuidv7();
    const source = SOURCE[kind];
    // The validated output, its findings (with synthesized ones), and which defect each becomes (decided here: only this
    // reviewer writes this source's defects of this pull request).
    let plan: {
      output: SecurityReviewOutput | QaReviewOutput;
      findings: (RecordedFinding & { defectId: string; isNew: boolean; fingerprint: string })[];
      fixedIds: string[];
      verdict: ReviewVerdict;
      document: { key: string; sha256: string; size: number };
    } | null = null;
    // S5-4: a secret value still in the corrected output (or in the runtime events' output previews) is masked before
    // anything is stored: the review document, the review row's summary, the defects and the events.
    const redactedOutput = result.status === 'succeeded' ? redactSecretsDeep(result.output) : null;
    const redactedEvents = redactSecretsDeep(result.events);
    if ((redactedOutput?.count ?? 0) + redactedEvents.count > 0) log.warn({ reviewId, redacted: (redactedOutput?.count ?? 0) + redactedEvents.count }, 'Secret values were masked in a review');
    if (result.status === 'succeeded') {
      const output = redactedOutput?.value as SecurityReviewOutput | QaReviewOutput;
      const byFingerprint = new Map(openDefects.map((d) => [d.fingerprint, d.id]));
      const findings = reviewFindings(kind, output, ctx.task.acceptanceCriteria).map((finding) => {
        const fingerprint = reviewFingerprint({ source, category: finding.category, path: finding.path, cwe: finding.cwe, title: finding.title });
        const existing = byFingerprint.get(fingerprint);
        const defectId = existing ?? uuidv7();
        if (!existing) byFingerprint.set(fingerprint, defectId);
        return { ...finding, fingerprint, defectId, isNew: !existing };
      });
      const fixedIds = output.previousDefects.filter((d) => d.status === 'fixed').map((d) => d.defectId);
      const stillBlocking =
        openDefects.some((d) => d.blocking && !fixedIds.includes(d.id)) || findings.some((f) => f.isNew && isBlocking(f.severity, ctx.policy.blockSeverity));
      const verdict: ReviewVerdict = stillBlocking ? 'changes_requested' : 'passed';
      const doc = {
        kind,
        output,
        findingDefects: findings.map((f) => ({ findingId: f.findingId, defectId: f.defectId, synthesized: f.synthesized, criterionIndex: f.criterionIndex })),
      };
      const key = reviewStorageKey({ organizationId: ctx.organizationId, projectId: ctx.projectId, reviewId });
      try {
        const stored = await this.options.artifactStore.put(key, Buffer.from(JSON.stringify(doc), 'utf8'));
        plan = { output, findings, fixedIds, verdict, document: { key, sha256: stored.sha256, size: stored.size } };
      } catch {
        log.error({ reviewId }, 'Could not store the review document');
      }
    }
    return prisma.$transaction(async (tx): Promise<ReviewOutcome> => {
      await lockProject(tx, ctx.projectId);
      const eventCtx = { organizationId: ctx.organizationId, runId: started.runId, traceId: ctx.traceId };
      if (result.calls.length > 0) {
        await tx.costRecord.createMany({
          data: result.calls.map((call) => ({
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            taskId: ctx.taskId,
            runId: started.runId,
            agentId: started.agentId,
            agentConfigVersionId: started.agentConfigVersionId,
            model: call.model,
            transport: call.transport,
            inputTokens: call.usage.inputTokens,
            outputTokens: call.usage.outputTokens,
            cacheReadTokens: call.usage.cacheReadTokens,
            cacheWriteTokens: call.usage.cacheWriteTokens,
            costUsd: call.costUsd,
            costSource: call.costSource,
          })),
        });
      }
      await writeEvents(tx, eventCtx, runtimeEvents(redactedEvents.value));
      const finish = async (data: Prisma.AgentRunUpdateInput, payload: Record<string, unknown>) => {
        await tx.agentRun.update({ where: { id: started.runId }, data: { finishedAt: new Date(), costUnknown: result.costUnknown, ...data } });
        await writeEvents(tx, eventCtx, [{ type: 'run.finished', payload: { purpose: PURPOSE[kind], round: ctx.round, ...payload } }]);
      };
      // The reviewer's own post-call check (REQ-51): the reviewer is suspended, never the coder.
      let budgetReason: ReturnType<typeof checkPostCall> = null;
      if (result.calls.length > 0) {
        const runTokens = result.calls.reduce((sum, call) => sum + totalTokens(call.usage), 0);
        const spent = await spentTodayUsd(tx, ctx.organizationId, started.agentId);
        budgetReason = checkPostCall({
          runTokens,
          maxTokensPerRun: started.maxTokensPerRun,
          spentTodayUsd: spent,
          dailyLimitUsd: started.dailyLimitUsd === null ? null : new Prisma.Decimal(started.dailyLimitUsd),
        });
        if (budgetReason) {
          await writeEvents(tx, eventCtx, [
            { type: 'budget.blocked', payload: { phase: 'post', scope: 'agent', reason: budgetReason, runTokens, maxTokensPerRun: started.maxTokensPerRun, spentTodayUsd: spent.toFixed(6), dailyLimitUsd: started.dailyLimitUsd } },
          ]);
          await suspendAgent(tx, { organizationId: ctx.organizationId, agentId: started.agentId, reason: budgetReason, runId: started.runId, projectId: ctx.projectId });
        }
      }
      if (result.status === 'cancelled') {
        const owner = ctx.ownerCancelled();
        const sibling = !owner && (ctx.siblingStopped?.() ?? false);
        const message = owner ? 'The project was cancelled during the review.' : sibling ? 'Stopped because the other review of this round failed.' : 'The worker stopped during the review.';
        await finish(
          { status: 'cancelled', failureCategory: owner ? 'cancelled_by_owner' : null, failureMessage: message, retryable: !owner },
          { status: 'cancelled', accepted: false, cancelledByOwner: owner, ...(sibling ? { siblingFailed: true } : {}) },
        );
        return { kind: 'cancelled' };
      }
      if (budgetReason) {
        await finish(
          { status: 'budget_exceeded', failureMessage: 'The review pushed the reviewer over its budget; its output was not used.', retryable: false },
          { status: 'budget_exceeded', accepted: false },
        );
        return { kind: 'unavailable', block: 'agent_unavailable' };
      }
      if (result.status !== 'succeeded') {
        const failure = result.failure ?? { category: 'model_error' as const, message: 'The review failed.', retryable: true };
        await finish(
          { status: result.status === 'timed_out' ? 'timed_out' : 'failed', failureCategory: failure.category, failureMessage: failure.message, retryable: failure.retryable },
          { status: result.status, failureCategory: failure.category, accepted: false },
        );
        if (failure.category === 'validation_error') {
          // A-15, A-7: an error row (no document); the coding run fails review_invalid.
          await tx.pullRequestReview.create({
            data: {
              id: reviewId,
              organizationId: ctx.organizationId,
              projectId: ctx.projectId,
              pullRequestId: ctx.pullRequestId,
              runId: started.runId,
              parentRunId: ctx.codingRunId,
              kind,
              round: ctx.round,
              headSha: ctx.headSha,
              verdict: 'error',
              counts: severityCounts([]),
              summary: '',
            },
          });
          return { kind: 'invalid', reviewId, runId: started.runId };
        }
        return { kind: 'failed' };
      }
      if (!plan) {
        await finish({ status: 'failed', failureCategory: 'storage_error', failureMessage: 'The review could not be saved.', retryable: true }, { status: 'failed', accepted: false });
        return { kind: 'failed' };
      }
      await finish({ status: 'succeeded' }, { status: 'succeeded', accepted: true });
      const counts = severityCounts(plan.findings.map((f) => f.severity));
      await tx.pullRequestReview.create({
        data: {
          id: reviewId,
          organizationId: ctx.organizationId,
          projectId: ctx.projectId,
          pullRequestId: ctx.pullRequestId,
          runId: started.runId,
          parentRunId: ctx.codingRunId,
          kind,
          round: ctx.round,
          headSha: ctx.headSha,
          verdict: plan.verdict,
          counts,
          documentKey: plan.document.key,
          documentSha256: plan.document.sha256,
          documentSizeBytes: plan.document.size,
          summary: plan.output.summary.slice(0, 500),
        },
      });
      const repository = await tx.pullRequest.findUniqueOrThrow({ where: { id: ctx.pullRequestId }, select: { repositoryId: true } });
      const created = plan.findings.filter((f) => f.isNew);
      if (created.length > 0) {
        await tx.defect.createMany({
          data: created.map((f) => ({
            id: f.defectId,
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            repositoryId: repository.repositoryId,
            taskId: ctx.taskId,
            pullRequestId: ctx.pullRequestId,
            runId: started.runId,
            reviewId,
            source,
            severity: f.severity,
            category: f.category,
            cwe: f.cwe,
            title: f.title,
            description: f.description,
            recommendation: f.recommendation,
            path: f.path,
            line: f.line,
            fingerprint: f.fingerprint,
            blocking: isBlocking(f.severity, ctx.policy.blockSeverity),
            remediable: isRemediable({ source, category: f.category, path: f.path }),
            round: ctx.round,
            findingId: f.findingId,
          })),
        });
      }
      let fixed = 0;
      if (plan.fixedIds.length > 0) {
        // Conditional on `open` (REQ-43); only defects of this pull request and source were offered.
        const { count } = await tx.defect.updateMany({
          where: { id: { in: plan.fixedIds }, pullRequestId: ctx.pullRequestId, source, status: 'open' },
          data: { status: 'fixed', resolvedAt: new Date(), resolvedByRunId: started.runId },
        });
        fixed = count;
      }
      const codingCtx = { organizationId: ctx.organizationId, runId: ctx.codingRunId, traceId: ctx.traceId };
      await writeEvents(tx, codingCtx, [
        { type: 'review.finished', payload: { reviewId, reviewRunId: started.runId, purpose: PURPOSE[kind], round: ctx.round, verdict: plan.verdict, counts } },
        { type: 'defects.recorded', payload: { reviewId, purpose: PURPOSE[kind], round: ctx.round, defectCount: created.length, fixedCount: fixed } },
      ]);
      return { kind: 'done', reviewId, verdict: plan.verdict, runId: started.runId };
    }, TX_OPTIONS);
  }
}
