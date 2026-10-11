'use client';

import { useActionState, useState } from 'react';
import { MAX_RUN_CAP } from '@aico/shared';
import { Select } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { saveSchedulingAction } from '@/lib/actions/release-settings';
import { errorsFor, idleState } from '@/lib/actions/state';

const action = withSuccessToast(saveSchedulingAction);
const CAPS = Array.from({ length: MAX_RUN_CAP }, (_, i) => String(i + 1));

/** Scheduling (Phase 6 ux §15): two native selects (eight values, no typing errors). */
export function SchedulingForm({ perProject, organization }: { perProject: number; organization: number | null }) {
  const [state, formAction, pending] = useActionState(action, idleState);
  const [project, setProject] = useState(String(perProject));
  const [org, setOrg] = useState(organization === null ? '' : String(organization));
  return (
    <ActionForm action={formAction} state={state}>
      <Field
        name="maxConcurrentRunsPerProject"
        label="Agent runs at a time per project"
        hint="A project with more due tasks waits for its own runs to finish while other projects get slots."
        errors={errorsFor(state, 'maxConcurrentRunsPerProject')}
      >
        {(control) => (
          <Select {...control} value={project} onChange={(event) => setProject(event.target.value)} className="w-full sm:w-64">
            {CAPS.map((value) => (
              <option key={value} value={value}>
                {value === '2' ? '2 (default)' : value}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field
        name="maxConcurrentRuns"
        label="Agent runs at a time for the organization"
        hint="Limits this organization’s share of the worker. The worker’s own concurrency is the real maximum."
        errors={errorsFor(state, 'maxConcurrentRuns')}
      >
        {(control) => (
          <Select {...control} value={org} onChange={(event) => setOrg(event.target.value)} className="w-full sm:w-64">
            <option value="">No limit (default)</option>
            {CAPS.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save scheduling
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
