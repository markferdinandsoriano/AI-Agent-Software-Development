# ADR 0007: Local Claude CLI as the default model transport

- **Status:** Accepted (2026-10-10); **superseded in part by [ADR 0018](0018-subscription-windows-instead-of-dollar-budgets.md)** (2026-10-11): the `--max-budget-usd` cap was removed with the dollar limits, the CLI now runs with `--output-format stream-json --verbose` (for the usage-window report), and `WORKER_MODEL_TRANSPORT=claude-cli` became `cli` (each agent runs through its provider's CLI: `claude` for Claude models, `codex` for Codex models; `claude-cli` remains an accepted alias). The rest of this decision stands.

## Context
The owner chose to run agents on "the model here in the CLI" rather than an `ANTHROPIC_API_KEY`. The installed `claude` CLI supports headless calls (`-p`) with `--output-format json`, `--json-schema` (returns `structured_output`), `--system-prompt`, `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` and `--max-budget-usd`, and reports `usage` and `total_cost_usd`. A probe on 2026-10-10 returned a schema-valid result for $0.0003 on `claude-haiku-5-5`.

## Decision
The worker selects a transport with `WORKER_MODEL_TRANSPORT`: `claude-cli` (development), `fake` (tests and e2e), `anthropic-api` (reserved, fails fast). The CLI is spawned without a shell, prompt on stdin, in an empty temporary directory, with tools, MCP servers and settings disabled and a `--max-budget-usd` cap equal to the agent's remaining daily budget. The transport is deployment configuration; `AgentConfigVersion.provider` remains `anthropic`.

## Consequences
- No API key or secret in this repository; runs bill to the owner's Claude login on this machine.
- Cost comes from the CLI's reported `total_cost_usd` (`costSource: transport_reported`).
- The CLI's flags are an external interface; the transport has envelope-parsing tests against recorded fixtures and fails clearly if the format changes.
- A server deployment will need the `anthropic-api` transport; the interface already allows it.
- `--setting-sources ""` and `--strict-mcp-config` disable settings and MCP servers, but no flag documents that user memory (`~/.claude/CLAUDE.md` and its imports) stays out of the prompt. A probe on 2026-10-10 (CLI 2.1.296, the worker's env allowlist with `HOME` set, an empty `/tmp/aico-probe-*` cwd) found no trace of `~/.claude/CLAUDE.md` or `RTK.md` content in the model's context; total input was about 1,145 tokens, consistent with the system prompt and schema only. **Re-run this probe whenever the CLI is upgraded.**
