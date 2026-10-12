# ADR 0020: Per-organization GitHub connection, linked repositories and target branches

- **Status:** Accepted (2026-10-11)
- **Amends:** ADR 0011 ("the API reads repository state from the database only"; GitHub configured by `GITHUB_TOKEN` and `GITHUB_OWNER`)

## Context
ADR 0011 configured GitHub once per process: one token, one owner, set by environment. Organizations cannot connect their own GitHub account, cannot bring an existing repository, and agents always merge into `main`. The owner asked for a UI to connect GitHub, link existing repositories, create branches, and choose the branch agents work against.

## Decision
- Each organization may store one GitHub connection: an owner and a fine-grained token, encrypted with AES-256-GCM under `INTEGRATION_CREDENTIALS_KEY` (versioned; the organization ID as additional authenticated data). The token is never returned, logged or given to agents.
- The worker picks the git provider per organization: the organization's active connection, else `local`. The process-wide env configuration (`WORKER_GIT_PROVIDER=github`, `GITHUB_TOKEN`, `GITHUB_OWNER`) is removed; those variables are ignored with a startup warning.
- The API may call GitHub, but only for interactive operations: verify a token, list repositories, list branches, create a branch. Every pipeline write (push, pull request, status, merge, protection, tag, release) stays in the worker, and the API still reads pipeline state from the database.
- A repository is either `created` from the template (the `.aico-template` marker rule still applies) or `linked` by an Owner or Admin who picks it by GitHub repository ID. Linked repositories must pass an npm compatibility check; missing optional scripts (`lint`, `smoke`) are recorded as skipped steps.
- Linking a repository and changing the target branch are `repository` jobs on their own `repositories` queue, run by a separate worker lane (own claim, lease and reaper), so they never compete with agent runs or deployments. A retarget takes the repository's merge lease and re-checks that no agent work is in flight; a failed retarget keeps the previous target.
- `Repository.targetBranch` replaces `defaultBranch` as the branch agents branch from, open pull requests against, and merge into. Branch protection (pull request required, `aico/checks`, enforced for admins) is applied to the target branch only. The link flow proposes a dedicated `aico/<project>` branch.

## Consequences
- An organization's repositories live under its own GitHub account. No GitHub credential is configured in the environment: the only setting is `INTEGRATION_CREDENTIALS_KEY`, the one key for every integration secret (shared with the MCP integrations' `@aico/credentials`).
- The API now holds the credential key and makes outbound GitHub calls, which increases its secret-handling surface. This is mitigated by a single decrypt module, explicit Prisma `select`s without ciphertext, logger redaction, and tests that assert the token is absent from every surface.
- Users' existing branches are left alone. Only the chosen target branch gets protection, and only after an explicit choice; choosing the default branch shows a warning.
- Linked repositories have no releases or environments: release packaging and deployment depend on the project template's runtime. Their release task is blocked as `release_needs_template_repository`, which counts as complete for the project.
- Only the verify probes can mark a connection invalid for a missing permission. A 403 during an agent run fails that run with `github_permission_missing` and leaves the connection unchanged, so one repository's restrictions (an archived repository, for example) never stop the organization's other projects. A 401 still marks the connection invalid.
- A token cannot list its own fine-grained permissions, so pull request and commit status permissions are confirmed on first use: a refusal fails the run with the missing permission named.
- A GitHub App can still replace the token behind the same `GitProvider` interface and connection row.
