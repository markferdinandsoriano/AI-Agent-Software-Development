# Agent Execution Contract

**Status:** Accepted, implemented in Phase 2A (2026-10-10). Types live in `packages/agent-runtime/src/types.ts`; the orchestrator that enforces the invariants is `packages/orchestration/src/orchestrator.ts`. Decisions: ADRs 0005, 0006 and 0007.

Agents never coordinate by free-form chat alone. Every unit of delegated work is a **handoff** with typed inputs and outputs, executed as an **agent run** owned by the orchestrator.

## Entities

```ts
/** Created by the orchestrator when work is delegated to an agent. Immutable once issued. */
interface TaskHandoff {
  handoffId: string;              // UUIDv7; in Phase 2A equal to the AgentRun id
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
  expectedOutput: { schemaId: string; schemaVersion: number }; // 'ceo.delegation' | 'business_analyst.requirements', v1
  acceptanceCriteria: string[];   // checked by verification, not by the producing agent
  limits: { maxIterations: number; timeoutSeconds: number; maxTokens: number | null; maxCostUsd: string };
                                  // maxIterations 2 (one call + one corrective call); maxTokens null = no per-run token limit;
                                  // maxCostUsd = remaining daily budget, or WORKER_DEFAULT_RUN_BUDGET_USD without a limit
  idempotencyKey: string;         // stable across retries of the same logical step: "task:<taskId>"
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
                                  // (Phase 2A: the CEO's `delegations` output plays this role)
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
  costUsd: string;                // six-decimal string; never reported by the agent. Phase 2A: reported by the
                                  // transport (costSource 'transport_reported': the claude CLI's total_cost_usd).
                                  // 'price_table' is reserved for the anthropic-api transport.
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

## How Phase 2A enforces the invariants

1. Only `packages/orchestration` writes task, run and job status; every task change goes through a state-machine check and a conditional update. The API writes only the initial queued root task and its job when a project is created.
2. `runAgentTask` validates every output with the role's Zod schema (including the delegation graph: unique keys, known dependencies, no cycles, no CEO role) and a 64 KB size cap. An invalid output gets one corrective call inside the same run; if it is still invalid the run fails with `validation_error` and is not retried.
3. Before the call: today's (UTC) spend at or over the daily limit ends the run `budget_exceeded` with no model call. Agents without their own `dailyCostLimitUsd` get the worker default (`WORKER_DEFAULT_DAILY_LIMIT_USD`, 5.00). After it: tokens over `maxTokensPerRun` or spend over the daily limit end the run `budget_exceeded`, the output is not accepted, and the agent is suspended (`enabled=false`, `suspendedReason`, audited `agent.suspended` with a system actor). The post-call check also runs when a paid run was cancelled by a worker shutdown or completed after losing its lease (then only the agent is suspended; the task belongs to the newer attempt). The CLI also receives `--max-budget-usd` as a second cap.
   `maxTokensPerRun` is a post-call check only: the CLI has no output-token cap flag, so the run that crosses the limit is paid for, ends `budget_exceeded` and suspends the agent.
4. All attempts share `task:<taskId>` (also the Job's unique key). A completion without the lease, or for a task already terminal, records cost and events only.
5. Events `run.started`, `model.call`, `model.result`, `output.validated`, `output.rejected`, `budget.blocked` and `run.finished` carry `organizationId`, `runId` and a W3C trace id; payloads are capped at 16 KB and prompt/output text is truncated with a sha256 of the full text.
6. Each AgentRun records the configuration version current at its start.

Run statuses used in Phase 2A: `running → succeeded | failed | timed_out | budget_exceeded | cancelled` (`cancelled` when the worker stops mid-run: the task is requeued and the job's attempt is refunded, so a shutdown does not count toward the retry limit; the task's attempt number keeps counting, since every run gets a unique `(taskId, attempt)`). `needs_input` and approvals arrive in Phase 2B.

## Decisions (formerly open)

- **Durable workflow engine:** a PostgreSQL job table with leases (`FOR UPDATE SKIP LOCKED`), no Temporal and no separate outbox — [ADR 0005](../decisions/0005-postgres-job-table-for-durable-workflows.md).
- **Agent loop implementation:** a thin in-house runtime over a `ModelTransport` interface; structured output only until tools exist — [ADR 0006](../decisions/0006-in-house-agent-runtime.md).
- **Model transport:** the local `claude` CLI (`claude-cli`), a deterministic `fake` for tests, `anthropic-api` reserved — [ADR 0007](../decisions/0007-claude-cli-model-transport.md).
- **Real-time updates:** Phase 2A polls the project page every 3 s; SSE backed by PostgreSQL `LISTEN/NOTIFY` is planned for Phase 2B.
