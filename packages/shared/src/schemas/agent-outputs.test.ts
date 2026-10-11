import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  AGENT_OUTPUT_SCHEMAS,
  businessAnalystRequirementsOutputSchema,
  ceoDelegationOutputSchema,
  findDelegationGraphIssues,
  outputJsonSchema,
} from './agent-outputs.ts';

const delegation = (key: string, dependsOn: string[] = [], role = 'BUSINESS_ANALYST') => ({
  key,
  role,
  title: `Task ${key}`,
  objective: 'Do the work.',
  acceptanceCriteria: ['It is done.'],
  dependsOn,
});

const validBa = {
  summary: 'Requirements for a todo app.',
  userStories: [{ id: 'US-1', asA: 'user', iWant: 'to add todos', soThat: 'I remember', acceptanceCriteria: ['A todo is saved.'] }],
  functionalRequirements: [{ id: 'FR-1', statement: 'Users can add todos.', priority: 'must' }],
  nonFunctionalRequirements: [{ id: 'NFR-1', statement: 'Pages load in under 2 seconds.' }],
  assumptions: [],
  openQuestions: [],
};

describe('ceoDelegationOutputSchema', () => {
  it('accepts a valid delegation plan', () => {
    const result = ceoDelegationOutputSchema.safeParse({
      summary: 'Plan',
      delegations: [delegation('requirements'), delegation('backlog', ['requirements'], 'PRODUCT_MANAGER')],
    });
    expect(result.success).toBe(true);
  });

  it('accepts zero delegations', () => {
    expect(ceoDelegationOutputSchema.safeParse({ summary: 'Nothing to do', delegations: [] }).success).toBe(true);
  });

  it('rejects delegating to the CEO role', () => {
    expect(
      ceoDelegationOutputSchema.safeParse({ summary: 'x', delegations: [delegation('a', [], 'CEO')] }).success,
    ).toBe(false);
  });

  it('rejects more than 10 delegations', () => {
    const delegations = Array.from({ length: 11 }, (_, i) => delegation(`k${i}`));
    expect(ceoDelegationOutputSchema.safeParse({ summary: 'x', delegations }).success).toBe(false);
  });

  it('rejects duplicate keys, unknown dependencies and cycles', () => {
    for (const delegations of [
      [delegation('a'), delegation('a')],
      [delegation('a', ['missing'])],
      [delegation('a', ['b']), delegation('b', ['a'])],
      [delegation('a', ['a'])],
      [delegation('a'), delegation('b', ['a', 'a'])],
    ]) {
      expect(ceoDelegationOutputSchema.safeParse({ summary: 'x', delegations }).success, JSON.stringify(delegations)).toBe(
        false,
      );
    }
  });

  it('rejects oversize strings, empty acceptance criteria and extra keys', () => {
    expect(ceoDelegationOutputSchema.safeParse({ summary: 'x'.repeat(4001), delegations: [] }).success).toBe(false);
    expect(
      ceoDelegationOutputSchema.safeParse({ summary: 'x', delegations: [{ ...delegation('a'), acceptanceCriteria: [] }] })
        .success,
    ).toBe(false);
    expect(ceoDelegationOutputSchema.safeParse({ summary: 'x', delegations: [], extra: 1 }).success).toBe(false);
  });
});

describe('findDelegationGraphIssues', () => {
  it('reports nothing for an acyclic graph', () => {
    expect(findDelegationGraphIssues([delegation('a'), delegation('b', ['a']), delegation('c', ['a', 'b'])])).toEqual([]);
  });

  it('names the problem', () => {
    expect(findDelegationGraphIssues([delegation('a', ['b']), delegation('b', ['a'])]).join(' ')).toMatch(/cycle/i);
    expect(findDelegationGraphIssues([delegation('a', ['zzz'])]).join(' ')).toMatch(/unknown/i);
    expect(findDelegationGraphIssues([delegation('a'), delegation('a')]).join(' ')).toMatch(/duplicate/i);
    expect(findDelegationGraphIssues([delegation('a'), delegation('b', ['a', 'a'])])).toEqual(['Duplicate dependency "a" in "b".']);
  });
});

describe('businessAnalystRequirementsOutputSchema', () => {
  it('accepts a valid requirements document', () => {
    expect(businessAnalystRequirementsOutputSchema.safeParse(validBa).success).toBe(true);
  });

  it('rejects an unknown priority and too many stories', () => {
    expect(
      businessAnalystRequirementsOutputSchema.safeParse({
        ...validBa,
        functionalRequirements: [{ id: 'FR-1', statement: 'x', priority: 'urgent' }],
      }).success,
    ).toBe(false);
    expect(
      businessAnalystRequirementsOutputSchema.safeParse({
        ...validBa,
        userStories: Array.from({ length: 31 }, (_, i) => ({ ...validBa.userStories[0], id: `US-${i + 1}` })),
      }).success,
    ).toBe(false);
  });
});

describe('output JSON schemas', () => {
  it('registers every output schema by id and version', () => {
    expect(Object.keys(AGENT_OUTPUT_SCHEMAS).sort()).toEqual([
      'business_analyst.requirements',
      'ceo.delegation',
      'engineer.code_change',
      'engineer.remediation',
      'engineering_lead.technical_plan',
      'product_manager.backlog',
      'qa.release_verification',
      'qa.review',
      'qa.test_plan',
      'security.release_review',
      'security.review',
      'ui_ux.design_spec',
    ]);
    expect(AGENT_OUTPUT_SCHEMAS['ceo.delegation'].version).toBe(1);
  });

  it('converts to a self-contained JSON Schema object the CLI accepts', () => {
    for (const id of Object.keys(AGENT_OUTPUT_SCHEMAS) as (keyof typeof AGENT_OUTPUT_SCHEMAS)[]) {
      const schema = outputJsonSchema(id);
      expect(schema.type).toBe('object');
      expect(schema.additionalProperties).toBe(false);
      expect(JSON.stringify(schema)).not.toMatch(/"\$ref"/);
      // Compact enough to pass as one argv entry (C-7).
      expect(JSON.stringify(schema).length).toBeLessThan(32_000);
    }
  });

  it('round-trips the CEO role enum without CEO', () => {
    const schema = outputJsonSchema('ceo.delegation') as unknown as {
      properties: { delegations: { items: { properties: { role: { enum: string[] } } } } };
    };
    expect(schema.properties.delegations.items.properties.role.enum).not.toContain('CEO');
    expect(z.toJSONSchema).toBeTypeOf('function');
  });
});
