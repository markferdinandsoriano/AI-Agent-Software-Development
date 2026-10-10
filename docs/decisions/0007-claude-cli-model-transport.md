# ADR 0007: Local Claude CLI as the default model transport

- **Status:** Accepted (2026-10-10)

## Context
The owner chose to run agents on "the model here in the CLI" rather than an `ANTHROPIC_API_KEY`. The installed `claude` CLI supports headless calls (`-p`) with `--output-format json`, `--json-schema` (returns `structured_output`), `--system-prompt`, `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` and `--max-budget-usd`, and reports `usage` and `total_cost_usd`. A probe on 2026-10-10 returned a schema-valid result for $0.0003 on `claude-haiku-5-5`.

## Decision
The worker selects a transport with `WORKER_MODEL_TRANSPORT`: `claude-cli` (development), `fake` (tests and e2e), `anthropic-api` (reserved, fails fast). The CLI is spawned without a shell, prompt on stdin, in an empty temporary directory, with tools, MCP servers and settings disabled and a `--max-budget-usd` cap equal to the agent's remaining daily budget. The transport is deployment configuration; `AgentConfigVersion.provider` remains `anthropic`.

## Consequences
- No API key or secret in this repository; runs bill to the owner's Claude login on this machine.
- Cost comes from the CLI's reported `total_cost_usd` (`costSource: transport_reported`).
- The CLI's flags are an external interface; the transport has envelope-parsing tests against recorded fixtures and fails clearly if the format changes.
- A server deployment will need the `anthropic-api` transport; the interface already allows it.
