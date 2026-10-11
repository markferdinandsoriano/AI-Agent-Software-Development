# GitHub Repository Connection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repository the implementation owners are `backend-agent` and `frontend-agent` under `.claude/orchestration.md`; this plan is their shared brief.

**Goal:** Let an organization connect GitHub with a fine-grained token, link existing GitHub repositories to projects, create branches, and choose the branch agents work against.

**Architecture:** A per-organization `GitHubConnection` row holds the token, encrypted with AES-256-GCM in `packages/git-provider/src/credentials.ts`. The worker picks the git provider per repository and organization through a `GitProviderResolver`. The API gets a narrow `GitHubClient` (verify, list repositories, list or create branches); every pipeline write stays in the worker. `Repository.targetBranch` replaces `defaultBranch` as the PR base, merge compare-and-swap branch, release base and protected branch.

**Tech Stack:** TypeScript, Fastify plus Zod (`packages/shared`), Prisma/PostgreSQL, Next.js App Router (`apps/web`), Vitest, Playwright plus axe, Node `crypto`, `fetch`.

**Spec:** `docs/superpowers/specs/2026-10-11-github-repository-connection-design.md`, ADR `docs/decisions/0018-organization-github-connection.md`.

## Global Constraints

- The token never appears in an API response, log line, audit metadata, agent input, sandbox env or error message.
- Encryption: AES-256-GCM, 12-byte IV, 16-byte tag, AAD = organizationId, key `GIT_CREDENTIALS_KEY` (base64 of 32 bytes), `GIT_CREDENTIALS_KEY_VERSION` (int, default 1).
- GitHub API base fixed to `https://api.github.com`. `GITHUB_API_URL` override only under `NODE_ENV=test` (fake server for e2e), refused otherwise.
- Writes need ADMIN or above (`hasAtLeastRole(role, 'ADMIN')`), the existing CSRF/Origin plugin, and an audit row in the same transaction.
- Cross-organization ids return 404; Viewer/Member mutations return 403.
- Required token permissions copy (UI and docs): Contents RW, Pull requests RW, Commit statuses RW, Administration RW, Metadata R.
- Branch name rule (API and UI): ≤ 200 chars; no `..`, `@{`, `//`, ASCII control chars, space, `~ ^ : ? * [ \`; must not start with `-` or `/`, end with `/` or `.`, or end with `.lock`; no path component starting with `.`; not exactly `@`.
- Default target branch on link: `aico/<project-slug>` from the repository's default branch. Slug = project name lowercased, non-alphanumerics → `-`, trimmed, ≤ 50 chars, fallback `project`.
- Env `WORKER_GIT_PROVIDER=github` + `GITHUB_TOKEN`/`GITHUB_OWNER` stays a deprecated fallback; behavior unchanged for organizations without a connection.

## Review Focus

1. **Owner pastes a classic `ghp_` token or a token for another owner.** Expected: a specific error (`github_owner_not_found` or `github_token_rejected`) and no row written. Test: Task 4.
2. **A GitHub repository renamed after linking.** Expected: the next run resolves it by `githubRepositoryId` and refreshes `name` and `externalUrl`. Test: Task 6.
3. **Two admins link the same GitHub repository to two projects at once.** Expected: one 201 and one 409 `repository_already_linked`, enforced by the unique index, not only a pre-check. Test: Task 5.
4. **Disconnect while a GitHub coding run is queued.** Expected: the run fails `github_not_connected` (retryable); a retry after reconnecting succeeds. Test: Task 7.
5. **Retarget requested while an agent PR is open.** Expected: 409 `target_branch_busy`, with no state change and no job. Test: Task 5.

---

### Task 1: Credential encryption (`packages/git-provider`)

**Files:**
- Create: `packages/git-provider/src/credentials.ts`, `packages/git-provider/src/credentials.test.ts`
- Modify: `packages/git-provider/src/index.ts` (export)

**Interfaces — Produces:**
```ts
export interface EncryptedSecret { ciphertext: Uint8Array; iv: Uint8Array; tag: Uint8Array; keyVersion: number }
export interface CredentialKey { version: number; key: Buffer } // key.length === 32
export function parseCredentialKey(base64: string | undefined, version: number): CredentialKey | null;
export function encryptSecret(plain: string, key: CredentialKey, aad: string): EncryptedSecret;
export function decryptSecret(secret: EncryptedSecret, key: CredentialKey, aad: string): string; // throws CredentialDecryptError
export class CredentialDecryptError extends Error { readonly reason: 'key_version_mismatch' | 'authentication_failed' }
export const TEST_CREDENTIAL_KEY: CredentialKey; // fixed bytes, for tests only
```

- [ ] **Step 1: Write the failing tests.** Cover: a round trip; AAD of another org throws `authentication_failed`; a flipped ciphertext byte throws; a different `keyVersion` throws `key_version_mismatch`; `parseCredentialKey` returns null for undefined or not-32-byte input; two encryptions of the same text give different IVs; the error message never contains the plaintext.
- [ ] **Step 2: Run** `pnpm --filter @aico/git-provider test credentials`. Expected: fails (module missing).
- [ ] **Step 3: Implement** with `createCipheriv('aes-256-gcm', key, iv)`, `setAAD(Buffer.from(aad))` and `randomBytes(12)`.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(git-provider): AES-256-GCM credential encryption`.

### Task 2: Schema, migration and shared contract

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (enums `GitHubConnectionStatus`, `GitHubOwnerType`, `RepositoryOrigin`; model `GitHubConnection`; `Repository.origin`, `githubRepositoryId BigInt?`, `targetBranch`, `templateVersion Int?`, `checkCapabilities Json?`, `@@unique([organizationId, githubRepositoryId])`; `Organization.githubConnection GitHubConnection?`)
- Create: `packages/database/prisma/migrations/20261011230000_github_connection/migration.sql` (add columns; `UPDATE "Repository" SET "targetBranch" = "defaultBranch"`; then `SET NOT NULL`)
- Create: `packages/shared/src/schemas/github.ts`; modify `packages/shared/src/schemas/index.ts`, `repositories` schemas (`origin`, `targetBranch`, nullable `templateVersion`), `ErrorCode`/conflict codes, `AuditAction` (`github.connected`, `github.reconnected`, `github.verified`, `github.disconnected`, `repository.linked`, `repository.branch_created`, `repository.target_branch_changed`), `AuditTargetType` (`github_connection`), `RUN_FAILURE_DETAILS` (`github_not_connected`, `github_connection_invalid`, `github_permission_missing`, `target_branch_missing`, `link_incompatible`)
- Test: `packages/shared/src/schemas/github-contract.test.ts`

**Interfaces — Produces (in `@aico/shared`):**
```ts
githubConnectionSchema = z.discriminatedUnion('connected', [
  z.object({ connected: z.literal(false) }),
  z.object({ connected: z.literal(true), ownerLogin, ownerType: z.enum(['User','Organization']), status: z.enum(['active','invalid']),
    statusDetail: z.string().nullable(), verifiedAt: isoDate, tokenLast4: z.string().length(4).nullable(), tokenExpiresAt: isoDate.nullable() }) ])
connectGitHubBodySchema = z.object({ owner: githubOwnerSchema, token: z.string().regex(/^(github_pat_|ghp_)[A-Za-z0-9_]+$/).max(255) })
githubOwnerSchema = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/)  // GitHub login rules, ≤ 39
githubRepositoryListResponseSchema = { items: { id: z.string() /* numeric as string */, fullName, defaultBranch, private: boolean, linkedProjectId: uuid|null }[], nextCursor: z.string().nullable() }
branchNameSchema  // the Global Constraints rule, with message 'Enter a valid branch name.'
linkRepositoryBodySchema = z.object({ githubRepositoryId: z.string().regex(/^[1-9][0-9]{0,18}$/),
  targetBranch: z.union([ z.object({ existing: branchNameSchema }), z.object({ create: z.object({ name: branchNameSchema, from: branchNameSchema }) }) ]) })
branchListResponseSchema = { items: { name, sha, protected: boolean, isTarget: boolean, isDefault: boolean }[], nextCursor: z.string().nullable() }
createBranchBodySchema = z.object({ name: branchNameSchema, from: z.union([ z.object({ branch: branchNameSchema }), z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }) ]) })
setTargetBranchBodySchema = z.object({ branch: branchNameSchema })
projectSlug(name: string): string   // Global Constraints slug rule
```

- [ ] **Step 1: Contract tests.** `branchNameSchema` accepts `aico/todo-app`, `feature/x.y`; rejects `-x`, `a..b`, `a.lock`, `a/.b`, `a b`, `@`, a 201-character name. `connectGitHubBodySchema` rejects `token: 'abc'`. `projectSlug('Todo App!')` returns `'todo-app'` and `projectSlug('!!!')` returns `'project'`. Repository summary parses `templateVersion: null`.
- [ ] **Step 2: Run** `pnpm --filter @aico/shared test`. Expected: FAIL.
- [ ] **Step 3: Implement** the schema, migration (`pnpm db:migrate:dev --name github_connection` against the dev database or hand-written SQL, checked with `prisma migrate diff`) and contract.
- [ ] **Step 4: Run** `pnpm --filter @aico/shared test && pnpm --filter @aico/database build && pnpm typecheck`. Fix compile fallout from the nullable `templateVersion` in orchestration: treat `null` as linked and use `checkCapabilities` (Task 6). Expected: PASS.
- [ ] **Step 5: Commit** `feat(database,shared): GitHub connection, linked repositories, target branch`.

### Task 3: GitHub client for interactive calls (`packages/git-provider`)

**Files:**
- Create: `packages/git-provider/src/github-client.ts`, `github-client.test.ts`
- Modify: `packages/git-provider/src/github.ts` to reuse the client's request and error mapping (`call`) instead of duplicating it, keeping `GitHubGitProvider` behavior and its existing tests green.

**Interfaces — Produces:**
```ts
export interface GitHubClientOptions { token: string; apiUrl?: string; fetch?: FetchLike; requestTimeoutMs?: number }
export class GitHubClient {
  verify(owner: string): Promise<{ ownerLogin: string; ownerType: 'User'|'Organization'; tokenExpiresAt: Date | null; permissions: { administration: boolean | null; contents: boolean | null } }>;
  listRepositories(owner: string, ownerType: 'User'|'Organization', page: number): Promise<{ items: { id: string; fullName: string; name: string; defaultBranch: string; private: boolean }[]; hasNext: boolean }>;
  getRepositoryById(id: string): Promise<{ id: string; owner: string; name: string; fullName: string; defaultBranch: string; htmlUrl: string; permissions: { admin: boolean; push: boolean } }>;
  listBranches(owner: string, repo: string, page: number): Promise<{ items: { name: string; sha: string; protected: boolean }[]; hasNext: boolean }>;
  branchHead(owner: string, repo: string, branch: string): Promise<string | null>; // 404 → null
  createBranch(owner: string, repo: string, name: string, sha: string): Promise<void>; // 422 'Reference already exists' → GitHubClientError('branch_exists')
  getFile(owner: string, repo: string, path: string, ref: string): Promise<string | null>; // base64 contents → utf8; 404 → null
}
export type GitHubClientFailure = 'github_token_rejected' | 'github_permission_missing' | 'github_not_found' | 'github_owner_not_found' | 'github_rate_limited' | 'github_unavailable' | 'branch_exists';
export class GitHubClientError extends Error { failure; retryAfterSeconds: number | null; permission: string | null }
export function resolveGitHubApiUrl(env: { NODE_ENV?: string; GITHUB_API_URL?: string }): string; // throws outside test when GITHUB_API_URL set
```
Error mapping: 401 → `github_token_rejected`; 403 with `x-ratelimit-remaining: 0` or a 429 → `github_rate_limited` (with `retry-after`, or `x-ratelimit-reset` minus now); any other 403 → `github_permission_missing` (`permission` from the `x-accepted-github-permissions` header when present); 404 → `github_not_found` (on `/users/{owner}` → `github_owner_not_found`); 5xx, network error or timeout → `github_unavailable`. Messages are fixed strings, never the response body or the token. Pagination uses `per_page=30&page=n`, with `hasNext` from the `Link` header `rel="next"`.

- [ ] **Step 1: Tests with a fake `fetch`.** One per failure mapping. Assert `Authorization: Bearer <token>`, `X-GitHub-Api-Version: 2022-11-28`, `Accept: application/vnd.github+json`. Assert the thrown message and `String(error)` never include the token. Expiry header `2026-12-01 00:00:00 UTC` parses to a Date. Owner names are URL-encoded. `resolveGitHubApiUrl({ NODE_ENV: 'production', GITHUB_API_URL: 'http://x' })` throws.
- [ ] **Step 2: Run** `pnpm --filter @aico/git-provider test github-client`. Expected: FAIL.
- [ ] **Step 3: Implement**, then refactor `github.ts` onto the client's `request`.
- [ ] **Step 4: Run** the whole `@aico/git-provider` suite. Expected: PASS, with `github.test.ts` unchanged.
- [ ] **Step 5: Commit** `feat(git-provider): GitHub client for interactive calls`.

### Task 4: API GitHub connection routes

**Files:**
- Create: `apps/api/src/modules/github/routes.ts`, `service.ts`, `github.test.ts`
- Modify: `apps/api/src/app.ts` (register under `/api/v1/github`), `apps/api/src/env.ts` (`GIT_CREDENTIALS_KEY`, `GIT_CREDENTIALS_KEY_VERSION`, `GITHUB_API_URL`; production refuses to start without the key), the app deps to carry `credentialKey` and a `githubClientFactory: (token) => GitHubClient` (tests inject a fake), logger redaction paths (`req.body.token`, `*.tokenCiphertext`), `apps/api/src/lib/audit.ts` (viewer-visible keys unchanged; `ownerLogin` hidden from viewers), `README.md` env table, `.env.example` if present
- Test helpers: `apps/api/test/github.ts` with `fakeGitHub()`, which returns a `githubClientFactory` backed by an in-memory owner, repositories and branches, plus failure switches

**Interfaces — Produces:**
```ts
// service.ts
export async function getConnection(prisma, ctx): Promise<GitHubConnection>;
export async function connect(deps, ctx, body: ConnectGitHubBody, ip): Promise<GitHubConnection>;
export async function verifyConnection(deps, ctx, ip): Promise<GitHubConnection>;
export async function disconnect(prisma, ctx, ip): Promise<void>;
export async function loadConnectionToken(deps, organizationId): Promise<{ token: string; ownerLogin: string; ownerType } | null>; // the only API decrypt call site
export const connectionPublicSelect: Prisma.GitHubConnectionSelect; // never includes token columns
```
Routes: `GET /github/connection` (any member; `tokenLast4` and `tokenExpiresAt` are null below ADMIN), `PUT /github/connection` (ADMIN, rate limit 10/hour/org via the existing rate-limit plugin pattern; 409 `github_owner_change_blocked` when `Repository` rows with `provider = github` exist and the owner differs, compared case-insensitively), `POST /github/connection/verify`, `DELETE /github/connection` (204). A verify failure on PUT writes nothing; a failure on POST verify sets `status = invalid` and `statusDetail` (`token_rejected`, `owner_not_found`, `permission_missing:administration`, `key_unavailable`) and returns 200 with the connection.

- [ ] **Step 1: Integration tests (real PostgreSQL):**
  - Owner connects → 200 with `tokenLast4` = last 4 characters; the DB row has a ciphertext ≠ token bytes; the response body and audit metadata do not contain the token.
  - Viewer GET sees `connected: true` with `tokenLast4: null`.
  - Viewer and Member PUT/POST/DELETE → 403.
  - A second org's GET returns `connected: false` (isolation).
  - Bad token → 400 code `github_token_rejected`, no row.
  - Unknown owner → `github_owner_not_found`.
  - Owner change with an existing GitHub repository → 409.
  - Verify after the fake revokes the token → `status: 'invalid'`, `statusDetail: 'token_rejected'`.
  - Disconnect → 204, then GET returns `connected: false` and audit has `github.disconnected`.
  - The 11th PUT in an hour → 429.
  - A row with a mismatched `keyVersion` → verify gives `statusDetail: 'key_unavailable'`, not a 500.
- [ ] **Step 2: Run** `pnpm --filter @aico/api test github`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests plus `apps/api/src/isolation.test.ts` (add the new routes to its route table). Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): organization GitHub connection`.

### Task 5: API link, branches, target branch

**Files:**
- Create: `apps/api/src/modules/repositories/github-link.ts`, `github-link.test.ts`
- Modify: `apps/api/src/modules/repositories/routes.ts` (`GET /:id/branches`, `POST /:id/branches`, `PUT /:id/target-branch`), `apps/api/src/modules/projects/routes.ts` (`POST /:id/repository/link`), `apps/api/src/modules/github/routes.ts` (`GET /github/repositories`), `service.ts` `toSummary` (`origin`, `targetBranch`)
- Jobs: enqueue `repository.link` / `repository.retarget` through the existing jobs table helper used by the API (same pattern as other API-enqueued jobs; payload `{ repositoryId }`)

Rules:
- Link: the project must belong to the org, have no Repository, and no task with `assigneeRole in (FRONTEND, BACKEND)` and a run started → else 409 `project_repository_exists` / `project_coding_started`.
- The connection must be active, else 409 `github_not_connected`.
- `getRepositoryById` owner must equal the connection owner, else 404 `github_not_found`.
- Create branch when `{ create }`: resolve `from` head, `createBranch`.
- Insert `Repository { provider: github, origin: linked, status: provisioning, name, defaultBranch, targetBranch, externalUrl, githubRepositoryId, templateVersion: null }`. A unique violation on `(organizationId, githubRepositoryId)` → 409 `repository_already_linked` (map with `prisma-errors.ts`).
- Audit and enqueue happen in one transaction.
- Branch list: `isTarget` / `isDefault` computed; local provider → 404 `branches_unavailable`.
- Retarget: busy if any task of the project has a run in `running|queued` with a coding role or any `PullRequest.status = open` → 409 `target_branch_busy`; the branch must exist on GitHub (`branchHead` non-null, else 404 `branch_not_found`); same branch → 409 `target_branch_unchanged`; set `status = provisioning`, store the requested branch in the job payload `{ repositoryId, branch }`, audit, enqueue.

- [ ] **Step 1: Integration tests:**
  - Link with `create` → 201, and the fake has branch `aico/todo-app` at the default head; the repository has `origin: 'linked'`, `status: 'provisioning'`; one `repository.link` job exists.
  - Concurrent link of the same GitHub id to two projects via `Promise.all` → statuses `[201, 409]` (Review Focus 3).
  - Link after coding started → 409.
  - Viewer → 403; other org's project → 404.
  - Branch list paginates (31 fake branches → `nextCursor`); create branch → 201 and audit `repository.branch_created`; existing name → 409 `branch_exists`; invalid name → 400; from SHA works.
  - Retarget with an open PR → 409 `target_branch_busy`, with `targetBranch` unchanged and no job (Review Focus 5); retarget happy path → 202, status `provisioning`, job payload carries the branch.
  - Local-provider repository branches → 404 `branches_unavailable`.
  - Repository list includes `origin` and `targetBranch`.
- [ ] **Step 2–4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(api): link GitHub repositories, branches and target branch`.

### Task 6: Provider changes: target branch, linking, compatibility (`packages/git-provider`, `packages/orchestration`)

**Files:**
- Modify: `packages/git-provider/src/provider.ts`:
  - Rename the `defaultBranch` parameter of `openPullRequest` and `merge` to `baseBranch`.
  - Add `linkRepository(input: { githubRepositoryId: string; targetBranch: string; signal?: AbortSignal }): Promise<LinkedRepositoryInfo>` and `protectBranch(input: { name: string; branch: string; signal?: AbortSignal }): Promise<void>` (local: `linkRepository` throws `provider_refused`; `protectBranch` updates the pre-receive hook's protected ref).
  - `RepositoryInfo` gains `targetBranch`.
- Modify: `packages/git-provider/src/github.ts`:
  - Owner from options (unchanged).
  - Generalize `protectMain` to `protectBranch` (URL-encode the branch).
  - `linkRepository` resolves by id, runs `checkCompatibility`, protects the target and returns `{ name, defaultBranch, targetBranch, externalUrl, mainSha: targetHead, created: false, capabilities }`.
- Modify: `packages/git-provider/src/local.ts`: the hook and `update-ref` use the repository's protected branch (read from a file `aico-protected-branch` in the bare dir, default `main`).
- Create: `packages/git-provider/src/compatibility.ts` (+ test):
  ```ts
  export type IncompatibleReason = 'no_package_json' | 'no_lockfile' | 'missing_script_build' | 'missing_script_test' | 'not_npm';
  export function checkCompatibility(files: { packageJson: string | null; packageLock: string | null; pnpmLock: boolean; yarnLock: boolean }):
    { ok: true; capabilities: { lint: boolean; smoke: boolean } } | { ok: false; reason: IncompatibleReason };
  ```
- Modify: `packages/git-provider/src/guardrails.ts`: `.aico/**` protected for all; template-only paths only when `origin === 'created'` (new parameter).
- Modify: `packages/orchestration/src/engineering.ts` and `release/pipeline.ts`:
  - Every `repository.defaultBranch` used as a base becomes `repository.targetBranch` (lines found by `grep -n defaultBranch`).
  - The workspace clone and fetch use `targetBranch`.
  - The lint, smoke and step-skip decisions use a helper `checkSupport(repository): { lint: boolean; smoke: boolean }`: `created` → template-version rules as today; `linked` → `checkCapabilities`. The skip summary for linked repos says `This repository has no "<script>" script.` instead of `Template v…`.
  - Refresh `name` and `externalUrl` from `getRepositoryById` at provisioning and link (Review Focus 2).

- [ ] **Step 1: Tests:**
  - Compatibility matrix (each reason; `pnpm-lock.yaml` only → `not_npm`; lint/smoke detection).
  - GitHub `protectBranch` URL for `aico/todo-app` is `/branches/aico%2Ftodo-app/protection`.
  - `linkRepository` against fake fetch: incompatible → `GitProviderError('provider_refused')` with `reason: 'link_incompatible:no_lockfile'` (extend `GitProviderFailureReason`).
  - Local hook refuses a push to the protected branch when it is `aico/x`.
  - Orchestration: an engineering run on a linked repo (fake provider) opens its PR with `baseBranch: 'aico/todo-app'` and merges compare-and-swap on it.
  - Lint skipped with reason `script_missing` when `checkCapabilities.lint = false`.
  - A rename (fake returns a new name for the same id) → the repository row's `name` is updated.
  - Existing Phase 4–6 orchestration tests still pass with `targetBranch = 'main'`.
- [ ] **Step 2–4:** Run (FAIL), implement, run `pnpm --filter @aico/git-provider --filter @aico/orchestration test` (PASS).
- [ ] **Step 5: Commit** `feat(orchestration): target branch and linked repositories`.

### Task 7: Worker provider resolution and jobs (`apps/worker`, `packages/orchestration`)

**Files:**
- Create: `apps/worker/src/git-registry.ts` (+ test)
- Modify: `packages/orchestration/src/engineering.ts` (option `gitProvider: GitProvider` → `gitProviders: GitProviderResolver`; every `this.options.gitProvider` → `await this.providerFor(repositoryOrOrg)`), `release/pipeline.ts`, `apps/worker/src/engineering.ts`, `apps/worker/src/main.ts`, `apps/worker/src/env.ts` (`GIT_CREDENTIALS_KEY`, `GIT_CREDENTIALS_KEY_VERSION`, `GITHUB_API_URL`; drop the "GITHUB_TOKEN required" refusal when a connection may supply it; keep refusing `github` under `NODE_ENV=test` only for the env fallback), and the job handlers for `repository.link` / `repository.retarget`
- Shared interface (in `packages/orchestration/src/git-providers.ts`):
  ```ts
  export interface GitProviderResolver {
    /** Provider for an existing repository row (its `provider` column decides local vs github). */
    forRepository(repository: { organizationId: string; provider: 'local' | 'github' }): Promise<GitProvider>;
    /** Provider for a repository about to be created for this organization. */
    forNewRepository(organizationId: string): Promise<GitProvider>;
  }
  export class StaticGitProviderResolver implements GitProviderResolver // wraps one provider; used by existing tests
  ```
- `WorkerGitProviderRegistry`:
  - Loads `GitHubConnection` by org and decrypts it with `decryptSecret` (AAD orgId).
  - Caches per `orgId:updatedAt`.
  - With no connection: env GitHub fallback (one-time warning log) if configured; else for `github` repositories throws `GitProviderError('provider_unavailable')` with reason `github_not_connected`, retryable; else `local`.
  - A decrypt failure sets the connection `invalid`/`key_unavailable` and throws `github_connection_invalid`.
  - Wraps the GitHub provider so a 401 marks the connection `invalid`/`token_rejected` (`onTokenRejected` callback).
- Jobs:
  - `repository.link` calls `provider.linkRepository`, then sets `status: ready`, `mainSha`, `targetBranch`, `checkCapabilities`, `name`, `externalUrl`. On failure: `status: failed`, `failureDetail` = `link_incompatible:<reason>` or the provider failure.
  - `repository.retarget` calls `protectBranch` on the new branch, reads its head, then sets `targetBranch`, `mainSha`, `status: ready`. It re-checks busy under the repository's merge lease and fails with `target_branch_busy` if a PR opened meanwhile.
  - Both emit the existing repository NOTIFY so the web updates live.

- [ ] **Step 1: Tests:**
  - Registry: connection → GitHub provider with the decrypted token (assert via fake options); no connection plus a github repo → `github_not_connected`, retryable.
  - Cache invalidates when `updatedAt` changes.
  - A tampered row → connection `invalid`/`key_unavailable`.
  - A 401 from a provider call marks the connection invalid.
  - Engineering: disconnect between queue and run → the run fails `github_not_connected` and the task is retryable; after reconnecting, a retry succeeds (Review Focus 4).
  - Link job happy path and incompatible path; retarget job.
  - The worker env test: production without `GIT_CREDENTIALS_KEY` while a connection exists refuses to start with a clear message (checked at boot by counting connections).
- [ ] **Step 2–4:** Run (FAIL), implement, run `pnpm --filter @aico/worker --filter @aico/orchestration test` (PASS).
- [ ] **Step 5: Commit** `feat(worker): per-organization git provider and link/retarget jobs`.

### Task 8: Web: Settings → Integrations, Repositories, link dialog, branches

UX spec first: `docs/superpowers/specs/2026-10-11-github-repository-connection-ux.md` (ux-ui-agent). Implement per that spec.

**Files (expected; the UX spec may refine them):**
- Create: `apps/web/src/app/(app)/settings/integrations/page.tsx`, `apps/web/src/components/settings/github-connection-card.tsx`, `github-connect-form.tsx`, `apps/web/src/components/repositories/link-repository-dialog.tsx`, `branch-table.tsx`, `new-branch-dialog.tsx`, `set-target-branch-button.tsx`, `apps/web/src/lib/data/github.ts`, Server Actions in `apps/web/src/app/(app)/settings/integrations/actions.ts` and `apps/web/src/app/(app)/repositories/actions.ts`, a client-side branch name validator reusing `branchNameSchema` from `@aico/shared`
- Modify: `apps/web/src/components/settings/settings-tabs.tsx` (Integrations tab), `apps/web/src/app/(app)/repositories/page.tsx` (header actions, empty state with Connect/Link/Approvals, invalid-connection banner), `repository-table.tsx` (Origin and Target branch columns), the repository detail page (Branches section, `failureDetail` for `link_incompatible:*` with "Check again")
- E2E: `apps/web/e2e/fake-github.ts` (HTTP server implementing the endpoints the client and provider use, in-memory state), `apps/web/e2e/github-connection.spec.ts`, `playwright.config.ts` (start the fake, set `GITHUB_API_URL` and the test credential key for api and worker)

- [ ] **Step 1: Component tests**, written before the components:
  - Connect form: token field `type=password` and `autocomplete=off`; error messages for each failure code; the token is cleared after a submit.
  - Connected card: expiry warning at ≤ 14 days; the invalid state shows the detail.
  - Disconnect confirm.
  - New-branch dialog: inline validation messages; submit disabled while pending.
  - Set-target button: disabled with a reason when busy.
  - Link dialog: default "Create `aico/<slug>`"; a warning when the default branch is chosen.
- [ ] **Step 2: E2E** `github-connection.spec.ts`: Admin connects → links repository `fixture/app` to the project → sees provisioning → ready → creates branch `feature/x` from `main` → sets `feature/x` as agent base → sees the target badge move. A Viewer sees status and no actions. Run axe on Settings → Integrations, the link dialog and the Branches section.
- [ ] **Step 3: Implement**, then run `pnpm --filter @aico/web test && pnpm --filter @aico/web lint`.
- [ ] **Step 4: Commit** `feat(web): GitHub connection, linking and branches`.

### Task 9: Docs and gates

- [ ] Update `README.md`:
  - Env vars `GIT_CREDENTIALS_KEY` and `GIT_CREDENTIALS_KEY_VERSION`.
  - How to create the fine-grained token (exact permissions list).
  - The env fallback marked deprecated.
- [ ] Update `docs/architecture/overview.md`: the API may call GitHub for interactive operations (ADR 0018); the credentials module.
- [ ] Add `docs/backlog.md` entries: remove the env GitHub fallback; GitHub App; branch deletion; unlinking.
- [ ] Run all five gates uncached: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm e2e`. All exit 0.
- [ ] Commit `docs: GitHub connection`.
