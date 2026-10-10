# ADR 0006: Thin in-house agent runtime over a model transport

- **Status:** Accepted (2026-10-10)

## Context
ADR 0002 deferred the choice between the Anthropic SDK tool runner and an in-house loop. The owner has no API key for now and wants agents to run through the local `claude` CLI (ADR 0007), which the SDK tool runner cannot drive.

## Decision
`packages/agent-runtime` runs one task: assemble the prompt from the role instructions and the `TaskHandoff`, call a `ModelTransport` with the role's output JSON schema, validate the result with the role's Zod schema, and return an `AgentRunResult` with usage. It never writes to the database. In Phase 2A there are no tools, so a run is a single structured-output call (plus at most one corrective retry). A tool loop is added behind the same interface when the first real tools arrive.

## Consequences
- One code path for every transport; tests use a deterministic fake.
- Structured output validation is ours and is enforced before acceptance, regardless of transport.
- We maintain the loop ourselves when tools arrive, instead of inheriting the SDK's.
