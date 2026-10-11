# ADR 0018: Per-organization GitHub connection, linked repositories and target branches

- **Status:** Accepted (2026-10-11)
- **Amends:** ADR 0011 ("the API reads repository state from the database only"; GitHub configured by `GITHUB_TOKEN` and `GITHUB_OWNER`)

## Context
ADR 0011 configured GitHub once per process: one token, one owner, set by environment. Organizations cannot connect their own GitHub account, cannot bring an existing repository, and agents always merge into `main`. The owner asked for a UI to connect GitHub, link existing repositories, create branches, and choose the branch agents work against.

## Decision
- Each organization may store one GitHub connection: an owner and a fine-grained token, encrypted with AES-256-GCM under `GIT_CREDENTIALS_KEY` (versioned; the organization ID as additional authenticated data). The token is never returned, logged or given to agents.
- The worker picks the git provider per organization: the organization's active connection, else the deprecated env configuration, else `local`.
- The API may call GitHub, but only for interactive operations: verify a token, list repositories, list branches, create a branch. Every pipeline write (push, pull request, status, merge, protection, tag, release) stays in the worker, and the API still reads pipeline state from the database.
- A repository is either `created` from the template (the `.aico-template` marker rule still applies) or `linked` by an Owner or Admin who picks it by GitHub repository ID. Linked repositories must pass an npm compatibility check; missing optional scripts (`lint`, `smoke`) are recorded as skipped steps.
- `Repository.targetBranch` replaces `defaultBranch` as the branch agents branch from, open pull requests against, and merge into. Branch protection (pull request required, `aico/checks`, enforced for admins) is applied to the target branch only. The link flow proposes a dedicated `aico/<project>` branch.

## Consequences
- An organization's repositories live under its own GitHub account. The env token becomes a fallback and is scheduled for removal.
- The API now holds the credential key and makes outbound GitHub calls, which increases its secret-handling surface. This is mitigated by a single decrypt module, explicit Prisma `select`s without ciphertext, logger redaction, and tests that assert the token is absent from every surface.
- Users' existing branches are left alone. Only the chosen target branch gets protection, and only after an explicit choice; choosing the default branch shows a warning.
- A token cannot list its own fine-grained permissions, so pull request and commit status permissions are confirmed on first use: a refusal marks the connection invalid with the missing permission named.
- A GitHub App can still replace the token behind the same `GitProvider` interface and connection row.
