import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentConfigVersion } from '@aico/shared';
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

  it('marks required fields visibly and with the required attribute', () => {
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" />);
    const field = screen.getByLabelText(/System instructions/);
    expect(field).toBeRequired();
    expect(screen.getByText('System instructions').closest('label')).toHaveTextContent('System instructions *');
  });

  it('prefills capabilities one per line', () => {
    const defaults: AgentConfigVersion = {
      id: '0190a000-0000-7000-8000-000000000001',
      agentId: '0190a000-0000-7000-8000-0000000000aa',
      version: 1,
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      systemInstructions: 'x',
      capabilities: ['plan, then report', 'review'],
      maxTokensPerRun: null,
      dailyCostLimitUsd: null,
      createdAt: '2026-10-09T12:00:00.000Z',
      createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
    };
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" defaults={defaults} />);
    expect(screen.getByLabelText('Capabilities')).toHaveValue('plan, then report\nreview');
  });
});
