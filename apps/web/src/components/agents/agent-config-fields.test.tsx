import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
    render(<AgentConfigFields state={state} errorPrefix="config." agentRole="BUSINESS_ANALYST" />);
    const field = screen.getByLabelText('Capabilities');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(/Capabilities must be unique Capability 2: Must be at most 60 characters/);
  });

  it('shows the Skills field with per-link error labels', () => {
    const state = errorState({ 'skills.1': ['Enter an https:// link'] }, { skills: 'https://example.com/a\nhttp://example.com/b' });
    render(<AgentConfigFields state={state} errorPrefix="" agentRole="BUSINESS_ANALYST" />);
    const field = screen.getByLabelText('Skills');
    expect(field).toHaveValue('https://example.com/a\nhttp://example.com/b');
    expect(field).toHaveAccessibleDescription(/One link per line.*Skill 2: Enter an https:\/\/ link/);
  });

  it('marks required fields visibly and with the required attribute', () => {
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" agentRole="BUSINESS_ANALYST" />);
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
      skills: [],
      maxTokensPerRun: null,
      createdAt: '2026-10-09T12:00:00.000Z',
      createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
    };
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" defaults={defaults} agentRole="BUSINESS_ANALYST" />);
    expect(screen.getByLabelText('Capabilities')).toHaveValue('plan, then report\nreview');
  });
  it('keeps only the token limit, as a plain field with its hint (Phase 7 ux §8.2)', () => {
    const { container } = render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="" agentRole="BUSINESS_ANALYST" />);
    expect(screen.getByLabelText('Max tokens per run')).toHaveAccessibleDescription(
      'Input, output and cache tokens for one run, checked after each model call. A run that goes over is stopped, its output isn’t used, and the agent is suspended until an owner or admin re-enables it. Leave empty for no limit.',
    );
    expect(screen.queryByRole('group', { name: 'Execution limits' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Daily cost limit/)).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent(/daily|paid|\$/i);
  });

  it('groups the models by provider, defaults to Claude Sonnet, and words the provider in the hint (Phase 7 ux §4.1)', async () => {
    const user = userEvent.setup();
    render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="config." agentRole="CEO" />);
    const select = screen.getByLabelText('Model');
    expect(select).toHaveValue('claude-sonnet-5-5');
    const groups = [...select.querySelectorAll('optgroup')];
    expect(groups.map((group) => group.label)).toEqual(['Claude', 'OpenAI Codex']);
    expect(groups[1]?.querySelector('option')).toHaveTextContent('GPT-5.6-Terra (gpt-5.6-terra)');
    expect(groups[1]?.querySelectorAll('option')).toHaveLength(8);
    expect(select).toHaveAccessibleDescription('Runs through the Claude CLI on this computer and uses its Claude subscription.');
    await user.selectOptions(select, 'gpt-5.6-terra');
    expect(select).toHaveAccessibleDescription(
      'Runs through the Codex CLI on this computer and uses its Codex subscription. Codex agents can plan, but can’t read or change code yet.',
    );
    // A planning role on Codex needs no note (subtraction test, ux §4.2).
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    expect(select).toHaveFocus();
  });

  it('shows the refusal before saving for an engineering role, and the test-plan note for QA (ux §4.2)', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="config." agentRole="BACKEND" />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    // The polite status container is mounted before the note appears, so the note's arrival is announced (SC 4.1.3).
    const status = screen.getByRole('status');
    expect(status).toBeEmptyDOMElement();
    const select = screen.getByLabelText('Model');
    expect(select.getAttribute('aria-describedby')?.split(' ')).toHaveLength(1);
    await user.selectOptions(select, 'gpt-6-sol');
    const note = screen.getByRole('note');
    expect(status).toContainElement(note);
    expect(screen.getByRole('status')).toBe(status);
    // The select names the note in its description, after the hint (SC 1.3.1).
    expect(select).toHaveAccessibleDescription(
      /^Runs through the Codex CLI on this computer and uses its Codex subscription\..* Warning: Backend Developer agents can’t work on Codex yet On this computer/,
    );
    expect(select).toHaveFocus();
    expect(note).toHaveTextContent('Backend Developer agents can’t work on Codex yet');
    expect(note).toHaveTextContent(
      'On this computer, Codex’s sandbox can still read files outside the project, including other projects and login files. Until Codex is confined to the project, code work stays on Claude. Choose a Claude model to save this agent.',
    );
    rerender(<AgentConfigFields state={{ status: 'idle' }} errorPrefix="config." agentRole="QA" />);
    expect(screen.getByRole('note')).toHaveTextContent('A QA agent on Codex can only write test plans');
    expect(screen.getByRole('note')).toHaveTextContent('Its reviews and QA coding tasks will fail. Choose a Claude model to keep them working.');
    expect(select).toHaveAccessibleDescription(/Warning: A QA agent on Codex can only write test plans/);
    await user.selectOptions(screen.getByLabelText('Model'), 'claude-opus-5-5');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
    // The note is gone from the description too, and the container stays for the next change.
    expect(select).toHaveAccessibleDescription('Runs through the Claude CLI on this computer and uses its Claude subscription.');
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toBeEmptyDOMElement();
  });
});
