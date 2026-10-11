'use client';

import { useActionState, useEffect, useId, useState } from 'react';
import { APPROVAL_REASON_MAX_LENGTH } from '@aico/shared';
import { ActionForm } from '@/components/forms/action-form';
import { TextareaField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { resolveDefectAction } from '@/lib/actions/defects';
import { type ActionState, errorsFor, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';

export const RESOLUTION_HEADING_ID = 'resolution-heading';
const count = new Intl.NumberFormat('en-US');

const CHOICES = [
  { value: 'accepted', label: 'Accept the risk', hint: 'The problem is real and you’re choosing to keep it.' },
  { value: 'wont_fix', label: 'Won’t fix', hint: 'It isn’t worth fixing, or it isn’t a real problem.' },
] as const;

/**
 * The resolution form of an open non-blocking defect (Phase 5 ux §6.5), for Owners and Admins: two native radios with
 * no default (no honest default exists), a required reason with a static counter, no confirmation dialog (the reason
 * is the deliberate step). On success the page revalidates, the form gives way to the decision and focus moves to the
 * Resolution heading. The decision and the typed reason survive errors and live refreshes.
 */
export function ResolutionForm({ defectId, projectId, pullRequestId, title }: { defectId: string; projectId: string; pullRequestId: string | null; title: string }) {
  const id = useId();
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await resolveDefectAction(previous, formData);
    // On success the revalidated page replaces this form in the same commit as the result, so an effect here would never
    // run: the focus move starts from the action and survives the unmount (focusWhenReady isn't cancelled on unmount).
    if (result.status === 'success') focusWhenReady(RESOLUTION_HEADING_ID);
    return result;
  }, idleState);
  // An error keeps the form: focus follows the committed result, not the action's promise, because ActionForm remounts
  // the fields for each state and a timer could focus a radio about to be replaced. This parent effect runs after
  // ActionForm's own focus effect in the same commit, so it decides last. (A radio can't carry aria-invalid; the group
  // does, so the first choice is focused here.)
  useEffect(() => {
    if (state.status === 'error' && state.fieldErrors.status) document.querySelector<HTMLElement>(`[data-decision="${id}"] input[type="radio"]`)?.focus();
  }, [state, id]);
  const statusErrors = errorsFor(state, 'status');
  const length = reason.trim().length;
  const tooLong = length > APPROVAL_REASON_MAX_LENGTH;
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="defectId" value={defectId} />
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="pullRequestId" value={pullRequestId ?? ''} />
      <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
      <fieldset
        role="radiogroup"
        data-decision={id}
        aria-required="true"
        aria-invalid={statusErrors ? true : undefined}
        aria-describedby={statusErrors ? `${id}-status-error` : undefined}
        className="grid gap-2"
      >
        <legend className="mb-1 text-sm font-medium">
          Decision<span aria-hidden="true"> *</span>
        </legend>
        {CHOICES.map((option) => (
          <div key={option.value} className="flex items-start gap-2">
            <input
              id={`${id}-${option.value}`}
              type="radio"
              name="status"
              value={option.value}
              checked={choice === option.value}
              onChange={() => setChoice(option.value)}
              aria-describedby={`${id}-${option.value}-hint`}
              className="mt-1 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            />
            <div className="grid">
              <label htmlFor={`${id}-${option.value}`} className="py-0.5 text-sm font-medium">
                {option.label}
              </label>
              <span id={`${id}-${option.value}-hint`} className="text-xs text-muted-foreground">
                {option.hint}
              </span>
            </div>
          </div>
        ))}
        {statusErrors ? (
          <p id={`${id}-status-error`} className="text-xs text-destructive">
            {statusErrors.join(' ')}
          </p>
        ) : null}
      </fieldset>
      <div className="grid gap-1">
        <TextareaField
          name="reason"
          label="Reason"
          required
          rows={4}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          describedBy={`${id}-count`}
          hint="Owners and admins can read this on the defect. Up to 1,000 characters."
          errors={errorsFor(state, 'reason')}
        />
        <p id={`${id}-count`} className={`text-xs tabular-nums ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
          {count.format(length)} / 1,000 characters{tooLong ? ' — too long' : ''}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">This can’t be changed afterwards.</p>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…" aria-label={pending ? undefined : `Record decision for “${title}”`} className="w-full sm:w-auto">
          Record decision
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
