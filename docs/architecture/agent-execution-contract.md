# Agent Execution Contract (Draft for Phase 2)

**Status:** Draft. Design only, with no implementation in Phase 1. To be finalized in the Phase 2 spec.

Agents never coordinate by free-form chat alone. Every unit of delegated work is a **handoff** with typed inputs and outputs, executed as an **agent run** owned by the orchestrator.

## Entities

```ts
/** Created by the orchestrator when work is delegated to an agent. Immutable once issued. */
interface TaskHandoff {
  handoffId: string;              // UUIDv7
  organizationId: string;
  projectId: string;
  taskId: string;
  fromAgentId: string | null;     // null when issued by the owner/orchestrator
  toAgentId: string;
  agentConfigVersionId: string;   // exact configuration the run must use
  objective: string;              // one-paragraph statement of the outcome
  context: {
    summary: string;              // orchestrator-curated context, size-bounded
    artifactRefs: ArtifactRef[];  // requirements, designs, prior outputs
  };
  requiredInputs: Record<string, unknown>;   // validated against the role's input schema
  expectedOutput: { schemaId: string; schemaVersion: number };
  acceptanceCriteria: string[];   // checked by verification, not by the producing agent
  limits: { maxIterations: number; timeoutSeconds: number; maxTokens: number; maxCostUsd: string };
  idempotencyKey: string;         // stable across retries of the same logical step
}

interface ArtifactRef {
  artifactId: string;
  kind: 'requirements' | 'backlog' | 'design_spec' | 'architecture' | 'code_change' | 'test_report' | 'security_report' | 'release_report';
  version: number;
  storageKey: string;             // object storage key; content is not stored in the DB row
  sha256: string;
}

interface AgentRunResult {
  runId: string;
  handoffId: string;
  status: 'succeeded' | 'failed' | 'needs_input' | 'cancelled' | 'timed_out' | 'budget_exceeded';
  output?: unknown;               // validated against expectedOutput before acceptance
  producedArtifacts: ArtifactRef[];
  proposedTasks?: ProposedTask[]; // proposals only; the orchestrator decides whether to create them
  failure?: { category: 'model_error' | 'tool_error' | 'validation_error' | 'policy_violation' | 'timeout'; message: string; retryable: boolean };
  usage: UsageRecord[];
}

interface ProposedTask {
  title: string;
  assigneeRole: string;
  dependsOn: string[];            // task ids or proposed-task keys
  acceptanceCriteria: string[];
}

interface UsageRecord {
  provider: 'anthropic';
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: string;                // computed from a versioned price table, not reported by the agent
  recordedAt: string;
}
```

## Invariants

1. The orchestrator is the only writer of task status and ownership. An agent run can only return a result.
2. A result is accepted only after its `output` validates against the declared schema and required verification passes. A task is never completed because an agent says it is finished.
3. Budgets are checked before each model call (projected) and after it (actual). Exceeding a limit ends the run with `budget_exceeded` and suspends the agent, depending on policy.
4. Retries reuse the same `idempotencyKey`. External side effects (GitHub, deployments) are keyed by it and are safe to repeat.
5. Every model call, tool call and state transition emits an event with `organizationId`, `runId` and a trace id.
6. A run records the `agentConfigVersionId` it used, so historical runs can be reproduced and audited.

## Run lifecycle

```text
queued → running → (succeeded | failed | needs_input | cancelled | timed_out | budget_exceeded)
failed (retryable, attempts < max) → queued
needs_input → waiting_for_approval → queued | cancelled
```

## Open decisions for Phase 2

- **Durable workflow engine:** Temporal (strong durability, extra infrastructure) vs a PostgreSQL-backed job table with an outbox (fewer moving parts). Decide with a spike against the pause/resume, retry and approval requirements.
- **Agent loop implementation:** the Anthropic TypeScript SDK's tool runner vs a thin in-house loop on the Messages API. Either must support structured outputs, per-call usage capture and cancellation. The handoff's suggested LangGraph / OpenAI Agents SDK options are not compatible with the Claude-first decision (ADR 0002) without adapters.
- **Real-time updates:** SSE from the API backed by PostgreSQL `LISTEN/NOTIFY` vs Redis pub/sub.
