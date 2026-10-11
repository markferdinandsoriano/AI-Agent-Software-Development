'use client';

import { useActionState, useId, useState } from 'react';
import { Label, Switch } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { updatePlanApprovalAction } from '@/lib/actions/organization-settings';
import { idleState } from '@/lib/actions/state';

const action = withSuccessToast(updatePlanApprovalAction);

/**
 * The owner's plan-approval form (Phase 7 ux §5.2), moved here from the retired Budget page. The line under the hint
 * is static text recalculated on toggle (not a live region).
 */
export function PlanApprovalForm({ requirePlanApproval }: { requirePlanApproval: boolean }) {
  const [state, formAction, pending] = useActionState(action, idleState);
  const [approval, setApproval] = useState(requirePlanApproval);
  const switchId = useId();
  return (
    <ActionForm action={formAction} state={state}>
      <div className="grid gap-1.5">
        <div className="flex items-center gap-3">
          {/*
            Radix resets a switch to its first value on the form's `reset` event, which React fires after every action:
            the value is an explicit field, and only a click (or Space/Enter) changes it.
          */}
          <input type="hidden" name="requirePlanApproval" value={approval ? 'on' : 'off'} />
          <Switch id={switchId} checked={approval} onClick={() => setApproval((value) => !value)} aria-describedby={`${switchId}-hint`} />
          <Label htmlFor={switchId}>Require approval before delegated tasks run</Label>
        </div>
        <p id={`${switchId}-hint`} className="max-w-prose text-xs text-muted-foreground">
          When on, the CEO’s plan and the Engineering Lead’s technical plan wait on the Approvals page, and none of their tasks run until an owner or
          admin approves. Changing this doesn’t affect plans already waiting.
        </p>
        {approval ? null : (
          <p className="max-w-prose text-xs text-foreground">Delegated tasks will start as soon as they’re planned, and each one uses your AI subscriptions.</p>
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
