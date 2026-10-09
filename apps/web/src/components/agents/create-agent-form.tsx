'use client';

import { useActionState, useId } from 'react';
import { AGENT_ROLE_LABELS, AGENT_ROLES, type Department } from '@aico/shared';
import { Label, Switch } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SelectField, StateTextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { createAgentAction } from '@/lib/actions/agents';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { departmentOptions } from '@/lib/org-tree';
import { AgentConfigFields } from './agent-config-fields';

export function CreateAgentForm({ departments, defaultDepartmentId }: { departments: Department[]; defaultDepartmentId: string }) {
  const [state, formAction, pending] = useActionState(createAgentAction, idleState);
  const enabledId = useId();
  return (
    <ActionForm action={formAction} state={state}>
      <div className="grid gap-4 sm:grid-cols-2">
        <StateTextField state={state} name="name" label="Name" required maxLength={80} autoComplete="off" />
        <SelectField name="role" label="Role" defaultValue={valueFor(state, 'role', 'BUSINESS_ANALYST')} errors={errorsFor(state, 'role')}>
          {AGENT_ROLES.map((role) => (
            <option key={role} value={role}>
              {AGENT_ROLE_LABELS[role]}
            </option>
          ))}
        </SelectField>
        <SelectField
          name="departmentId"
          label="Department"
          defaultValue={valueFor(state, 'departmentId', defaultDepartmentId)}
          errors={errorsFor(state, 'departmentId')}
        >
          {departmentOptions(departments).map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <div className="flex items-center gap-3 self-end pb-2">
          <Switch id={enabledId} name="enabled" defaultChecked={state.status === 'error' ? state.values.enabled === 'on' : true} />
          <Label htmlFor={enabledId}>Enabled</Label>
        </div>
      </div>
      <AgentConfigFields state={state} errorPrefix="config." />
      <div>
        <SubmitButton pending={pending} pendingLabel="Registering…">
          Register agent
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
