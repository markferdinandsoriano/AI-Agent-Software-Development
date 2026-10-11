import { type AgentRunResult, type CallRecord, estimatePromptTokens, MAX_MODEL_CALLS, type ModelTransport, runAgentTask, type TaskHandoff, totalTokens } from '@aico/agent-runtime';
import { type ArtifactStore, phase6StorageKey, uuidv7 } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import { agentValueLines, redactSecretsDeep, scanSecrets } from '@aico/git-provider';
import { type Logger, runLogger } from '@aico/observability';
import {
  AGENT_OUTPUT_SCHEMAS,
  type AgentRole,
  missingVerificationTitle,
  type QaReleaseVerificationOutput,
  type ReleaseReviewKind,
  type ReviewVerdict,
  type SecurityReleaseReviewOutput,
  type Severity,
  taskIdempotencyKey,
} from '@aico/shared';
import { checkPostCall, checkPreCall, effectiveDailyLimit, orgLimitReached, runBudgetUsd } from '../budget.ts';
import { describeError } from '../describe-error.ts';
import { isBlocking, isRemediable, reviewFingerprint, severityCounts } from '../quality/defects.ts';
import { lockAgentRow, lockOrganizationRow, lockProject, orgSpentTodayUsd, spentTodayUsd } from '../queue.ts';
import { runtimeEvents, suspendAgent, writeEvents } from '../workflow.ts';

/**
 * Phase 6 release reviews (ADR 0016, REQ-53–REQ-58): the security release review and the QA release verification as
 * nested runs of the release run (`parentRunId`, `purpose`, `round` = the candidate number), each with its reviewer's
 * own pre-call and post-call budget checks and cost records, read-only tools in a clean export of the release commit,
 * schema and reference checks with one corrective call, and the secret scan of outputs. The model reports findings;
 * the orchestrator decides the verdict and the release defects.
 */

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
/** P-3: the share of the reviewer's maxTokensPerRun the prompt may take. */
export const RELEASE_REVIEW_PROMPT_SHARE = 0.8;
/** REQ-56: each review's inputs are capped (a truncation marker is set). */
export const RELEASE_REVIEW_INPUTS_MAX_BYTES = 128 * 1024;

const PURPOSE = { security_readiness: 'release_security_review', qa_verification: 'release_qa_verification' } as const;
const SCHEMA = { security_readiness: 'security.release_review', qa_verification: 'qa.release_verification' } as const;
const SOURCE = PURPOSE;
export const REVIEWER_ROLE: Record<ReleaseReviewKind, 'SECURITY' | 'QA'> = { security_readiness: 'SECURITY', qa_verification: 'QA' };

export interface ReleaseReviewContext {
  releaseRunId: string;
  traceId: string;
  organizationId: string;
  projectId: string;
  repositoryId: string;
  taskId: string;
  attempt: number;
  releaseId: string;
  candidate: number;
  /** The release cycle's candidates (their open defects of the reviewer's source are sent and settled). */
  cycleReleaseIds: string[];
  blockSeverity: Severity;
  objective: string;
  exportDir: string;
  trackedFiles: Map<string, number>;
  /** Inert JSON inputs (common, then per kind). */
  inputs: Record<string, unknown>;
  kindInputs: Record<ReleaseReviewKind, Record<string, unknown>>;
  reference: { traceIds: string[]; mustIds: string[]; mustStatements: Map<string, string>; smokeTests: string[]; testCaseIds: string[] };
  reviewCallTimeoutMs: number;
  deadline: number;
  signal: AbortSignal;
  ownerCancelled: () => boolean;
  siblingStopped?: () => boolean;
}

export type ReleaseReviewOutcome =
  | { kind: 'done'; reviewId: string; verdict: ReviewVerdict }
  | { kind: 'invalid'; reviewId: string }
  | { kind: 'unavailable'; block: 'agent_unavailable' | 'org_budget_exceeded' }
  | { kind: 'failed' }
  | { kind: 'too_large' }
  | { kind: 'cancelled' };

interface Started {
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

interface Finding {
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
}

/** Truncates the largest arrays of an inputs object until its JSON fits `maxBytes` (REQ-56); sets `inputsTruncated`. */
export function capInputs(inputs: Record<string, unknown>, maxBytes: number): Record<string, unknown> {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (size(inputs) <= maxBytes) return inputs;
  const out: Record<string, unknown> = { ...inputs, inputsTruncated: true };
  for (let round = 0; round < 40 && size(out) > maxBytes; round++) {
    const largest = Object.entries(out)
      .filter(([, value]) => Array.isArray(value) && value.length > 0)
      .sort((a, b) => size(b[1]) - size(a[1]))[0];
    if (!largest) break;
    const list = largest[1] as unknown[];
    out[largest[0]] = list.slice(0, Math.floor(list.length / 2));
  }
  if (size(out) > maxBytes) {
    for (const [key, value] of Object.entries(out)) if (typeof value === 'string' && value.length > 1000) out[key] = `${value.slice(0, 1000)}…[truncated]`;
  }
  return out;
}

export class ReleaseReviewRunner {
  constructor(
    private readonly options: {
      prisma: PrismaClient;
      artifactStore: ArtifactStore;
      logger: Logger;
      defaultRunBudgetUsd: string;
      defaultDailyLimitUsd: string | null;
      enforceOrganizationLimit: (organizationId: string, calls: readonly CallRecord[]) => Promise<unknown>;
    },
  ) {}

  /** Records a review the policy snapshot turned off (REQ-58): `skipped`, no run, no document. */
  async skip(kind: ReleaseReviewKind, ctx: Pick<ReleaseReviewContext, 'organizationId' | 'projectId' | 'releaseId' | 'releaseRunId' | 'candidate'>): Promise<string> {
    const id = uuidv7();
    await this.options.prisma.releaseReview.create({
      data: {
        id,
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        releaseId: ctx.releaseId,
        parentRunId: ctx.releaseRunId,
        kind,
        candidate: ctx.candidate,
        verdict: 'skipped',
        counts: severityCounts([]),
        summary: '',
        skipReason: 'policy_off',
      },
    });
    return id;
  }

  private openDefects(kind: ReleaseReviewKind, ctx: ReleaseReviewContext) {
    return this.options.prisma.defect.findMany({
      where: { organizationId: ctx.organizationId, releaseId: { in: ctx.cycleReleaseIds }, source: SOURCE[kind], status: 'open' },
      select: { id: true, severity: true, category: true, cwe: true, title: true, description: true, recommendation: true, path: true, line: true, blocking: true, fingerprint: true },
      orderBy: { id: 'asc' },
    });
  }

  async run(kind: ReleaseReviewKind, reviewer: { agentId: string }, ctx: ReleaseReviewContext, transport: ModelTransport): Promise<ReleaseReviewOutcome> {
    const start = await this.start(kind, reviewer, ctx, transport.name);
    if ('unavailable' in start) return { kind: 'unavailable', block: start.unavailable };
    const started = start.started;
    const openDefects = await this.openDefects(kind, ctx);
    const schemaId = SCHEMA[kind];
    const inputs = capInputs(
      {
        ...ctx.inputs,
        ...ctx.kindInputs[kind],
        candidate: ctx.candidate,
        openDefects: openDefects.map((d) => ({ id: d.id, severity: d.severity, category: d.category, title: d.title, description: d.description, path: d.path, line: d.line })),
      },
      RELEASE_REVIEW_INPUTS_MAX_BYTES,
    );
    const handoff: TaskHandoff = {
      handoffId: started.runId,
      organizationId: ctx.organizationId,
      projectId: ctx.projectId,
      taskId: ctx.taskId,
      fromAgentId: null,
      toAgentId: started.agentId,
      agentConfigVersionId: started.agentConfigVersionId,
      objective: ctx.objective,
      context: { summary: `${kind === 'security_readiness' ? 'Security release review' : 'QA release verification'} of candidate ${ctx.candidate}.`, artifactRefs: [] },
      requiredInputs: inputs,
      expectedOutput: { schemaId, schemaVersion: AGENT_OUTPUT_SCHEMAS[schemaId].version },
      acceptanceCriteria: [],
      limits: { maxIterations: MAX_MODEL_CALLS, timeoutSeconds: Math.round(ctx.reviewCallTimeoutMs / 1000), maxTokens: started.maxTokensPerRun, maxCostUsd: started.budgetUsd },
      idempotencyKey: taskIdempotencyKey(ctx.taskId),
    };
    if (started.maxTokensPerRun !== null) {
      const estimatedTokens = estimatePromptTokens({ role: started.role, systemInstructions: started.systemInstructions, handoff });
      const budget = Math.floor(started.maxTokensPerRun * RELEASE_REVIEW_PROMPT_SHARE);
      if (estimatedTokens > budget) {
        await this.finishWithoutCall(started, ctx, kind, `The review prompt is about ${estimatedTokens} tokens, over ${budget} (80% of the reviewer's limit); no model call was made.`, {
          reason: 'prompt_too_large',
          estimatedTokens,
        });
        return { kind: 'too_large' };
      }
    }
    const remaining = ctx.deadline - Date.now();
    const result = await runAgentTask({
      handoff,
      role: started.role,
      systemInstructions: started.systemInstructions,
      model: started.model,
      transport,
      maxBudgetUsd: started.budgetUsd,
      timeoutMs: Math.max(0, Math.min(ctx.reviewCallTimeoutMs * MAX_MODEL_CALLS, remaining)),
      callTimeoutMs: Math.max(0, Math.min(ctx.reviewCallTimeoutMs, remaining)),
      signal: ctx.signal,
      acceptanceContext: {
        releaseReview: {
          trackedFiles: ctx.trackedFiles,
          traceIds: ctx.reference.traceIds,
          mustIds: kind === 'qa_verification' ? ctx.reference.mustIds : [],
          smokeTests: ctx.reference.smokeTests,
          testCaseIds: ctx.reference.testCaseIds,
          openDefectIds: openDefects.map((d) => d.id),
        },
      },
      workspace: { dir: ctx.exportDir, mode: 'read' },
      postValidate: async (output, pv) => {
        const hits = scanSecrets(agentValueLines(output));
        if (hits.length === 0 || pv.lastCall) return { ok: true };
        pv.emit('output.rejected', { callIndex: pv.callIndex, schemaId, issues: hits.map((h) => `secrets: ${h.path}`) });
        return {
          ok: false,
          issues: hits.slice(0, 20).map((h) => `secrets: ${h.path.replace(/^agent:/, '')} (line ${h.line} of that text) reproduces a secret value (rule ${h.ruleId}). Cite the file path and line instead; never repeat the value.`),
          failure: { category: 'validation_error', message: 'The review text reproduced a secret value.', retryable: false },
        };
      },
    });
    try {
      return await this.complete(kind, started, ctx, result, openDefects);
    } finally {
      if (result.calls.length > 0) {
        await this.options.enforceOrganizationLimit(ctx.organizationId, result.calls).catch((error: unknown) =>
          runLogger(this.options.logger, { organizationId: ctx.organizationId, runId: started.runId, traceId: ctx.traceId }).warn({ error: describeError(error) }, 'Could not enforce the organization cost limit after a release review'),
        );
      }
    }
  }

  private start(kind: ReleaseReviewKind, reviewer: { agentId: string }, ctx: ReleaseReviewContext, transportName: string): Promise<{ started: Started } | { unavailable: 'agent_unavailable' | 'org_budget_exceeded' }> {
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
      const orgSpent = orgLimit === null ? null : await orgSpentTodayUsd(tx, ctx.organizationId);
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
        parentRunId: ctx.releaseRunId,
        purpose: PURPOSE[kind],
        round: ctx.candidate,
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
          { type: 'run.finished', payload: { status: 'budget_exceeded', accepted: false, purpose: PURPOSE[kind], round: ctx.candidate } },
        ]);
        await suspendAgent(tx, { organizationId: ctx.organizationId, agentId: agent.id, reason: preBlocked, runId: run.id, projectId: ctx.projectId });
        return { unavailable: 'agent_unavailable' as const };
      }
      const run = await tx.agentRun.create({ data: { ...runBase, status: 'running', startedAt: now } });
      const budgetUsd = runBudgetUsd({
        spentTodayUsd: spent,
        dailyLimitUsd: config.dailyCostLimitUsd,
        defaultRunBudgetUsd: this.options.defaultRunBudgetUsd,
        defaultDailyLimitUsd: this.options.defaultDailyLimitUsd,
        orgRemainingUsd: orgLimit !== null && orgSpent !== null ? orgLimit.minus(orgSpent).dividedBy(2).toDecimalPlaces(6, Prisma.Decimal.ROUND_DOWN) : null,
      });
      await writeEvents(tx, { organizationId: ctx.organizationId, runId: run.id, traceId: ctx.traceId }, [
        { type: 'run.started', payload: { attempt: ctx.attempt, agentConfigVersionId: config.id, model: config.model, transport: transportName, maxBudgetUsd: budgetUsd, purpose: PURPOSE[kind], round: ctx.candidate } },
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

  private async finishWithoutCall(started: Started, ctx: ReleaseReviewContext, kind: ReleaseReviewKind, message: string, payload: Record<string, unknown>): Promise<void> {
    await this.options.prisma.$transaction(async (tx) => {
      await lockProject(tx, ctx.projectId);
      await tx.agentRun.update({ where: { id: started.runId }, data: { status: 'failed', finishedAt: new Date(), failureCategory: 'validation_error', failureMessage: message, retryable: false } });
      await writeEvents(tx, { organizationId: ctx.organizationId, runId: started.runId, traceId: ctx.traceId }, [
        { type: 'run.finished', payload: { status: 'failed', accepted: false, purpose: PURPOSE[kind], round: ctx.candidate, ...payload } },
      ]);
    }, TX_OPTIONS);
  }

  /** The findings a release review reports, plus a `high` missing-verification finding per `must` id not_verified (REQ-59). */
  private findings(kind: ReleaseReviewKind, output: SecurityReleaseReviewOutput | QaReleaseVerificationOutput, ctx: ReleaseReviewContext): Finding[] {
    const own: Finding[] = output.findings.map((f) => ({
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
    }));
    if (kind !== 'qa_verification') return own;
    const must = new Set(ctx.reference.mustIds);
    const synthesized = (output as QaReleaseVerificationOutput).criteria
      .filter((c) => c.status === 'not_verified' && must.has(c.traceId))
      .map(
        (c): Finding => ({
          findingId: c.traceId,
          severity: 'high',
          category: 'missing_verification',
          cwe: null,
          title: missingVerificationTitle(c.traceId),
          description: `${c.traceId}: ${ctx.reference.mustStatements.get(c.traceId) ?? ''}`.slice(0, 2000),
          recommendation: 'Add a test (unit or smoke) that verifies this requirement, or make the release meet it.',
          path: null,
          line: null,
          synthesized: true,
        }),
      );
    return [...own, ...synthesized];
  }

  private async complete(
    kind: ReleaseReviewKind,
    started: Started,
    ctx: ReleaseReviewContext,
    result: AgentRunResult,
    openDefects: Awaited<ReturnType<ReleaseReviewRunner['openDefects']>>,
  ): Promise<ReleaseReviewOutcome> {
    const { prisma } = this.options;
    const log = runLogger(this.options.logger, { organizationId: ctx.organizationId, runId: started.runId, traceId: ctx.traceId });
    const reviewId = uuidv7();
    const source = SOURCE[kind];
    const redactedOutput = result.status === 'succeeded' ? redactSecretsDeep(result.output) : null;
    const redactedEvents = redactSecretsDeep(result.events);
    let plan: { output: SecurityReleaseReviewOutput | QaReleaseVerificationOutput; created: (Finding & { defectId: string; fingerprint: string })[]; fixedIds: string[]; verdict: ReviewVerdict; findingDefects: { findingId: string; defectId: string; synthesized: boolean }[]; document: { key: string; sha256: string; size: number }; counts: Record<Severity, number> } | null = null;
    if (result.status === 'succeeded') {
      const output = redactedOutput?.value as SecurityReleaseReviewOutput | QaReleaseVerificationOutput;
      const byFingerprint = new Map(openDefects.map((d) => [d.fingerprint, d.id]));
      const findings = this.findings(kind, output, ctx).map((f) => ({ ...f, fingerprint: reviewFingerprint({ source, category: f.category, path: f.path, cwe: f.cwe, title: f.title }) }));
      const reReported = new Set(findings.flatMap((f) => (byFingerprint.has(f.fingerprint) ? [byFingerprint.get(f.fingerprint) as string] : [])));
      // A-28: only blocking findings become release defects; the others stay in the document.
      const created = findings
        .filter((f) => !byFingerprint.has(f.fingerprint) && isBlocking(f.severity, ctx.blockSeverity))
        .filter((f, i, all) => all.findIndex((o) => o.fingerprint === f.fingerprint) === i)
        .map((f) => ({ ...f, defectId: uuidv7() }));
      const fixedIds = output.previousDefects.filter((d) => d.status === 'fixed' && !reReported.has(d.defectId)).map((d) => d.defectId);
      const stillBlocking = openDefects.some((d) => d.blocking && !fixedIds.includes(d.id)) || created.length > 0;
      const findingDefects = findings.flatMap((f) => {
        const defectId = byFingerprint.get(f.fingerprint) ?? created.find((c) => c.fingerprint === f.fingerprint)?.defectId;
        return defectId ? [{ findingId: f.findingId, defectId, synthesized: f.synthesized }] : [];
      });
      const doc = { kind, output, findingDefects };
      const key = phase6StorageKey('release-review', { organizationId: ctx.organizationId, projectId: ctx.projectId, id: reviewId });
      try {
        const stored = await this.options.artifactStore.put(key, Buffer.from(JSON.stringify(doc), 'utf8'));
        plan = { output, created, fixedIds, verdict: stillBlocking ? 'changes_requested' : 'passed', findingDefects, document: { key, sha256: stored.sha256, size: stored.size }, counts: severityCounts(findings.map((f) => f.severity)) };
      } catch {
        log.error({ reviewId }, 'Could not store the release review document');
      }
    }
    return prisma.$transaction(async (tx): Promise<ReleaseReviewOutcome> => {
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
        await writeEvents(tx, eventCtx, [{ type: 'run.finished', payload: { purpose: PURPOSE[kind], round: ctx.candidate, ...payload } }]);
      };
      let budgetReason: ReturnType<typeof checkPostCall> = null;
      if (result.calls.length > 0) {
        const runTokens = result.calls.reduce((sum, call) => sum + totalTokens(call.usage), 0);
        const spent = await spentTodayUsd(tx, ctx.organizationId, started.agentId);
        budgetReason = checkPostCall({ runTokens, maxTokensPerRun: started.maxTokensPerRun, spentTodayUsd: spent, dailyLimitUsd: started.dailyLimitUsd === null ? null : new Prisma.Decimal(started.dailyLimitUsd) });
        if (budgetReason) {
          await writeEvents(tx, eventCtx, [{ type: 'budget.blocked', payload: { phase: 'post', scope: 'agent', reason: budgetReason, runTokens, maxTokensPerRun: started.maxTokensPerRun, spentTodayUsd: spent.toFixed(6), dailyLimitUsd: started.dailyLimitUsd } }]);
          await suspendAgent(tx, { organizationId: ctx.organizationId, agentId: started.agentId, reason: budgetReason, runId: started.runId, projectId: ctx.projectId });
        }
      }
      if (result.status === 'cancelled') {
        const owner = ctx.ownerCancelled();
        const sibling = !owner && (ctx.siblingStopped?.() ?? false);
        await finish(
          { status: 'cancelled', failureCategory: owner ? 'cancelled_by_owner' : null, failureMessage: owner ? 'The project was cancelled during the review.' : sibling ? 'Stopped because the other release review failed.' : 'The worker stopped during the review.', retryable: !owner },
          { status: 'cancelled', accepted: false, cancelledByOwner: owner },
        );
        return { kind: 'cancelled' };
      }
      if (budgetReason) {
        await finish({ status: 'budget_exceeded', failureMessage: 'The review pushed the reviewer over its budget; its output was not used.', retryable: false }, { status: 'budget_exceeded', accepted: false });
        return { kind: 'unavailable', block: 'agent_unavailable' };
      }
      if (result.status !== 'succeeded') {
        const failure = result.failure ?? { category: 'model_error' as const, message: 'The review failed.', retryable: true };
        await finish({ status: result.status === 'timed_out' ? 'timed_out' : 'failed', failureCategory: failure.category, failureMessage: failure.message, retryable: failure.retryable }, { status: result.status, failureCategory: failure.category, accepted: false });
        if (failure.category === 'validation_error') {
          await tx.releaseReview.create({
            data: { id: reviewId, organizationId: ctx.organizationId, projectId: ctx.projectId, releaseId: ctx.releaseId, runId: started.runId, parentRunId: ctx.releaseRunId, kind, candidate: ctx.candidate, verdict: 'error', counts: severityCounts([]), summary: '' },
          });
          return { kind: 'invalid', reviewId };
        }
        return { kind: 'failed' };
      }
      if (!plan) {
        await finish({ status: 'failed', failureCategory: 'storage_error', failureMessage: 'The review could not be saved.', retryable: true }, { status: 'failed', accepted: false });
        return { kind: 'failed' };
      }
      await finish({ status: 'succeeded' }, { status: 'succeeded', accepted: true });
      await tx.releaseReview.create({
        data: {
          id: reviewId,
          organizationId: ctx.organizationId,
          projectId: ctx.projectId,
          releaseId: ctx.releaseId,
          runId: started.runId,
          parentRunId: ctx.releaseRunId,
          kind,
          candidate: ctx.candidate,
          verdict: plan.verdict,
          counts: plan.counts,
          documentKey: plan.document.key,
          documentSha256: plan.document.sha256,
          documentSizeBytes: plan.document.size,
          summary: plan.output.summary.slice(0, 500),
        },
      });
      if (plan.created.length > 0) {
        await tx.defect.createMany({
          data: plan.created.map((f) => ({
            id: f.defectId,
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            repositoryId: ctx.repositoryId,
            taskId: ctx.taskId,
            runId: ctx.releaseRunId,
            releaseId: ctx.releaseId,
            releaseReviewId: reviewId,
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
            blocking: true,
            remediable: isRemediable({ source, category: f.category, path: f.path }),
            round: ctx.candidate,
            findingId: f.findingId.slice(0, 64),
          })),
        });
      }
      let fixed = 0;
      if (plan.fixedIds.length > 0) {
        const { count } = await tx.defect.updateMany({
          where: { id: { in: plan.fixedIds }, releaseId: { in: ctx.cycleReleaseIds }, source, status: 'open' },
          data: { status: 'fixed', resolvedAt: new Date(), resolvedByRunId: started.runId },
        });
        fixed = count;
      }
      await writeEvents(tx, { organizationId: ctx.organizationId, runId: ctx.releaseRunId, traceId: ctx.traceId }, [
        { type: 'review.finished', payload: { reviewId, reviewRunId: started.runId, purpose: PURPOSE[kind], round: ctx.candidate, verdict: plan.verdict, counts: plan.counts } },
        { type: 'defects.recorded', payload: { reviewId, purpose: PURPOSE[kind], round: ctx.candidate, defectCount: plan.created.length, fixedCount: fixed } },
      ]);
      return { kind: 'done', reviewId, verdict: plan.verdict };
    }, TX_OPTIONS);
  }
}
