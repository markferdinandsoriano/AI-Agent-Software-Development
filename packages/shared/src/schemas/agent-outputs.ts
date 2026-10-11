import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import { hasNoNullCharacters, NULL_CHARACTER_MESSAGE } from './common.ts';

/**
 * Structured outputs agents must return. Each schema converts to JSON Schema (passed to the model transport)
 * and is re-validated with Zod before the orchestrator accepts a result. Size caps live in maxLength/maxItems;
 * refinements (graph checks, NUL) are enforced by Zod only, since JSON Schema cannot express them.
 */

/** PostgreSQL jsonb cannot store U+0000, so outputs containing it are rejected like any other invalid output. */
function text(max: number) {
  return z.string().min(1).max(max).refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE });
}

export const DELEGABLE_ROLES = AGENT_ROLES.filter((role) => role !== 'CEO') as [
  Exclude<(typeof AGENT_ROLES)[number], 'CEO'>,
  ...Exclude<(typeof AGENT_ROLES)[number], 'CEO'>[],
];

export const DELEGATION_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const delegationKeySchema = z.string().regex(DELEGATION_KEY_PATTERN);

export const MAX_DELEGATIONS = 10;

const delegationSchema = z.strictObject({
  key: delegationKeySchema,
  role: z.enum(DELEGABLE_ROLES),
  title: text(200),
  objective: text(4000),
  acceptanceCriteria: z.array(text(2000)).min(1).max(20),
  dependsOn: z.array(delegationKeySchema).max(MAX_DELEGATIONS),
});
export type Delegation = z.infer<typeof delegationSchema>;

/** Duplicate keys, duplicate, unknown or self dependencies, and cycles. Returns human-readable issues (empty when valid). */
export function findDelegationGraphIssues(delegations: readonly Pick<Delegation, 'key' | 'dependsOn'>[]): string[] {
  const issues: string[] = [];
  const keys = new Set<string>();
  for (const d of delegations) {
    if (keys.has(d.key)) issues.push(`Duplicate delegation key "${d.key}".`);
    keys.add(d.key);
  }
  for (const d of delegations) {
    const seen = new Set<string>();
    for (const dep of d.dependsOn) {
      if (seen.has(dep)) {
        issues.push(`Duplicate dependency "${dep}" in "${d.key}".`);
        continue;
      }
      seen.add(dep);
      if (dep === d.key) issues.push(`Delegation "${d.key}" depends on itself.`);
      else if (!keys.has(dep)) issues.push(`Delegation "${d.key}" depends on unknown key "${dep}".`);
    }
  }
  if (issues.length > 0) return issues;

  const edges = new Map(delegations.map((d) => [d.key, d.dependsOn]));
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (key: string): boolean => {
    if (state.get(key) === 'done') return false;
    if (state.get(key) === 'visiting') return true;
    state.set(key, 'visiting');
    for (const dep of edges.get(key) ?? []) if (visit(dep)) return true;
    state.set(key, 'done');
    return false;
  };
  for (const d of delegations) {
    if (visit(d.key)) {
      issues.push(`Delegation dependencies form a cycle through "${d.key}".`);
      break;
    }
  }
  return issues;
}

export const ceoDelegationOutputSchema = z
  .strictObject({
    summary: text(4000),
    delegations: z.array(delegationSchema).max(MAX_DELEGATIONS),
  })
  .superRefine((value, ctx) => {
    for (const message of findDelegationGraphIssues(value.delegations)) {
      ctx.addIssue({ code: 'custom', message, path: ['delegations'] });
    }
  });
export type CeoDelegationOutput = z.infer<typeof ceoDelegationOutputSchema>;

export const REQUIREMENT_PRIORITIES = ['must', 'should', 'could', 'wont'] as const;
export type RequirementPriority = (typeof REQUIREMENT_PRIORITIES)[number];

export const businessAnalystRequirementsOutputSchema = z.strictObject({
  summary: text(4000),
  userStories: z
    .array(
      z.strictObject({
        asA: text(2000),
        iWant: text(2000),
        soThat: text(2000),
        acceptanceCriteria: z.array(text(2000)).min(1).max(10),
      }),
    )
    .max(30),
  functionalRequirements: z
    .array(z.strictObject({ id: text(40), statement: text(2000), priority: z.enum(REQUIREMENT_PRIORITIES) }))
    .max(50),
  nonFunctionalRequirements: z.array(text(2000)).max(30),
  assumptions: z.array(text(2000)).max(20),
  openQuestions: z.array(text(2000)).max(20),
});
export type BusinessAnalystRequirementsOutput = z.infer<typeof businessAnalystRequirementsOutputSchema>;

/** Serialized outputs larger than this are rejected (bounds the project detail payload). */
export const MAX_AGENT_OUTPUT_BYTES = 64 * 1024;

export const AGENT_OUTPUT_SCHEMAS = {
  'ceo.delegation': { version: 1, schema: ceoDelegationOutputSchema },
  'business_analyst.requirements': { version: 1, schema: businessAnalystRequirementsOutputSchema },
} as const;
export type AgentOutputSchemaId = keyof typeof AGENT_OUTPUT_SCHEMAS;
export const AGENT_OUTPUT_SCHEMA_IDS = Object.keys(AGENT_OUTPUT_SCHEMAS) as [AgentOutputSchemaId, ...AgentOutputSchemaId[]];

/** Output schema per runnable role. */
export const ROLE_OUTPUT_SCHEMA_IDS = {
  CEO: 'ceo.delegation',
  BUSINESS_ANALYST: 'business_analyst.requirements',
} as const satisfies Partial<Record<(typeof AGENT_ROLES)[number], AgentOutputSchemaId>>;

export interface OutputJsonSchema {
  type: 'object';
  additionalProperties: false;
  [key: string]: unknown;
}

/** Draft-07 JSON Schema for a role's output, inlined (no $ref) so it can be passed to `claude --json-schema`. */
export function outputJsonSchema(id: AgentOutputSchemaId): OutputJsonSchema {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(AGENT_OUTPUT_SCHEMAS[id].schema, {
    target: 'draft-7',
    reused: 'inline',
    io: 'output',
  }) as Record<string, unknown>;
  return schema as OutputJsonSchema;
}
