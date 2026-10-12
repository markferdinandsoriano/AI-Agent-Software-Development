'use client';

import { useActionState } from 'react';
import type { Department } from '@aico/shared';
import { ActionForm } from '@/components/forms/action-form';
import { TextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { updateAgentDetailsAction } from '@/lib/actions/agents';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { DepartmentSelectField } from './department-select-field';
import { EnabledSwitch } from './enabled-switch';

/** Takes only the fields it edits, so the full configuration is not sent to this client component. */
export function AgentDetailsForm({
  agent,
  departments,
}: {
  agent: { id: string; name: string; enabled: boolean; suspended: boolean; departmentId: string };
  departments: Department[];
}) {
  const [state, formAction, pending] = useActionState(updateAgentDetailsAction, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="agentId" value={agent.id} />
      <input type="hidden" name="originalName" value={agent.name} />
      <input type="hidden" name="originalDepartmentId" value={agent.departmentId} />
      <input type="hidden" name="originalEnabled" value={String(agent.enabled)} />
      <TextField
        name="name"
        label="Name"
        required
        maxLength={80}
        autoComplete="off"
        defaultValue={valueFor(state, 'name', agent.name)}
        errors={errorsFor(state, 'name')}
      />
      <DepartmentSelectField departments={departments} state={state} defaultValue={agent.departmentId} />
      <EnabledSwitch state={state} defaultChecked={agent.enabled} suspended={agent.suspended} />
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save details
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
