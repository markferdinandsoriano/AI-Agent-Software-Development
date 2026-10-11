'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { PROJECT_BRIEF_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH } from '@aico/shared';
import { Button, cn } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { StateTextField, TextareaField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { createProjectAction } from '@/lib/actions/projects';
import { type ActionState, errorsFor, idleState, valueFor } from '@/lib/actions/state';

const count = new Intl.NumberFormat('en-US');

/**
 * Remounted with each action state (inside ActionForm), so the counter restarts from the re-shown value. The counter is
 * deliberately not a live region and not in aria-describedby: it would be re-read on every keystroke.
 */
function BriefField({ state }: { state: ActionState }) {
  const initial = valueFor(state, 'brief');
  const [length, setLength] = useState(initial.length);
  const tooLong = length > PROJECT_BRIEF_MAX_LENGTH;
  return (
    <div className="grid gap-1">
      <TextareaField
        name="brief"
        label="Brief"
        required
        rows={12}
        className="min-h-48"
        defaultValue={initial}
        errors={errorsFor(state, 'brief')}
        onChange={(event) => setLength(event.currentTarget.value.length)}
        hint={`Plain text. Say what you want built, who it’s for, and any constraints or deadlines. Up to ${count.format(PROJECT_BRIEF_MAX_LENGTH)} characters.`}
      />
      <p className={cn('text-xs tabular-nums', tooLong ? 'text-destructive' : 'text-muted-foreground')}>
        {count.format(length)} / {count.format(PROJECT_BRIEF_MAX_LENGTH)} characters{tooLong ? ' — too long' : ''}
      </p>
    </div>
  );
}

export function NewProjectForm() {
  const [state, formAction, pending] = useActionState(createProjectAction, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <p className="text-xs text-muted-foreground">Fields marked * are required.</p>
      <StateTextField
        state={state}
        name="name"
        label="Name"
        required
        maxLength={PROJECT_NAME_MAX_LENGTH}
        autoComplete="off"
        hint={`Shown in the project list. Up to ${PROJECT_NAME_MAX_LENGTH} characters.`}
      />
      <BriefField state={state} />
      <p className="text-xs text-muted-foreground">
        Submitting starts real model runs. Each run’s tokens and cost are recorded and count toward the agent’s daily cost limit.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <SubmitButton pending={pending} pendingLabel="Submitting…">
          Submit brief
        </SubmitButton>
        <Button asChild variant="ghost">
          <Link href="/projects">Cancel</Link>
        </Button>
      </div>
    </ActionForm>
  );
}
