import { describe, expect, it } from 'vitest';
import { agentConfigInputSchema } from '@aico/shared';
import { agentConfigFromForm, optionalInteger, parseCapabilities } from './agent-config';

describe('agent config form parsing', () => {
  it('splits capabilities on commas and new lines and drops blanks', () => {
    expect(parseCapabilities('planning, reporting\n\n  delegation ,')).toEqual(['planning', 'reporting', 'delegation']);
  });

  it('parses optional integers', () => {
    expect(optionalInteger('')).toBeNull();
    expect(optionalInteger(' 5000 ')).toBe(5000);
    expect(Number.isNaN(optionalInteger('5k'))).toBe(true);
  });

  it('produces input the shared schema accepts, with empty limits as null', () => {
    const data = new FormData();
    data.set('model', 'claude-sonnet-5-5');
    data.set('systemInstructions', 'Be helpful.');
    data.set('capabilities', 'planning');
    data.set('maxTokensPerRun', '');
    data.set('dailyCostLimitUsd', '');
    const parsed = agentConfigInputSchema.parse(agentConfigFromForm(data));
    expect(parsed).toMatchObject({ provider: 'anthropic', maxTokensPerRun: null, dailyCostLimitUsd: null });
  });
});
