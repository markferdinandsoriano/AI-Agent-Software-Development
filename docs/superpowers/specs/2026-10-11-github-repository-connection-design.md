# GitHub Repository Connection: Design Spec

**Date:** 2026-10-11
**Branch:** `feat/github-repository-connection` (stacked on `feat/phase6-autonomous-delivery`)
**Scope:** an organization connects its GitHub account from the UI, links existing GitHub repositories to projects, creates branches on them, and chooses the branch agents work against.
**Decision record:** ADR 0020 (narrows ADR 0011's "the API reads repository state from the database only").
**Owner decisions (2026-10-11):** connect account + link existing repository + branch creation; fine-grained token authentication; the created branch becomes the project's agent base ("target branch").

## Goal and acceptance

Today GitHub is a process-wide switch (`WORKER_GIT_PROVIDER=github`, `GITHUB_TOKEN`, `GITHUB_OWNER`): every organization's repositories go to one owner and nothing in the UI shows or changes it. After this work:

1. An Owner or Admin connects a GitHub user or organization with a fine-grained token in Settings → Integrations. The token is verified against GitHub, encrypted at rest and never returned.
2. New project repositories of a connected organization are created under the connected owner (existing template flow, branch protection, `aico/checks`).
3. Before a project's first coding task, an Owner or Admin can link an existing GitHub repository instead. A compatibility check gates the link.
4. On a GitHub repository's detail page, Owners and Admins list branches, create a branch from a branch or commit, and set a branch as the project's **target branch**. Agents branch from it; their pull requests target it and merge into it; protection is applied to it only.
5. Organizations without a connection keep the `local` provider unchanged; the env-based GitHub setup keeps working as a deprecated fallback.

**Success criteria**

1. The token never appears in an API response, log line, audit metadata, agent input, sandbox env or error message (tests assert on each surface).
2. Org isolation: no route reads or changes another organization's connection, repository or branches (integration tests, real PostgreSQL).
3. Roles: Viewer and Member get 403 on every write; they see connection status (owner, connected or not), never token metadata beyond `last4` and expiry.
4. A linked repository's agent changes reach its target branch only through a pull request whose `aico/checks` status passed; the user's other branches (including the default branch when it is not the target) are never pushed to by the worker.
5. The full flow passes in Playwright against a local fake GitHub server; one recorded manual run against a throwaway repository links it, creates `aico/<project>`, and merges one agent PR into it.
6. All five repository gates pass.

## Out of scope

GitHub App and OAuth (the token sits behind the same interface; ADR 0011 already allows an App later), GitHub Enterprise Server (API base fixed to `https://api.github.com`), webhooks, repositories that are not npm projects, more than one repository per project, deleting or renaming branches from the UI, unlinking a repository from a project, changing the connected owner while GitHub repositories exist under it (disconnect first).

## Key decisions

| Decision | Choice |
|---|---|
| Credential | Fine-grained personal access token, one per organization. Required repository permissions: Contents RW, Pull requests RW, Commit statuses RW, Administration RW (create repositories, branch protection), Metadata R. Verified on connect and on "Verify again". |
| Encryption | AES-256-GCM, 12-byte random IV, 16-byte tag, key from `INTEGRATION_CREDENTIALS_KEY` (base64, 32 bytes) with `INTEGRATION_CREDENTIALS_KEY_VERSION` (int, default 1) stored per row so keys can rotate. AAD = `organizationId`, so a ciphertext copied to another org fails to decrypt. Implemented once in `packages/git-provider/src/credentials.ts`, used by API (encrypt, verify) and worker (decrypt). |
| Who calls GitHub | The worker keeps every pipeline write (push, PR, status, merge, protection, tags, releases). The API gets a narrow `GitHubClient` for interactive calls only: verify token, list accessible repositories, list branches, create a branch. ADR 0020. |
| Provider selection | Per organization, not per process: `GitProviderRegistry.forOrganization(orgId)` → GitHub provider built from the org's active connection; else the env GitHub provider when configured (deprecated fallback, logs a one-time warning); else `local`. Providers are cached per org with the connection's `updatedAt` as the cache key, so a reconnect or disconnect takes effect on the next run. |
| Target branch | New `Repository.targetBranch` (backfilled from `defaultBranch`). Every orchestration caller that today passes `repository.defaultBranch` as the PR base, merge compare-and-swap branch, release base or protection branch passes `targetBranch`. `defaultBranch` keeps meaning GitHub's default branch (display only). `mainSha` keeps its column name and now means "target branch head". |
| Linked repositories | `origin = linked`. The `.aico-template` marker rule (S-L5) applies only to `origin = created`: linking is an explicit admin act on a repository the admin picked by GitHub ID. `templateVersion` is null; steps the template guarantees are detected instead (see Compatibility). |
| Default target on link | The link form proposes creating `aico/<project-slug>` from the repository's default branch; choosing an existing branch (including the default branch) is allowed with an explicit warning that protection will be applied to it. |
| Changing the target | Allowed only while the project has no running coding task and no open agent pull request (409 `target_branch_busy` otherwise). The worker applies protection to the new branch before the change takes effect; protection on the old branch is left as is (the user owns it). |

## Data model

```prisma
enum GitHubConnectionStatus { active invalid }
enum GitHubOwnerType { User Organization }
enum RepositoryOrigin { created linked }

/// One per organization. The token is encrypted (ADR 0020); never selected by API read paths.
model GitHubConnection {
  id               String                 @id @default(uuid(7)) @db.Uuid
  organizationId   String                 @unique @db.Uuid
  ownerLogin       String
  ownerType        GitHubOwnerType
  tokenCiphertext  Bytes
  tokenIv          Bytes
  tokenTag         Bytes
  keyVersion       Int
  tokenLast4       String
  /// From the `github-authentication-token-expiration` header; null = no expiry.
  tokenExpiresAt   DateTime?              @db.Timestamptz(3)
  status           GitHubConnectionStatus @default(active)
  /// Why it went invalid (`token_rejected`, `permission_missing:<name>`, `owner_not_found`); null when active.
  statusDetail     String?
  verifiedAt       DateTime               @db.Timestamptz(3)
  connectedById    String                 @db.Uuid
  createdAt        DateTime               @default(now()) @db.Timestamptz(3)
  updatedAt        DateTime               @updatedAt @db.Timestamptz(3)
  organization     Organization           @relation(fields: [organizationId], references: [id], onDelete: Cascade)
}

model Repository {
  // existing fields …
  origin             RepositoryOrigin @default(created)
  /// GitHub's numeric repository id (stable across renames); null for local.
  githubRepositoryId BigInt?
  /// The branch agents branch from, target with pull requests and merge into. Backfilled from defaultBranch.
  targetBranch       String
  templateVersion    Int?             // nullable: linked repositories have none
  /// Linked repositories: optional check steps detected by the compatibility check, e.g. { "lint": true, "smoke": false }.
  checkCapabilities  Json?
  @@unique([organizationId, githubRepositoryId])
}
```

Migration: add columns, `UPDATE repository SET target_branch = default_branch`, then `SET NOT NULL`. A repository with `status = provisioning` and `origin = linked` means "compatibility check and protection pending".

New `RUN_FAILURE_DETAILS` values: `github_not_connected` (retryable once reconnected), `github_connection_invalid`.
New repository `failureDetail` values: `link_incompatible:<reason>` where reason ∈ `no_package_json`, `no_lockfile`, `missing_script_build`, `missing_script_test`, `not_npm` (pnpm/yarn lockfile only).

## API (`apps/api`, contracts in `packages/shared`)

All routes are `requireOrg`; writes require ADMIN or above, use the existing Origin/CSRF checks, and write an audit row in the same transaction.

| Route | Role | Behavior |
|---|---|---|
| `GET /github/connection` | any member | `{ connected: false }` or `{ connected: true, ownerLogin, ownerType, status, statusDetail, verifiedAt, tokenLast4, tokenExpiresAt }` (last4/expiry only for ADMIN+). |
| `PUT /github/connection` | ADMIN | Body `{ owner, token }`. Verifies (below), then upserts encrypted. 409 `github_owner_change_blocked` when GitHub repositories exist and `owner` differs. Rate limit 10/hour/org. Audit `github.connected` / `github.reconnected` with `{ ownerLogin, tokenLast4 }`. |
| `POST /github/connection/verify` | ADMIN | Re-verifies the stored token; updates `status`, `statusDetail`, `verifiedAt`, `tokenExpiresAt`. Audit `github.verified`. |
| `DELETE /github/connection` | ADMIN | Deletes the row. Existing GitHub repositories stay; their next run fails `github_not_connected`. Audit `github.disconnected`. |
| `GET /github/repositories?cursor=` | ADMIN | Repositories the token can reach under the owner (`/orgs/{owner}/repos` for an organization, `/user/repos?affiliation=owner` for a user), page of 30, each with `id, fullName, defaultBranch, private, linkedProjectId|null`. |
| `POST /projects/:id/repository/link` | ADMIN | Body `{ githubRepositoryId, targetBranch: { existing: string } \| { create: { name, from } } }`. 409 if the project already has a repository or a coding task has started; 409 `repository_already_linked` when another project in the org links it. Creates `Repository { origin: linked, status: provisioning }`, creates the branch when asked, enqueues job `repository.link`. Audit `repository.linked`. |
| `GET /repositories/:id/branches?cursor=` | any member | GitHub provider only (404 `branches_unavailable` for local). Page of 30: `name, sha, protected, isTarget, isDefault`. |
| `POST /repositories/:id/branches` | ADMIN | Body `{ name, from: { branch } \| { sha } }`. Name validated with git `check-ref-format` rules (no `..`, `~^:?*[\`, no leading `-` or `/`, ≤ 200 chars, no `@{`, not ending `.lock`); 409 `branch_exists`. GitHub `POST /git/refs`. Audit `repository.branch_created`. |
| `PUT /repositories/:id/target-branch` | ADMIN | Body `{ branch }`. 409 `target_branch_busy` (running coding task or open agent PR). Sets `status = provisioning`, enqueues `repository.retarget`; the worker applies protection, records the head SHA, sets `targetBranch`, `status = ready`. Audit `repository.target_branch_changed`. |

Existing repository list/detail responses add `origin`, `targetBranch`, `defaultBranch`, `ownerLogin` (from `externalUrl`). Errors from GitHub map to user-safe messages: 401 → `github_token_rejected`, 403 + missing permission → `github_permission_missing` with the permission name, 404 → `github_not_found`, 429/secondary limit → `github_rate_limited` with `retryAfterSeconds`, network/5xx → `github_unavailable`. No GitHub response body is ever echoed.

### Verification

1. `GET /user` with the token → 401 means `token_rejected`. Read `github-authentication-token-expiration`.
2. `GET /users/{owner}` → 404 `owner_not_found`; record `type`.
3. Permission probe: fine-grained tokens do not list their permissions, so the probe uses the owner's repositories: list one repository; when one exists, `GET /repos/{o}/{r}` and read `permissions` (`admin`, `push`) for Administration and Contents; when none exist, accept and let repository creation fail with `permission_missing:administration` later. Pull requests and commit statuses cannot be probed without writing; a failure there surfaces as a run failure `github_permission_missing` with the permission name and flips the connection to `invalid`.

## Worker

- `GitProviderRegistry` (new, `apps/worker/src/git-registry.ts`) replaces the single `createGitProvider(env, dirs)` instance passed to orchestration. Orchestration and the release pipeline call `registry.forOrganization(orgId)`; a repository whose `provider = github` and whose org has no active connection and no env fallback fails the run with `github_not_connected` (retryable).
- A run that gets 401 from GitHub marks the connection `invalid` (`token_rejected`) in its own transaction, so the UI shows it at once.
- `GitHubProvider` gains:
  - `owner` from the connection, not env.
  - `protectBranch(name, branch)` (generalizes `protectMain`).
  - `linkRepository({ githubRepositoryId, targetBranch })` → resolves the current `owner/name` by ID, runs the compatibility check, applies protection to `targetBranch`, returns `RepositoryInfo` with `mainSha` = target head.
  - `branchHead(name, branch)`.
  - `ensureRepository` unchanged for `origin = created`, except protection targets `targetBranch` (= `main`).
- Jobs `repository.link` and `repository.retarget` run in the existing jobs table, attempt-limited like provisioning; failure sets `Repository.status = failed` with `failureDetail`.
- Repositories are addressed by `githubRepositoryId` when resolving `owner/name`, so a rename on GitHub does not break the link; `name` and `externalUrl` are refreshed on each link/retarget and provisioning call.

### Compatibility check (linked repositories)

Read via the contents API at the target branch head: `package.json` must exist and parse; `package-lock.json` must exist (a `pnpm-lock.yaml` or `yarn.lock` without it → `not_npm`); `scripts.build` and `scripts.test` must exist. `scripts.lint` and `scripts.smoke` are optional; when absent those steps are recorded as `skipped` with reason `script_missing`, the same way pre-v4 template repositories skip smoke. The result is stored on the repository as `capabilities: { lint: boolean, smoke: boolean }` (JSON column `checkCapabilities`) and read by the quality gate instead of `templateVersion` for linked repositories.

### Guardrails for linked repositories

Phase 4 guardrails (`.git/**`, `.github/**`, dependency manifests and lockfiles, diff size) apply unchanged. Additionally `.aico/**` is protected. Template-specific protected paths (template config files) apply only to `origin = created`.

## Web (`apps/web`)

- **Settings → Integrations** (new tab; ADMIN+ to change, everyone sees status):
  - Not connected: short explanation, owner field, token field (`type=password`, `autocomplete=off`), a checklist of the exact permissions with a link to GitHub's fine-grained token page, "Connect".
  - Connected: owner (avatar-free text, link to GitHub), status badge, `•••• last4`, expiry (warning at ≤ 14 days, error when expired or `invalid` with the `statusDetail` text), "Verify again", "Replace token", "Disconnect" (confirmation dialog naming the effect on existing repositories).
- **Repositories page:** header action "Connect GitHub" (not connected, ADMIN+) or "Link repository" (connected, ADMIN+). Empty state shows both paths plus the existing Approvals path. Table gains Origin (Created / Linked) and Target branch columns. A banner shows when the connection is `invalid`.
- **Link repository dialog** (from the Repositories page or a project): project select (only projects without a repository and without a started coding task), searchable repository list, target branch radio — "Create `aico/<project-slug>` from `<default>`" (default) or "Use an existing branch" (select; warning when it is the default branch: protection will require pull requests and `aico/checks` for everyone).
- **Repository detail page:** a Branches section (GitHub only): paginated table (name, short SHA, Protected, Target, Default badges), "New branch" dialog (name, from branch select or SHA field, inline validation matching the API rules), row action "Set as agent base" (confirmation; disabled with reason when busy). The page subscribes to the existing live `repositories` scope, so provisioning → ready after link or retarget appears without reload.
- UX spec to be written by ux-ui-agent (`docs/superpowers/specs/2026-10-11-github-repository-connection-ux.md`) before frontend work, per `.claude/orchestration.md`.

## Security

- Token: request body only on `PUT`; zod-validated (`github_pat_` or `ghp_` prefix, ≤ 255 chars); never logged (logger redaction paths added for `token`, `tokenCiphertext`); Prisma read paths in the API use an explicit `select` without ciphertext columns; the decrypt function lives only in `credentials.ts` and is imported by the worker and by the API's verify/branches service.
- `INTEGRATION_CREDENTIALS_KEY` required in production when any connection exists; API and worker refuse to start in production without it; tests use a fixed test key.
- Decryption failure (wrong key version, tampered row) → connection `invalid` with `statusDetail = key_unavailable`, never a crash.
- GitHub base URL fixed (no SSRF surface); owner and repository names validated against GitHub's character rules before use in paths and URL-encoded.
- Branch creation and retargeting are audit-logged; branch names are rendered as text, never HTML.
- Agents and sandboxes never receive the token (unchanged: `gitAuthEnv` is used by the worker's git subprocesses only).

## Error handling summary

| Situation | Result |
|---|---|
| Token revoked mid-run | Run fails `github_connection_invalid`; connection `invalid`; banner on Repositories and Settings; retry after reconnect. |
| Disconnected with GitHub repositories | Runs fail `github_not_connected`, retryable; UI explains. |
| Link check fails | Repository `failed` with `link_incompatible:<reason>`; detail page shows the reason and a "Check again" action (re-enqueues `repository.link`). |
| Protection refused (e.g. private repo on GitHub Free) | Existing `branch_protection_unavailable`; repository `failed`. |
| Target branch deleted on GitHub | Next run's fetch fails → run failure `target_branch_missing`; detail page offers "Set as agent base" on another branch. |
| Rate limited | `github_rate_limited` with `Retry-After`; UI shows when to retry. |

## Testing

- Unit: `credentials.ts` round-trip, AAD mismatch, key-version mismatch, tamper; branch-name validator against git's rules; GitHub client request shapes and error mapping with mocked fetch; compatibility check matrix; registry selection and cache invalidation.
- API integration (real PostgreSQL): every route for org isolation, role checks (Viewer/Member 403), token absence in every response, audit rows, 409 cases (`target_branch_busy`, `repository_already_linked`, `branch_exists`, `github_owner_change_blocked`); GitHub mocked at the fetch layer.
- Worker/orchestration: linked repository end to end on a fake GitHub provider: PR targets `targetBranch`, merge CAS on it, release tags from it; disconnect → `github_not_connected`.
- Web: component tests for the forms and dialogs; Playwright against a local fake GitHub HTTP server (new `apps/web/e2e/fake-github.ts`, selected by `GITHUB_API_URL` in test only, refused outside `NODE_ENV=test`): connect → link with `aico/<slug>` → create branch → set as agent base; axe on every new screen.
- Manual: one real run against a throwaway repository with a real token.

## Assumptions

- Only ADMIN and above manage the connection, links and branches; members see status.
- github.com only; npm-based repositories only.
- The env-based GitHub configuration stays as a fallback for one release and is then removed (backlog entry).
