import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentStateNote } from './agent-state-note';

const at = '2026-10-09T12:00:00.000Z';
const none = { archivedAt: null, suspendedAt: null, suspendedReason: null } as const;
const normalise = (text: string | null) => (text ?? '').replace(/[\u202f\u00a0]/g, ' ');

describe('AgentStateNote', () => {
  it('renders nothing for an active agent', () => {
    const { container } = render(<AgentStateNote agent={none} manage />);
    expect(container).toBeEmptyDOMElement();
  });

  it('explains an archived agent', () => {
    render(<AgentStateNote agent={{ ...none, archivedAt: at }} manage />);
    const note = screen.getByText('This agent is archived').closest('[role]');
    expect(normalise(note?.textContent ?? null)).toContain(
      'Archived Oct 9, 2026, 12:00 PM UTC. It can’t be edited, enabled or given tasks. Its configuration history is kept so past runs stay reproducible.',
    );
  });

  it('explains a suspension to an owner or admin', () => {
    render(<AgentStateNote agent={{ ...none, suspendedAt: at, suspendedReason: 'max_tokens_per_run' }} manage />);
    const note = screen.getByText('Suspended by a run limit').closest('[role]');
    const text = normalise(note?.textContent ?? null);
    expect(text).toContain('It went over its tokens-per-run limit. Suspended Oct 9, 2026, 12:00 PM UTC. It gets no new tasks until it’s re-enabled.');
    expect(text).toContain('Re-enabling clears the suspension. If Max tokens per run is still too low, the next large run suspends it again.');
    expect(text).not.toMatch(/daily|\bspen[dt]|00:00 UTC/);
    expect(text).not.toContain('An owner or admin can re-enable it.');
  });

  it('tells a viewer who can re-enable a suspended agent', () => {
    render(<AgentStateNote agent={{ ...none, suspendedAt: at, suspendedReason: 'max_tokens_per_run' }} manage={false} />);
    const text = normalise(screen.getByText('Suspended by a run limit').closest('[role]')?.textContent ?? null);
    expect(text).toContain('It went over its tokens-per-run limit.');
    expect(text).toContain('An owner or admin can re-enable it.');
  });
});
