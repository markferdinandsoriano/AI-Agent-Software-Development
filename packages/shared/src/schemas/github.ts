import { z } from 'zod';
import {
  GITHUB_PERMISSIONS,
  PROJECT_STATUSES,
  REPOSITORY_JOB_OPERATIONS,
} from '../orchestration.ts';
import { isoDateTimeSchema } from './common.ts';

/**
 * GitHub connection, linked repositories, GitHub branches and target branches (ADR 0020). The token travels in the
 * PUT body only and is never returned; `tokenLast4` and `tokenExpiresAt` are null for Viewers. Owner logins,
 * repository and branch names are data: render them as text only. GitHub links open with rel="noopener noreferrer".
 */

export const GITHUB_CONNECTION_STATUSES = ['active', 'invalid'] as const;
export type GitHubConnectionStatus = (typeof GITHUB_CONNECTION_STATUSES)[number];
export const GITHUB_OWNER_TYPES = ['User', 'Organization'] as const;
export type GitHubOwnerType = (typeof GITHUB_OWNER_TYPES)[number];

/** Why a connection is invalid: `token_rejected`, `owner_not_found`, `key_unavailable` or `permission_missing:<permission>`. */
export const GITHUB_STATUS_DETAILS = ['token_rejected', 'owner_not_found', 'key_unavailable'] as const;
export const githubStatusDetailSchema = z.union([
  z.enum(GITHUB_STATUS_DETAILS),
  z.templateLiteral(['permission_missing:', z.enum(GITHUB_PERMISSIONS)]),
]);
export type GitHubStatusDetail = z.infer<typeof githubStatusDetailSchema>;

/** GitHub login rules: 1–39 letters, digits or single inner hyphens. */
export const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
export const githubOwnerSchema = z
  .string()
  .trim()
  .min(1, 'Enter the GitHub user or organization name.')
  .max(39, 'GitHub names are at most 39 characters.')
  .regex(GITHUB_OWNER_PATTERN, 'Use the GitHub name: letters, digits and single hyphens, not starting or ending with a hyphen.');

/** Fine-grained personal access tokens only (C-13, A-1). The message never contains the value. */
export const GITHUB_TOKEN_PATTERN = /^github_pat_[A-Za-z0-9_]{22,251}$/;
export const FINE_GRAINED_TOKEN_MESSAGE = 'Use a fine-grained personal access token (it starts with github_pat_).';
export const githubTokenSchema = z.string().trim().regex(GITHUB_TOKEN_PATTERN, FINE_GRAINED_TOKEN_MESSAGE);

/** PUT /github/connection (ADMIN; 10 per hour per organization). */
export const connectGitHubBodySchema = z.object({ owner: githubOwnerSchema, token: githubTokenSchema });
export type ConnectGitHubBody = z.infer<typeof connectGitHubBodySchema>;

/** GET, PUT /github/connection and POST /github/connection/verify. */
export const githubConnectionSchema = z.discriminatedUnion('connected', [
  z.object({ connected: z.literal(false) }),
  z.object({
    connected: z.literal(true),
    /** GitHub's canonical login. */
    ownerLogin: z.string(),
    ownerType: z.enum(GITHUB_OWNER_TYPES),
    status: z.enum(GITHUB_CONNECTION_STATUSES),
    /** Null when active. */
    statusDetail: githubStatusDetailSchema.nullable(),
    verifiedAt: isoDateTimeSchema,
    /** Owners and Admins only (null for Viewers). */
    tokenLast4: z.string().length(4).nullable(),
    /** Owners and Admins only; null for Viewers and for tokens without expiry. "Expires soon" = within 14 days. */
    tokenExpiresAt: isoDateTimeSchema.nullable(),
  }),
]);
export type GitHubConnection = z.infer<typeof githubConnectionSchema>;

/** `?cursor=<page>` on GitHub-proxied lists: a page number from 2 (GitHub pages of 30). */
export const githubPageCursorSchema = z.string().regex(/^[1-9][0-9]{0,3}$/, 'Expected a page number');
export const githubPageQuerySchema = z.object({ cursor: githubPageCursorSchema.optional() });
export type GitHubPageQuery = z.infer<typeof githubPageQuerySchema>;

/** S3: the largest GitHub repository id the database's BIGINT holds. */
export const GITHUB_REPOSITORY_ID_MAX = 9223372036854775807n;
/** A GitHub repository id: GitHub's numeric id as a decimal string, positive and within BIGINT (S3). */
export const githubRepositoryIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/, 'Expected a GitHub repository id')
  .refine((value) => /^[0-9]{1,19}$/.test(value) && BigInt(value) <= GITHUB_REPOSITORY_ID_MAX, 'Expected a GitHub repository id');
export const githubRepositoryParamsSchema = z.object({ githubRepositoryId: githubRepositoryIdSchema });

/** GET /github/repositories (ADMIN): repositories the token reaches under the connected owner, 30 per page. */
export const githubRepositoryItemSchema = z.object({
  id: githubRepositoryIdSchema,
  fullName: z.string(),
  name: z.string(),
  defaultBranch: z.string(),
  private: z.boolean(),
  /** The project of this organization it is linked to, if any. */
  linkedProject: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** Same as `linkedProject?.id`. */
  linkedProjectId: z.uuid().nullable(),
});
export type GitHubRepositoryItem = z.infer<typeof githubRepositoryItemSchema>;
export const githubRepositoryListResponseSchema = z.object({ items: z.array(githubRepositoryItemSchema), nextCursor: githubPageCursorSchema.nullable() });
export type GitHubRepositoryListResponse = z.infer<typeof githubRepositoryListResponseSchema>;

/**
 * A GitHub branch's protection as the platform sees it (C-23): `none`; `platform` (its required checks already include
 * `aico/checks`); `other` (protected by rules the platform did not set: refused as a target branch).
 */
export const BRANCH_PROTECTION_KINDS = ['none', 'platform', 'other'] as const;
export type BranchProtectionKind = (typeof BRANCH_PROTECTION_KINDS)[number];

const githubShaSchema = z.string().regex(/^[0-9a-f]{40}$/);

/** GET /github/repositories/:githubRepositoryId/branches (ADMIN): branches of a repository to link, 30 per page. */
export const githubRepositoryBranchSchema = z.object({
  name: z.string(),
  sha: githubShaSchema,
  protected: z.boolean(),
  protection: z.enum(BRANCH_PROTECTION_KINDS),
  isDefault: z.boolean(),
});
export type GitHubRepositoryBranch = z.infer<typeof githubRepositoryBranchSchema>;
export const githubRepositoryBranchListResponseSchema = z.object({ items: z.array(githubRepositoryBranchSchema), nextCursor: githubPageCursorSchema.nullable() });
export type GitHubRepositoryBranchListResponse = z.infer<typeof githubRepositoryBranchListResponseSchema>;

/** GET /repositories/:id/branches (any member): a linked or created GitHub repository's branches, 30 per page. */
export const repositoryGitHubBranchSchema = githubRepositoryBranchSchema.extend({ isTarget: z.boolean() });
export type RepositoryGitHubBranch = z.infer<typeof repositoryGitHubBranchSchema>;
export const repositoryGitHubBranchListResponseSchema = z.object({ items: z.array(repositoryGitHubBranchSchema), nextCursor: githubPageCursorSchema.nullable() });
export type RepositoryGitHubBranchListResponse = z.infer<typeof repositoryGitHubBranchListResponseSchema>;

/** GET /github/linkable-projects (ADMIN): active or paused projects with no repository and no coding run (at most 100, newest first). */
export const linkableProjectSchema = z.object({ id: z.uuid(), name: z.string(), slug: z.string(), status: z.enum(PROJECT_STATUSES) });
export type LinkableProject = z.infer<typeof linkableProjectSchema>;
export const linkableProjectListResponseSchema = z.object({ items: z.array(linkableProjectSchema) });
export type LinkableProjectListResponse = z.infer<typeof linkableProjectListResponseSchema>;

/**
 * Branch names (REQ-17, A-13): git `check-ref-format` rules, at most 200 characters, and the agent task-branch prefix
 * `task/` and `refs/` reserved.
 */
export const BRANCH_NAME_MESSAGE = 'Enter a valid branch name.';
export const BRANCH_NAME_MAX = 200;
export function branchNameProblem(name: string): string | null {
  if (name.length === 0) return 'Enter a branch name.';
  if (name.length > BRANCH_NAME_MAX) return `Branch names are at most ${BRANCH_NAME_MAX} characters.`;
  if (name === '@' || name === 'HEAD') return BRANCH_NAME_MESSAGE;
  if (name.startsWith('task/') || name.startsWith('refs/')) return 'Names starting with task/ or refs/ are reserved.';
  if ([...name].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f) || /[~^:?*[\\]/.test(name)) return 'Branch names can’t contain spaces or any of ~ ^ : ? * [ \\.';
  if (name.includes('..') || name.includes('@{') || name.includes('//')) return BRANCH_NAME_MESSAGE;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return BRANCH_NAME_MESSAGE;
  if (name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) return BRANCH_NAME_MESSAGE;
  return null;
}
export const branchNameSchema = z.string().superRefine((name, ctx) => {
  const problem = branchNameProblem(name);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/**
 * The slug of a project name for the proposed target branch `aico/<slug>` (REQ-15): NFKD without combining marks, lowercased, runs of anything
 * but `[a-z0-9]` → `-`, trimmed of `-`, at most 50 characters, `project` when empty.
 */
export function projectSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
  return slug || 'project';
}
export function defaultTargetBranch(projectName: string): string {
  return `aico/${projectSlug(projectName)}`;
}

/** POST /projects/:id/repository/link (ADMIN) → 201 repository summary. */
export const linkRepositoryBodySchema = z.object({
  githubRepositoryId: githubRepositoryIdSchema,
  targetBranch: z.union([
    z.strictObject({ existing: branchNameSchema }),
    z.strictObject({ create: z.strictObject({ name: branchNameSchema, from: branchNameSchema }) }),
  ]),
});
export type LinkRepositoryBody = z.infer<typeof linkRepositoryBodySchema>;

/** POST /repositories/:id/branches (ADMIN) → 201 `{ name, sha }`. */
export const createBranchBodySchema = z.object({
  name: branchNameSchema,
  from: z.union([z.strictObject({ branch: branchNameSchema }), z.strictObject({ sha: z.string().regex(/^[0-9a-f]{40}$/, 'Enter the full 40-character commit SHA.') })]),
});
export type CreateBranchBody = z.infer<typeof createBranchBodySchema>;
export const createBranchResponseSchema = z.object({ name: z.string(), sha: githubShaSchema });
export type CreateBranchResponse = z.infer<typeof createBranchResponseSchema>;

/** PUT /repositories/:id/target-branch (ADMIN) → 202 repository summary (`status` provisioning, `pendingTargetBranch`). */
export const setTargetBranchBodySchema = z.object({ branch: branchNameSchema });
export type SetTargetBranchBody = z.infer<typeof setTargetBranchBodySchema>;

/** The payload of a `repository` job on the `repositories` queue (C-3). An unreadable payload is dead-lettered. */
export const repositoryJobPayloadSchema = z.discriminatedUnion('operation', [
  z.object({ repositoryId: z.uuid(), operation: z.literal(REPOSITORY_JOB_OPERATIONS[0]) }),
  z.object({ repositoryId: z.uuid(), operation: z.literal(REPOSITORY_JOB_OPERATIONS[1]), branch: branchNameSchema }),
]);
export type RepositoryJobPayload = z.infer<typeof repositoryJobPayloadSchema>;

/**
 * 409 CONFLICT `details.reason` values of these routes (REQ-41). Each has a fixed message.
 * `repository_updating`: the repository is `provisioning` (link check or target change running).
 * `link_failed`: a linked repository whose link check failed (fix it with retry or remove the link, G-11).
 */
export const GITHUB_CONFLICT_REASONS = [
  'github_owner_change_blocked',
  'project_repository_exists',
  'project_coding_started',
  'project_not_open',
  'repository_already_linked',
  'repository_not_failed',
  'repository_in_use',
  'repository_updating',
  'branch_exists',
  'target_branch_busy',
  'target_branch_unchanged',
  'target_branch_protected',
  'link_failed',
  'linked_repository',
  'branches_unavailable',
] as const;
export type GitHubConflictReason = (typeof GITHUB_CONFLICT_REASONS)[number];
/** 404 NOT_FOUND `details.reason` values (absent for an unknown or other-organization id). */
export const GITHUB_NOT_FOUND_REASONS = ['github_not_found', 'branch_not_found', 'branches_unavailable'] as const;
export type GitHubNotFoundReason = (typeof GITHUB_NOT_FOUND_REASONS)[number];
/** 429 RATE_LIMITED reasons (`details.retryAfterSeconds` with each): GitHub's own limit, the proxied-read limit, the connect limit. */
export const GITHUB_RATE_LIMIT_REASONS = ['github_rate_limited', 'github_proxy_limit', 'github_connect_limit'] as const;
export type GitHubRateLimitReason = (typeof GITHUB_RATE_LIMIT_REASONS)[number];
/** 503 SERVICE_UNAVAILABLE reasons: GitHub failed or timed out; the server has no INTEGRATION_CREDENTIALS_KEY. */
export const GITHUB_UNAVAILABLE_REASONS = ['github_unavailable', 'credentials_key_missing'] as const;
export type GitHubUnavailableReason = (typeof GITHUB_UNAVAILABLE_REASONS)[number];
/** 400 GITHUB_OWNER_INVALID reasons. */
export const GITHUB_OWNER_INVALID_REASONS = ['not_found', 'not_token_user'] as const;
export type GitHubOwnerInvalidReason = (typeof GITHUB_OWNER_INVALID_REASONS)[number];

/** Why "Set as agent base" is unavailable (G-11): null when a target change may be requested. */
export const TARGET_CHANGE_BLOCKED_REASONS = ['open_pull_request', 'run_in_progress', 'updating', 'link_failed'] as const;
export type TargetChangeBlockedReason = (typeof TARGET_CHANGE_BLOCKED_REASONS)[number];

/** Per-organization limits on GitHub-backed routes (REQ-5, REQ-60). */
export const GITHUB_CONNECT_LIMIT_PER_HOUR = 10;
export const GITHUB_PROXY_READS_PER_MINUTE = 120;
