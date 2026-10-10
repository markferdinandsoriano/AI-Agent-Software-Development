import { randomUUID } from 'node:crypto';
import {
  type AgentRunResult,
  capRepositoryFileList,
  type ModelTransport,
  type PostValidateResult,
  type RunFailure,
  runAgentTask,
  type RuntimeEvent,
  type TaskHandoff,
} from '@aico/agent-runtime';
import { type ArtifactStore, checkLogStorageKey, uuidv7 } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import { logTail, type SandboxRunner, type SandboxStep } from '@aico/execution-sandbox';
import {
  branchNameFor,
  checkGuardrails,
  describeGuardrailReasons,
  type GitProvider,
  GitProviderError,
  GitWorkspace,
  type GuardrailReason,
  removeWorkspace,
  renderPullRequestBody,
  squashMessage,
  TEMPLATE_VERSION,
} from '@aico/git-provider';
import { capEventPayload, type Logger, runLogger } from '@aico/observability';
import {
  CHECK_STEPS,
  type CheckRunStatus,
  type CheckRunTrigger,
  type DiffStat,
  type EngineerCodeChangeOutput,
  findOutputAcceptanceIssues,
  type OutputAcceptanceContext,
  type PullRequestClosedReason,
  type PullRequestPhase,
  type RunFailureDetail,
} from '@aico/shared';

/** Worker configuration of engineering (coding) runs: Phase 4, ADRs 0010 and 0011. */
export interface EngineeringOptions {
  gitProvider: GitProvider;
  sandbox: SandboxRunner;
  /** Absolute root of run checkouts (`ws/<runId>`) and their git dirs (`git/<runId>`). */
  workspaceRoot: string;
  /** Limit of one sandbox step (WORKER_SANDBOX_STEP_TIMEOUT_SECONDS, default 300 s). */
  stepTimeoutMs?: number;
  /** Cap of one model call inside the run deadline (WORKER_CODING_CALL_TIMEOUT_SECONDS, default 900 s). */
  callTimeoutMs?: number;
  /** Merge lease length (renewed while held; expiry recovers a crashed holder, A-10). Default 120 s. */
  mergeLeaseMs?: number;
  /** How often a waiting run retries the lease. Default 1 s. */
  mergePollMs?: number;
  /** How often a held lease is renewed. Default a third of the lease, at least 1 s (tests set it shorter). */
  leaseRenewMs?: number;
  /** A change is rejected before `git add` when the workspace's changed files exceed this (S-M1). Default 2 GiB. */
  maxWorkspaceBytes?: number;
}

/** Only an error's name and message reach logs: git stderr and response bodies never do (S-Sug3). */
function describeError(error: unknown): { name: string; message: string } {
  return error instanceof Error ? { name: error.name, message: error.message.slice(0, 300) } : { name: 'Error', message: String(error).slice(0, 300) };
}

/** What a coding run delivered, for completion (the code_change artifact and the run's failure detail). */
export interface CodingOutcome {
  pullRequestId: string | null;
  merged: { sha: string; number: number; branch: string; diffStats: DiffStat[]; alreadyMerged: boolean } | null;
  failureDetail: RunFailureDetail | null;
  guardrailReasons: GuardrailReason[];
  /** The check step whose failure ended the run. */
  failedStep: SandboxStep | null;
}

/** The parts of a started run the pipeline needs. */
export interface CodingRunInput {
  runId: string;
  traceId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  attempt: number;
  role: 'FRONTEND' | 'BACKEND';
  model: string;
  systemInstructions: string;
  budgetUsd: string;
  handoff: TaskHandoff;
  acceptanceContext: OutputAcceptanceContext;
  timeoutMs: number;
}

const DEFAULT_STEP_TIMEOUT_MS = 300_000;
const DEFAULT_CALL_TIMEOUT_MS = 900_000;
const DEFAULT_MERGE_LEASE_MS = 120_000;
const LOG_TAIL_BYTES = 8 * 1024;

class Fatal extends Error {
  constructor(
    readonly failure: RunFailure,
    readonly detail: RunFailureDetail | null,
    readonly status: 'failed' | 'cancelled' | 'timed_out' = 'failed',
    readonly failedStep: SandboxStep | null = null,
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

const STEP_WORDS: Record<SandboxStep, string> = { install: 'Install', build: 'Build', test: 'Test' };

/**
 * Runs one FRONTEND or BACKEND task (spec "Engineering run"): repository, workspace, agent with file tools, diff
 * guardrails, commit, sandbox checks, pull request, then the serialized merge. The orchestrator alone commits, pushes
 * and merges; the agent only edits its workspace. Writes PullRequest and CheckRun rows as it goes (short transactions,
 * no git or podman work inside one); task and run status stay with completeRun.
 */
export class EngineeringPipeline {
  private readonly stepTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly mergeLeaseMs: number;
  private readonly mergePollMs: number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly artifactStore: ArtifactStore,
    private readonly logger: Logger,
    readonly options: EngineeringOptions,
  ) {
    this.stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.mergeLeaseMs = options.mergeLeaseMs ?? DEFAULT_MERGE_LEASE_MS;
    this.mergePollMs = options.mergePollMs ?? 1_000;
  }

  async run(input: CodingRunInput, transport: ModelTransport, signal: AbortSignal): Promise<{ result: AgentRunResult; outcome: CodingOutcome }> {
    const deadline = Date.now() + input.timeoutMs;
    const log = runLogger(this.logger, { organizationId: input.organizationId, runId: input.runId, traceId: input.traceId });
    const pre: RuntimeEvent[] = [];
    const post: RuntimeEvent[] = [];
    const emitTo = (list: RuntimeEvent[]) => (type: RuntimeEvent['type'], payload: Record<string, unknown>) =>
      list.push({ type, payload: capEventPayload(payload), at: new Date().toISOString() });
    const outcome: CodingOutcome = { pullRequestId: null, merged: null, failureDetail: null, guardrailReasons: [], failedStep: null };
    const provider = this.options.gitProvider;
    let workspace: GitWorkspace | null = null;
    let result: AgentRunResult = { status: 'failed', calls: [], events: [], costUnknown: false };
    const finish = (r: AgentRunResult) => ({ result: { ...r, events: [...pre, ...r.events, ...post] }, outcome });
    try {
      const task = await this.prisma.task.findUniqueOrThrow({
        where: { id: input.taskId },
        select: { title: true, delegationKey: true, traceIds: true, project: { select: { name: true } } },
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
        return finish({ status: 'succeeded', output: recovered.output, calls: [], events: [], costUnknown: false });
      }

      const delegationKey = task.delegationKey ?? 'task';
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
        /** The failure the hook last reported (to tell whether the run ended on it, CR-6). */
        hookFailure: RunFailure | null;
      } = { head: null, diffStats: [], codeChange: null, hookFailure: null };
      const checkChange = async (output: unknown, ctx: { callIndex: number; lastCall: boolean; emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void }): Promise<PostValidateResult> => {
        try {
          const codeChange = output as EngineerCodeChangeOutput;
          state.codeChange = codeChange;
          const changes = await ws.collectChanges(base, { maxWorkspaceBytes: this.options.maxWorkspaceBytes ?? 2 * 1024 * 1024 * 1024 });
          const reasons = checkGuardrails(changes, { testsAdded: codeChange.testsAdded });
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
          // With acceptance criteria the change names a test, unless git shows only documentation changed (R-3).
          const testIssues = findOutputAcceptanceIssues('engineer.code_change', codeChange, {
            requireTests: handoff.acceptanceCriteria.length > 0,
            changedPaths: changes.map((c) => c.path ?? c.rawPath),
          });
          if (testIssues.length > 0) {
            outcome.failureDetail = null;
            outcome.failedStep = null;
            // The same event the runtime's acceptance step emits, so the rejection shows in the run's timeline.
            ctx.emit('output.rejected', { callIndex: ctx.callIndex, schemaId: 'engineer.code_change', issues: testIssues });
            return {
              ok: false,
              issues: testIssues,
              failure: { category: 'validation_error', message: 'The change names no test file although it changes code.', retryable: false },
            };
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
          // A corrective call may leave the change as it was (e.g. a flaky check): then the same commit is checked again.
          const head =
            state.head && !(await ws.hasStagedChanges())
              ? state.head
              : await ws.commit(`${task.title.replace(/\s+/g, ' ').slice(0, 200)}\n\nAICO-Run: ${input.runId}\n`);
          state.head = head;
          ctx.emit('commit.created', { sha: head, fileCount: changes.length });
          await ws.pushBranch(branch, head, { force: true }).catch((error: unknown) => {
            throw providerFatal(error, 'Pushing the branch failed.');
          });
          const pr = await this.upsertPullRequest(input, repository, { branch, head, base, title: task.title, diffStats, codeChange, traceIds: task.traceIds, delegationKey });
          if (pr.opened) ctx.emit('pr.opened', { pullRequestId: pr.id, number: pr.number });
          outcome.pullRequestId = pr.id;
          const trigger: CheckRunTrigger = ctx.callIndex === 0 ? 'initial' : 'corrected';
          const checks = await this.runChecks(input, ws, repository.name, { pullRequestId: pr.id, head, trigger, deadline, signal, emit: ctx.emit });
          await this.updateBody(pr.id, input, repository.name, { title: task.title, delegationKey, traceIds: task.traceIds, codeChange, checks: checks.results }, signal);
          if (checks.failed) {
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
          outcome.failureDetail = null;
          outcome.failedStep = null;
          return { ok: true };
        } catch (error) {
          if (error instanceof Fatal) {
            outcome.failureDetail = error.detail;
            return { ok: false, fatal: true, failure: error.failure, status: error.status };
          }
          if (signal.aborted) return { ok: false, fatal: true, failure: cancelled().failure, status: 'cancelled' };
          log.error({ error: describeError(error) }, 'Engineering step failed');
          return { ok: false, fatal: true, failure: { category: 'tool_error', message: 'A git or sandbox step failed.', retryable: true } };
        }
      };

      const postValidate = async (output: unknown, ctx: Parameters<typeof checkChange>[1]): Promise<PostValidateResult> => {
        const checked = await checkChange(output, ctx);
        state.hookFailure = checked.ok ? null : checked.failure;
        return checked;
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
        postValidate,
      });
      if (result.status !== 'succeeded') {
        // The run ended on something else than the hook's last report (e.g. the corrective call's output failed its
        // schema, or the model call failed): the hook's details do not describe this failure (CR-6).
        if (!state.hookFailure || result.failure !== state.hookFailure) {
          outcome.failureDetail = null;
          outcome.guardrailReasons = [];
          outcome.failedStep = null;
        }
        return finish(result);
      }
      const { head, codeChange, diffStats } = state;
      if (!head || !codeChange) throw new Fatal({ category: 'tool_error', message: 'The run produced no commit.', retryable: true }, null);
      // ---- Merge (REQ-21): checks passed on the head; serialized per repository; rebased on current main. ----
      const merged = await this.merge(input, ws, repository, {
        pullRequestId: outcome.pullRequestId as string,
        branch,
        head,
        base,
        title: task.title,
        delegationKey,
        traceIds: task.traceIds,
        codeChange,
        diffStats,
        deadline,
        signal,
        emit: emitTo(post),
      });
      outcome.merged = merged;
      return finish(result);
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
      return finish({ ...result, status: fatal.status, output: undefined, failure: fatal.failure });
    } finally {
      if (outcome.pullRequestId && !outcome.merged) {
        await this.closeIfOpen(outcome.pullRequestId, this.closedReasonFor(outcome, signal)).catch((error: unknown) =>
          log.warn({ error: describeError(error) }, 'Could not close the pull request'),
        );
      }
      const removal = workspace ? workspace.remove() : removeWorkspace(this.options.workspaceRoot, input.runId);
      await removal.catch((error: unknown) => log.warn({ error: describeError(error) }, 'Could not remove the workspace'));
    }
  }

  /**
   * Removes what a run abandoned by a stopped worker left behind (QA-1): its workspace and git dir, and its containers.
   * Safe to call for any run; errors are logged, never thrown.
   */
  async cleanupRun(runId: string): Promise<void> {
    await removeWorkspace(this.options.workspaceRoot, runId).catch((error: unknown) =>
      this.logger.warn({ runId, error: describeError(error) }, 'Could not remove an abandoned workspace'),
    );
    await this.options.sandbox.killRun?.(runId).catch((error: unknown) => this.logger.warn({ runId, error: describeError(error) }, 'Could not kill abandoned containers'));
  }

  private closedReasonFor(outcome: CodingOutcome, signal: AbortSignal): PullRequestClosedReason {
    if (outcome.failureDetail === 'merge_conflict') return 'conflict';
    if (outcome.failureDetail === 'checks_failed') return 'checks_failed';
    if (signal.aborted && signal.reason === 'owner_cancel') return 'cancelled';
    return 'run_failed';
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
            templateVersion: TEMPLATE_VERSION,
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
    // closeIfOpen also closes it on GitHub.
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
        data: { headSha: pr.head, diffStats: pr.diffStats as Prisma.InputJsonValue, codeChange: pr.codeChange as Prisma.InputJsonValue, phase: 'checks_running', body },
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
        },
        select: { id: true, number: true },
      });
    });
    return { ...row, opened: true };
  }

  /**
   * Renders the body with the check results into the pull request row and onto the provider (GitHub keeps the body it
   * was opened with otherwise). The provider update is best effort: a failure is logged and never blocks the merge.
   */
  private async updateBody(
    pullRequestId: string,
    input: CodingRunInput,
    repositoryName: string,
    data: { title: string; delegationKey: string; traceIds: string[]; codeChange: EngineerCodeChangeOutput; checks: { step: string; status: string; durationMs: number }[] },
    signal?: AbortSignal,
  ): Promise<void> {
    const body = renderPullRequestBody({
      taskTitle: data.title,
      taskId: input.taskId,
      delegationKey: data.delegationKey,
      traceIds: data.traceIds,
      runId: input.runId,
      traceId: input.traceId,
      ...data.codeChange,
      checks: data.checks,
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
   * install, build and test on `head` in the sandbox (stops at the first step that does not pass). The workspace is
   * reset to exactly the commit first, and again after, so the container never sees uncommitted files and the agent's
   * corrective edit starts from its commit. Each step's capped log goes to the store; each result is an append-only
   * CheckRun.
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
      /** Steps run while holding the merge lease go first (P3). */
      priority?: 'high' | 'normal';
    },
  ): Promise<{
    results: { step: SandboxStep; status: CheckRunStatus; durationMs: number }[];
    failed: { step: SandboxStep; status: CheckRunStatus; exitCode: number | null; tail: string; command: string } | null;
  }> {
    const provider = this.options.gitProvider;
    await provider.publishStatus({ name: repositoryName, sha: run.head, state: 'pending', description: 'install, build and test are running' }).catch((error: unknown) => {
      throw providerFatal(error, 'Publishing the check status failed.');
    });
    await ws.resetTo(run.head);
    const results: { step: SandboxStep; status: CheckRunStatus; durationMs: number }[] = [];
    let failed: { step: SandboxStep; status: CheckRunStatus; exitCode: number | null; tail: string; command: string } | null = null;
    try {
      for (const step of CHECK_STEPS) {
        const remaining = run.deadline - Date.now();
        if (remaining <= 0) throw new Fatal({ category: 'timeout', message: 'The coding run timed out.', retryable: true }, null, 'timed_out');
        const timeoutMs = Math.min(this.stepTimeoutMs, remaining);
        const outcome = await this.options.sandbox
          .run({ step, workspaceDir: ws.dir, runId: input.runId, signal: run.signal, timeoutMs, priority: run.priority ?? 'normal' })
          .catch(() => null);
        if (!outcome) throw new Fatal({ category: 'tool_error', message: 'The sandbox could not start.', retryable: true }, 'sandbox_unavailable');
        if (outcome.aborted || run.signal.aborted) throw cancelled();
        const checkRunId = uuidv7();
        const logKey = checkLogStorageKey({ organizationId: input.organizationId, projectId: input.projectId, checkRunId });
        let stored: { sha256: string; size: number };
        try {
          stored = await this.artifactStore.put(logKey, outcome.log);
        } catch {
          throw new Fatal({ category: 'storage_error', message: 'A check log could not be saved; the task will be retried.', retryable: true }, null);
        }
        await this.prisma.checkRun.create({
          data: {
            id: checkRunId,
            organizationId: input.organizationId,
            projectId: input.projectId,
            pullRequestId: run.pullRequestId,
            runId: input.runId,
            headSha: run.head,
            step,
            status: outcome.status,
            trigger: run.trigger,
            durationMs: Math.max(0, Math.round(outcome.durationMs)),
            exitCode: outcome.exitCode,
            // The time this step got, and the configured limit (CR-8).
            timeoutSeconds: Math.min(Math.max(1, Math.round(timeoutMs / 1000)), Math.max(1, Math.round(this.stepTimeoutMs / 1000))),
            stepLimitSeconds: Math.max(1, Math.round(this.stepTimeoutMs / 1000)),
            logKey,
            logSha256: stored.sha256,
            logSizeBytes: stored.size,
            logTruncated: outcome.logTruncated,
            summary: outcome.summary.slice(0, 500),
          },
        });
        run.emit('check.finished', { checkRunId, step, status: outcome.status, durationMs: outcome.durationMs, exitCode: outcome.exitCode, trigger: run.trigger, sha: run.head });
        results.push({ step, status: outcome.status, durationMs: outcome.durationMs });
        if (outcome.status !== 'passed') {
          failed = { step, status: outcome.status, exitCode: outcome.exitCode, tail: logTail(outcome.log, LOG_TAIL_BYTES), command: outcome.summary };
          break;
        }
      }
    } finally {
      if (!run.signal.aborted) await ws.resetTo(run.head).catch(() => undefined);
    }
    await provider
      .publishStatus({
        name: repositoryName,
        sha: run.head,
        state: failed ? (failed.status === 'error' ? 'error' : 'failure') : 'success',
        description: failed ? `${failed.step} ${failed.status}` : 'install, build and test passed',
      })
      .catch((error: unknown) => {
        throw providerFatal(error, 'Publishing the check status failed.');
      });
    return { results, failed };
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
    repository: { id: string; name: string; defaultBranch: string },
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
        await this.prisma.pullRequest.updateMany({ where: { id: pr.pullRequestId, status: 'open' }, data: { headSha: head, baseSha: main, phase: 'rerunning_checks' } });
        let checks: Awaited<ReturnType<EngineeringPipeline['runChecks']>>;
        try {
          checks = await this.runChecks(input, ws, repository.name, {
            pullRequestId: pr.pullRequestId,
            head,
            trigger: 'rebased',
            deadline: pr.deadline,
            signal,
            emit: pr.emit,
            priority: 'high',
          });
        } catch (error) {
          if (held.lost.aborted && !pr.signal.aborted) throw leaseLost();
          throw error;
        }
        // The rerun checks are the results the merge rests on: the body shows them, here and on the provider.
        await this.updateBody(
          pr.pullRequestId,
          input,
          repository.name,
          { title: pr.title, delegationKey: pr.delegationKey, traceIds: pr.traceIds, codeChange: pr.codeChange, checks: checks.results },
          signal,
        );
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
      // The lease must still be ours right before main moves (P6).
      if (held.lost.aborted || !(await this.renewLease(repository.id, token))) throw leaseLost();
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
