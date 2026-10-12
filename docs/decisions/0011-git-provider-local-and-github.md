# ADR 0011: Git provider interface with local bare repositories and GitHub

- **Status:** Accepted (2026-10-10); amended by [ADR 0020](0020-organization-github-connection.md) (per-organization GitHub connection, linked repositories, target branch, narrow API GitHub client)

## Context
Phase 4 delivers agent work as branches and pull requests with checks and protected `main`. Tests and e2e must not depend on a network service, and the owner chose a throwaway GitHub repository for real runs. The installed `gh` login has `repo` scope, but the worker should not depend on a developer's CLI login.

## Decision
`packages/git-provider` defines `GitProvider` for the hosting side: `ensureRepository` (create or adopt a repository from the template), `remoteUrl` and `gitAuthEnv` (how the worker reaches it), `openPullRequest`, `updatePullRequestBody` (the body re-rendered with the check results once they are known, before a corrective attempt and before the merge; best effort, never blocking the merge), `publishStatus`, `merge` (squash with a compare-and-swap on `main`), `mergedState`, `closePullRequest` and `deleteBranch`. Local git work — clone, branch, commit, push, rebase, diffs and guardrails — goes through `GitWorkspace`, which runs `git` against a git directory kept outside the agent's workspace. Two drivers:
- **`local`** (default): bare repositories under `.data/repos/<projectId>.git`; pull requests and checks are database rows; a pre-receive hook refuses direct pushes to `main`, so only the orchestrator's merge path updates it.
- **`github`**: a repository per project under `GITHUB_OWNER`, created from the template; branch protection on `main` (pull request required, status check `aico/checks` required, enforced for administrators so the token's owner cannot bypass it either; the template is pushed before protection is applied, and afterwards `main` moves only through the pull request merge API once `aico/checks` passed); commit statuses published by the orchestrator; merges through the REST API. Authentication is a fine-grained token in `GITHUB_TOKEN`, read by the worker only.

Git operations run as `git` subprocesses with an argument array (no shell) in the worker; the API reads repository state from the database only.

## Consequences
- Everything runs offline in development and tests with the `local` driver.
- The GitHub driver is exercised by mocked-request unit tests and one recorded manual run against a throwaway repository; it creates real repositories, so it is opt-in by configuration.
- Repositories are created private; `WORKER_GITHUB_PUBLIC_REPOSITORIES=true` creates them public, because GitHub Free refuses branch protection on private repositories (throwaway sandbox repositories only).
- A GitHub App (installation tokens, webhooks) can replace the token later behind the same interface.
- With the github provider, the template's CI workflow runs agent-written code and tests on GitHub's runners with network access (security review S-L5); the merge gate is still the worker's own `aico/checks` status. Provisioning adopts an existing repository (local or GitHub) only when it carries the template marker file `.aico-template`, so a same-named repository that AI Company did not create is never used.
