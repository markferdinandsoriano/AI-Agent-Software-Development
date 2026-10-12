import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { Department } from '@aico/shared';
import type { ActionState } from '@/lib/actions/state';
import { DepartmentSelectField } from '@/components/agents/department-select-field';
import { EnabledSwitch } from '@/components/agents/enabled-switch';
import { ActionForm } from './action-form';

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string): Department => ({ id, name, parentDepartmentId: null, description: null, agentCount: 0, archivedAgentCount: 0, createdAt: at, updatedAt: at });
const departments = [dept('a', 'Alpha'), dept('b', 'Beta')];
const noop = () => {};

function Harness({ state, agent }: { state: ActionState; agent: { departmentId: string; enabled: boolean } }) {
  return (
    <ActionForm action={noop} state={state}>
      <DepartmentSelectField departments={departments} state={state} defaultValue={agent.departmentId} />
      <EnabledSwitch state={state} defaultChecked={agent.enabled} />
    </ActionForm>
  );
}

describe('ActionForm remounts fields for each new state', () => {
  it('keeps the entered select and switch values after a failed submit', async () => {
    const user = userEvent.setup();
    const idle: ActionState = { status: 'idle' };
    const { rerender } = render(<Harness state={idle} agent={{ departmentId: 'a', enabled: true }} />);
    await user.selectOptions(screen.getByLabelText('Department'), 'b');
    await user.click(screen.getByRole('switch', { name: 'Enabled' }));
    const failed: ActionState = { status: 'error', message: 'Nope', fieldErrors: {}, values: { departmentId: 'b' } };
    rerender(<Harness state={failed} agent={{ departmentId: 'a', enabled: true }} />);
    expect(screen.getByLabelText('Department')).toHaveValue('b');
    expect(screen.getByRole('switch', { name: 'Enabled' })).toHaveAttribute('aria-checked', 'false');
  });

  it('shows the fresh server values after a successful save', () => {
    const idle: ActionState = { status: 'idle' };
    const { rerender } = render(<Harness state={idle} agent={{ departmentId: 'a', enabled: true }} />);
    const success: ActionState = { status: 'success', message: 'Saved' };
    rerender(<Harness state={success} agent={{ departmentId: 'b', enabled: false }} />);
    expect(screen.getByLabelText('Department')).toHaveValue('b');
    expect(screen.getByRole('switch', { name: 'Enabled' })).toHaveAttribute('aria-checked', 'false');
  });
});

describe('ActionForm keeps its live regions and focus', () => {
  const Form = ({ state }: { state: ActionState }) => (
    <ActionForm action={noop} state={state}>
      <input aria-label="Field" />
      <button type="submit">Save</button>
    </ActionForm>
  );

  it('keeps the same alert and status nodes across state changes', () => {
    const { rerender } = render(<Form state={{ status: 'idle' }} />);
    const alert = screen.getByRole('alert');
    const status = screen.getByRole('status');
    rerender(<Form state={{ status: 'success', message: 'Saved' }} />);
    rerender(<Form state={{ status: 'error', message: 'Nope', fieldErrors: {}, values: {} }} />);
    expect(screen.getByRole('alert')).toBe(alert);
    expect(screen.getByRole('status')).toBe(status);
  });

  it('moves focus to the submit button after a success that dropped focus', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Form state={{ status: 'idle' }} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    rerender(<Form state={{ status: 'success', message: 'Saved' }} />);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
  });

  it('does not steal focus the user has moved elsewhere', () => {
    const { rerender } = render(
      <>
        <button type="button">Other</button>
        <Form state={{ status: 'idle' }} />
      </>,
    );
    screen.getByRole('button', { name: 'Other' }).focus();
    rerender(
      <>
        <button type="button">Other</button>
        <Form state={{ status: 'success', message: 'Saved' }} />
      </>,
    );
    expect(screen.getByRole('button', { name: 'Other' })).toHaveFocus();
  });
});
