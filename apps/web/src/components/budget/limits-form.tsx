'use client';

import { useActionState, useId, useState } from 'react';
import { Input, Label, Switch } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { updateLimitsAction } from '@/lib/actions/organization-settings';
import { errorsFor, idleState } from '@/lib/actions/state';
import { compareUsd, formatUsd } from '@/lib/projects/format';

const AMOUNT = /^\d{1,8}(\.\d{1,2})?$/;
const action = withSuccessToast(updateLimitsAction);

/**
 * The owner's limits form (ux spec §6.6): the organization daily limit and plan approval. Both fields are always
 * sent (U-7). The warnings under the fields are static text recalculated as the user types (not live regions).
 */
export function LimitsForm({ limitUsd, requirePlanApproval, spentTodayUsd }: { limitUsd: string | null; requirePlanApproval: boolean; spentTodayUsd: string }) {
  const [state, formAction, pending] = useActionState(action, idleState);
  const [amount, setAmount] = useState(limitUsd ?? '');
  const [approval, setApproval] = useState(requirePlanApproval);
  const switchId = useId();
  const trimmed = amount.trim();
  const atOrBelowSpend = AMOUNT.test(trimmed) && compareUsd(trimmed, spentTodayUsd) <= 0;
  return (
    <ActionForm action={formAction} state={state}>
      <div className="grid gap-1.5">
        <Field
          name="dailyCostLimitUsd"
          label="Organization daily cost limit (USD)"
          hint="For example 25 or 25.50. Leave empty for no organization limit. It covers all agents together and resets at 00:00 UTC."
          errors={errorsFor(state, 'dailyCostLimitUsd')}
        >
          {(control) => (
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="text-sm text-muted-foreground">
                $
              </span>
              <Input
                {...control}
                inputMode="decimal"
                autoComplete="off"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                className="max-w-48"
              />
            </div>
          )}
        </Field>
        {atOrBelowSpend ? (
          <p className="text-xs text-foreground">
            Today’s spend ({formatUsd(spentTodayUsd)}) is already at or above this amount. Projects in progress won’t be paused now, but no new run
            will start until 00:00 UTC.
          </p>
        ) : null}
      </div>
      <div className="grid gap-1.5">
        <div className="flex items-center gap-3">
          {/*
            Radix resets a switch to its first value on the form's `reset` event, which React fires after every action:
            the value is an explicit field, and only a click (or Space/Enter) changes it.
          */}
          <input type="hidden" name="requirePlanApproval" value={approval ? 'on' : 'off'} />
          <Switch
            id={switchId}
            checked={approval}
            onClick={() => setApproval((value) => !value)}
            aria-describedby={`${switchId}-hint`}
          />
          <Label htmlFor={switchId}>Require approval before delegated tasks run</Label>
        </div>
        <p id={`${switchId}-hint`} className="text-xs text-muted-foreground">
          When on, the CEO’s plan waits on the Approvals page and none of its delegated tasks run until an owner or admin approves. Changing this
          doesn’t affect plans already waiting.
        </p>
        {approval ? null : (
          <p className="text-xs text-foreground">Delegated tasks will start as soon as the CEO plans them, and each one is a paid run.</p>
        )}
      </div>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
