'use client';

import { useActionState, useId } from 'react';
import type { Department } from '@aico/shared';
import { Label, Switch } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SelectField, TextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { updateAgentDetailsAction } from '@/lib/actions/agents';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { departmentOptions } from '@/lib/org-tree';

/** Takes only the fields it edits, so the full configuration is not sent to this client component. */
export function AgentDetailsForm({
  agent,
  departments,
}: {
  agent: { id: string; name: string; enabled: boolean; departmentId: string };
  departments: Department[];
}) {
  const [state, formAction, pending] = useActionState(updateAgentDetailsAction, idleState);
  const enabledId = useId();
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="agentId" value={agent.id} />
      <TextField
        name="name"
        label="Name"
        required
        maxLength={80}
        autoComplete="off"
        defaultValue={valueFor(state, 'name', agent.name)}
        errors={errorsFor(state, 'name')}
      />
      <SelectField name="departmentId" label="Department" defaultValue={valueFor(state, 'departmentId', agent.departmentId)} errors={errorsFor(state, 'departmentId')}>
        {departmentOptions(departments).map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </SelectField>
      <div className="flex items-center gap-3">
        <Switch id={enabledId} name="enabled" defaultChecked={state.status === 'error' ? state.values.enabled === 'on' : agent.enabled} />
        <Label htmlFor={enabledId}>Enabled</Label>
      </div>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save details
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
