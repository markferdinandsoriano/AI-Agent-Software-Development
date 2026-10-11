import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS, FakeTransport, type FakeResponder, objectiveFromPrompt } from '@aico/agent-runtime';
import { createPrismaClient, type Prisma } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { FakeSandboxRunner } from '@aico/execution-sandbox';
import {
  type CommitStatusState,
  createTemplateCommit,
  type GitProvider,
  GitProviderError,
  type GitWorkspace,
  type LinkedRepositoryInfo,
  LocalGitProvider,
  type RepositoryInfo,
  type ResolvedRepository,
  templateDir,
} from '@aico/git-provider';
import { createLogger } from '@aico/observability';
import { DEFAULT_QUALITY_POLICY, DEFAULT_RELEASE_POLICY, type RepositoryProvider } from '@aico/shared';
import { createAgent, createCompany, createProject, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { ControlError, createReleaseTask, retryTask } from './control.ts';
import { type GitProviderResolver, GitProviderResolutionError } from './git-providers.ts';
import { Orchestrator, REPOSITORY_UPDATING_DEFER_MS } from './orchestrator.ts';

/**
 * ADR 0019 coding runs on a linked GitHub repository (REQ-25–REQ-35, AC-30, AC-33–AC-40, Review Focus 2 and 4). The
 * provider is a GitHub-kind fake over a local bare repository (git transport to a file remote; GitHub REST calls
 * recorded); the resolver reads the organization's real GitHubConnection row like the worker's registry.
 */

const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'test', level: 'silent' });
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-linked-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});

const git = (bare: string, args: string[]) => execFileSync('git', ['--git-dir', bare, ...args], { encoding: 'utf8' }).trim();

/** A GitHub-kind provider whose git remote is a local bare repository (no hook: GitHub's protection is the guard). */
class FakeLinkedProvider implements GitProvider {
  readonly kind = 'github' as const;
  readonly protocol = 'file' as const;
  readonly owner = 'octo';
  readonly calls: string[] = [];
  resolved: ResolvedRepository = { name: 'app', owner: 'octo', defaultBranch: 'main', externalUrl: 'https://github.com/octo/app' };
  failOpen: GitProviderError | null = null;
  private number = 0;

  constructor(readonly bare: string) {}

  remoteUrl(): string {
    return this.bare;
  }
  gitAuthEnv(): Record<string, string> {
    return {};
  }
  /** Set to let this provider create repositories (a connected organization's new repository, AC-30). */
  created: RepositoryInfo | null = null;
  async ensureRepository(): Promise<RepositoryInfo> {
    this.calls.push('ensureRepository');
    if (this.created) return this.created;
    throw new Error('A linked repository is never provisioned from the template.');
  }
  async linkRepository(): Promise<LinkedRepositoryInfo> {
    this.calls.push('linkRepository');
    throw new Error('not used here');
  }
  async protectBranch(input: { branch: string }): Promise<void> {
    this.calls.push(`protect ${input.branch}`);
  }
  async branchHead(input: { branch: string }): Promise<string | null> {
    try {
      return git(this.bare, ['rev-parse', '--verify', '--quiet', `refs/heads/${input.branch}^{commit}`]);
    } catch {
      return null;
    }
  }
  async resolveRepository(): Promise<ResolvedRepository | null> {
    this.calls.push('resolve');
    return this.resolved;
  }
  async openPullRequest(input: { branch: string; baseBranch: string }): Promise<{ number: number; externalUrl: string | null }> {
    this.calls.push(`open ${input.branch} -> ${input.baseBranch}`);
    if (this.failOpen) throw this.failOpen;
    return { number: ++this.number, externalUrl: null };
  }
  async updatePullRequestBody(): Promise<void> {}
  async publishStatus(input: { state: CommitStatusState }): Promise<void> {
    this.calls.push(`status ${input.state}`);
  }
  /** Compare-and-swap of the target branch, as GitHub's merge API into the pull request's base. */
  async merge(input: { number: number; squashSha: string; expectedMainSha: string; baseBranch: string; workspace: GitWorkspace }): Promise<{ mergedSha: string }> {
    this.calls.push(`merge #${input.number} -> ${input.baseBranch}`);
    await input.workspace.pushRef(input.squashSha, `refs/aico/merge/${input.number}`);
    git(this.bare, ['update-ref', `refs/heads/${input.baseBranch}`, input.squashSha, input.expectedMainSha]);
    return { mergedSha: input.squashSha };
  }
  async mergedState(): Promise<{ merged: boolean; mergedSha: string | null }> {
    return { merged: false, mergedSha: null };
  }
  async closePullRequest(): Promise<void> {}
  async deleteBranch(input: { branch: string; workspace: GitWorkspace }): Promise<void> {
    await input.workspace.deleteRemoteBranch(input.branch);
  }
  async createTag(): Promise<{ created: boolean }> {
    throw new Error('Linked repositories have no releases.');
  }
  async publishRelease(): Promise<{ created: boolean; externalUrl: string | null }> {
    throw new Error('Linked repositories have no releases.');
  }
}

/** Like the worker's registry: the organization's connection for the repository's owner, else github_not_connected. */
class ConnectionResolver implements GitProviderResolver {
  constructor(
    readonly github: FakeLinkedProvider,
    readonly local: LocalGitProvider,
  ) {}
  async forRepository(repository: { organizationId: string; provider: RepositoryProvider; githubOwner: string | null }): Promise<GitProvider> {
    if (repository.provider === 'local') return this.local;
    const connection = await prisma.gitHubConnection.findUnique({ where: { organizationId: repository.organizationId } });
    if (!connection || connection.ownerLogin.toLowerCase() !== repository.githubOwner?.toLowerCase()) throw new GitProviderResolutionError('github_not_connected', 'GitHub is not connected.');
    if (connection.status === 'invalid') throw new GitProviderResolutionError('github_connection_invalid', 'The GitHub connection is not working.', connection.statusDetail);
    return this.github;
  }
  async forNewRepository(organizationId: string): Promise<GitProvider> {
    const connection = await prisma.gitHubConnection.findUnique({ where: { organizationId } });
    return connection ? this.github : this.local;
  }
}

const onlyBackend = () => ({
  ...FAKE_OUTPUTS['engineering_lead.technical_plan'],
  engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }],
});

async function connect(organizationId: string, userId: string) {
  await prisma.gitHubConnection.create({
    data: {
      organizationId,
      ownerLogin: 'octo',
      ownerType: 'Organization',
      tokenCiphertext: new Uint8Array(randomBytes(40)),
      tokenIv: new Uint8Array(randomBytes(12)),
      tokenTag: new Uint8Array(randomBytes(16)),
      keyVersion: 1,
      tokenLast4: 'abcd',
      verifiedAt: new Date(),
      connectedById: userId,
    },
  });
}

async function setup(
  options: {
    targetBranch?: string;
    status?: 'ready' | 'provisioning' | 'failed';
    release?: boolean;
    lint?: boolean;
    noRepository?: boolean;
    connected?: boolean;
    plan?: ReturnType<typeof onlyBackend>;
    respond?: FakeResponder;
    sandboxDelayMs?: number;
  } = {},
) {
  const root = mkdtempSync(path.join(scratch, 'run-'));
  const bare = path.join(root, 'remote.git');
  execFileSync('git', ['init', '--quiet', '--bare', bare]);
  const head = await createTemplateCommit({ gitDir: bare, templateDir: templateDir() });
  git(bare, ['update-ref', 'refs/heads/main', head]);
  git(bare, ['update-ref', 'refs/heads/aico/todo-app', head]);
  const github = new FakeLinkedProvider(bare);
  const resolver = new ConnectionResolver(github, new LocalGitProvider({ reposDir: path.join(root, 'repos') }));
  const plan = options.plan ?? onlyBackend();
  const respond: FakeResponder = (request, i) =>
    request.outputSchemaId === 'engineering_lead.technical_plan' ? { kind: 'output', output: plan } : (options.respond?.(request, i) ?? { kind: 'fixture' });
  const transport = new FakeTransport({ respond });
  const orch = new Orchestrator({
    prisma,
    transport,
    artifactStore: testArtifactStore(),
    logger,
    queue: uniqueQueue('linked'),
    workerId: 'w1',
    engineering: { gitProviders: resolver, sandbox: new FakeSandboxRunner({ delayMs: options.sandboxDelayMs ?? 0 }), workspaceRoot: path.join(root, 'work'), stepTimeoutMs: 60_000, mergePollMs: 20 },
  });
  const company = await createCompany(prisma, { org: { requirePlanApproval: false, release: { ...DEFAULT_RELEASE_POLICY, enabled: options.release ?? false } } });
  const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
  await prisma.organization.update({ where: { id: company.organizationId }, data: { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, securityReview: false, qaReview: false } } });
  for (const role of ['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const) await createAgent(prisma, ctx, { role });
  const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
  if (options.connected ?? true) await connect(company.organizationId, company.userId);
  const status = options.status ?? 'ready';
  const repository = options.noRepository ? null : await prisma.repository.create({
    data: {
      organizationId: company.organizationId,
      projectId: project.id,
      provider: 'github',
      origin: 'linked',
      status,
      githubRepositoryId: BigInt(4242),
      githubOwner: 'octo',
      name: 'app',
      defaultBranch: 'main',
      targetBranch: options.targetBranch ?? 'aico/todo-app',
      externalUrl: 'https://github.com/octo/app',
      templateVersion: null,
      mainSha: status === 'ready' ? head : null,
      ...(status === 'ready' ? { checkCapabilities: { lint: options.lint ?? false, smoke: false } } : {}),
      linkedScripts: { build: 'npm run build:all', test: 'vitest run', start: 'node server.js' },
      ...(status === 'failed' ? { failureDetail: 'link_incompatible', incompatibleReason: 'missing_script_test' } : {}),
    },
  });
  const byKey = (key: string) => prisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: key } });
  const makeDue = () => prisma.job.updateMany({ where: { queue: orch.queue, status: 'queued' }, data: { runAfter: new Date() } });
  const reload = () => prisma.repository.findUniqueOrThrow({ where: { projectId: project.id } });
  return { ...company, project, orch, transport, github, bare, head, repository: repository!, byKey, makeDue, reload };
}

/** Runs the planning chain (CEO, BA, PM, Eng Lead, QA test plan) so the `api` task's job is next. */
async function plan(s: Awaited<ReturnType<typeof setup>>) {
  for (let i = 0; i < 5; i++) {
    const [job] = await s.orch.claim(1);
    await s.orch.process(job!);
  }
}

function handoffInputs(prompt: string): Record<string, unknown> {
  const match = /<handoff>\n([\s\S]*?)\n<\/handoff>/.exec(prompt);
  return (JSON.parse(match![1]!) as { inputs: Record<string, unknown> }).inputs;
}

describe('a coding run on a linked repository (AC-33, AC-34, AC-37, AC-38)', () => {
  it('branches from, opens against and merges into the target branch only; never provisions; describes the repository', async () => {
    const s = await setup({ release: true });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    // REQ-27: the pull request targets the target branch, and the merge compare-and-swap moved it, not main.
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id } });
    expect(pr).toMatchObject({ status: 'merged', baseBranch: 'aico/todo-app', baseSha: s.head });
    expect(s.github.calls).toContain(`open ${pr.branch} -> aico/todo-app`);
    expect(s.github.calls).toContain(`merge #${pr.number} -> aico/todo-app`);
    expect(git(s.bare, ['rev-parse', 'refs/heads/aico/todo-app'])).toBe(pr.mergedSha);
    expect(git(s.bare, ['rev-parse', 'refs/heads/main'])).toBe(s.head);
    expect((await s.reload()).mainSha).toBe(pr.mergedSha);
    // C-8: a linked repository is never created from the template.
    expect(s.github.calls).not.toContain('ensureRepository');
    // REQ-31: no lint script → lint skipped with the linked wording; the gate says why.
    const lint = await prisma.checkRun.findFirstOrThrow({ where: { pullRequestId: pr.id, step: 'lint' } });
    expect(lint).toMatchObject({ status: 'skipped', summary: 'This repository has no "lint" script.' });
    // The target branch is in the run's events (workspace.prepared, merge.finished).
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id, status: 'succeeded' } });
    const events = await prisma.agentEvent.findMany({ where: { runId: run.id, type: { in: ['workspace.prepared', 'merge.finished'] } } });
    expect(events.map((e) => (e.payload as { baseBranch?: string }).baseBranch)).toEqual(['aico/todo-app', 'aico/todo-app']);
    // REQ-32 (C-19): Eng Lead and coding runs get the linked repository's description, never the template's.
    const prompts = s.transport.requests.filter((r) => r.outputSchemaId === 'engineering_lead.technical_plan' || r.outputSchemaId === 'engineer.code_change');
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    for (const request of prompts) {
      const inputs = handoffInputs(request.prompt);
      expect(inputs.projectTemplate).toBeUndefined();
      expect(inputs.linkedRepository).toMatchObject({
        note: 'An existing repository linked by an admin. Read it before changing it.',
        scripts: { build: 'npm run build:all', test: 'vitest run', start: 'node server.js' },
      });
      expect((inputs.linkedRepository as { protectedPathPatterns: string[] }).protectedPathPatterns.length).toBeGreaterThan(0);
    }
    // REQ-33 (C-20): the release task is blocked and counts as complete; the project completes.
    const release = await prisma.task.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'release' } });
    expect(release).toMatchObject({ status: 'blocked', blockedReason: 'release_needs_template_repository' });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
    expect(await prisma.release.count({ where: { projectId: s.project.id } })).toBe(0);
  });

  it('runs lint when the linked repository has a lint script', async () => {
    const s = await setup({ lint: true });
    await s.orch.drain();
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: (await s.byKey('api')).id } });
    expect((await prisma.checkRun.findFirstOrThrow({ where: { pullRequestId: pr.id, step: 'lint' } })).status).toBe('passed');
  });

  it('follows a rename on GitHub: the next run refreshes name and URL (Review Focus 2)', async () => {
    const s = await setup();
    s.github.resolved = { name: 'app-renamed', owner: 'octo', defaultBranch: 'trunk', externalUrl: 'https://github.com/octo/app-renamed' };
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(await s.reload()).toMatchObject({ name: 'app-renamed', externalUrl: 'https://github.com/octo/app-renamed', defaultBranch: 'trunk', targetBranch: 'aico/todo-app' });
  });

  it('a repository moved to another owner is never used: provider_not_found, not retried', async () => {
    const s = await setup();
    s.github.resolved = { ...s.github.resolved, owner: 'someone-else' };
    await s.orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await s.byKey('api')).id } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'provider_not_found', retryable: false });
  });
});

describe('new repositories follow the organization (AC-30, REQ-35)', () => {
  it('a connected organization gets a created GitHub repository under its owner (id and owner recorded); another gets local', async () => {
    const s = await setup({ noRepository: true });
    s.github.created = {
      name: 'aico-todo-app-0192',
      defaultBranch: 'main',
      targetBranch: 'main',
      externalUrl: 'https://github.com/octo/aico-todo-app-0192',
      mainSha: s.head,
      created: true,
      githubRepositoryId: '777',
      githubOwner: 'octo',
    };
    git(s.bare, ['update-ref', 'refs/heads/main', s.head]);
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(await s.reload()).toMatchObject({ provider: 'github', origin: 'created', githubOwner: 'octo', githubRepositoryId: 777n, targetBranch: 'main', templateVersion: expect.any(Number) });
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: (await s.byKey('api')).id } });
    expect(pr.baseBranch).toBe('main');
    const local = await setup({ noRepository: true, connected: false });
    await local.orch.drain();
    expect(await local.reload()).toMatchObject({ provider: 'local', githubOwner: null, targetBranch: 'main' });
  });
});

describe('merge conflicts on a linked repository name its target branch (CR-3)', () => {
  it('the second of two sibling pull requests on the same line reruns from the latest aico/todo-app', async () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    const be = base.engineeringTasks[1]!;
    const twoBackends = { ...base, engineeringTasks: [{ ...be, key: 'one', objective: 'one', dependsOn: [] }, { ...be, key: 'two', objective: 'two', dependsOn: [] }] };
    const sameLine: FakeResponder = (request) => {
      if (request.outputSchemaId !== 'engineer.code_change') return { kind: 'fixture' };
      const tag = objectiveFromPrompt(request.prompt) === 'one' ? 'one' : 'two';
      return {
        kind: 'files',
        files: { 'api/src/app.ts': `export const ${tag} = 1;\n`, [`api/src/${tag}.test.ts`]: "import { it } from 'vitest';\nit('ok', () => {});\n" },
        output: { summary: tag, approach: tag, testsAdded: [`api/src/${tag}.test.ts`], followUps: [] },
      };
    };
    const s = await setup({ plan: twoBackends, respond: sameLine, sandboxDelayMs: 150 });
    await plan(s);
    const jobs = await s.orch.claim(2);
    expect(jobs).toHaveLength(2);
    expect((await Promise.all(jobs.map((job) => s.orch.process(job)))).sort()).toEqual(['retry', 'succeeded']);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { projectId: s.project.id, failureDetail: 'merge_conflict' } });
    expect(run.failureMessage).toBe('The change conflicted with work merged into aico/todo-app while this task ran; it reruns from the latest aico/todo-app.');
  });
});

describe('runs wait while a linked repository is checked or switched (REQ-29, AC-35)', () => {
  it('defers the coding task (attempt refunded, no run) until the repository is ready', async () => {
    const s = await setup({ status: 'provisioning' });
    await plan(s);
    const [job] = await s.orch.claim(1);
    const api = await s.byKey('api');
    expect(job!.taskId).toBe(api.id);
    const before = Date.now();
    expect(await s.orch.process(job!)).toBe('deferred');
    const waiting = await prisma.job.findUniqueOrThrow({ where: { id: job!.id } });
    expect(waiting).toMatchObject({ status: 'queued', attempts: 0 });
    expect(waiting.runAfter.getTime()).toBeGreaterThanOrEqual(before + REPOSITORY_UPDATING_DEFER_MS - 1_000);
    expect(await prisma.agentRun.count({ where: { taskId: api.id } })).toBe(0);
    // A pending target change defers the same way.
    await prisma.repository.update({ where: { id: s.repository.id }, data: { status: 'provisioning', pendingTargetBranch: 'feature/x', mainSha: s.head, checkCapabilities: { lint: false, smoke: false } } });
    await s.makeDue();
    const [again] = await s.orch.claim(1);
    expect(await s.orch.process(again!)).toBe('deferred');
    await prisma.repository.update({ where: { id: s.repository.id }, data: { status: 'ready', pendingTargetBranch: null } });
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect(s.github.calls).not.toContain('ensureRepository');
  });

  it('stops waiting after 15 minutes of provisioning (no repository lane running): the run fails provider_unavailable (F2)', async () => {
    const s = await setup({ status: 'provisioning' });
    await plan(s);
    await prisma.$executeRaw`UPDATE "Repository" SET "updatedAt" = now() - interval '16 minutes' WHERE id = ${s.repository.id}::uuid`;
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!)).toBe('blocked');
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    expect(await prisma.agentRun.findMany({ where: { taskId: api.id } })).toEqual([expect.objectContaining({ status: 'failed', failureDetail: 'provider_unavailable', retryable: false })]);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job!.id } })).status).toBe('dead');
    expect(s.github.calls).not.toContain('ensureRepository');
  });

  it('a linked repository whose check failed fails the run with its detail, not retried, never provisioned (AC-34)', async () => {
    const s = await setup({ status: 'failed' });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id } })).toMatchObject({ failureDetail: 'link_incompatible', failureIncompatibleReason: 'missing_script_test', retryable: false });
    expect(await prisma.agentRun.count({ where: { taskId: api.id } })).toBe(1);
    expect(s.github.calls).not.toContain('ensureRepository');
  });
});

describe('pipeline safety on linked repositories (REQ-30, REQ-34, C-18, C-21)', () => {
  it('never pushes over a pre-existing branch of the same name: provider_refused/branch_exists, not retried', async () => {
    const s = await setup();
    // The user's own branch named like the agent's first branch.
    git(s.bare, ['update-ref', 'refs/heads/task/api-1', s.head]);
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const runs = await prisma.agentRun.findMany({ where: { taskId: api.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ failureDetail: 'provider_refused', failureReason: 'branch_exists', retryable: false });
    expect(git(s.bare, ['rev-parse', 'refs/heads/task/api-1'])).toBe(s.head);
    expect(await prisma.pullRequest.count({ where: { taskId: api.id } })).toBe(0);
  });

  it('a target branch deleted on GitHub fails target_branch_missing, not retried (AC-40)', async () => {
    const s = await setup({ targetBranch: 'gone' });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    expect(await prisma.agentRun.findMany({ where: { taskId: api.id } })).toEqual([expect.objectContaining({ failureDetail: 'target_branch_missing', retryable: false })]);
  });

  it('a rejected token fails github_connection_invalid; a missing permission records it (C-16)', async () => {
    const s = await setup();
    s.github.failOpen = new GitProviderError('provider_refused', 'GitHub rejected the token while opening the pull request.', false, null, 'token_rejected');
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: api.id } })).toMatchObject({ failureDetail: 'github_connection_invalid', failureStatusDetail: 'token_rejected', retryable: false, failureReason: null });
    const t = await setup();
    t.github.failOpen = new GitProviderError('provider_refused', 'GitHub refused the token.', false, null, 'permission_missing', { permission: 'pull_requests' });
    await t.orch.drain();
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await t.byKey('api')).id } })).toMatchObject({
      failureDetail: 'github_permission_missing',
      failurePermission: 'pull_requests',
      retryable: false,
    });
  });
});

describe('disconnect while a coding run is queued (Review Focus 4, AC-30)', () => {
  it('fails github_not_connected (not retried automatically); after reconnecting, an admin retry succeeds', async () => {
    const s = await setup();
    await plan(s);
    await prisma.gitHubConnection.delete({ where: { organizationId: s.organizationId } });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('failed');
    const runs = await prisma.agentRun.findMany({ where: { taskId: api.id } });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ failureDetail: 'github_not_connected', retryable: false });
    await connect(s.organizationId, s.userId);
    await prisma.$transaction((tx: Prisma.TransactionClient) => retryTask(tx, { organizationId: s.organizationId, taskId: api.id, defaultDailyLimitUsd: null, queue: s.orch.queue }));
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    expect((await prisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id, status: 'merged' } })).baseBranch).toBe('aico/todo-app');
  });
});

describe('manual release of a linked project (REQ-33, AC-39)', () => {
  it('is refused with 409 linked_repository', async () => {
    const s = await setup({ release: true });
    const error = await prisma.$transaction((tx: Prisma.TransactionClient) => createReleaseTask(tx, { organizationId: s.organizationId, projectId: s.project.id })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ControlError);
    expect(error).toMatchObject({ code: 'CONFLICT', details: { reason: 'linked_repository' } });
  });
});
