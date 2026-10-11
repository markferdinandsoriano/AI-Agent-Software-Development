import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  branchNameSchema,
  connectGitHubBodySchema,
  createBranchBodySchema,
  defaultTargetBranch,
  ERROR_CODES,
  githubConnectionSchema,
  githubRepositoryIdSchema,
  githubStatusDetailSchema,
  LATER_PHASE_BLOCKED_REASONS,
  linkRepositoryBodySchema,
  projectSlug,
  REPOSITORIES_QUEUE,
  repositoryJobPayloadSchema,
  repositorySummarySchema,
  RUN_FAILURE_DETAILS,
  setTargetBranchBodySchema,
  TASK_BLOCKED_REASONS,
} from '../index.ts';

const TOKEN = `github_pat_${'a1B2'.repeat(20)}`;

describe('GitHub connection contract (ADR 0018, TS-2)', () => {
  it('accepts valid branch names and refuses git-invalid and reserved ones (AC-22)', () => {
    for (const name of ['aico/todo-app', 'feature/x.y', 'main', 'release-1.2', 'a'.repeat(200)]) expect(branchNameSchema.safeParse(name).success, name).toBe(true);
    for (const name of ['-x', 'a..b', 'a.lock', 'a/.b', 'a b', '@', 'HEAD', 'task/x', 'refs/heads/x', 'a'.repeat(201), '', 'a/', '/a', 'a.', 'a//b', 'a@{1', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[', 'a\\b', 'a\tb', 'x/y.lock/z']) {
      expect(branchNameSchema.safeParse(name).success, name).toBe(false);
    }
  });

  it('slugs project names for the proposed target branch (AC-20)', () => {
    expect(projectSlug('Todo App!')).toBe('todo-app');
    expect(projectSlug('!!!')).toBe('project');
    expect(projectSlug('Café déjà vu')).toBe('cafe-deja-vu');
    expect(projectSlug('x'.repeat(49) + ' y')).toBe('x'.repeat(49));
    expect(defaultTargetBranch('Todo App!')).toBe('aico/todo-app');
    expect(branchNameSchema.safeParse(defaultTargetBranch('—')).success).toBe(true);
  });

  it('accepts fine-grained tokens only, and never echoes the value in the message (C-13, AC-4)', () => {
    expect(connectGitHubBodySchema.safeParse({ owner: 'acme', token: TOKEN }).success).toBe(true);
    for (const token of ['abc', `ghp_${'a'.repeat(36)}`, `github_pat_${'a'.repeat(10)}`, `github_pat_${'a'.repeat(300)}`, `github_pat_${'a'.repeat(30)}!`]) {
      const result = connectGitHubBodySchema.safeParse({ owner: 'acme', token });
      expect(result.success, token).toBe(false);
      expect(JSON.stringify(result.error?.issues)).not.toContain(token);
    }
    expect(connectGitHubBodySchema.safeParse({ owner: 'acme', token: `ghp_${'a'.repeat(36)}` }).error?.issues[0]?.message).toBe(
      'Use a fine-grained personal access token (it starts with github_pat_).',
    );
    for (const owner of ['-acme', 'acme-', 'a/b', 'a'.repeat(40), '']) expect(connectGitHubBodySchema.safeParse({ owner, token: TOKEN }).success, owner).toBe(false);
  });

  it('describes a connection without any token field', () => {
    const view = githubConnectionSchema.parse({
      connected: true,
      ownerLogin: 'acme',
      ownerType: 'Organization',
      status: 'invalid',
      statusDetail: 'permission_missing:administration',
      verifiedAt: '2026-10-11T00:00:00.000Z',
      tokenLast4: null,
      tokenExpiresAt: null,
    });
    expect(view).not.toHaveProperty('token');
    expect(githubConnectionSchema.parse({ connected: false })).toEqual({ connected: false });
    expect(githubStatusDetailSchema.safeParse('permission_missing:everything').success).toBe(false);
  });

  it('shapes link, branch and target bodies', () => {
    expect(linkRepositoryBodySchema.safeParse({ githubRepositoryId: '123', targetBranch: { create: { name: 'aico/p', from: 'main' } } }).success).toBe(true);
    expect(linkRepositoryBodySchema.safeParse({ githubRepositoryId: '123', targetBranch: { existing: 'main' } }).success).toBe(true);
    expect(linkRepositoryBodySchema.safeParse({ githubRepositoryId: '0123', targetBranch: { existing: 'main' } }).success).toBe(false);
    expect(linkRepositoryBodySchema.safeParse({ githubRepositoryId: '1', targetBranch: { existing: 'main', create: { name: 'x', from: 'main' } } }).success).toBe(false);
    expect(createBranchBodySchema.safeParse({ name: 'feature/x', from: { sha: 'a'.repeat(40) } }).success).toBe(true);
    expect(createBranchBodySchema.safeParse({ name: 'feature/x', from: { sha: 'A'.repeat(40) } }).success).toBe(false);
    expect(setTargetBranchBodySchema.safeParse({ branch: 'task/api-1' }).success).toBe(false);
    expect(repositoryJobPayloadSchema.parse({ repositoryId: '01900000-0000-7000-8000-000000000001', operation: 'retarget', branch: 'aico/x' })).toMatchObject({ operation: 'retarget' });
    expect(repositoryJobPayloadSchema.safeParse({ repositoryId: '01900000-0000-7000-8000-000000000001', operation: 'retarget' }).success).toBe(false);
    expect(REPOSITORIES_QUEUE).toBe('repositories');
  });

  it('extends the shared vocabularies', () => {
    expect(ERROR_CODES).toEqual(expect.arrayContaining(['GITHUB_NOT_CONNECTED', 'GITHUB_CONNECTION_INVALID', 'GITHUB_TOKEN_REJECTED', 'GITHUB_PERMISSION_MISSING', 'GITHUB_OWNER_INVALID']));
    expect(RUN_FAILURE_DETAILS).toEqual(expect.arrayContaining(['github_not_connected', 'github_connection_invalid', 'github_permission_missing', 'target_branch_missing', 'link_incompatible']));
    expect(AUDIT_TARGET_TYPES).toEqual(expect.arrayContaining(['github_connection', 'repository']));
    expect(Object.values(AUDIT_ACTIONS)).toEqual(
      expect.arrayContaining([
        'github.connected',
        'github.reconnected',
        'github.verified',
        'github.disconnected',
        'repository.linked',
        'repository.link_retried',
        'repository.link_removed',
        'repository.branch_created',
        'repository.target_branch_changed',
      ]),
    );
    expect(TASK_BLOCKED_REASONS).toContain('release_needs_template_repository');
    expect(LATER_PHASE_BLOCKED_REASONS).toContain('release_needs_template_repository');
  });

  it('accepts linked repositories with no template version (AC-45)', () => {
    const summary = repositorySummarySchema.parse({
      id: '01900000-0000-7000-8000-000000000001',
      project: { id: '01900000-0000-7000-8000-000000000002', name: 'P', status: 'active' },
      provider: 'github',
      origin: 'linked',
      name: 'app',
      defaultBranch: 'main',
      targetBranch: 'aico/p',
      pendingTargetBranch: null,
      githubOwner: 'acme',
      retargetFailureDetail: null,
      retargetFailedBranch: null,
      retargetFailedAt: null,
      incompatibleReason: 'not_npm',
      createdTargetBranch: true,
      checkCapabilities: null,
      status: 'failed',
      externalUrl: 'https://github.com/acme/app',
      templateVersion: null,
      pullRequestCounts: { open: 0, merged: 0, closed: 0 },
      mainSha: null,
      failureDetail: 'link_incompatible',
      provisioningTaskId: null,
      createdAt: '2026-10-11T00:00:00.000Z',
      updatedAt: '2026-10-11T00:00:00.000Z',
    });
    expect(summary.templateVersion).toBeNull();
  });

  it('refuses GitHub repository ids beyond BIGINT (S3)', () => {
    expect(githubRepositoryIdSchema.safeParse('9223372036854775807').success).toBe(true);
    expect(githubRepositoryIdSchema.safeParse('9223372036854775808').success).toBe(false);
    expect(githubRepositoryIdSchema.safeParse('9999999999999999999').success).toBe(false);
  });
});
