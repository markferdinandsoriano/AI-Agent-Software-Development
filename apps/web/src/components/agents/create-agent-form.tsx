'use client';

import { useActionState, useState } from 'react';
import { AGENT_ROLE_LABELS, AGENT_ROLES, type Department } from '@aico/shared';
import { ActionForm } from '@/components/forms/action-form';
import { SelectField, StateTextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { createAgentAction } from '@/lib/actions/agents';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { AgentConfigFields } from './agent-config-fields';
import { DepartmentSelectField } from './department-select-field';
import { EnabledSwitch } from './enabled-switch';

export function CreateAgentForm({ departments, defaultDepartmentId }: { departments: Department[]; defaultDepartmentId: string }) {
  const [state, formAction, pending] = useActionState(createAgentAction, idleState);
  // The role decides the Codex note under the model field (Phase 7 ux §4.2), so it is followed as it changes.
  const [role, setRole] = useState(valueFor(state, 'role', 'BUSINESS_ANALYST'));
  return (
    <ActionForm action={formAction} state={state}>
      <p className="text-xs text-muted-foreground">Fields marked * are required.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <StateTextField state={state} name="name" label="Name" required maxLength={80} autoComplete="off" />
        <SelectField
          name="role"
          label="Role"
          defaultValue={valueFor(state, 'role', 'BUSINESS_ANALYST')}
          onChange={(event) => setRole(event.target.value)}
          errors={errorsFor(state, 'role')}
        >
          {AGENT_ROLES.map((role) => (
            <option key={role} value={role}>
              {AGENT_ROLE_LABELS[role]}
            </option>
          ))}
        </SelectField>
        <DepartmentSelectField departments={departments} state={state} defaultValue={defaultDepartmentId} />
        <div className="self-end pb-2">
          <EnabledSwitch state={state} defaultChecked />
        </div>
      </div>
      <AgentConfigFields state={state} errorPrefix="config." agentRole={role} />
      <div>
        <SubmitButton pending={pending} pendingLabel="Registering…">
          Register agent
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
