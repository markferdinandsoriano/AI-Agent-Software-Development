import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@aico/shared';
import { CodexAgentNote } from './codex-agent-note';

const agent = (role: Agent['role'], provider: Agent['currentConfig']['provider']) =>
  ({ id: '0190a000-0000-7000-8000-0000000000aa', name: 'Quinn', role, archivedAt: null, currentConfig: { provider } }) as unknown as Agent;

describe('CodexAgentNote (Phase 7 ux §4.3)', () => {
  it('tells an owner or admin how to move a restricted agent, and a viewer who can', () => {
    const { rerender } = render(<CodexAgentNote agent={agent('QA', 'openai')} manage />);
    expect(screen.getByRole('note')).toHaveTextContent('Quinn can only write test plans on Codex');
    expect(screen.getByRole('link', { name: 'Save a new version on a Claude model' })).toHaveAttribute('href', '/organization/agents/0190a000-0000-7000-8000-0000000000aa/edit');
    rerender(<CodexAgentNote agent={agent('BACKEND', 'openai')} manage={false} />);
    expect(screen.getByRole('note')).toHaveTextContent('Quinn can’t do its work on Codex yet');
    expect(screen.getByRole('note')).toHaveTextContent('An owner or admin can move it to a Claude model.');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('says nothing for planning roles on Codex or any role on Claude', () => {
    const { container, rerender } = render(<CodexAgentNote agent={agent('CEO', 'openai')} manage />);
    expect(container).toBeEmptyDOMElement();
    rerender(<CodexAgentNote agent={agent('QA', 'anthropic')} manage />);
    expect(container).toBeEmptyDOMElement();
  });
});
