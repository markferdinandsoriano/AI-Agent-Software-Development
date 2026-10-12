import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS, type FakeReply, type FakeResponder, type FakeScenario, FakeTransport, fakeLeakedToken, fakeSecurityReview, fakeTestPlan, type GenerateRequest, type ModelTransport } from '@aico/agent-runtime';
import { createPrismaClient, type Prisma, type PrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { type FakeAuditResponder, FakeSandboxRunner, type FakeSandboxResponder, type SandboxRunRequest } from '@aico/execution-sandbox';
import { type GitProvider, GitProviderError, GitWorkspace, LocalGitProvider, scanSecrets, squashMessage } from '@aico/git-provider';
import { createLogger, type Logger } from '@aico/observability';
import { DEFAULT_QUALITY_POLICY, type EngineeringLeadTechnicalPlanOutput, type QualityGatePayload, type QualityPolicy } from '@aico/shared';
import { createAgent, createCompany, createProject, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { cancelProject, decideApproval } from './control.ts';
import { containedResultsFile } from './engineering.ts';
import { secretFingerprint } from './quality/defects.ts';
import { StaticGitProviderResolver } from './git-providers.ts';
import { Orchestrator } from './orchestrator.ts';

// A made-up value for the secret scanner tests, assembled at runtime so repository secret scanners don't flag the fixture.
const SCANNER_FIXTURE_VALUE = ['Zq7R', 'k2Wm', '9Tn4', 'Xv8B'].join('');

/**
 * Phase 5 quality-gated engineering runs on the fake transport, the local git provider and the fake sandbox
 * (TS-5–TS-21): reviews as nested runs, defects, bounded remediation, the owner decision and resume, secrets before
 * push, the audit, budgets, cancel and crash.
 */
const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'test', level: 'silent' });
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-quality-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});
const tx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn);

const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
/** The fake plan's backend task only (key `api`, objective of the fake fixture so scenarios apply). */
const onlyApi = (): EngineeringLeadTechnicalPlanOutput => ({ ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, dependsOn: [] }] });

interface SetupOptions {
  plan?: EngineeringLeadTechnicalPlanOutput;
  scenarios?: Record<string, FakeScenario>;
  respond?: FakeResponder;
  transport?: (fake: FakeTransport) => ModelTransport;
  sandbox?: FakeSandboxResponder;
  audit?: FakeAuditResponder;
  quality?: Partial<QualityPolicy>;
  security?: boolean;
  qa?: boolean;
  backendMaxTokens?: number | null;
  heartbeatMs?: number;
  gitProvider?: (local: LocalGitProvider) => GitProvider;
  sandboxGate?: (request: SandboxRunRequest, index: number) => Promise<unknown> | undefined;
  securityMaxTokens?: number | null;
  stepTimeoutMs?: number;
  reviewCallTimeoutMs?: number;
  decisionReserveMs?: number;
  codingRunTimeoutMs?: number;
  logger?: Logger;
  /** The client the orchestrator and pipeline use (tests inject failures into single queries). */
  wrapPrisma?: (client: PrismaClient) => PrismaClient;
}

async function setup(options: SetupOptions = {}) {
  const root = mkdtempSync(path.join(scratch, 'run-'));
  const local = new LocalGitProvider({ reposDir: path.join(root, 'repos') });
  const workspaceRoot = path.join(root, 'work');
  const sandbox = new FakeSandboxRunner({ respond: options.sandbox, audit: options.audit, ...(options.sandboxGate ? { gate: options.sandboxGate } : {}) });
  const fake = new FakeTransport({
    scenarios: options.scenarios ?? {},
    respond: (request, i) => {
      if (request.outputSchemaId === 'engineering_lead.technical_plan') return { kind: 'output', output: options.plan ?? onlyApi() };
      return options.respond?.(request, i) ?? { kind: 'fixture' };
    },
  });
  const transport = options.transport ? options.transport(fake) : fake;
  const store = testArtifactStore();
  const orch = new Orchestrator({
    prisma: options.wrapPrisma ? options.wrapPrisma(prisma) : prisma,
    transport,
    artifactStore: store,
    logger: options.logger ?? logger,
    queue: uniqueQueue('quality'),
    workerId: 'w1',
    heartbeatMs: options.heartbeatMs ?? 30_000,
    ...(options.codingRunTimeoutMs ? { codingRunTimeoutMs: options.codingRunTimeoutMs } : {}),
    engineering: {
      gitProviders: new StaticGitProviderResolver(options.gitProvider ? options.gitProvider(local) : local),
      sandbox,
      workspaceRoot,
      stepTimeoutMs: options.stepTimeoutMs ?? 60_000,
      mergePollMs: 20,
      reviewCallTimeoutMs: options.reviewCallTimeoutMs ?? 30_000,
      ...(options.decisionReserveMs !== undefined ? { decisionReserveMs: options.decisionReserveMs } : {}),
    },
  });
  const company = await createCompany(prisma);
  await prisma.organization.update({ where: { id: company.organizationId }, data: { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, ...options.quality } } });
  const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
  const be = await createAgent(prisma, ctx, { role: 'BACKEND', name: 'Bea', maxTokensPerRun: options.backendMaxTokens ?? null });
  const fe = await createAgent(prisma, ctx, { role: 'FRONTEND', name: 'Fred' });
  const ui = await createAgent(prisma, ctx, { role: 'UI_UX', name: 'Uma' });
  const sec =
    options.security === false ? null : await createAgent(prisma, ctx, { role: 'SECURITY', name: 'Sam', maxTokensPerRun: options.securityMaxTokens ?? null });
  const qa = options.qa === false ? null : await createAgent(prisma, ctx, { role: 'QA', name: 'Quinn' });
  const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
  const byKey = (key: string) => prisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: key } });
  const mainLog = () =>
    execFileSync('git', ['--git-dir', local.repositoryPath(project.id), 'log', '--format=%H %s%n%b%x1e', 'main'], { encoding: 'utf8' })
      .split('\x1e')
      .map((e) => e.trim())
      .filter(Boolean);
  const branches = () => execFileSync('git', ['--git-dir', local.repositoryPath(project.id), 'for-each-ref', '--format=%(refname)', 'refs/heads'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  const makeDue = () => prisma.job.updateMany({ where: { queue: orch.queue, status: 'queued' }, data: { runAfter: new Date() } });
  const runPlanning = async () => {
    // CEO, BA, PM, Eng Lead, then the QA test plan.
    for (let i = 0; i < 5; i++) {
      const [job] = await orch.claim(1);
      await orch.process(job!);
    }
  };
  return { ...company, be, fe, ui, sec, qa, project, orch, fake, transport, sandbox, store, local, workspaceRoot, byKey, mainLog, branches, makeDue, runPlanning };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** Cost records of a task's runs, by purpose (coding = top-level). */
async function costByPurpose(taskId: string) {
  const runs = await prisma.agentRun.findMany({ where: { taskId }, select: { id: true, purpose: true } });
  const records = await prisma.costRecord.findMany({ where: { taskId }, select: { runId: true } });
  const purpose = new Map(runs.map((r) => [r.id, r.purpose]));
  const count = (p: string) => records.filter((r) => purpose.get(r.runId) === p).length;
  return { coding: count('task'), security: count('security_review'), qa: count('qa_review'), reviews: count('security_review') + count('qa_review') };
}

const pullRequestOf = (s: Setup, taskId: string) => prisma.pullRequest.findFirstOrThrow({ where: { taskId }, orderBy: { createdAt: 'desc' }, include: { checkRuns: { orderBy: { id: 'asc' } }, reviews: { orderBy: { id: 'asc' } } } });
const reviewPrompts = (s: Setup, schema: 'security.review' | 'qa.review') => s.fake.requests.filter((r) => r.outputSchemaId === schema);

function handoffInputs(prompt: string): Record<string, unknown> {
  const match = /<handoff>\n([\s\S]*?)\n<\/handoff>/.exec(prompt);
  return (JSON.parse(match![1]!) as { inputs: Record<string, unknown> }).inputs;
}

describe('a clean change: test plan, mechanical gates, both reviews, merge (AC-8, AC-26, AC-27, AC-28, AC-30)', () => {
  it('writes the test plan, reviews the change in two nested read-only runs and merges', async () => {
    const s = await setup();
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    // The test plan ran first (QA, planning deadline, no tools) and is a test_plan artifact.
    const testPlanTask = await s.byKey('qa-test-plan');
    const plan = await prisma.artifact.findFirstOrThrow({ where: { taskId: testPlanTask.id } });
    expect(plan).toMatchObject({ kind: 'test_plan', schemaId: 'qa.test_plan', schemaVersion: 1 });
    const planRequest = s.fake.requests.find((r) => r.outputSchemaId === 'qa.test_plan')!;
    expect(planRequest.workspace).toBeUndefined();
    expect((handoffInputs(planRequest.prompt).artifacts as { kind: string }[]).map((a) => a.kind).sort()).toEqual(['backlog', 'requirements', 'technical_plan']);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: testPlanTask.id } })).runTimeoutSeconds).toBe(900);

    const pr = await pullRequestOf(s, api.id);
    expect(pr.status).toBe('merged');
    expect(pr.checkRuns.map((c) => [c.step, c.status])).toEqual([
      ['secrets', 'passed'],
      ['install', 'passed'],
      ['build', 'passed'],
      ['lint', 'passed'],
      ['test', 'passed'],
      ['audit', 'passed'],
    ]);
    expect(pr.reviews.map((r) => [r.kind, r.round, r.verdict, r.headSha === pr.reviewedHeadSha]).sort()).toEqual([
      ['qa', 0, 'passed', true],
      ['security', 0, 'passed', true],
    ]);
    // Nested runs (AC-26): parent, purpose, round 0, the reviewer's agent and own cost records.
    const coding = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    const nested = await prisma.agentRun.findMany({ where: { parentRunId: coding.id }, orderBy: { purpose: 'asc' } });
    expect(nested.map((r) => [r.purpose, r.round, r.agentId, r.status, r.attempt, r.taskId])).toEqual([
      ['security_review', 0, s.sec!.id, 'succeeded', coding.attempt, api.id],
      ['qa_review', 0, s.qa!.id, 'succeeded', coding.attempt, api.id],
    ]);
    expect(await costByPurpose(api.id)).toEqual({ coding: 1, security: 1, qa: 1, reviews: 2 });
    // Reviewer argv input (AC-28): read mode in the export (rv/<runId>), removed afterwards (AC-27).
    for (const request of [...reviewPrompts(s, 'security.review'), ...reviewPrompts(s, 'qa.review')]) {
      expect(request.workspace).toEqual({ dir: path.join(s.workspaceRoot, 'rv', coding.id), mode: 'read' });
    }
    expect(existsSync(path.join(s.workspaceRoot, 'rv', coding.id))).toBe(false);
    // The QA review prompt carries the task's test cases and the parsed results or the log tail (AC-30).
    const qaInputs = handoffInputs(reviewPrompts(s, 'qa.review')[0]!.prompt);
    expect((qaInputs.testCases as { taskKeys: string[] }[]).every((c) => c.taskKeys.includes('api'))).toBe(true);
    expect(qaInputs.testLogTail ?? qaInputs.testResults).toBeDefined();
    expect(qaInputs.diff).toEqual(expect.stringContaining('diff --git'));
    // The merged artifact carries the quality record (REQ-50).
    const artifact = await prisma.artifact.findFirstOrThrow({ where: { taskId: api.id } });
    const content = JSON.parse((await s.store.get(artifact.storageKey, artifact.sha256)).toString()) as { quality: { rounds: number; reviewIds: string[]; gates: { gate: string; status: string }[] } };
    expect(content.quality.rounds).toBe(0);
    expect(content.quality.reviewIds).toHaveLength(2);
    expect(content.quality.gates.map((g) => g.status)).toEqual(['passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed']);
    expect(coding).toMatchObject({ status: 'succeeded', runTimeoutSeconds: 7200 });
  });
});

describe('a blocking security finding fixed in round 1 (AC-34)', () => {
  it('records the defect, remediates, reruns the gates with trigger remediation, marks it fixed and merges', async () => {
    const s = await setup({ scenarios: { api: 'security_fixed_round1' } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const pr = await pullRequestOf(s, api.id);
    expect(pr).toMatchObject({ status: 'merged', remediationRounds: 1 });
    const defects = await prisma.defect.findMany({ where: { pullRequestId: pr.id } });
    expect(defects).toHaveLength(1);
    expect(defects[0]).toMatchObject({ source: 'security_review', severity: 'high', category: 'injection', cwe: 'CWE-89', blocking: true, remediable: true, status: 'fixed', round: 0, findingId: 'SF-1' });
    expect(defects[0]!.resolvedByRunId).not.toBeNull();
    const remediation = s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.remediation');
    expect(remediation).toHaveLength(1);
    expect((handoffInputs(remediation[0]!.prompt).openDefects as { id: string }[]).map((d) => d.id)).toEqual([defects[0]!.id]);
    expect(pr.checkRuns.filter((c) => c.trigger === 'remediation').map((c) => c.step)).toEqual(['secrets', 'install', 'build', 'lint', 'test', 'audit']);
    expect(pr.reviews.map((r) => [r.kind, r.round, r.verdict]).sort()).toEqual([
      ['qa', 0, 'passed'],
      ['qa', 1, 'passed'],
      ['security', 0, 'changes_requested'],
      ['security', 1, 'passed'],
    ]);
    // Round 1 security review was told about the defect and the coder's note.
    const round1 = reviewPrompts(s, 'security.review').find((r) => (handoffInputs(r.prompt).round as number) === 1)!;
    expect(handoffInputs(round1.prompt).openDefects).toEqual([expect.objectContaining({ id: defects[0]!.id, addressed: { resolution: 'fixed', note: 'Validated the input.' } })]);
    expect(await costByPurpose(api.id)).toEqual({ coding: 2, security: 2, qa: 2, reviews: 4 });
    const coding = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    const events = (await prisma.agentEvent.findMany({ where: { runId: coding.id }, orderBy: { id: 'asc' } })).map((e) => e.type);
    expect(events).toEqual(expect.arrayContaining(['review.started', 'review.finished', 'defects.recorded', 'remediation.started', 'merge.finished']));
  });

  it('a disputed defect: no new checks, the round 1 review accepts the dispute, and it merges (AC-35)', async () => {
    const s = await setup({ scenarios: { api: 'disputed' } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const pr = await pullRequestOf(s, api.id);
    expect(pr.remediationRounds).toBe(1);
    expect(pr.checkRuns.filter((c) => c.trigger === 'remediation')).toEqual([]);
    const round1 = reviewPrompts(s, 'security.review').find((r) => (handoffInputs(r.prompt).round as number) === 1)!;
    expect(JSON.stringify(handoffInputs(round1.prompt).openDefects)).toContain('disputed');
    expect((await prisma.defect.findFirstOrThrow({ where: { pullRequestId: pr.id } })).status).toBe('fixed');
  });
});

/** A logger whose warn lines the test reads. */
function capturingLogger() {
  const lines: { level: number; msg: string; error?: { message: string } }[] = [];
  const log = createLogger({ name: 'test', level: 'warn', destination: { write: (line: string) => void lines.push(JSON.parse(line) as (typeof lines)[number]) } });
  return { log, warnings: () => lines.filter((l) => l.level === 40) };
}

describe('best-effort steps that fail are logged, not swallowed (CR-3, the merge lease release)', () => {
  it('a failed merge lease release is a warning; the merge stands', async () => {
    const captured = capturingLogger();
    let releases = 0;
    const s = await setup({
      logger: captured.log,
      wrapPrisma: (client) =>
        new Proxy(client, {
          get(target, prop) {
            if (prop === '$executeRaw') {
              return (strings: TemplateStringsArray, ...values: unknown[]) =>
                // The second release is the merge's (the first is the repository provisioning's).
                strings.join('?').includes('"mergeLeaseToken" = NULL') && ++releases === 2 ? Promise.reject(new Error('connection reset')) : target.$executeRaw(strings, ...values);
            }
            const value = Reflect.get(target, prop, target) as unknown;
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        }),
    });
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(releases).toBeGreaterThanOrEqual(2);
    expect(captured.warnings().filter((l) => l.msg === 'Could not release the merge lease; it expires on its own')).toHaveLength(1);
  });
});

describe('a defect marked fixed that the same review reports again (CR-1)', () => {
  it('gets the corrective call; the defect stays open and blocking and the round is changes_requested', async () => {
    const respond: FakeResponder = (request) => {
      if (request.outputSchemaId !== 'security.review') return { kind: 'fixture' };
      const inputs = handoffInputs(request.prompt);
      const open = inputs.openDefects as { id: string; category: 'injection'; cwe: string; path: string; line: number; title: string }[];
      if (inputs.round !== 1 || open.length === 0) return { kind: 'fixture' };
      const d = open[0]!;
      const again = { id: 'SF-1', severity: 'high' as const, category: d.category, cwe: d.cwe, path: d.path, line: d.line, title: d.title, description: 'Still unvalidated.', recommendation: 'Validate it.' };
      // The first answer contradicts itself (fixed, and reported again); the corrected one says still_present.
      const corrective = request.prompt.includes('<validation_errors>');
      return { kind: 'output', output: { summary: 'Still there.', scope: ['input'], findings: [again], previousDefects: [{ defectId: d.id, status: corrective ? 'still_present' : 'fixed', note: 'n' }] } };
    };
    const s = await setup({ scenarios: { api: 'security_fixed_round1' }, quality: { maxRemediationRounds: 1 }, respond });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const round1 = reviewPrompts(s, 'security.review').filter((r) => handoffInputs(r.prompt).round === 1);
    expect(round1).toHaveLength(2);
    expect(round1[1]!.prompt).toMatch(/previousDefects\.0\.status: The defect [^ ]+ is marked fixed, but [^ ]*findings\.0/);
    const pr = await pullRequestOf(s, api.id);
    expect(pr.reviews.filter((r) => r.kind === 'security').map((r) => [r.round, r.verdict])).toEqual([
      [0, 'changes_requested'],
      [1, 'changes_requested'],
    ]);
    const defects = await prisma.defect.findMany({ where: { pullRequestId: pr.id } });
    expect(defects.map((d) => [d.status, d.blocking])).toEqual([['open', true]]);
    expect(((await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } })).payload as unknown as QualityGatePayload).stoppedBecause).toBe('rounds_exhausted');
  });

  it('a contradiction still there after the corrective call fails the review as invalid, never as a fix', async () => {
    const respond: FakeResponder = (request) => {
      if (request.outputSchemaId !== 'security.review') return { kind: 'fixture' };
      const inputs = handoffInputs(request.prompt);
      const open = inputs.openDefects as { id: string; category: 'injection'; cwe: string; path: string; line: number; title: string }[];
      if (inputs.round !== 1 || open.length === 0) return { kind: 'fixture' };
      const d = open[0]!;
      const again = { id: 'SF-1', severity: 'high' as const, category: d.category, cwe: d.cwe, path: d.path, line: d.line, title: d.title, description: 'x', recommendation: 'y' };
      return { kind: 'output', output: { summary: 'Fixed.', scope: [], findings: [again], previousDefects: [{ defectId: d.id, status: 'fixed', note: 'n' }] } };
    };
    const s = await setup({ scenarios: { api: 'security_fixed_round1' }, respond });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } })).toMatchObject({ failureDetail: 'review_invalid' });
    const pr = await pullRequestOf(s, api.id);
    expect(pr.status).toBe('closed');
    expect(await prisma.defect.count({ where: { pullRequestId: pr.id, status: 'fixed' } })).toBe(0);
  });
});

describe('what the git provider sees: statuses and bodies (R1: AC-24, A-21)', () => {
  /** A provider that records every status and body it is given, in order, around the local provider. */
  const recordingProvider = (log: { kind: 'status' | 'open' | 'body' | 'merge'; state?: string; text: string }[]) => (local: LocalGitProvider) => {
    const base: GitProvider = local;
    return Object.assign(Object.create(local) as LocalGitProvider, {
      publishStatus: async (input: Parameters<GitProvider['publishStatus']>[0]) => {
        log.push({ kind: 'status', state: input.state, text: input.description });
        return base.publishStatus(input);
      },
      openPullRequest: async (input: Parameters<GitProvider['openPullRequest']>[0]) => {
        log.push({ kind: 'open', text: input.body });
        return base.openPullRequest(input);
      },
      updatePullRequestBody: async (input: Parameters<GitProvider['updatePullRequestBody']>[0]) => {
        log.push({ kind: 'body', text: input.body });
        return base.updatePullRequestBody(input);
      },
      merge: async (input: Parameters<LocalGitProvider['merge']>[0]) => {
        log.push({ kind: 'merge', text: `#${input.number}` });
        return local.merge(input);
      },
    });
  };

  /** No finding, defect or path text reaches a status description or a pull request body (A-21). */
  async function expectNoDefectText(log: { text: string }[], pullRequestId: string) {
    const defects = await prisma.defect.findMany({ where: { pullRequestId } });
    expect(defects.length).toBeGreaterThan(0);
    const published = log.map((e) => e.text).join('\n');
    for (const d of defects) {
      for (const text of [d.id, d.title, d.description, d.recommendation, d.findingId, d.cwe, d.path]) {
        if (text) expect(published).not.toContain(text);
      }
    }
  }

  it('success only after the reviews pass, immediately before the merge; no defect text anywhere', async () => {
    const log: { kind: 'status' | 'open' | 'body' | 'merge'; state?: string; text: string }[] = [];
    const s = await setup({ scenarios: { api: 'security_fixed_round1' }, gitProvider: recordingProvider(log) });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const statuses = log.filter((e) => e.kind === 'status');
    const successes = statuses.filter((e) => e.state === 'success');
    expect(successes).toEqual([{ kind: 'status', state: 'success', text: 'quality gate passed' }]);
    const success = log.indexOf(successes[0]!);
    // Both review rounds (round 0 asked for changes, round 1 passed) ran before it; nothing but pending came earlier.
    const lastReviews = log.findLastIndex((e) => e.kind === 'status' && e.text === 'security and QA reviews are running (round 1)');
    expect(log.some((e) => e.text === 'security and QA reviews are running (round 0)')).toBe(true);
    expect(lastReviews).toBeGreaterThan(-1);
    expect(lastReviews).toBeLessThan(success);
    expect(log.slice(0, success).filter((e) => e.kind === 'status').every((e) => e.state === 'pending')).toBe(true);
    expect(log[success + 1]).toMatchObject({ kind: 'merge' });
    const pr = await pullRequestOf(s, api.id);
    await expectNoDefectText(log, pr.id);
  });

  it('on exhaustion: failure "awaiting owner decision", never success, no defect text anywhere', async () => {
    const log: { kind: 'status' | 'open' | 'body' | 'merge'; state?: string; text: string }[] = [];
    const s = await setup({ scenarios: { api: 'exhaust' }, gitProvider: recordingProvider(log) });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const statuses = log.filter((e) => e.kind === 'status');
    expect(statuses.some((e) => e.state === 'success')).toBe(false);
    expect(statuses.at(-1)).toEqual({ kind: 'status', state: 'failure', text: 'awaiting owner decision' });
    expect(log.some((e) => e.kind === 'merge')).toBe(false);
    const pr = await pullRequestOf(s, api.id);
    await expectNoDefectText(log, pr.id);
  });
});

describe('exhaustion, the owner decision and resume (AC-36, AC-37, AC-38, AC-40)', () => {
  const exhaust = (extra: SetupOptions = {}) => setup({ scenarios: { api: 'exhaust' }, ...extra });

  it('stops after the last round for an owner decision, atomically with the run end', async () => {
    const s = await exhaust();
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const pr = await pullRequestOf(s, api.id);
    expect(pr).toMatchObject({ status: 'open', phase: 'awaiting_decision', remediationRounds: 2 });
    const coding = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(coding).toMatchObject({ status: 'needs_input', failureDetail: null });
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    expect(approval).toMatchObject({ kind: 'quality_gate', subjectType: 'task', projectId: s.project.id, status: 'pending' });
    const payload = approval.payload as unknown as QualityGatePayload;
    expect(payload).toMatchObject({ taskId: api.id, taskKey: 'api', role: 'BACKEND', rounds: 2, maxRounds: 2, stoppedBecause: 'rounds_exhausted', blockingDefectCount: 1 });
    expect(payload.pullRequest).toMatchObject({ id: pr.id, number: pr.number, headSha: pr.reviewedHeadSha });
    expect(payload.blockingDefects).toEqual([expect.objectContaining({ source: 'security_review', severity: 'high' })]);
    expect(payload.gates.find((g) => g.gate === 'security_review')?.status).toBe('changes_requested');
    expect(await prisma.job.findFirstOrThrow({ where: { payload: { path: ['taskId'], equals: api.id } } })).toMatchObject({ status: 'done' });
    // REQ-45: at most 1 + 1 + 2 × rounds coding calls and 2 × (1 + rounds) × 2 review calls; here 3 and 6.
    expect(await costByPurpose(api.id)).toEqual({ coding: 3, security: 3, qa: 3, reviews: 6 });
    expect(await prisma.agentEvent.count({ where: { runId: coding.id, type: 'gate.decided' } })).toBe(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('active');
  });

  it('an Admin accepts with a reason: defects accepted, the next run merges the same head without a model call', async () => {
    const s = await exhaust();
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    const calls = s.fake.requests.length;
    const decided = await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Accepted for the demo', queue: s.orch.queue }));
    expect(decided).toMatchObject({ changed: true, kind: 'quality_gate' });
    const defect = await prisma.defect.findFirstOrThrow({ where: { pullRequestId: pr.id } });
    expect(defect).toMatchObject({ status: 'accepted', resolvedById: s.userId, resolutionReason: 'Accepted for the demo' });
    expect((await s.byKey('api')).status).toBe('queued');
    // Repeating the decision is a no-op; the opposite one is refused.
    expect(await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Again', queue: s.orch.queue }))).toMatchObject({ changed: false });
    await expect(tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'reject', reason: 'No', queue: s.orch.queue }))).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED' });
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(s.fake.requests.length).toBe(calls);
    const merged = await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } });
    expect(merged).toMatchObject({ status: 'merged' });
    const resume = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null, attempt: 2 } });
    expect(await prisma.costRecord.count({ where: { runId: resume.id } })).toBe(0);
    expect(s.mainLog()[0]).toContain(`AICO-Task: ${api.id}`);
    expect(await prisma.pullRequestReview.count({ where: { parentRunId: resume.id } })).toBe(0);
  });

  it('a resume run whose merge fails retryably keeps the pull request awaiting the decision; the retry merges with no model call (CR-2)', async () => {
    let successes = 0;
    const s = await exhaust({
      gitProvider: (local) =>
        Object.assign(Object.create(local) as LocalGitProvider, {
          publishStatus: async (input: Parameters<GitProvider['publishStatus']>[0]) => {
            if (input.state === 'success' && successes++ === 0) throw new GitProviderError('provider_unavailable', 'GitHub failed while publishing the status (status 502).', true);
          },
        }),
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Ship it', queue: s.orch.queue }));
    const calls = s.fake.requests.length;
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!)).toBe('retry');
    const first = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null, attempt: 2 } });
    expect(first).toMatchObject({ status: 'failed', retryable: true });
    // Still open and waiting for the accepted decision: the retry resumes it.
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'open', phase: 'awaiting_decision', closedReason: null });
    expect((await s.byKey('api')).status).toBe('queued');
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'merged' });
    expect(s.fake.requests.length).toBe(calls);
    const retry = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null, attempt: 3 } });
    expect(retry.status).toBe('succeeded');
    expect(await prisma.costRecord.count({ where: { runId: { in: [first.id, retry.id] } } })).toBe(0);
    expect(s.mainLog()[0]).toContain(`AICO-Task: ${api.id}`);
  });

  it('a resume run whose merge fails without a retry closes the pull request (CR-2)', async () => {
    const s = await exhaust({
      gitProvider: (local) =>
        Object.assign(Object.create(local) as LocalGitProvider, {
          publishStatus: async (input: Parameters<GitProvider['publishStatus']>[0]) => {
            if (input.state === 'success') throw new GitProviderError('provider_refused', 'GitHub refused the status (status 403).', false);
          },
        }),
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Ship it', queue: s.orch.queue }));
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('failed');
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'closed', closedReason: 'run_failed' });
  });

  it('the reaper failing a final-attempt resume run closes its pull request and obsoletes its defects in the same transaction', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => {
      release = r;
    });
    let entered!: () => void;
    const inside = new Promise<void>((r) => {
      entered = r;
    });
    const s = await exhaust({
      gitProvider: (local) =>
        Object.assign(Object.create(local) as LocalGitProvider, {
          // The resume run's merge hangs right before main would move (the worker "dies" here), then fails.
          publishStatus: async (input: Parameters<GitProvider['publishStatus']>[0]) => {
            if (input.state !== 'success') return;
            entered();
            await held;
            throw new GitProviderError('provider_unavailable', 'GitHub failed while publishing the status (status 502).', true);
          },
        }),
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Ship it', queue: s.orch.queue }));
    // Accepting leaves the blocking defect accepted; an open non-blocking one shows the close obsoletes what is left.
    const codingRun = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    const extra = await prisma.defect.create({
      data: {
        runId: codingRun.id,
        organizationId: s.organizationId,
        projectId: s.project.id,
        repositoryId: pr.repositoryId,
        taskId: api.id,
        pullRequestId: pr.id,
        source: 'qa_review',
        severity: 'low',
        category: 'other',
        title: 'Minor',
        description: 'd',
        recommendation: 'r',
        fingerprint: 'e'.repeat(64),
        blocking: false,
        remediable: false,
      },
    });
    // The resume claim is the job's last attempt.
    const queued = await prisma.job.findFirstOrThrow({ where: { queue: s.orch.queue, payload: { path: ['taskId'], equals: api.id } } });
    await prisma.job.update({ where: { id: queued.id }, data: { maxAttempts: queued.attempts + 1 } });
    const [job] = await s.orch.claim(1);
    expect(job!.attempts).toBe(job!.maxAttempts);
    const running = s.orch.process(job!);
    await inside;
    await prisma.job.update({ where: { id: job!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await s.orch.withWorkerId('w2').reapExpiredLeases()).toBe(1);
    expect((await s.byKey('api')).status).toBe('failed');
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'closed', closedReason: 'run_failed', phase: null });
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: extra.id } })).status).toBe('obsolete');
    expect(await prisma.approval.count({ where: { subjectId: api.id, status: 'pending' } })).toBe(0);
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('approved');
    release();
    expect(await running).toBe('late');
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'closed', closedReason: 'run_failed' });
    expect(s.mainLog().join('\n')).not.toContain(`AICO-Task: ${api.id}`);
  });

  it('reruns install, build, lint and test with trigger resumed when main moved before the resume run (AC-38)', async () => {
    const s = await exhaust();
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    // A sibling change lands on main meanwhile.
    const ws = await GitWorkspace.create({ root: s.workspaceRoot, runId: '00000000-0000-4000-8000-0000000000aa', remoteUrl: s.local.remoteUrl(s.project.id), protocol: 'file', baseBranch: 'main' });
    const main = await ws.fetchBaseBranch();
    await ws.checkoutBranch('task/side-1', main);
    writeFileSync(path.join(ws.dir, 'web/src/Side.tsx'), 'export const Side = () => null;\n');
    await ws.collectChanges(main);
    const head = await ws.commit('side\n');
    const squash = await ws.commitTree(await ws.treeOf(head), main, squashMessage({ title: 'Side', summary: 's', taskId: 'side', pullRequestNumber: 99 }));
    await s.local.merge({ name: s.project.id, number: 99, squashSha: squash, expectedMainSha: main, baseBranch: 'main', workspace: ws });
    await ws.remove();
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Ship it', queue: s.orch.queue }));
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    const after = await pullRequestOf(s, api.id);
    expect(after.status).toBe('merged');
    expect(after.checkRuns.filter((c) => c.trigger === 'resumed').map((c) => c.step)).toEqual(['install', 'build', 'lint', 'test']);
    expect(after.reviewedHeadSha).toBe(pr.reviewedHeadSha);
    expect(after.reviews).toHaveLength(pr.reviews.length);
  });

  it('a reject closes the pull request gate_rejected, obsoletes its defects and fails the task', async () => {
    const s = await exhaust();
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'reject', reason: 'Too risky', queue: s.orch.queue }));
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'closed', closedReason: 'gate_rejected', phase: null });
    expect((await prisma.defect.findFirstOrThrow({ where: { pullRequestId: pr.id } })).status).toBe('obsolete');
    expect((await s.byKey('api')).status).toBe('failed');
    expect(await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'rejected', reason: 'Too risky' });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('failed');
  });

  it('cancelling the project while it waits cancels the approval, closes the pull request and obsoletes the defects (AC-40)', async () => {
    const s = await exhaust();
    await s.orch.drain();
    const api = await s.byKey('api');
    const pr = await pullRequestOf(s, api.id);
    await tx((db) => cancelProject(db, { organizationId: s.organizationId, projectId: s.project.id, userId: s.userId }));
    expect((await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } })).status).toBe('cancelled');
    expect(await prisma.pullRequest.findUniqueOrThrow({ where: { id: pr.id } })).toMatchObject({ status: 'closed', closedReason: 'cancelled' });
    expect((await prisma.defect.findFirstOrThrow({ where: { pullRequestId: pr.id } })).status).toBe('obsolete');
    expect((await s.byKey('api')).status).toBe('cancelled');
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('cancelled');
  });

  it('with maxRemediationRounds 0 a blocking finding goes straight to the decision', async () => {
    const s = await exhaust({ quality: { maxRemediationRounds: 0 } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    expect(s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.remediation')).toHaveLength(0);
    expect(((await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } })).payload as unknown as QualityGatePayload).rounds).toBe(0);
  });
});

describe('secrets before push (AC-15, AC-16)', () => {
  it('rejects a token before any commit or push, corrects it, and stores the value nowhere', async () => {
    const s = await setup({ scenarios: { api: 'secret_in_file' }, quality: { securityReview: false, qaReview: false } });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    await s.orch.process(job!);
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const coding = s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding).toHaveLength(2);
    expect(coding[1]!.prompt).toContain('rule github_token');
    expect(coding[1]!.prompt).toMatch(/api\/src\/config-[0-9a-f]{8}\.ts line 1/);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id } });
    const rejected = await prisma.agentEvent.findMany({ where: { runId: run.id, type: 'diff.rejected' } });
    expect(rejected).toHaveLength(1);
    expect(JSON.stringify(rejected[0]!.payload)).toContain('secret_detected');
    // Only the corrected commit was ever committed and pushed: one commit on the branch's history before the squash.
    const pr = await pullRequestOf(s, api.id);
    expect(pr.checkRuns.filter((c) => c.step === 'secrets').map((c) => [c.status, c.trigger])).toEqual([['passed', 'corrected']]);
    expect(pr.checkRuns.some((c) => c.trigger === 'initial')).toBe(false);
    // AC-15: the value (and every 8-character piece of it) is nowhere in the database or the stored logs.
    const token = fakeLeakedToken();
    const rows = JSON.stringify([
      await prisma.agentEvent.findMany({ where: { runId: run.id } }),
      await prisma.agentRun.findMany({ where: { taskId: api.id } }),
      await prisma.pullRequest.findMany({ where: { taskId: api.id } }),
      await prisma.checkRun.findMany({ where: { pullRequestId: pr.id } }),
      await prisma.defect.findMany({ where: { taskId: api.id } }),
      await prisma.artifact.findMany({ where: { taskId: api.id } }),
    ]);
    const logs = (await Promise.all(pr.checkRuns.map((c) => s.store.get(c.logKey, c.logSha256)))).map((b) => b.toString()).join('\n');
    for (let i = 0; i + 8 <= token.length; i++) {
      expect(rows).not.toContain(token.slice(i, i + 8));
      expect(logs).not.toContain(token.slice(i, i + 8));
    }
    expect(s.mainLog().join('\n')).not.toContain(token.slice(4, 20));
  });

  it('a second secret hit fails guardrail_rejected and pushes nothing', async () => {
    const leak = (): FakeReply => ({ kind: 'files', files: { 'api/src/k.ts': `export const k = '${fakeLeakedToken()}';\n`, 'api/src/k.test.ts': "import { it } from 'vitest';\nit('ok', () => {});\n" }, output: { summary: 's', approach: 'a', testsAdded: ['api/src/k.test.ts'], followUps: [] } });
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'engineer.code_change' ? leak() : { kind: 'fixture' }), quality: { securityReview: false, qaReview: false } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id } });
    expect(run).toMatchObject({ failureCategory: 'validation_error', failureDetail: 'guardrail_rejected', retryable: false });
    expect(run.guardrailReasons).toEqual([{ code: 'secret_detected', path: 'api/src/k.ts', line: 1, ruleId: 'github_token' }]);
    expect(await prisma.pullRequest.count({ where: { taskId: api.id } })).toBe(0);
    expect(s.branches()).toEqual(['refs/heads/main']);
  });

  it('a secret in the agent summary is rejected with path agent:summary', async () => {
    let calls = 0;
    const s = await setup({
      quality: { securityReview: false, qaReview: false },
      respond: (r) => (r.outputSchemaId === 'engineer.code_change' && calls++ === 0 ? { kind: 'files', files: { 'api/src/s.ts': 'export const s = 1;\n', 'api/src/s.test.ts': "import { it } from 'vitest';\nit('ok', () => {});\n" }, output: { summary: `Used ${fakeLeakedToken()} to test.`, approach: 'a', testsAdded: ['api/src/s.test.ts'], followUps: [] } } : { kind: 'fixture' }),
    });
    await s.orch.drain();
    const coding = s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding[1]!.prompt).toContain('agent:summary line 1');
    expect((await s.byKey('api')).status).toBe('succeeded');
  });

  it('a low-severity secret in a test file is pushed and tracked as a non-blocking secrets defect', async () => {
    const s = await setup({
      quality: { securityReview: false, qaReview: false },
      respond: (r) =>
        r.outputSchemaId === 'engineer.code_change'
          ? { kind: 'files', files: { 'api/src/a.ts': 'export const a = 1;\n', 'api/src/a.test.ts': `const password = '${SCANNER_FIXTURE_VALUE}';\nimport { it } from 'vitest';\nit('ok', () => {});\n` }, output: { summary: 's', approach: 'a', testsAdded: ['api/src/a.test.ts'], followUps: [] } }
          : { kind: 'fixture' },
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const defect = await prisma.defect.findFirstOrThrow({ where: { taskId: api.id, source: 'secrets' } });
    expect(defect).toMatchObject({ severity: 'low', blocking: false, remediable: false, status: 'open', ruleId: 'credential_assignment', preview: '(16 chars)', path: 'api/src/a.test.ts', line: 1 });
    expect(JSON.stringify(defect)).not.toContain('Zq7Rk2Wm');
  });
});

describe('role scope and the no-change answer (AC-11, AC-12)', () => {
  const withTask = (role: 'SECURITY' | 'QA'): EngineeringLeadTechnicalPlanOutput => ({
    ...base,
    engineeringTasks: [{ ...base.engineeringTasks[role === 'SECURITY' ? 3 : 4]!, dependsOn: [] }],
  });

  it('a QA change outside tests is rejected outside_role_scope with the path, then corrected', async () => {
    const s = await setup({ plan: withTask('QA'), scenarios: { qa: 'qa_outside_scope' }, quality: { securityReview: false, qaReview: false } });
    await s.orch.drain();
    const qaTask = await s.byKey('qa');
    expect(qaTask.status).toBe('succeeded');
    const coding = s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding).toHaveLength(2);
    expect(coding[1]!.prompt).toMatch(/qa-helper-[0-9a-f]{8}\.ts is neither/);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: qaTask.id } });
    const rejected = await prisma.agentEvent.findFirstOrThrow({ where: { runId: run.id, type: 'diff.rejected' } });
    expect(JSON.stringify(rejected.payload)).toContain('outside_role_scope');
  });

  it('a SECURITY task with a rationale and no change succeeds with no pull request and a delivery-less artifact', async () => {
    const s = await setup({ plan: withTask('SECURITY'), scenarios: { 'security-review': 'no_change' } });
    await s.orch.drain();
    const task = await s.byKey('security-review');
    expect(task.status).toBe('succeeded');
    expect(await prisma.pullRequest.count({ where: { taskId: task.id } })).toBe(0);
    expect(s.branches()).toEqual(['refs/heads/main']);
    expect(await prisma.pullRequestReview.count({ where: { pullRequest: { taskId: task.id } } })).toBe(0);
    const artifact = await prisma.artifact.findFirstOrThrow({ where: { taskId: task.id } });
    const content = JSON.parse((await s.store.get(artifact.storageKey, artifact.sha256)).toString()) as { delivery: unknown; noChange: { rationale: string } };
    expect(content.delivery).toBeNull();
    expect(content.noChange.rationale).toMatch(/no hardening change is needed/);
  });

  it('a rationale together with a changed file gets the corrective issue', async () => {
    let calls = 0;
    const s = await setup({
      plan: withTask('SECURITY'),
      quality: { securityReview: false, qaReview: false },
      respond: (r) =>
        r.outputSchemaId === 'engineer.code_change' && calls++ === 0
          ? { kind: 'files', files: { 'api/src/x.ts': 'export const x = 1;\n' }, output: { summary: 's', approach: 'a', testsAdded: [], followUps: [], noChangeRationale: 'Nothing to change because the framework already escapes output.' } }
          : { kind: 'fixture' },
    });
    await s.orch.drain();
    const coding = s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding[1]!.prompt).toContain('Either change files or explain why no change is needed');
    expect((await s.byKey('security-review')).status).toBe('succeeded');
  });
});

describe('reviewer availability and failures (AC-25, AC-33, AC-41)', () => {
  it('no SECURITY agent: no model call, run failed review_unavailable, task blocked agent_unavailable', async () => {
    const s = await setup({ security: false });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api).toMatchObject({ status: 'blocked', blockedReason: 'agent_unavailable' });
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'review_unavailable' });
    expect(await prisma.costRecord.count({ where: { taskId: api.id } })).toBe(0);
  });

  it('a suspended SECURITY agent blocks the same way; both reviews off proceeds with no review', async () => {
    const s = await setup();
    await prisma.agent.update({ where: { id: s.sec!.id }, data: { enabled: false, suspendedAt: new Date(), suspendedReason: 'max_tokens_per_run' } });
    await s.orch.drain();
    expect(await s.byKey('api')).toMatchObject({ status: 'blocked', blockedReason: 'agent_unavailable' });
    const off = await setup({ security: false, qa: true, quality: { securityReview: false, qaReview: false } });
    await off.orch.drain();
    const api = await off.byKey('api');
    expect(api.status).toBe('succeeded');
    expect(await prisma.pullRequestReview.count({ where: { pullRequest: { taskId: api.id } } })).toBe(0);
  });

  it('a rate-limited review defers the review run and the coding run; the pull request closes; no attempt is spent (REQ-46, AC-36)', async () => {
    let reviews = 0;
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'security.review' && reviews++ === 0 ? { kind: 'rate_limited', window: 'five_hour', resetsAt } : { kind: 'fixture' }) });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    const attemptsBefore = (await prisma.job.findUniqueOrThrow({ where: { id: job!.id } })).attempts;
    expect(await s.orch.process(job!)).toBe('deferred');
    const api = await s.byKey('api');
    expect(api).toMatchObject({ status: 'queued', attempts: 0 });
    const runs = await prisma.agentRun.findMany({ where: { taskId: api.id } });
    expect(runs.find((r) => r.parentRunId === null)).toMatchObject({ status: 'deferred', failureCategory: 'provider_rate_limited', deferralWindow: 'five_hour', deferralResetsAt: resetsAt });
    expect(runs.find((r) => r.purpose === 'security_review')).toMatchObject({ status: 'deferred', failureCategory: 'provider_rate_limited' });
    expect(await pullRequestOf(s, api.id)).toMatchObject({ status: 'closed', closedReason: 'run_failed' });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job!.id } })).attempts).toBe(attemptsBefore - 1);
    // After the reset the task runs again from the latest main and merges.
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
  });

  it('after a deferral the next run replaces its own recorded branch only: a branch someone moved meanwhile is refused (C-18)', async () => {
    let reviews = 0;
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'security.review' && reviews++ === 0 ? { kind: 'rate_limited', window: 'five_hour', resetsAt } : { kind: 'fixture' }) });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!)).toBe('deferred');
    // The deferred run pushed task/api-1; someone moves it to another commit before the reset.
    const bare = s.local.repositoryPath(s.project.id);
    const tree = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'main^{tree}'], { encoding: 'utf8' }).trim();
    const side = execFileSync('git', ['--git-dir', bare, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit-tree', tree, '-p', 'main', '-m', 'someone else'], { encoding: 'utf8' }).trim();
    execFileSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/task/api-1', side]);
    await s.makeDue();
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const last = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, purpose: 'task' }, orderBy: { id: 'desc' } });
    expect(last).toMatchObject({ status: 'failed', failureDetail: 'provider_refused', failureReason: 'branch_exists' });
    expect(execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/task/api-1'], { encoding: 'utf8' }).trim()).toBe(side);
  });

  it('an invalid review output twice fails the coding run review_invalid, not retried, and closes the pull request (AC-33)', async () => {
    const s = await setup({ scenarios: { api: 'invalid_review' } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(run).toMatchObject({ status: 'failed', failureCategory: 'validation_error', failureDetail: 'review_invalid', retryable: false });
    const pr = await pullRequestOf(s, api.id);
    expect(pr).toMatchObject({ status: 'closed', closedReason: 'run_failed' });
    expect(pr.reviews.find((r) => r.kind === 'security')).toMatchObject({ verdict: 'error', documentKey: null });
    expect(reviewPrompts(s, 'security.review')).toHaveLength(2);
  });

  it('a review transport error fails the coding run retryable review_unavailable; the task is queued again', async () => {
    let reviews = 0;
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'security.review' && reviews++ === 0 ? { kind: 'error' } : { kind: 'fixture' }) });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!)).toBe('retry');
    const api = await s.byKey('api');
    expect(api.status).toBe('queued');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(run).toMatchObject({ failureCategory: 'tool_error', failureDetail: 'review_unavailable', retryable: true });
    // The paid review's cost is recorded on its own run.
    expect((await costByPurpose(api.id)).security).toBe(1);
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
  });

  it('a reviewer going over its tokens-per-run limit in its call is suspended; the coding run fails and the task is blocked (AC-41)', async () => {
    const big = { inputTokens: 50_000, outputTokens: 700, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const s = await setup({ securityMaxTokens: 30_000, respond: (r) => (r.outputSchemaId === 'security.review' ? { kind: 'fixture', usage: big } : { kind: 'fixture' }) });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api).toMatchObject({ status: 'blocked', blockedReason: 'agent_unavailable' });
    const review = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, purpose: 'security_review' } });
    expect(review.status).toBe('budget_exceeded');
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: s.sec!.id } })).toMatchObject({ suspendedReason: 'max_tokens_per_run' });
    expect(await prisma.auditLog.count({ where: { action: 'agent.suspended', targetId: s.sec!.id } })).toBe(1);
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } })).toMatchObject({ failureDetail: 'review_unavailable' });
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: s.be.id } })).toMatchObject({ suspendedAt: null });
  });
});

describe('merged truth and the merge guard (AC-23, AC-45)', () => {
  it('a merged run whose post-call check exceeds the token limit is recorded succeeded and the agent suspended (REQ-56)', async () => {
    // The coding call reports 40,000 tokens: over the 30,000 limit only after the call.
    const s = await setup({
      backendMaxTokens: 30_000,
      respond: (r) => (r.outputSchemaId === 'engineer.code_change' ? { kind: 'fixture', usage: { inputTokens: 40_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } : { kind: 'fixture' }),
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    expect(await prisma.artifact.count({ where: { taskId: api.id, kind: 'code_change' } })).toBe(1);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(run.status).toBe('succeeded');
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: s.be.id } })).toMatchObject({ suspendedReason: 'max_tokens_per_run' });
    expect(await prisma.agentEvent.count({ where: { runId: run.id, type: 'budget.blocked' } })).toBe(1);
  });

  it('refuses a local merge while the gate is not merge-ready (a blocking defect appeared after the reviews, AC-23)', async () => {
    const ref: { s?: Setup } = {};
    let installs = 0;
    let moved = false;
    const s = await setup({
      sandbox: (request) => {
        // During the first test step, main moves (an empty commit), so the merge rebases and reruns the checks.
        if (request.step === 'test' && !moved) {
          moved = true;
          const bare = ref.s!.local.repositoryPath(ref.s!.project.id);
          const tree = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'main^{tree}'], { encoding: 'utf8' }).trim();
          const commit = execFileSync('git', ['--git-dir', bare, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit-tree', tree, '-p', 'main', '-m', 'side'], { encoding: 'utf8' }).trim();
          execFileSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/main', commit]);
        }
        return { status: 'passed' };
      },
      // The rerun install waits until a blocking defect exists: the gate is derived after the checks, before the swap.
      sandboxGate: (request) => (request.step === 'install' && installs++ === 1 ? injectBlockingDefect(ref.s!) : undefined),
    });
    ref.s = s;
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(run).toMatchObject({ failureCategory: 'tool_error', retryable: false });
    expect(run.failureMessage).toMatch(/not merge-ready/);
    // main holds the template and the side commit only: no update-ref happened.
    expect(s.mainLog()).toHaveLength(2);
    expect(s.mainLog().join('\n')).not.toContain(`AICO-Task: ${api.id}`);
  });
});

/** Inserts an open blocking defect on the task's open pull request (as if a concurrent writer raced the reviews). */
async function injectBlockingDefect(s: Setup) {
  const api = await s.byKey('api');
  const pr = await prisma.pullRequest.findFirst({ where: { taskId: api.id, status: 'open' } });
  if (!pr) return;
  const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
  if (await prisma.defect.count({ where: { pullRequestId: pr.id, title: 'Injected' } })) return;
  await prisma.defect.create({
    data: {
      organizationId: s.organizationId,
      projectId: s.project.id,
      repositoryId: pr.repositoryId,
      taskId: api.id,
      pullRequestId: pr.id,
      runId: run.id,
      source: 'qa_review',
      severity: 'critical',
      category: 'other',
      title: 'Injected',
      description: 'd',
      recommendation: 'r',
      fingerprint: 'f'.repeat(64),
      blocking: true,
      remediable: false,
    },
  });
}

describe('the dependency audit (AC-20, AC-21)', () => {
  const highReport = JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {
      fastify: { name: 'fastify', severity: 'high', via: [{ source: 1101, name: 'fastify', title: 'Header injection', url: 'https://github.com/advisories/GHSA-x', severity: 'high', range: '<5.13.0' }], range: '<5.13.0', fixAvailable: true },
    },
  });

  it('a high advisory becomes a non-remediable audit defect: reviews ran, no remediation, decision not_remediable; accepted, the next pull request passes', async () => {
    const plan: EngineeringLeadTechnicalPlanOutput = { ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, dependsOn: [] }, { ...base.engineeringTasks[1]!, key: 'later', objective: 'later', dependsOn: ['api'] }] };
    const s = await setup({ plan, audit: () => ({ status: 'completed', report: highReport }) });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const pr = await pullRequestOf(s, api.id);
    expect(pr.checkRuns.find((c) => c.step === 'audit')).toMatchObject({ status: 'failed' });
    expect(pr.reviews).toHaveLength(2);
    expect(s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.remediation')).toHaveLength(0);
    const defect = await prisma.defect.findFirstOrThrow({ where: { taskId: api.id, source: 'audit' } });
    expect(defect).toMatchObject({ remediable: false, blocking: true, severity: 'high', advisoryUrl: 'https://github.com/advisories/GHSA-x', status: 'open' });
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    expect((approval.payload as unknown as QualityGatePayload).stoppedBecause).toBe('not_remediable');
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Template update pending', queue: s.orch.queue }));
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: defect.id } })).status).toBe('accepted');
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    // The next pull request in the repository: the accepted advisory no longer blocks and gets no second row.
    const later = await s.byKey('later');
    expect(later.status).toBe('succeeded');
    expect((await pullRequestOf(s, later.id)).checkRuns.find((c) => c.step === 'audit')).toMatchObject({ status: 'passed' });
    expect(await prisma.defect.count({ where: { repositoryId: pr.repositoryId, source: 'audit' } })).toBe(1);
    // One container per lockfile and 24 h: the second pull request used the cached result.
    expect(s.sandbox.audits).toHaveLength(1);
  });

  it('falls back to a recent result marked stale, and fails closed without one (retryable, check_infrastructure, audit)', async () => {
    const s = await setup({ audit: () => ({ status: 'error' }), quality: { securityReview: false, qaReview: false } });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!)).toBe('retry');
    const api = await s.byKey('api');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(run).toMatchObject({ failureCategory: 'tool_error', failureDetail: 'check_infrastructure', failedStep: 'audit', retryable: true });
    // A 3-day-old result of this lockfile: the next attempt uses it, marked stale.
    const repo = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
    const lockfile = execFileSync('git', ['--git-dir', s.local.repositoryPath(s.project.id), 'show', 'main:package-lock.json']);
    const sha = (await import('node:crypto')).createHash('sha256').update(lockfile).digest('hex');
    const { uuidv7, auditLogStorageKey } = await import('@aico/artifact-store');
    const auditId = uuidv7();
    const key = auditLogStorageKey({ organizationId: s.organizationId, projectId: s.project.id, auditId });
    const stored = await s.store.put(key, Buffer.from('{}'));
    await prisma.dependencyAudit.create({
      data: { id: auditId, organizationId: s.organizationId, repositoryId: repo.id, lockfileSha256: sha, status: 'passed', advisories: [], counts: {}, logKey: key, logSha256: stored.sha256, logSizeBytes: stored.size, ranAt: new Date(Date.now() - 3 * 24 * 3600_000) },
    });
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    const audit = (await pullRequestOf(s, api.id)).checkRuns.find((c) => c.step === 'audit')!;
    expect(audit.status).toBe('passed');
    expect(audit.summary).toMatch(/stale result from \d{4}-\d{2}-\d{2}/);
  });
});

describe('policy snapshot, docs-only changes and the test-results file (AC-6, AC-19, REQ-33)', () => {
  it('a policy change mid-run does not affect the running attempt; the next task sees it', async () => {
    let flipped = false;
    const ref: { s?: Setup } = {};
    const plan: EngineeringLeadTechnicalPlanOutput = { ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, dependsOn: [] }, { ...base.engineeringTasks[1]!, key: 'later', objective: 'later', dependsOn: ['api'] }] };
    const s = await setup({
      plan,
      quality: { securityReview: false, qaReview: false },
      respond: (r) => {
        if (r.outputSchemaId === 'engineer.code_change' && !flipped) {
          flipped = true;
          void prisma.organization
            .update({ where: { id: ref.s!.organizationId }, data: { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, securityReview: false, qaReview: false, lint: false } } })
            .then(() => undefined);
        }
        return { kind: 'fixture' };
      },
    });
    ref.s = s;
    await s.orch.drain();
    const first = await pullRequestOf(s, (await s.byKey('api')).id);
    expect((first.gatePolicy as { lint: boolean }).lint).toBe(true);
    expect(first.checkRuns.find((c) => c.step === 'lint')).toMatchObject({ status: 'passed' });
    const second = await pullRequestOf(s, (await s.byKey('later')).id);
    expect((second.gatePolicy as { lint: boolean }).lint).toBe(false);
    expect(second.checkRuns.find((c) => c.step === 'lint')).toMatchObject({ status: 'skipped', summary: 'Off by policy.' });
  });

  it('skips the reviews of a documentation-only change with one skipped row per kind', async () => {
    const s = await setup({
      respond: (r) =>
        r.outputSchemaId === 'engineer.code_change' ? { kind: 'files', files: { 'docs/briefs.md': '# Briefs\n' }, output: { summary: 's', approach: 'a', testsAdded: [], followUps: [] } } : { kind: 'fixture' },
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const pr = await pullRequestOf(s, api.id);
    expect(pr.reviews.map((r) => [r.kind, r.verdict, r.skipReason, r.runId]).sort()).toEqual([
      ['qa', 'skipped', 'docs_only', null],
      ['security', 'skipped', 'docs_only', null],
    ]);
    expect(reviewPrompts(s, 'security.review')).toHaveLength(0);
  });

  it('a test-results file written before the test step is gone when the test step starts (AC-19)', async () => {
    const seen: boolean[] = [];
    const s = await setup({
      quality: { securityReview: false, qaReview: false },
      sandbox: (request: SandboxRunRequest) => {
        const file = path.join(request.workspaceDir, '.aico', 'test-results.json');
        if (request.step === 'build') {
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, '{"forged":true}');
        }
        if (request.step === 'test') seen.push(existsSync(file));
        return { status: 'passed' };
      },
    });
    await s.orch.drain();
    expect(seen).toEqual([false]);
  });
});

/**
 * The orchestrator's heartbeat, pausable (R4): `pause` stops renewals and waits for one in flight, so a lease the test
 * expires is not renewed behind its back; `resume` lets the next renewal find the lease gone.
 */
function pausableHeartbeat(orch: Orchestrator) {
  const real = orch.heartbeat.bind(orch);
  const inFlight = new Set<Promise<unknown>>();
  let paused = false;
  orch.heartbeat = (job) => {
    if (paused) return Promise.resolve('held' as const);
    const renewal = real(job);
    inFlight.add(renewal);
    renewal.then(
      () => inFlight.delete(renewal),
      () => inFlight.delete(renewal),
    );
    return renewal;
  };
  return {
    pause: async () => {
      paused = true;
      await Promise.allSettled([...inFlight]);
    },
    resume: () => {
      paused = false;
    },
  };
}

describe('cancel and crash during reviews (AC-43, AC-44)', () => {
  /** A transport whose review calls wait until released (or aborted). */
  function holdingReviews(release: Promise<void>) {
    return (fake: FakeTransport): ModelTransport => ({
      name: 'fake',
      generate: async (request: GenerateRequest) => {
        if (request.outputSchemaId === 'security.review' || request.outputSchemaId === 'qa.review') {
          await Promise.race([
            release,
            new Promise<void>((resolve) => {
              if (request.signal.aborted) return resolve();
              request.signal.addEventListener('abort', () => resolve(), { once: true });
            }),
          ]);
        }
        return fake.generate(request);
      },
    });
  }

  it('cancelling the project during the reviews cancels both review runs and the coding run, and leaves no export', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const s = await setup({ transport: holdingReviews(gate), heartbeatMs: 100 });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    const running = s.orch.process(job!);
    const api = await s.byKey('api');
    const deadline = Date.now() + 20_000;
    while ((await prisma.agentRun.count({ where: { taskId: api.id, parentRunId: { not: null }, status: 'running' } })) < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    await tx((db) => cancelProject(db, { organizationId: s.organizationId, projectId: s.project.id, userId: s.userId }));
    expect(await running).toBe('cancelled');
    release();
    const runs = await prisma.agentRun.findMany({ where: { taskId: api.id }, orderBy: { purpose: 'asc' } });
    expect(runs.map((r) => [r.purpose, r.status])).toEqual([
      ['task', 'cancelled'],
      ['security_review', 'cancelled'],
      ['qa_review', 'cancelled'],
    ]);
    expect(runs.find((r) => r.purpose === 'security_review')!.failureCategory).toBe('cancelled_by_owner');
    expect((await pullRequestOf(s, api.id))).toMatchObject({ status: 'closed', closedReason: 'cancelled' });
    expect(readdirSync(path.join(s.workspaceRoot, 'rv'))).toEqual([]);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('cancelled');
  });

  it('a crash during the reviews: the reaper ends the coding and review runs, removes the export, and the next attempt supersedes the pull request', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const s = await setup({ transport: holdingReviews(gate), heartbeatMs: 100 });
    const heartbeats = pausableHeartbeat(s.orch);
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    const running = s.orch.process(job!);
    const api = await s.byKey('api');
    const deadline = Date.now() + 20_000;
    while ((await prisma.agentRun.count({ where: { taskId: api.id, parentRunId: { not: null }, status: 'running' } })) < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    const coding = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(existsSync(path.join(s.workspaceRoot, 'rv', coding.id))).toBe(true);
    // The worker "dies": its heartbeat stops (no renewal in flight), its lease expires and another worker reaps it.
    await heartbeats.pause();
    await prisma.job.update({ where: { id: job!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await s.orch.withWorkerId('w2').reapExpiredLeases()).toBe(1);
    // Back to life: its next renewal finds the lease gone and stops the run.
    heartbeats.resume();
    const reaped = await prisma.agentRun.findMany({ where: { taskId: api.id, attempt: 1 } });
    expect(reaped).toHaveLength(3);
    expect(reaped.every((r) => r.status === 'failed' && r.failureCategory === 'timeout')).toBe(true);
    expect(existsSync(path.join(s.workspaceRoot, 'rv', coding.id))).toBe(false);
    release();
    expect(await running).toBe('late');
    // The next attempt supersedes the first pull request.
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    const prs = await prisma.pullRequest.findMany({ where: { taskId: api.id }, orderBy: { createdAt: 'asc' } });
    expect(prs.map((p) => p.status)).toEqual(expect.arrayContaining(['merged']));
    expect(prs[0]!.status === 'closed' ? prs[0]!.closedReason : 'merged').toMatch(/superseded|run_failed|merged/);
  });
});

describe('sibling merge after the reviews (AC-39)', () => {
  it('reruns install, build, lint and test with trigger rebased; no new review or audit rows', async () => {
    const be = base.engineeringTasks[1]!;
    const plan: EngineeringLeadTechnicalPlanOutput = { ...base, engineeringTasks: [{ ...be, key: 'one', objective: 'one', dependsOn: [] }, { ...be, key: 'two', objective: 'two', dependsOn: [] }] };
    const disjoint: FakeResponder = (request) => {
      if (request.outputSchemaId !== 'engineer.code_change') return { kind: 'fixture' };
      const tag = JSON.stringify(request.prompt).includes('\\"objective\\":\\"one\\"') ? 'one' : 'two';
      return {
        kind: 'files',
        files: { [`api/src/${tag}.ts`]: `export const ${tag} = 1;\n`, [`api/src/${tag}.test.ts`]: "import { it } from 'vitest';\nit('ok', () => {});\n" },
        output: { summary: tag, approach: tag, testsAdded: [`api/src/${tag}.test.ts`], followUps: [] },
      };
    };
    const s = await setup({ plan, respond: disjoint });
    await s.runPlanning();
    const jobs = await s.orch.claim(2);
    expect(jobs).toHaveLength(2);
    expect(await Promise.all(jobs.map((job) => s.orch.process(job)))).toEqual(['succeeded', 'succeeded']);
    const prs = await prisma.pullRequest.findMany({ where: { projectId: s.project.id }, include: { checkRuns: true, reviews: true } });
    const rebased = prs.find((p) => p.checkRuns.some((c) => c.trigger === 'rebased'))!;
    expect(rebased).toBeDefined();
    expect(rebased.checkRuns.filter((c) => c.trigger === 'rebased').map((c) => c.step).sort()).toEqual(['build', 'install', 'lint', 'test']);
    expect(rebased.reviews.every((r) => r.headSha === rebased.reviewedHeadSha)).toBe(true);
    expect(rebased.reviews).toHaveLength(2);
    expect(rebased.headSha).not.toBe(rebased.reviewedHeadSha);
    expect(rebased.checkRuns.filter((c) => c.step === 'audit' || c.step === 'secrets')).toHaveLength(2);
    expect(prs.every((p) => p.status === 'merged')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Phase 5 review fixes (security S5-*, performance P-*).

const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/** Every 8-character piece of the leaked token is absent from `text`. */
function expectNoToken(text: string) {
  const token = fakeLeakedToken();
  for (let i = 0; i + 8 <= token.length; i++) expect(text).not.toContain(token.slice(i, i + 8));
}

async function everythingOf(s: Setup, taskId: string) {
  const runs = await prisma.agentRun.findMany({ where: { taskId } });
  const reviews = await prisma.pullRequestReview.findMany({ where: { pullRequest: { taskId } } });
  const docs = await Promise.all(reviews.filter((r) => r.documentKey).map((r) => s.store.get(r.documentKey!, r.documentSha256!)));
  return JSON.stringify([
    runs,
    await prisma.agentEvent.findMany({ where: { runId: { in: runs.map((r) => r.id) } } }),
    reviews,
    await prisma.defect.findMany({ where: { taskId } }),
    docs.map((d) => d.toString()),
  ]);
}

describe('reviewer and test-plan text never stores a secret value (S5-4)', () => {
  const leakyReview = (prompt: string) => {
    const clean = fakeSecurityReview(prompt, null);
    return { ...clean, summary: `The config hard-codes ${fakeLeakedToken()}.` };
  };

  it('a review that reproduces a secret gets the corrective call (location only) and the clean output is stored', async () => {
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'security.review' && !r.prompt.includes('<validation_errors>') ? { kind: 'output', output: leakyReview(r.prompt) } : { kind: 'fixture' }) });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const prompts = reviewPrompts(s, 'security.review');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.prompt).toContain('summary (line 1 of that text) reproduces a secret value (rule github_token)');
    expectNoToken(prompts[1]!.prompt.split('<validation_errors>')[1]!);
    expectNoToken(await everythingOf(s, api.id));
  });

  it('a secret still there after the corrective call is masked before the review, its document, defects and events are stored', async () => {
    const s = await setup({
      respond: (r) => {
        if (r.outputSchemaId !== 'security.review') return { kind: 'fixture' };
        const output = leakyReview(r.prompt);
        // A low (non-blocking) finding that quotes the value too.
        const finding = { id: 'SF-1', severity: 'low' as const, category: 'secrets' as const, path: 'package.json', title: 'Hard-coded token', description: `token = "${fakeLeakedToken()}"`, recommendation: 'Read it from the environment.' };
        return { kind: 'output', output: { ...output, findings: [finding] } };
      },
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(reviewPrompts(s, 'security.review')).toHaveLength(2);
    const review = (await pullRequestOf(s, api.id)).reviews.find((r) => r.kind === 'security')!;
    expect(review.summary).toContain('[redacted]');
    const defect = await prisma.defect.findFirstOrThrow({ where: { taskId: api.id, source: 'security_review' } });
    expect(defect.description).toContain('[redacted]');
    expectNoToken(await everythingOf(s, api.id));
  });

  it('a QA test plan that reproduces a secret gets the corrective call; a persisting one is masked in the artifact', async () => {
    const leakyPlan = (prompt: string) => ({ ...fakeTestPlan(prompt), summary: `Use the key ${fakeLeakedToken()} in staging.` });
    const corrected = await setup({ respond: (r) => (r.outputSchemaId === 'qa.test_plan' && !r.prompt.includes('<validation_errors>') ? { kind: 'output', output: leakyPlan(r.prompt) } : { kind: 'fixture' }) });
    await corrected.runPlanning();
    const plans = corrected.fake.requests.filter((r) => r.outputSchemaId === 'qa.test_plan');
    expect(plans).toHaveLength(2);
    expect(plans[1]!.prompt).toContain('summary (line 1 of that text) reproduces a secret value');
    const stuck = await setup({ respond: (r) => (r.outputSchemaId === 'qa.test_plan' ? { kind: 'output', output: leakyPlan(r.prompt) } : { kind: 'fixture' }) });
    await stuck.runPlanning();
    const planTask = await stuck.byKey('qa-test-plan');
    expect(planTask.status).toBe('succeeded');
    const artifact = await prisma.artifact.findFirstOrThrow({ where: { taskId: planTask.id } });
    const content = (await stuck.store.get(artifact.storageKey, artifact.sha256)).toString();
    expect(content).toContain('[redacted]');
    expectNoToken(content);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: planTask.id } });
    expectNoToken(JSON.stringify(await prisma.agentEvent.findMany({ where: { runId: run.id } })));
  });
});

describe('the dependency audit after a fix (S5-3) and its timeout (P-5)', () => {
  const highReport = JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {
      fastify: { name: 'fastify', severity: 'high', via: [{ source: 1101, name: 'fastify', title: 'Header injection', url: 'https://github.com/advisories/GHSA-x', severity: 'high', range: '<5.13.0' }], range: '<5.13.0', fixAvailable: true },
    },
  });

  it('an advisory whose defect was fixed blocks again when it reappears, as a new open defect', async () => {
    const plan: EngineeringLeadTechnicalPlanOutput = { ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, dependsOn: [] }, { ...base.engineeringTasks[1]!, key: 'later', objective: 'later', dependsOn: ['api'] }] };
    const s = await setup({ plan, audit: () => ({ status: 'completed', report: highReport }), quality: { securityReview: false, qaReview: false } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const first = await prisma.defect.findFirstOrThrow({ where: { taskId: api.id, source: 'audit' } });
    // As an audit that no longer reported it would: the defect is fixed (then the gate is accepted and api merges).
    await prisma.defect.update({ where: { id: first.id }, data: { status: 'fixed', resolvedAt: new Date() } });
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Fixed upstream', queue: s.orch.queue }));
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    // The next pull request's audit reports the advisory again: it blocks.
    const later = await s.byKey('later');
    expect(later.status).toBe('awaiting_approval');
    const audits = await prisma.defect.findMany({ where: { repositoryId: first.repositoryId, source: 'audit' }, orderBy: { id: 'asc' } });
    expect(audits.map((d) => [d.status, d.fingerprint === first.fingerprint])).toEqual([
      ['fixed', true],
      ['open', true],
    ]);
    expect((await pullRequestOf(s, later.id)).checkRuns.find((c) => c.step === 'audit')).toMatchObject({ status: 'failed' });
    const payload = (await prisma.approval.findFirstOrThrow({ where: { subjectId: later.id } })).payload as unknown as QualityGatePayload;
    expect(payload).toMatchObject({ stoppedBecause: 'not_remediable', blockingDefects: [expect.objectContaining({ defectId: audits[1]!.id })] });
  });

  it('gives the audit container at most 60 s even with a longer step timeout', async () => {
    const s = await setup({ stepTimeoutMs: 300_000, quality: { securityReview: false, qaReview: false } });
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(s.sandbox.audits.map((a) => a.timeoutMs)).toEqual([60_000]);
    const audit = (await pullRequestOf(s, (await s.byKey('api')).id)).checkRuns.find((c) => c.step === 'audit')!;
    expect(audit).toMatchObject({ timeoutSeconds: 60, stepLimitSeconds: 300 });
  });
});

describe('the test results file is never read through a link (S5-8)', () => {
  const evidence = JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, success: true, testResults: [{ name: 'forged', status: 'passed', assertionResults: [{ title: 'forged', status: 'passed' }] }] });

  it('a .aico symlink planted during the test step is refused: the QA review gets the log tail, the target is untouched', async () => {
    const outside = mkdtempSync(path.join(scratch, 'outside-'));
    writeFileSync(path.join(outside, 'test-results.json'), evidence);
    const s = await setup({
      sandbox: (request: SandboxRunRequest) => {
        if (request.step === 'test') symlinkSync(outside, path.join(request.workspaceDir, '.aico'));
        return { status: 'passed' };
      },
    });
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    const qaInputs = handoffInputs(reviewPrompts(s, 'qa.review')[0]!.prompt);
    expect(qaInputs.testResults).toBeUndefined();
    expect(qaInputs.testLogTail).toBeDefined();
    expect(readFileSync(path.join(outside, 'test-results.json'), 'utf8')).toBe(evidence);
  });

  it('containedResultsFile accepts only a real .aico directory and a file inside it', async () => {
    const ws = mkdtempSync(path.join(scratch, 'ws-'));
    const file = path.join(ws, '.aico', 'test-results.json');
    expect(await containedResultsFile(ws, file)).toBeNull();
    mkdirSync(path.join(ws, '.aico'));
    writeFileSync(file, evidence);
    expect(await containedResultsFile(ws, file)).toBe(file);
    rmSync(file);
    const outside = mkdtempSync(path.join(scratch, 'out-'));
    writeFileSync(path.join(outside, 'x.json'), evidence);
    symlinkSync(path.join(outside, 'x.json'), file);
    expect(await containedResultsFile(ws, file)).toBeNull();
    rmSync(path.join(ws, '.aico'), { recursive: true });
    symlinkSync(outside, path.join(ws, '.aico'));
    writeFileSync(path.join(outside, 'test-results.json'), evidence);
    expect(await containedResultsFile(ws, file)).toBeNull();
  });
});

describe('review rounds and the run deadline (P-1, P-2, P-3)', () => {
  it('stops for the owner (time_exhausted) instead of starting a round it cannot finish: awaiting_decision, not timed_out', async () => {
    // Round 0 starts with ≥ 2 × 4 s + 1.5 s left; the slow review (3 s) leaves less, so no remediation round starts.
    const slowFirstReview = (fake: FakeTransport): ModelTransport => ({
      name: 'fake',
      generate: async (request: GenerateRequest) => {
        if (request.outputSchemaId === 'security.review') await sleepFor(3_000, request.signal);
        return fake.generate(request);
      },
    });
    const s = await setup({ scenarios: { api: 'security_fixed_round1' }, transport: slowFirstReview, codingRunTimeoutMs: 12_000, reviewCallTimeoutMs: 4_000, decisionReserveMs: 1_500 });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, parentRunId: null } });
    expect(run.status).toBe('needs_input');
    expect(run.status).not.toBe('timed_out');
    const payload = (await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } })).payload as unknown as QualityGatePayload;
    expect(payload).toMatchObject({ stoppedBecause: 'time_exhausted', rounds: 0, blockingDefectCount: 1 });
    expect(s.fake.requests.filter((r) => r.outputSchemaId === 'engineer.remediation')).toHaveLength(0);
    expect((await pullRequestOf(s, api.id))).toMatchObject({ status: 'open', phase: 'awaiting_decision' });
  });

  it('stops the sibling review when one review fails: the slow QA review is cancelled, the run ends at once', async () => {
    const slowQa = (fake: FakeTransport): ModelTransport => ({
      name: 'fake',
      generate: async (request: GenerateRequest) => {
        if (request.outputSchemaId === 'qa.review') await sleepFor(25_000, request.signal);
        return fake.generate(request);
      },
    });
    const s = await setup({ scenarios: { api: 'invalid_review' }, transport: slowQa });
    await s.runPlanning();
    const [job] = await s.orch.claim(1);
    const started = Date.now();
    await s.orch.process(job!);
    expect(Date.now() - started).toBeLessThan(15_000);
    const api = await s.byKey('api');
    const runs = await prisma.agentRun.findMany({ where: { taskId: api.id } });
    expect(runs.find((r) => r.parentRunId === null)).toMatchObject({ failureDetail: 'review_invalid', retryable: false });
    expect(runs.find((r) => r.purpose === 'qa_review')).toMatchObject({ status: 'cancelled', failureMessage: 'Stopped because the other review of this round failed.', failureCategory: null });
  });

  it('a pull request too large for the reviewer is reviewed with a smaller diff, the reviewer never suspended', async () => {
    const big = Array.from({ length: 3000 }, (_, i) => `// line ${i} ${'x'.repeat(30)}`).join('\n');
    const s = await setup({
      securityMaxTokens: 30_000,
      respond: (r) => {
        if (r.outputSchemaId !== 'engineer.code_change') return { kind: 'fixture' };
        return { kind: 'files', files: { 'api/src/big.ts': `${big}\nexport const big = 1;\n`, 'api/src/big.test.ts': "import { it } from 'vitest';\nit('ok', () => {});\n" }, output: { summary: 's', approach: 'a', testsAdded: ['api/src/big.test.ts'], followUps: [] } };
      },
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const security = reviewPrompts(s, 'security.review')[0]!;
    const qa = reviewPrompts(s, 'qa.review')[0]!;
    const secInputs = handoffInputs(security.prompt);
    expect(secInputs.diffTruncated).toBe(true);
    expect((secInputs.diff as string).length).toBeLessThan((handoffInputs(qa.prompt).diff as string).length);
    expect((secInputs.changedFiles as { path: string }[]).map((f) => f.path)).toEqual(expect.arrayContaining(['api/src/big.ts']));
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: s.sec!.id } })).toMatchObject({ enabled: true, suspendedAt: null });
  });

  it('a pull request too large even without a diff fails the run (not retried) without suspending the reviewer', async () => {
    const s = await setup({ securityMaxTokens: 200 });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const runs = await prisma.agentRun.findMany({ where: { taskId: api.id } });
    expect(runs.find((r) => r.parentRunId === null)).toMatchObject({ failureDetail: 'review_unavailable', retryable: false, failureCategory: 'validation_error' });
    expect(runs.find((r) => r.purpose === 'security_review')).toMatchObject({ status: 'failed', retryable: false });
    expect(runs.find((r) => r.purpose === 'security_review')!.failureMessage).toMatch(/too large to review/);
    expect(reviewPrompts(s, 'security.review')).toHaveLength(0);
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: s.sec!.id } })).toMatchObject({ enabled: true, suspendedAt: null });
  });
});

describe('secrets in changed paths and per-repository fingerprints (S5-2, S5-6)', () => {
  it('rejects a change whose file name carries a token: masked path, no line, nothing pushed', async () => {
    const leak = (): FakeReply => ({
      kind: 'files',
      files: { [`api/src/${fakeLeakedToken()}.ts`]: 'export const k = 1;\n', 'api/src/k.test.ts': "import { it } from 'vitest';\nit('ok', () => {});\n" },
      output: { summary: 's', approach: 'a', testsAdded: ['api/src/k.test.ts'], followUps: [] },
    });
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'engineer.code_change' ? leak() : { kind: 'fixture' }), quality: { securityReview: false, qaReview: false } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id } });
    expect(run).toMatchObject({ failureDetail: 'guardrail_rejected' });
    expect(run.guardrailReasons).toEqual([{ code: 'secret_detected', path: expect.stringMatching(/^api\/src\/\[redacted\]\**\.ts$/), ruleId: 'github_token' }]);
    expectNoToken(JSON.stringify(run));
    expect(s.branches()).toEqual(['refs/heads/main']);
  });

  it('keys the secret defect fingerprint with the repository salt', async () => {
    const line = `const password = '${SCANNER_FIXTURE_VALUE}';`;
    const files = { 'api/src/a.ts': 'export const a = 1;\n', 'api/src/a.test.ts': `${line}\nimport { it } from 'vitest';\nit('ok', () => {});\n` };
    const s = await setup({
      respond: (r) => (r.outputSchemaId === 'engineer.code_change' ? { kind: 'files', files, output: { summary: 's', approach: 'a', testsAdded: ['api/src/a.test.ts'], followUps: [] } } : { kind: 'fixture' }),
      quality: { securityReview: false, qaReview: false },
    });
    await s.orch.drain();
    const defect = await prisma.defect.findFirstOrThrow({ where: { taskId: (await s.byKey('api')).id, source: 'secrets' } });
    const { secretSalt } = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
    const keyed = scanSecrets([{ path: 'api/src/a.test.ts', line: 1, text: line }], { salt: secretSalt })[0]!;
    expect(defect.fingerprint).toBe(secretFingerprint({ ruleId: 'credential_assignment', path: 'api/src/a.test.ts', fingerprint12: keyed.fingerprint12 }));
    const unkeyed = createHash('sha256').update(SCANNER_FIXTURE_VALUE).digest('hex').slice(0, 12);
    expect(defect.fingerprint).not.toBe(secretFingerprint({ ruleId: 'credential_assignment', path: 'api/src/a.test.ts', fingerprint12: unkeyed }));
  });
});

describe('quality-gate decision locks (P-8)', () => {
  it('locks only the listed defects and this pull request’s: an unrelated open defect of the project, held by another transaction, does not block the decision', async () => {
    const s = await setup({ scenarios: { api: 'exhaust' }, quality: { maxRemediationRounds: 0, qaReview: false } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('awaiting_approval');
    const pr = await pullRequestOf(s, api.id);
    const listed = await prisma.defect.findFirstOrThrow({ where: { pullRequestId: pr.id, blocking: true } });
    // An open defect of the same project that the decision does not write (no pull request).
    const unrelated = await prisma.defect.create({
      data: {
        organizationId: s.organizationId, projectId: s.project.id, repositoryId: pr.repositoryId, taskId: api.id, pullRequestId: null, runId: listed.runId,
        source: 'qa_review', severity: 'low', category: 'other', title: 'Unrelated', description: 'd', recommendation: 'r', fingerprint: 'e'.repeat(64), blocking: false, remediable: true,
      },
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holder = prisma.$transaction(
      async (db) => {
        await db.$queryRaw`SELECT id FROM "Defect" WHERE id = ${unrelated.id}::uuid FOR UPDATE`;
        locked();
        await held;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: api.id } });
    const decided = tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: approval.id, userId: s.userId, decision: 'approve', reason: 'Accepted', queue: s.orch.queue }));
    const outcome = await Promise.race([decided.then(() => 'decided'), sleepFor(5_000).then(() => 'blocked')]);
    release();
    await holder;
    await decided;
    expect(outcome).toBe('decided');
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: listed.id } })).status).toBe('accepted');
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: unrelated.id } })).status).toBe('open');
  });
});
