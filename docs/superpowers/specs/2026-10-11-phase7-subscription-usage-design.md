# Phase 7 — Subscription Usage: Design Spec

**Date:** 2026-10-11
**Branch:** `feat/phase7-subscription-usage` (stacked on `feat/phase6-autonomous-delivery`)
**Scope:** replace dollar budgets with monitoring of the AI subscriptions the agents actually run on, and let agents run on OpenAI Codex as well as Claude.
**Decision mode:** owner request (2026-10-11): "what I want … was to monitor only the usage of my subscriptions of what kind of AI model I used, for example for claude or codex". Owner answers: Codex usage "depends on the current model used and I register" (a provider is monitored because registered agents use it, so agents must be able to run on Codex); dollar limits: "Remove $ limits entirely". Other choices are the master's recommendations, recorded in ADR 0018.

## Problem

The Budget and Usage page and the limits behind it are dollar-based: every call's `total_cost_usd` from `claude -p` is recorded and compared to agent and organization daily limits. The owner runs agents on flat-fee subscriptions (Claude through the local `claude` CLI login; Codex through the local `codex` CLI login). There, the dollar figure is an API-equivalent estimate the owner never pays, and the limit that actually stops work is the subscription's usage windows (a 5-hour window and a weekly window). The page therefore shows the wrong thing ("$0.000000 spent today", "each agent's own daily limit still applies"), and the $ limits guard against something that cannot happen while the real limit is invisible.

Both CLIs already report the real figures (verified on the worker host, 2026-10-11):

- `claude -p --output-format stream-json --verbose` emits a `rate_limit_event` per call: `rate_limit_info.unifiedWindows.five_hour.utilization` / `seven_day.utilization` (0–1) with `resetsAt` (epoch seconds), plus `status` (`allowed`, …), `rateLimitType` and overage fields. The final `result` event keeps `usage`, `modelUsage` (per-model tokens) and `total_cost_usd`.
- `codex exec --json` streams events; `token_count` events carry token usage and `rate_limits`: `primary` (`window_minutes: 300`) and `secondary` (`window_minutes: 10080`) with `used_percent` (0–100) and `resets_at`, plus `credits`. `codex exec` also takes `-m <model>`, `--sandbox`, `--output-schema <file>` and `-o <file>` (last message).

## Goal and acceptance

The page becomes **Usage**: for every model provider that at least one registered (not archived) agent uses, a subscription card shows the 5-hour and weekly window utilization, when each resets, the status the provider last reported (for example "allowed" or "limited") and when it was observed. Below, usage by provider and model, by agent and by project: runs, input, output and cache tokens, for today and the last 30 days. Dollar figures are no longer limits; the API-equivalent cost may stay as a secondary, clearly labelled column.

Agents can be registered on an OpenAI Codex model as well as a Claude model; the worker runs them through a `codex-cli` transport with the same output contract, tool confinement, validation, correction and failure handling as `claude-cli`. Every call through either CLI records the provider's latest window snapshot.

When a provider reports a window exhausted (or a call fails with the provider's rate-limit error), new runs on that provider wait until the reported reset instead of failing: the job is deferred to `resetsAt` (plus jitter), the task shows "Waiting for the Claude 5-hour window to reset at 14:00 UTC", attempts are not spent, and runs on other providers continue.

All agent and organization dollar limits are removed: the settings, the schema columns, the worker default, the pre-call and post-call budget checks, the `daily_cost_limit` suspension and failure category, the overview and page copy, and the tests and e2e flows built on them. `maxTokensPerRun` (a per-run size guard, not money) stays.

**Success criteria**

1. The Usage page shows a card per provider in use by registered agents (Claude, Codex), with both windows as percentage bars and text, reset times in UTC, last-observed time, and a "No data yet: shown after the first run on this provider" state. A provider no registered agent uses is not shown.
2. Every `claude-cli` call records the window snapshot from its `rate_limit_event`; every `codex-cli` call records it from its last `token_count.rate_limits`. A snapshot is stored only when it parses against a strict schema; unknown fields are ignored; a missing event leaves the previous snapshot in place.
3. An agent can be registered with provider `openai` and a Codex model from the catalog. Its runs go through `codex exec --json` with a read-only or workspace-write sandbox matching the run's purpose (planning and reviews read-only; coding runs edit only the run workspace), the output schema passed with `--output-schema`, the same prompt contract, the same validation and single correction, the same timeouts, cancellation (process-group kill) and failure categories. Tool confinement for reviews is verified against the transport's arguments, as Phase 5 did for `claude-cli`.
4. Window exhaustion defers, never fails: a run whose provider is exhausted is not started; a call that fails with the provider's rate-limit signal is classified `provider_rate_limited`, its job is rescheduled to the reset time and the attempt is refunded. Integration tests for both transports.
5. No dollar limit remains anywhere: no `dailyCostLimitUsd` in the contract, database, API, worker or web; no `WORKER_DEFAULT_DAILY_LIMIT_USD`; no `daily_cost_limit` suspension; migration drops the columns and maps existing `daily_cost_limit` suspensions to un-suspended. Existing cost records are kept (history), labelled "API-equivalent cost".
6. Subscription windows belong to the worker host's CLI logins, not to an organization: they are stored per provider for the host and shown to Owners and Admins of every organization on the host, read-only. Viewers see usage by model but not subscription windows.
7. The full flow passes on the fake transport (both providers faked, including an exhausted window and a deferred run) in e2e with axe in both themes and at 375 px; one manual run uses the real `claude` CLI and one the real `codex` CLI on the worker host, with the windows observed before and after.
8. All gates pass.

## Out of scope

Paying or API-key billing, buying or showing credits, the providers' own dashboards or undocumented account endpoints, polling a provider without a run (a probe call would itself spend the window), reading the CLIs' session files on disk, notifications, per-organization subscription accounts (one login per provider per worker host), other providers (Gemini and so on), and model routing or automatic fallback from one provider to the other.

## Key decisions

| Decision | Choice |
|---|---|
| What is monitored | The windows each CLI reports with each call, per provider, for the worker host (ADR 0018). No probing, no session-file scraping: the platform reports what its own calls observed, with the observation time, so a stale figure is visibly stale. |
| Providers shown | Those used by at least one non-archived agent's current config. A provider with agents but no observation yet shows the empty state. |
| Codex as a provider | `MODEL_PROVIDERS = ['anthropic', 'openai']`; catalog entries for the Codex models the owner registers (the catalog lists `gpt-5.6-terra`, `gpt-5.6-sol`, `gpt-5.6-luna`, `gpt-6-sol`; exact list settled in the requirements analysis from the CLI's model list). New transport `codex-cli` beside `claude-cli`; the worker picks the transport per call from the agent's provider; `WORKER_MODEL_TRANSPORT` keeps `fake` for tests and becomes `cli` (or stays per provider) for real runs. |
| Exhaustion | Defer to reset: never a failure, never an attempt spent; other providers' runs continue. The fair claim skips jobs whose provider is exhausted until `resetsAt`. |
| Dollar limits | Removed entirely (owner). Cost stays recorded per call as reported by the CLI, shown as "API-equivalent cost", never enforced. |
| Visibility | Windows: Owner and Admin. Usage by model, agent and project: every member, as today's budget page. |

## Risks

- The CLIs' event shapes are not a public, versioned API. Mitigation: strict schemas for only the fields we use, unknown fields ignored, a missing or unparsable event never fails a run, and fixture tests pinned to the versions verified here (`claude` 2.1.296, `codex-cli` 0.154.0).
- `codex exec` runs its own agent loop with its own sandbox; confinement must be proven, not assumed (Phase 5 standard).
- Removing dollar limits removes a runaway guard. Replacement guards: `maxTokensPerRun`, run timeouts, bounded fix rounds, the run caps (ADR 0017) and window-exhaustion deferral.
