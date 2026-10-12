# AI Company

A platform where a human company owner runs a software development company staffed by AI agents organized into departments.

## Status

**Phases 1–6, plus MCP connections.** The owner submits a project brief and an AI company plans it (CEO, Business Analyst, Product Manager, Engineering Lead), builds it (UI/UX, frontend and backend agents editing a real repository, with every change built and tested in rootless Podman and merged through pull requests), gates it on quality (secret scan, lint, dependency audit, Security and QA reviews, defects and bounded fix rounds), and delivers it (a versioned release, staging verification, and production on local hardened Podman environments, with approval policies, rollback and a release report). The owner watches and controls everything from the dashboard: projects, tasks, agent activity, approvals, budget, repositories, defects, releases and environments. From **MCP Servers** the owner connects remote MCP servers (API token or OAuth) and imports tickets from a ClickUp board as a new project (ADR 0019).

Verified on 2026-10-12: unit and integration tests pass (web 1071, api 350, orchestration 265, shared 246, git-provider 127, worker 108, mcp-client 99, agent-runtime 71, database 69, execution-sandbox 62 including real-Podman tests, credentials 22, artifact-store 19, observability 10, ui 6, test-support 5) and 34 end-to-end tests pass, including axe accessibility scans in both themes and the MCP connection and board import flow against a fake MCP server.

See [`docs/backlog.md`](docs/backlog.md) for what comes next and [`docs/architecture/overview.md`](docs/architecture/overview.md) for the target architecture.

## Prerequisites

- Node.js 24 or newer
- pnpm 12 (`corepack enable` picks up the version pinned in `package.json`)
- No Docker or system PostgreSQL is needed. Development uses a real PostgreSQL 17 binary managed by `embedded-postgres`.

## Setup

```bash
pnpm install
cp .env.example .env
pnpm db:start          # terminal 1: keeps PostgreSQL running in the foreground
pnpm db:migrate        # terminal 2: applies the Prisma migrations to the dev database
pnpm db:seed           # optional: owner@example.com / dev-password-change-me
pnpm dev               # API on :4001, web on :4000, and the worker
```

Open http://localhost:4000.

`pnpm db:migrate` runs `prisma migrate dev`, which applies pending migrations and creates a new one if the schema changed. `pnpm db:seed` is idempotent and refuses to run when `NODE_ENV=production` or when `DATABASE_URL` points at a non-local host (including through `host`, `hostaddr` or `service` query parameters), unless `SEED_ALLOW_REMOTE=1` is set.

## Commands

| Command | What it does |
|---|---|
| `pnpm db:start` | Start embedded PostgreSQL on port 54329 (data in `.data/pg`) and create the `ai_company`, `ai_company_test` and `ai_company_e2e` databases |
| `pnpm db:migrate` | Apply (and, if the schema changed, create) Prisma migrations on the dev database |
| `pnpm db:generate` | Regenerate the Prisma client. Turbo also does this before typecheck, lint, test, build and dev |
| `pnpm db:seed` | Create a development owner, organization and the planning team (CEO, Business Analyst, Product Manager, Engineering Lead). Idempotent |
| `pnpm dev` | Run the API, web and worker in watch mode. The worker uses the `cli` transport by default, so creating a project runs real model calls on the Claude and Codex subscription logins of this machine (they count against their usage windows) and the worker logs a warning at startup; set `WORKER_MODEL_TRANSPORT=fake` to avoid that |
| `pnpm typecheck` / `pnpm lint` | Strict TypeScript and ESLint (including jsx-a11y) across the monorepo |
| `pnpm test` | Unit and integration tests. Integration tests use the real `ai_company_test` database, so `pnpm db:start` must be running |
| `pnpm build` | Production builds (API bundle with tsup, web with Next.js) |
| `pnpm artifacts:gc [--apply [--force]]` | List artifact store objects that no Artifact row references (and temp files of interrupted writes) older than 24 h, with the store root and counts. Nothing is deleted without `--apply`; with it, deleting more than half of the stored objects is refused (a wrong `DATABASE_URL` or root looks like that) unless `--force` is also given |
| `pnpm template:audit` | Run `npm audit --audit-level=high` against the project template's lockfile (Phase 5). Every project starts from it and agents can't change dependencies, so keep it free of high and critical advisories |
| `pnpm e2e` | Build the API and web, reset `ai_company_e2e`, start the API (:4100) and web (:3100), and run Playwright with axe accessibility scans |

The first `pnpm e2e` on a machine needs a Chromium for Playwright: `pnpm --filter @aico/web exec playwright install chromium`.

## Local databases

`pnpm db:start` serves PostgreSQL on port 54329 (user and password `postgres`, local use only) with three databases:

| Database | Used by |
|---|---|
| `ai_company` | `pnpm dev` and `pnpm db:seed` |
| `ai_company_test` | Vitest integration tests |
| `ai_company_e2e` | Playwright |

The test and e2e helpers drop and recreate the `public` schema before each run. They refuse any database whose name does not end in `_test` or `_e2e`, so they cannot wipe the dev database. If PostgreSQL crashes, a stale `postmaster.pid` can remain in `.data/pg`; remove it before starting again.

## Environment variables

`pnpm dev` loads the repository-root `.env` for the API and the worker. The web app does not read that file, so a web variable such as `API_URL`, `SESSION_COOKIE_NAME` or `WEB_TRUST_PROXY` must be set in the web process environment. The defaults match `.env.example`.

| Variable | Used by | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | api | none (required) | PostgreSQL connection string |
| `WEB_ORIGIN` | api | none (required) | Allowed origin for CORS and the CSRF Origin check |
| `NODE_ENV` | api, web | `development` for the API | `production` makes the API require an https `WEB_ORIGIN`; in the web process it marks the session cookie `Secure` |
| `API_PORT` / `API_HOST` | api | `4001` / `127.0.0.1` | Listen address. Use `0.0.0.0` in containers |
| `SESSION_COOKIE_NAME` | api, web | `aico_session` | Session cookie name. Lowercase letters and underscores only. Set the same value for both |
| `TRUST_PROXY` | api | `false` | Which proxies in front of the API to trust. See below |
| `AUTH_RATE_LIMIT_MAX` | api | `10` | Sign-up, sign-in and invitation attempts per client IP per minute |
| `LOG_LEVEL` | api, worker | `info` | Pino log level (`fatal` to `trace`, or `silent`) |
| `WORKER_MODEL_TRANSPORT` | worker | `fake` when `NODE_ENV=test`, otherwise `cli` | How agents reach their model: `cli` runs each agent through its provider's CLI (Claude models through the local `claude` login, Codex models through the local `codex` login; ADRs 0007, 0018), `fake` uses deterministic fixtures for tests and e2e (refused when `NODE_ENV=production`). `claude-cli` is accepted as an alias of `cli` with a startup warning; `anthropic-api` is reserved and refused |
| `CLAUDE_CLI_PATH` | worker | `claude` | The `claude` executable (resolved through `PATH` when bare) |
| `CODEX_CLI_PATH` | worker | `codex` | The `codex` executable for agents on Codex models (resolved through `PATH` when bare). The worker passes it only `PATH`, `HOME`, `USER`, `LANG`, `CODEX_HOME` and a per-call `TMPDIR`; `OPENAI_API_KEY`, `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN` are withheld |
| `WORKER_CODEX_IO_DIR` | worker | `codex-io` next to `WORKER_WORKSPACE_DIR` | Absolute path where each Codex call's output schema, last message, model catalog and `TMPDIR` are written (deleted after the call). Must be outside `WORKER_WORKSPACE_DIR` (and must not contain it) and outside the OS temporary directory and `/tmp`; the worker refuses to start otherwise (checked when set, and for the default whenever `WORKER_MODEL_TRANSPORT=cli`) |
| `WORKER_CODEX_ALLOW_UNVERIFIED_VERSION` | worker | `false` | Codex calls are refused (no model call, the run fails as a policy violation) while the detected `codex --version` is not the verified `0.154.0`: an unverified CLI may emit tool or window events the worker does not recognize. `true` accepts that risk and runs any version (with a startup warning). Claude has no such gate: an unverified `claude` only logs a warning |
| `WORKER_CONCURRENCY` | worker | `2` | Jobs processed at once (1–8). The worker's database pool is sized to this plus `WORKER_DEPLOY_CONCURRENCY` plus `WORKER_REPOSITORY_CONCURRENCY` plus 4. An organization without its own run cap (Settings → Scheduling) runs at most half of these at once, rounded up (`ceil(WORKER_CONCURRENCY / 2)`), so one organization never holds every slot |
| `WORKER_POLL_INTERVAL_MS` | worker | `1000` | Idle delay between queue polls |
| `WORKER_QUEUE` | worker | `orchestration` | Job queue to poll. Keep the default (the API enqueues there); tests use a private queue |
| `WORKER_RUN_TIMEOUT_SECONDS` | worker | `300` | Deadline for one run, including the corrective call (CEO and Business Analyst) |
| `WORKER_PLANNING_RUN_TIMEOUT_SECONDS` | worker | `900` | The same deadline for Product Manager, Engineering Lead and UI/UX runs, whose outputs are large (a real Eng Lead call took 194 s) |
| `WORKER_HEARTBEAT_MS` | worker | `30000` | Lease renewal interval (100–30000). Each heartbeat also checks for an owner cancel, so it bounds how long a cancelled run keeps going (plus the CLI's 5 s kill grace). e2e uses 500 |
| `WORKER_FAKE_DELAY_MS` | worker | `0` | Simulated latency per call for the `fake` transport |
| `WORKER_HEALTH_PORT` / `WORKER_HEALTH_HOST` | worker | unset / `127.0.0.1` | When set, serves `GET /health` (200 while polling, 503 otherwise) |
| `ARTIFACT_STORE_DRIVER` | worker, api | `filesystem` | Artifact store driver (ADR 0009). `s3` is reserved: both processes refuse to start with it |
| `ARTIFACT_STORE_DIR` | worker, api | `<repo>/.data/artifacts` | Absolute root of the filesystem store. **Set the same value for both**: the worker writes (and creates the root, mode 0700, at startup; it exits 1 if it cannot write there), the API only reads. e2e uses `<repo>/.data/artifacts-e2e` |
| `WORKER_SANDBOX_DRIVER` | worker | `podman` (`fake` under `NODE_ENV=test`) | Where install, build and test of agent code run (ADR 0010): `podman` (rootless; the worker checks it and pins the image by digest at startup, and exits 1 when it is unavailable) or `fake` (runs nothing; refused in production) |
| `WORKER_SANDBOX_IMAGE` | worker | `docker.io/library/node:24-alpine` | Sandbox image, pulled once if missing and run by its digest |
| `WORKER_SANDBOX_CONCURRENCY` | worker | `2` | Containers running at once (each up to 1 GB, 2 CPUs, 512 processes) |
| `WORKER_SANDBOX_STEP_TIMEOUT_SECONDS` | worker | `300` | Limit of each install, build or test step; the container is killed and removed when it is exceeded |
| `WORKER_SANDBOX_MAX_FILE_BYTES` | worker | `536870912` (512 MiB) | Largest file a sandbox step may write (`--ulimit fsize`) |
| `WORKER_SANDBOX_MAX_WORKSPACE_BYTES` | worker | `2147483648` (2 GiB) | A step whose workspace grows past this is stopped (`error`, summary `disk_limit`); an agent change over it is rejected before `git add` |
| `WORKER_NPM_CACHE_DIR` | worker | `<repo>/.data/npm-cache` | Absolute root of the shared npm caches: the first install of a lockfile warms `<dir>/<lockfile sha256>`, later installs mount it read-only with `prefer-offline` (template: about 10 s cold, 2 s warm) |
| `WORKER_FAKE_SANDBOX_DELAY_MS` | worker | `0` | Simulated duration of each `fake` sandbox step (e2e) |
| `WORKER_FAKE_USAGE` | worker | empty | Test knob of the `fake` transport (tests and e2e only; refused otherwise and in production): the subscription windows it reports per provider, `provider:mode[:resetSeconds]`, comma separated, with modes `normal`, `exhausted` (the 5-hour window at 100%), `rate_limited` (every call hits the usage limit) and `rate_limited_once` (only the first call does); for example `openai:rate_limited_once:900`. Without it the fake still reports a snapshot per call (Claude 10%/12%, Codex 17%/9%) |
| `WORKER_FAKE_SCENARIOS` | worker | empty | Test knob of the `fake` transport (tests and e2e only; refused otherwise and in production): per-task review and remediation scenarios, for example `api:security_fixed_round1,web:exhaust` |
| `WORKER_FAKE_AUDIT` | worker | `clean` | Test knob of the `fake` sandbox: `clean`, `high` or `error` dependency-audit results (refused otherwise and in production) |
| `WORKER_DEPLOY_DRIVER` | worker | `podman` (`fake` under `NODE_ENV=test`) | Runs staging and production environments: `podman` (rootless) or `fake` (tests and e2e; refused in production) |
| `WORKER_DEPLOY_QUEUE` | worker, api | `deployments` | The deployments lane's queue; the API enqueues deploys on it, so both must match (tests use a private one) |
| `WORKER_DEPLOY_CONCURRENCY` | worker | `2` | Deploy operations at once on the deployments lane (1–4), separate from `WORKER_CONCURRENCY` so a rollback never waits behind a coding run. Rollbacks and stops are claimed before deploys |
| `WORKER_ENV_PORT_RANGE` | worker | `20000-20999` | Host ports for environment edges, published on `127.0.0.1` only; must sit inside 1024–32767 and the worker refuses a range containing a platform port or the `DATABASE_URL` port |
| `WORKER_RESERVED_PORTS` | worker | empty | Comma list of ports never allocated inside that range |
| `WORKER_PLATFORM_COOKIE_NAMES` | worker | `aico_session` | Cookie names the edge strips from requests to deployed apps and refuses in their responses (must include the API's session cookie name) |
| `WORKER_MAX_RUNNING_ENVIRONMENTS` | worker, api | `6` | Environments running at once across the host (1–50); both must match |
| `WORKER_MAX_ENVIRONMENTS_PER_ORG` | worker, api | `3` (or the host limit when lower) | Environments one organization may run at once (1–50, at most `WORKER_MAX_RUNNING_ENVIRONMENTS`); both must match. A start beyond it is refused with `ENVIRONMENT_CAPACITY` (`details.limit: "organization"`) |
| `WORKER_RELEASE_RUN_TIMEOUT_SECONDS` | worker | `3600` | Whole deadline of a release run: release checks, image, staging, verification and production (300–14,400) |
| `WORKER_ENV_HEALTH_INTERVAL_MS` | worker | `60000` | Health check interval for running environments |
| `WORKER_RELEASE_IMAGE_RETENTION` | worker | `3` | Newest release images kept per project, besides every environment's current and previous image (1–20) |
| `WORKER_ENV_DIR` | worker | `<repo>/.data/environments` | Absolute directory of the environment edges' run files |
| `WORKER_FAKE_DEPLOY` | worker | `healthy` | Test knob of the `fake` deployment driver: `healthy`, `unhealthy` or `smoke_fail` (refused otherwise and in production) |
| `GIT_CREDENTIALS_KEY` | api, worker | unset | Base64 of 32 random bytes (`openssl rand -base64 32`). Encrypts each organization's GitHub token (AES-256-GCM, ADR 0020). Required to connect GitHub in Settings → Integrations; in production both processes refuse to start without it once any organization is connected. Use the same value in the API and the worker, and keep it out of the repository |
| `GIT_CREDENTIALS_KEY_VERSION` | api, worker | `1` | Stored with each encrypted token. Raise it with a new key to rotate (set the old key as `GIT_CREDENTIALS_KEY_PREVIOUS` meanwhile); a token under a version neither key has shows "key unavailable" until an admin replaces it. The published test key is refused in production |
| `GIT_CREDENTIALS_KEY_PREVIOUS` | api, worker | unset | During a key rotation: the previous `GIT_CREDENTIALS_KEY`, decrypt-only. Tokens still under it keep working; the API re-encrypts each under the current key when an admin chooses "Verify again". Remove it once every connection was verified |
| `GIT_CREDENTIALS_KEY_PREVIOUS_VERSION` | api, worker | unset | The previous key's version (required with `GIT_CREDENTIALS_KEY_PREVIOUS`, different from `GIT_CREDENTIALS_KEY_VERSION`) |
| `GITHUB_API_URL` | api, worker | `https://api.github.com` | Tests and e2e only (a fake GitHub); refused unless `NODE_ENV=test` |
| `WORKER_REPOSITORY_QUEUE` | api, worker | `repositories` | Job queue for repository link and target-branch jobs; must match in both processes |
| `WORKER_REPOSITORY_CONCURRENCY` | worker | `1` | Repository link and target-branch operations at once on the repository lane (1–4); each GitHub request of these waits at most 10 s (a run's requests, merges included, 30 s) |
| `WORKER_GIT_PROVIDER` | worker | `local` | Where project repositories live (ADR 0011): `local` (bare repositories on the worker host; pushes to `main` are refused by a hook) or `github` (refused under `NODE_ENV=test`) |
| `GITHUB_TOKEN` / `GITHUB_OWNER` | worker | unset | **Deprecated** (use Settings → Integrations, ADR 0020); used only for organizations without a GitHub connection. Required with `WORKER_GIT_PROVIDER=github`: a fine-grained token and the user or organization that owns the project repositories. The token needs Repository access "All repositories" (the worker creates each project's repository, which doesn't exist yet, so "Only select repositories" can't work) with Administration, Contents, Pull requests and Commit statuses set to read and write; otherwise creating the repository fails with `provider_refused`. Repositories are created private by default, so protecting `main` needs a paid plan (GitHub Pro, Team or Enterprise), or set `WORKER_GITHUB_PUBLIC_REPOSITORIES=true`. Read by the worker only; never logged, stored, given to agents, or put in a git URL or argv |
| `WORKER_GITHUB_PUBLIC_REPOSITORIES` | worker | `false` | `true` or `false`. With `WORKER_GIT_PROVIDER=github`, `true` creates project repositories public instead of private. On GitHub Free, protecting `main` on a private repository is refused (provisioning then fails), so set `true` for throwaway sandbox repositories; anyone can then read the agents' code |
| `WORKER_GIT_REPOS_DIR` | worker | `<repo>/.data/repos` | Absolute directory of the `local` provider's bare repositories |
| `WORKER_WORKSPACE_DIR` | worker | `<repo>/.data/workspaces` | Absolute directory of run checkouts (`ws/<runId>`) and their git dirs (`git/<runId>`); each is deleted when its run ends, and leftovers at worker start |
| `WORKER_CODING_RUN_TIMEOUT_SECONDS` | worker | `7200` | Whole deadline of a coding run (frontend, backend, security or QA): model calls, checks, reviews, remediation rounds and merge (60–14,400) |
| `WORKER_REVIEW_CALL_TIMEOUT_SECONDS` | worker | `600` | Cap of one Security or QA review call within that deadline (30–3,600) |
| `WORKER_CODING_CALL_TIMEOUT_SECONDS` | worker | `900` | Cap of one coding model call within that deadline |
| `INTEGRATION_CREDENTIALS_KEY` | api, worker | unset | 32 random bytes, base64 (`openssl rand -base64 32`), identical in api and worker. Encrypts MCP server tokens and OAuth credentials at rest (AES-256-GCM, ADR 0019). Required in production; elsewhere, without it, MCP servers can't be added (the MCP Servers page says so) and the worker runs without the integrations lane. Never logged or returned |
| `INTEGRATION_CREDENTIALS_KEY_VERSION` | api, worker | `1` | Version stored with each encrypted secret. To rotate: set the new key and version, and keep the old key as `INTEGRATION_CREDENTIALS_KEY_V<old version>` so existing secrets still decrypt |
| `WORKER_INTEGRATIONS_QUEUE` | worker, api | `integrations` | The integrations lane's queue (MCP tool sync, OAuth sign-in, board sync, ticket details); both must match (tests use a private one) |
| `WORKER_INTEGRATIONS_CONCURRENCY` | worker | `2` | MCP jobs at once on the integrations lane (1–4), outside the run and deploy lanes |
| `WORKER_MCP_ALLOW_LOOPBACK` | worker | `false` | `true` lets the worker reach MCP servers on `127.0.0.1`/`localhost` over http (local fake servers in development and e2e). Refused in production. Private, link-local and other internal addresses are always refused |
| `WEB_ORIGIN` | worker | `http://localhost:3000` | The web app's origin, for the OAuth redirect URI `${WEB_ORIGIN}/mcp/oauth/callback`; must equal the API's `WEB_ORIGIN` |
| `API_URL` | web | `http://127.0.0.1:4001` | Where the web server reaches the API |
| `WEB_TRUST_PROXY` | web | unset (false) | Whether the web server forwards a client IP to the API. See below |

### Proxy and client IP settings

- **API `TRUST_PROXY`** accepts `false`, `true`, a hop count, or a comma-separated list of addresses, CIDRs or keywords. `true` or a bare hop count lets a direct client spoof `X-Forwarded-For` and so dodge the rate limit. Use `loopback` (as in `.env.example`) or the explicit addresses of your proxies.
- **Web `WEB_TRUST_PROXY`** is unset by default, which means the web server forwards no client IP. Set `WEB_TRUST_PROXY=true` only behind a trusted reverse proxy. The web server then sends the rightmost valid `X-Forwarded-For` entry and overwrites the header towards the API rather than appending to it. Without a trusted proxy, all users share one authentication rate-limit bucket (10 per minute by default) and audit entries record the web server's address as the IP.

### Production `WEB_ORIGIN`

When `NODE_ENV=production`, the API refuses to start with an `http://` `WEB_ORIGIN`; it must be `https://`. The e2e run serves over plain http on localhost, so `playwright.config.ts` starts the API with `NODE_ENV=test` and the web server with `NODE_ENV=production`.

## Sessions

Sessions use a 7-day sliding window (extended at most once an hour) with a 30-day absolute lifetime. The cookie `Max-Age` is a fixed 30-day cap and is not refreshed, so even an active user signs in again about once a month.

## Repository layout

```text
apps/api          Fastify API: auth, org-scoped authorization, departments, agents, members, invitations, audit
apps/web          Next.js dashboard (App Router, Server Components and Server Actions)
apps/worker       Polls the job queue and runs agents; the only process that calls a model
packages/orchestration  Job queue, task state machine, run limits and usage-window deferral, delegation to tasks
packages/agent-runtime  Runs one agent task over a model transport (claude-cli, fake); validates output
packages/execution-sandbox  Runs install, build and test of agent code in rootless Podman (or a fake); capped logs
packages/git-provider   Git workspaces, diff guardrails, local bare repositories and GitHub; the project template
packages/observability  Structured logging with run and trace ids, event payload capping
packages/shared   Zod schemas and domain constants shared by api and web (the API contract)
packages/database Prisma schema, migrations, embedded PostgreSQL runner, test DB reset
packages/ui       Design tokens (light and dark) and accessible primitives
packages/config   Shared TypeScript configuration
docs/             Architecture, decisions (ADRs), backlog, specs and plans
```

## Security model (Phase 1)

- Passwords are hashed with argon2id. Sessions are random 256-bit tokens stored only as SHA-256 hashes, sent in an httpOnly `SameSite=Lax` cookie.
- Every organization-scoped query filters by the session's active organization. Another organization's resources return 404.
- Roles are Owner, Admin and Viewer. Viewers are read-only, only Owners grant or revoke Owner, and the last Owner cannot be removed.
- Mutating API calls require the `x-requested-with: ai-company-web` header and, when an `Origin` header is present, it must match `WEB_ORIGIN`.
- The audit log is append-only, enforced by database triggers (row-level for UPDATE and DELETE, statement-level for TRUNCATE).
- The web app sends a Content-Security-Policy, `X-Frame-Options: DENY` and related headers. The policy currently allows inline scripts (`'unsafe-inline'`); nonces are in the backlog.

## Known limitations

- **e2e and MCP:** the e2e suite fronts the fake MCP server with HTTPS (the API accepts `https:` server URLs only), using a self-signed certificate generated with the `openssl` CLI into `.data/mcp-tls-e2e`; e2e ports can be moved with `E2E_WEB_PORT`, `E2E_API_PORT`, `E2E_WORKER_PORT` and `E2E_FAKE_MCP_PORT`.
- **MCP Servers and task board import (ADR 0019):** only remote MCP servers over HTTPS (no local `stdio` servers). Importing works for **ClickUp** only in this release; Linear, Jira and GitHub Issues servers connect as "Tools only" until their responses are recorded and their adapters enabled. Imports are one-way and create a new project; nothing is written back to the external board, and tickets can't be added to an existing project. Boards refresh on demand (at most every 15 minutes while someone browses); there is no background sync or webhook. Ticket text from outside the organization reaches agents through the project brief, quoted as data; the plan approval sits between it and any code. Agents can't use MCP tools yet (next sub-project).

- Email delivery is not configured. Invitations are not emailed: the inviter copies a single-use link that is shown once in the UI and shares it manually.
- There is no password reset yet (it needs email delivery).
- **Agent prompts are visible to every member.** Viewers can read agent configurations, including system instructions. Never put secrets in prompts.
- **There are no dollar limits** (Phase 7, ADR 0018). Agents run on flat-fee subscriptions (the `claude` and `codex` CLI logins of the worker host), so the cost each call reports is shown only as "API-equivalent cost" and never enforced. The removed `WORKER_DEFAULT_DAILY_LIMIT_USD` and `WORKER_DEFAULT_RUN_BUDGET_USD` are ignored with a startup warning. The runaway guards are `maxTokensPerRun`, the run timeouts, the bounded fix rounds, the run caps and usage-window deferral.
- **One organization can use up the shared subscription for all of them.** The usage windows belong to the worker host's logins, not to an organization, and there is no per-organization cap since the dollar limits were removed: one organization's runs can exhaust a window, and then every organization's runs on that provider wait until it resets. Only the run caps (Settings → Scheduling; half the worker by default) slow one organization down. Don't host several owners' organizations on one worker host until a per-organization cap exists (backlog).
- **An exhausted Claude window holds every Claude agent until its reset.** A limit Claude scopes to one model family (`seven_day_opus`) marks the whole Claude provider exhausted, so agents on other Claude models wait too; and since nothing probes a provider between runs, an exhausted window keeps the provider waiting until the reset it reported even if the provider recovers earlier. There is no manual "clear" yet (backlog).
- **Subscription usage windows are the host's.** Each call through `claude` records the 5-hour and weekly window its stream reports (stream-json `rate_limit_event`); for `codex`, whose `exec` stream reports no window, the worker asks the Codex CLI after every Codex call and once at worker start (`codex app-server`, `account/rateLimits/read`: a read-only account query the CLI answers with its own login, no model call, nothing spent; the worker never handles the login token). Windows are stored per provider for the worker host (not per organization): Owners and Admins of every organization on the host see the same figures, as fresh as the last run on that provider. Nothing polls a provider between runs. The Codex account query is experimental: it is fixture-tested for the verified `codex` version and any failure only means no new Codex figure (one warning), never a failed run. A second worker host with other logins would overwrite them. When a window is exhausted (100% or refused), new runs on that provider wait until its reset (plus 5–65 s), a run hit by the usage limit ends `deferred` without spending an attempt, and runs on the other provider continue. The platform never runs on paid extra usage (Claude overage, Codex credits).
- **Codex agents plan only** (ADR 0018 amendment). Codex's built-in sandboxes are not confined to the workspace on this host, so a Codex agent gets no tools: Frontend, Backend and Security agents can't be registered on Codex (422), and QA reviews, QA coding tasks and release reviews by a Codex agent fail without a model call. Codex runs with `--ephemeral`, ignores the user's `config.toml` and rules, and gets no host skills, plugins or multi-agent instructions; a global `AGENTS.md` in the Codex login home refuses every Codex call, so give the worker a dedicated `CODEX_HOME` if yours has one. The Codex event parser was built from documented shapes (the recorded fixtures are labelled synthetic) until a real stream is recorded. Any sign of tool use in a Codex call's stream (a command, an MCP tool call, a file change, a web search, a plan update or any item other than the model's message and reasoning) stops the call at once and fails the run as a non-retryable policy violation, and Codex calls are refused on a `codex` version other than the verified one unless `WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true`.
- The fake transport's window snapshots and `WORKER_FAKE_USAGE` exist for tests and e2e only: the knob is refused unless `WORKER_MODEL_TRANSPORT=fake`, and in production.
- `maxTokensPerRun` is enforced **after** the call: the CLIs have no output-token cap flag, so the run that crosses the limit (input, output and cache tokens) completes, ends `budget_exceeded` with its output discarded, and suspends the agent. Before the call, a run whose assembled prompt alone is estimated (bytes ÷ 3) over the limit ends the same way without any model call (Phase 3: large input artifacts).
- An organization can have at most 5 open projects (active, paused or cancelling); `POST /projects`, and a retry that would reopen a finished project, return 409 `TOO_MANY_ACTIVE_PROJECTS` beyond that.
- **The cost of a model call stopped mid-flight is unknown.** Cancelling a project aborts its in-flight run at the next worker heartbeat (`WORKER_HEARTBEAT_MS`) by killing the `claude` CLI, which then never reports usage. Every completed call's cost is recorded; the killed call's cost is not recorded and never estimated (the run shows `costUnknown`). The same applies to a worker shutdown during a call.
- Projects paused by the removed organization daily limit stay paused until an owner or admin resumes them; tasks blocked by it can be retried.
- Live updates (SSE) carry ids and statuses only and are not replayed: on reconnect a page refetches. Each API process keeps one PostgreSQL `LISTEN` connection; at most 10 streams per session, 20 per user, 100 per organization and 200 per API process (429 beyond, naming the cap).
- Agent runs use the owner's local Claude and Codex logins through the `claude` and `codex` CLIs. The worker passes `claude` only `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR` and `CLAUDE_CONFIG_DIR` (credentials in `$HOME/.claude`), and `codex` only `PATH`, `HOME`, `USER`, `LANG`, `CODEX_HOME` and a per-call `TMPDIR`. At startup the worker logs each CLI's version and warns when one is missing or differs from the version the window parsers were verified with (`claude` 2.1.296, `codex-cli` 0.154.0); a different `codex` version also refuses Codex calls unless `WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true`. The Codex system prompt is passed on the command line (`-c developer_instructions=…`), so local users of the host can see it in the process list while a call runs.
- The CEO, Business Analyst, Product Manager and Engineering Lead plan (Phase 3); the Eng Lead's UI/UX, frontend and backend tasks run from Phase 4, behind a technical-plan approval when plan approval is on. From Phase 5, Security tasks (hardening changes) and QA tasks (tests only) run through the same coding pipeline, and every project gets a `qa-test-plan` task that all coding tasks wait for: register a QA agent, or the test plan blocks every coding task (retry it after registering one). A Security or QA task with nothing to change can succeed with a recorded rationale and no pull request. Tasks blocked for Phase 5 in older projects stay blocked until an admin retries them (`POST /tasks/:id/retry`). An engineering task whose role has no eligible agent fails the project: register the UI/UX, frontend and backend agents before the Eng Lead runs. Projects that finished before Phase 4 keep their blocked engineering tasks.
- Frontend and backend agents edit files only, through the `claude` CLI's file tools confined to their task workspace (a CLI permission policy, re-probed on CLI upgrades; ADR 0010). Everything they write runs only inside rootless Podman: install with registry network but no package scripts and no credentials, build and test with no network. Agents cannot change dependency manifests, lockfiles, CI or agent configuration files, and cannot add dependencies.
- The install step has the container's default network: besides the npm registry it can reach any external host (the worker host's loopback is not reachable). It runs no package scripts (`--ignore-scripts`), carries no credentials or tokens, and installs only what the lockfile (which agents cannot change) pins. Build and test have no network.
- With the github provider, the repository's CI workflow runs the agents' code and tests on GitHub's runners, with network: treat those repositories as untrusted code. Provisioning adopts an existing repository only when it carries the template marker `.aico-template`; any other repository with the same name is refused.
- Pull requests merge automatically only when the quality gate passes (ADR 0012): the secret scan (before anything is committed or pushed), install, build and test always; lint, dependency audit, Security review and QA review unless the Owner turns them off (Settings → Quality). Blocking findings (high and critical by default) become defects that go back to the coding agent for up to 2 fix rounds; after that an owner or admin accepts the risk (with a reason) or rejects the pull request. Findings and defect text are never written to GitHub; only gate names, statuses and counts. A rejected or cancelled pull request is closed in the app but stays open on GitHub until someone closes it. Repositories created from template v1 report lint as skipped. Dependency-audit findings can't be fixed by agents (they can't change dependencies), so they always go to the owner decision.
- The dependency audit runs `npm audit --package-lock-only` in its own container with registry network and only the manifests and lockfile mounted (no agent-written files); results are cached per lockfile for 24 h and reused for up to 7 days when the registry is unreachable, otherwise the audit gate fails closed. Check the template itself with `pnpm template:audit`. Merges into a repository happen one at a time; a branch that conflicts with a newer `main` is closed and the task runs again from the latest `main`. Cancelling a project never undoes a merge.
- **Reviewers need at least 100k tokens per run.** A Security or QA reviewer's prompt holds the change summary, the changed-file list, open defects, test cases and up to 128 KB of diff. When the estimated prompt exceeds 80% of the reviewer's `maxTokensPerRun`, the diff is shortened to what fits (the reviewer reads the files in its read-only copy) and the reviewer is not suspended; if even the changed-file list alone does not fit, the coding run fails (`review_unavailable`, not retried automatically) and no model call is made. Leave `maxTokensPerRun` empty or at 100k or more for reviewers.
- A review or fix round starts only when at least twice the review call timeout (`WORKER_REVIEW_CALL_TIMEOUT_SECONDS`, default 600 s) plus a 300 s reserve is left before the coding run's deadline; otherwise the run stops for an owner decision with the reason "time ran out" (`time_exhausted`) instead of timing out mid-review. When one of the two parallel reviews fails, the other is stopped. Files over 1 MB are not copied into the reviewers' read-only export: a reviewer can cite them but cannot read them.
- Delivery (Phase 6, ADRs 0015–0017): once a project's engineering tasks are merged, a release task cuts a version (from 0.1.0, candidates tagged `v<version>-rc.<n>`, the final tag on promotion), reruns install, build, lint, test and the audit at the release commit, and builds a COPY-only image with no network (nothing from the repository runs at build time). Staging and production are local: per project, a rootless Podman pod (the app and a platform gateway) on its own internal network with no outbound access and no access to the host, behind a platform edge on `127.0.0.1:<port>` that answers only the environment's own address, `http://<project id>-<staging|production>.localhost:<port>`. They have no database, secrets or TLS, and any local user of the host can reach those ports. A stopped environment's edge is stopped too; it keeps its port. Repositories created before template v4 skip the smoke tests (their protected smoke script cannot run on the read-only release workspace). Deploys switch blue/green after health checks, probes and smoke tests; a failed production deploy rolls back automatically, and the previous pod is kept for rollback.
- Production approval follows the release policy (Settings → Release). The default, `risk_accepted`, promotes a clean release automatically and asks an owner or admin whenever risk was accepted anywhere in the release (accepted or won't-fix defects, audit advisories, open release defects); `always` and `never` are the alternatives, and open blocking release defects always need a person. Freeze and deploy windows block production deploys, not rollback, stop or staging. A project counts as completed when its release is in production, so one waiting for approval keeps one of its 5 open-project slots.
- Each environment has its own host name under `localhost` (`http://<project id>-<staging|production>.localhost:<port>`), which browsers resolve to the loopback address and keep apart for cookies and storage, so environments no longer share cookies with each other or with a dashboard opened on `127.0.0.1`. The edge refuses requests for any other host name (including `127.0.0.1:<port>`), and still strips the platform's cookies from every request to a deployed app. Open the platform at `http://localhost:4000`: its session cookie is host-only on `localhost`, so it is never sent to an environment's host name.
- At most `WORKER_MAX_RUNNING_ENVIRONMENTS` (6) environments run at once; staging stops automatically when its release reaches production, so a released project holds one slot. Cancelling a project leaves its environments serving their current release. Release reports stay in the app and are never sent to GitHub; on the github provider the GitHub release body is the changelog only.
- Each coding run's checkout needs about 300 MB for `node_modules` while it runs; it is deleted when the run ends. Bare repositories under `WORKER_GIT_REPOS_DIR` are kept (they are the record of the code).
- With `WORKER_GIT_PROVIDER=github`, the worker won't start without `GITHUB_TOKEN` and `GITHUB_OWNER` (the app cannot show this: engineering tasks simply stay Queued, so check the worker log), and a repository whose `main` cannot be protected (for example a private repository on a free plan) is not used: provisioning fails. For throwaway sandbox repositories on GitHub Free, set `WORKER_GITHUB_PUBLIC_REPOSITORIES=true` (public repositories can be protected on every plan). The local provider needs neither.
- GitHub (ADR 0020): an Owner or Admin connects a GitHub user or organization in Settings → Integrations with a fine-grained token (`github_pat_…`; classic tokens are refused). Give it Repository access "All repositories" (to create project repositories) or the repositories you will link, with Administration, Contents, Pull requests and Commit statuses set to read and write. GitHub does not report a fine-grained token's permissions, so missing Pull requests or Commit statuses permissions show up on the first agent pull request: that run fails and names the missing permission (the connection itself is marked not working only by "Verify again" or a rejected token). One connection per organization; the owner cannot change while repositories live under it (disconnect first). Only github.com is supported.
- Linked repositories must be npm projects with `package.json`, `package-lock.json` and `build` and `test` scripts; a missing `lint` or `smoke` script makes that check "skipped". They have no releases or environments (release and deployment depend on the project template). Agents work on the chosen target branch (by default a new `aico/<project>` branch), which gets branch protection (pull request required, `aico/checks`); a branch already protected by other rules can't be chosen. Your repository's own GitHub Actions run agent-edited scripts with that repository's secrets, so link only repositories whose Actions secrets you accept agents' code reaching. Removing a failed link leaves its branch and protection on GitHub.
- Artifacts are stored on the local filesystem (ADR 0009), so the API and the worker must share a disk and the same `ARTIFACT_STORE_DIR`. The API only reads (it is given a get/exists-only reader): in a deployment, mount the store read-only for the API process and read-write only for the worker. Back the directory up with the database. A stored document that is missing or fails its sha256 check is never served. Objects of runs whose result was not accepted remain until `artifacts:gc` removes them (after 24 h). There is no retention or deletion of artifacts.
- Downstream agents receive at most 48 KB of each upstream document and 128 KB in total (with a truncation marker; the full id index is always included), so an Eng Lead run can use about 35k input tokens. An agent with a small `maxTokensPerRun` will be suspended after such a run.
- Re-enabling a suspended agent does not restart its blocked task by itself: an admin retries the task (`POST /tasks/:id/retry`). Cancel is final; a cancelled project cannot be resumed or retried.
- Plan approval is on by default for every organization (`requirePlanApproval`): a CEO plan's delegated tasks wait on the Approvals page. The Owner can turn it off in Settings → Plans.
- Archiving an agent can't be undone in the UI. Archived agents keep their department, so a department that holds one can't be deleted.
- Costs from the `fake` test transport (tests and e2e only) are labelled "Test transport" in the UI; they are fixtures, not real figures. Codex reports no cost: its calls show "Not reported".
- `embedded-postgres` is for development and CI. Production should use a managed or containerized PostgreSQL through `DATABASE_URL`.
- Rate limiting is in memory, per API process.
- The development database accumulates test users, because the API has no account deletion.
