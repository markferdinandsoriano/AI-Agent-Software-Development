import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createProjectAction } from '@/lib/actions/projects';
import { NewProjectForm } from './new-project-form';

vi.mock('@/lib/actions/projects', () => ({
  createProjectAction: vi.fn(async (_previous: unknown, data: FormData) => ({
    status: 'error',
    message: 'No CEO agent can take this brief.',
    fieldErrors: {},
    values: { name: String(data.get('name')), brief: String(data.get('brief')) },
    link: { href: '/organization/agents/new', label: 'Register agent' },
  })),
}));

describe('NewProjectForm', () => {
  it('labels the fields and counts brief characters without a live region', async () => {
    render(<NewProjectForm />);
    const name = screen.getByLabelText(/^Name/);
    expect(name).toHaveAttribute('maxLength', '120');
    expect(name).toHaveAccessibleDescription('Shown in the project list. Up to 120 characters.');
    const brief = screen.getByLabelText(/^Brief/);
    expect(brief).not.toHaveAttribute('maxLength');
    expect(brief).toHaveAccessibleDescription(
      'Plain text. Say what you want built, who it’s for, and any constraints or deadlines. Up to 20,000 characters.',
    );
    const counter = screen.getByText('0 / 20,000 characters');
    expect(counter.closest('[aria-live],[role="status"]')).toBeNull();
    await userEvent.setup().type(brief, 'Hello');
    expect(screen.getByText('5 / 20,000 characters')).toBeInTheDocument();
    fireEvent.change(brief, { target: { value: 'x'.repeat(20_001) } });
    expect(screen.getByText('20,001 / 20,000 characters — too long')).toBeInTheDocument();
    expect(screen.getByText(/Submitting starts real model runs/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/projects');
  });

  it('keeps the entered brief after an error and focuses the alert with its link', async () => {
    const user = userEvent.setup();
    render(<NewProjectForm />);
    await user.type(screen.getByLabelText(/^Name/), 'Launch');
    await user.type(screen.getByLabelText(/^Brief/), 'Plan it');
    await user.click(screen.getByRole('button', { name: 'Submit brief' }));
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(vi.mocked(createProjectAction)).toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Register agent' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Brief/)).toHaveValue('Plan it');
    expect(screen.getByText('7 / 20,000 characters')).toBeInTheDocument();
  });
});
