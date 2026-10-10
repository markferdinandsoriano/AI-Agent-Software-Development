import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ToggleAgentForm } from './toggle-agent-form';

vi.mock('@/lib/actions/agents', () => ({ toggleAgentEnabledAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const agentId = '0190a000-0000-7000-8000-0000000000aa';

function hidden(name: string) {
  return document.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.value;
}

describe('ToggleAgentForm', () => {
  it('offers Disable for an enabled agent', () => {
    render(<ToggleAgentForm agentId={agentId} enabled suspended={false} />);
    expect(screen.getByRole('button', { name: 'Disable' })).toBeInTheDocument();
    expect(hidden('enabled')).toBe('false');
    expect(hidden('suspended')).toBe('false');
  });

  it('offers Enable for a disabled agent', () => {
    render(<ToggleAgentForm agentId={agentId} enabled={false} suspended={false} />);
    expect(screen.getByRole('button', { name: 'Enable' })).toBeInTheDocument();
  });

  it('offers Re-enable for a suspended agent', () => {
    render(<ToggleAgentForm agentId={agentId} enabled={false} suspended />);
    expect(screen.getByRole('button', { name: 'Re-enable' })).toBeInTheDocument();
    expect(hidden('enabled')).toBe('true');
    expect(hidden('suspended')).toBe('true');
  });
});
