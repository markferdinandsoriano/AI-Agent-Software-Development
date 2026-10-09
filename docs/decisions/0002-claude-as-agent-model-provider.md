# ADR 0002: Anthropic Claude as the agent model provider

- **Status:** Accepted (2026-10-09)

## Context
The brief suggests LangGraph or the OpenAI Agents SDK for agent execution. The owner chose Anthropic Claude as the provider. Agent configurations must store a model choice from Phase 1 so they can be versioned before execution exists.

## Decision
Agent configuration versions store `provider` (currently only `anthropic`) and `model`, validated against a catalog in `@aico/shared`: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1`. Phase 2 implements execution with the official Anthropic TypeScript SDK behind a provider interface, so other providers can be added later without changing stored data.

## Consequences
- No provider-agnostic abstraction is built before it is needed (YAGNI). The `provider` column keeps the option open.
- The model catalog is code, not data. Adding a model is a reviewed change.
- The Phase 2 spec must choose between the SDK's tool runner and a thin in-house loop (see the agent execution contract).
