import { describe, expect, it } from 'vitest';
import { agentConfigInputSchema } from '@aico/shared';
import { agentConfigErrorState, agentConfigFromForm, optionalInteger, parseCapabilities, parseSkills } from './agent-config';

describe('agent config form parsing', () => {
  it('splits capabilities on new lines only and drops blanks', () => {
    expect(parseCapabilities('planning\n\n  delegation  \n')).toEqual(['planning', 'delegation']);
  });

  it('keeps commas inside a capability and accepts CRLF line endings', () => {
    expect(parseCapabilities('plan, then report\r\nreview\r\n')).toEqual(['plan, then report', 'review']);
  });

  it('parses optional integers', () => {
    expect(optionalInteger('')).toBeNull();
    expect(optionalInteger(' 5000 ')).toBe(5000);
    expect(Number.isNaN(optionalInteger('5k'))).toBe(true);
  });

  it('produces input the shared schema accepts, with an empty token limit as null and no dollar limit', () => {
    const data = new FormData();
    data.set('model', 'claude-sonnet-5-5');
    data.set('systemInstructions', 'Be helpful.');
    data.set('capabilities', 'planning');
    data.set('maxTokensPerRun', '');
    data.set('dailyCostLimitUsd', '5');
    const parsed = agentConfigInputSchema.parse(agentConfigFromForm(data));
    expect(parsed).toMatchObject({ provider: 'anthropic', maxTokensPerRun: null });
    expect(parsed).not.toHaveProperty('dailyCostLimitUsd');
  });

  it('derives the provider from the chosen model (REQ-15), and words an id outside the catalog', () => {
    const data = new FormData();
    data.set('model', 'gpt-5.6-terra');
    data.set('systemInstructions', 'Plan.');
    expect(agentConfigInputSchema.parse(agentConfigFromForm(data))).toMatchObject({ provider: 'openai', model: 'gpt-5.6-terra' });
    data.set('model', 'gpt-unknown');
    const result = agentConfigInputSchema.safeParse(agentConfigFromForm(data));
    if (result.success) throw new Error('expected a validation error');
    expect(agentConfigErrorState(result.error, {})).toMatchObject({ fieldErrors: { model: ['Choose a model from the list.'] } });
  });

  it('explains a non-numeric token limit in the field error', () => {
    const data = new FormData();
    data.set('model', 'claude-sonnet-5-5');
    data.set('systemInstructions', 'x');
    data.set('maxTokensPerRun', '5k');
    const result = agentConfigInputSchema.safeParse(agentConfigFromForm(data));
    if (result.success) throw new Error('expected a validation error');
    const state = agentConfigErrorState(result.error, { maxTokensPerRun: '5k' });
    expect(state).toMatchObject({ status: 'error', fieldErrors: { maxTokensPerRun: ['Enter a whole number, for example 5000.'] } });
  });

  it('splits skill links on new lines, trims, drops blanks and removes duplicates', () => {
    expect(
      parseSkills('  https://example.com/a  \r\n\r\nhttps://example.com/b\nhttps://example.com/a\n'),
    ).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('includes skills in the parsed config', () => {
    const data = new FormData();
    data.set('model', 'claude-sonnet-5-5');
    data.set('systemInstructions', 'Be helpful.');
    data.set('capabilities', '');
    data.set('skills', 'https://example.com/a');
    data.set('maxTokensPerRun', '');
    expect(agentConfigInputSchema.parse(agentConfigFromForm(data)).skills).toEqual(['https://example.com/a']);
  });
});
