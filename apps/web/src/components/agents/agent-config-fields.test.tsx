import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ActionState } from '@/lib/actions/state';
import { AgentConfigFields } from './agent-config-fields';

const errorState = (fieldErrors: Record<string, string[]>, values: Record<string, string> = {}): ActionState => ({
  status: 'error',
  message: 'Check the highlighted fields and try again.',
  fieldErrors,
  values,
});

describe('AgentConfigFields', () => {
  it('shows per-item capability errors on the capabilities field', () => {
    const state = errorState({ 'config.capabilities.1': ['Must be at most 60 characters'], 'config.capabilities': ['Capabilities must be unique'] });
    render(<AgentConfigFields state={state} errorPrefix="config." />);
    const field = screen.getByLabelText('Capabilities');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(/Capabilities must be unique Capability 2: Must be at most 60 characters/);
  });

  it('explains a non-numeric token limit', () => {
    const state = errorState({ maxTokensPerRun: ['Invalid input: expected number, received NaN'] }, { maxTokensPerRun: '5k' });
    render(<AgentConfigFields state={state} errorPrefix="" />);
    expect(screen.getByLabelText('Max tokens per run')).toHaveAccessibleDescription(/Enter a whole number, for example 5000/);
  });

  it('marks required fields visibly and with the required attribute', () => {
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" />);
    const field = screen.getByLabelText(/System instructions/);
    expect(field).toBeRequired();
    expect(screen.getByText('System instructions').closest('label')).toHaveTextContent('System instructions *');
  });

  it('prefills capabilities one per line', () => {
    const defaults = { model: 'claude-sonnet-5-5', systemInstructions: 'x', capabilities: ['plan, then report', 'review'], maxTokensPerRun: null, dailyCostLimitUsd: null } as never;
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" defaults={defaults} />);
    expect(screen.getByLabelText('Capabilities')).toHaveValue('plan, then report\nreview');
  });
});
