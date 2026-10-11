# ADR 0018: Subscription windows instead of dollar budgets, and Codex as a second CLI provider

- **Status:** Accepted (2026-10-11)

## Context
- Since Phase 2 every model call records the `total_cost_usd` the transport reports and is checked against an agent daily limit, an organization daily limit and a worker default (`WORKER_DEFAULT_DAILY_LIMIT_USD`); crossing one suspends the agent (`daily_cost_limit`) or stops new runs. The Budget and Usage page is built around these dollars.
- Real runs go through the local `claude` CLI on the owner's subscription login. There the dollar figure is an API-equivalent estimate; the owner pays a flat fee. What stops work is the subscription's 5-hour and weekly usage windows, which the platform neither shows nor respects: an exhausted window makes calls fail and tasks fail with them.
- The owner also holds a Codex subscription (local `codex` CLI login) and wants to see usage "of what kind of AI model I used, for example for claude or codex", per the models of the agents they register, and asked to remove the dollar limits entirely.
- Verified on the worker host (2026-10-11, `claude` 2.1.296, `codex-cli` 0.154.0): `claude -p --output-format stream-json --verbose` emits `rate_limit_event` with `unifiedWindows.five_hour` / `seven_day` `{utilization 0–1, resetsAt}`; `codex exec --json` emits `token_count` events with `rate_limits.primary` (300 min) / `secondary` (10,080 min) `{used_percent 0–100, resets_at}`. `codex exec` supports `-m`, `--sandbox`, `--output-schema` and `-o`.

## Decision
**Monitor what the calls observe.** Each `claude-cli` and `codex-cli` call parses its provider's window report with a strict schema of only the fields we use and upserts one `ProviderUsageWindow` row per (provider, window) for the worker host: `utilization` (0–1, normalized), `resetsAt`, `status` when given, `observedAt`, `cliVersion`. Rows are host-scoped, not organization-scoped: the logins belong to the host. Owners and Admins of any organization read them; nobody writes them through the API. No probing and no session-file reading: a probe would spend the window, and session files hold conversation content the platform must not read.

**Defer on exhaustion.** A provider whose latest snapshot is exhausted (utilization ≥ 1, or status not `allowed`) until `resetsAt` gets no new runs: the fair claim (ADR 0017) skips jobs whose agent's provider is exhausted, and a call failing with the provider's rate-limit signal is classified `provider_rate_limited`, its job requeued at `resetsAt` plus jitter with the attempt refunded, the task showing why it waits. Other providers' jobs keep running.

**Codex provider.** `MODEL_PROVIDERS` gains `openai` with a catalog of Codex models. A `codex-cli` transport runs `codex exec --json -m <model> --sandbox <read-only|workspace-write> --output-schema <file> -o <file>` in the run workspace, with the same prompt contract, output validation, single correction, timeouts, process-group cancellation and failure categories as `claude-cli`; reviews and planning get the read-only sandbox, coding runs workspace-write limited to the run workspace, and confinement is verified against the arguments in tests. The worker chooses the transport per call from the agent config's provider; the fake transport fakes both providers.

**Remove dollar limits.** Agent and organization `dailyCostLimitUsd`, `WORKER_DEFAULT_DAILY_LIMIT_USD`, the pre-call and post-call budget checks, the `daily_cost_limit` suspension and run failure category, and their UI go. A migration drops the columns and lifts existing `daily_cost_limit` suspensions. Cost records stay as history and are shown as "API-equivalent cost". `maxTokensPerRun` stays.

## Consequences
- The Usage page shows the constraint that actually binds, with its observation time; a figure is as fresh as the last run on that provider, which the page states.
- Exhausted windows stop failing tasks; projects pause on that provider and resume at reset without an owner action.
- The runaway guard is now token caps, timeouts, bounded rounds, run caps and window deferral, not money. An owner who moves to API-key billing would need a budget again; that is a new decision, not a toggle.
- The CLIs' event formats are not a stable public API; parsing is defensive and fixture-tested per verified version, and a format change degrades to "no new observation", never to failed runs.
- A second agent runtime (Codex's own loop and sandbox) enters the trust boundary; Phase 5's confinement standard applies to it.
- Rejected: keeping dollar limits beside the windows (owner chose removal; two limit systems would confuse); polling an undocumented account endpoint (unstable, needs the login token); scraping `~/.codex/sessions` (reads conversation content and covers usage outside the platform the platform cannot attribute); per-organization logins (one host, one login per provider today).

## Amendments (2026-10-11, requirements analysis)
- **Exhaustion rule.** A window counts as exhausted while its reset is in the future and either its utilization is at or above 100% or the provider rejected calls; `allowed_warning` is a warning, not exhaustion. Runs wait at 100% even when paid extra usage (Claude overage, Codex credits) is available, so the subscription is never exceeded silently.
- **Codex confinement.** On this host `codex sandbox` with the built-in read-only and workspace profiles still reads files under `$HOME` and runs every action through a host shell, which Phase 5's confinement standard does not allow. Until a restricted profile (or running Codex inside Podman) is proven by the analysis's P2–P4 checks, Codex agents run planning only; review and coding runs on Codex are refused with a clear message. The `codex-cli` transport withholds `OPENAI_API_KEY`, `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN`, runs `--ephemeral`, and strips the host's skills, plugins and multi-agent instructions from the prompt.
- **Visibility.** Everyone sees a task's "waiting until <reset time>"; only Owners and Admins see window percentages. Provider cards show only providers this organization's agents use.
