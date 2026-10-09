'use client';

import { useActionState, useState } from 'react';
import { MEMBER_ROLE_LABELS, type MemberRole } from '@aico/shared';
import { ActionForm } from '@/components/forms/action-form';
import { SelectField, TextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { createInvitationAction } from '@/lib/actions/invitations';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { InviteLink } from './invite-link';

const createWithToast = withSuccessToast(createInvitationAction);

export function InviteForm({ roles }: { roles: MemberRole[] }) {
  const [state, formAction, pending] = useActionState(createWithToast, idleState);
  // The link exists only in the creation response, so keep it when a later submission fails validation.
  const [created, setCreated] = useState<{ source: typeof state; path: string; email: string; replaced: boolean } | null>(null);
  if (state.status === 'success' && state.data?.acceptPath && created?.source !== state) {
    setCreated({ source: state, path: state.data.acceptPath, email: state.data.email ?? '', replaced: state.data.replaced === 'true' });
  }
  return (
    <div className="grid gap-4">
      <ActionForm action={formAction} state={state}>
        <div className="grid gap-4 sm:grid-cols-[1fr_12rem] sm:items-start">
          <TextField
            name="email"
            label="Email"
            type="email"
            autoComplete="off"
            required
            defaultValue={valueFor(state, 'email')}
            errors={errorsFor(state, 'email')}
          />
          <SelectField
            name="role"
            label="Role"
            defaultValue={valueFor(state, 'role', 'VIEWER')}
            errors={errorsFor(state, 'role')}
          >
            {roles.map((role) => (
              <option key={role} value={role}>
                {MEMBER_ROLE_LABELS[role]}
              </option>
            ))}
          </SelectField>
        </div>
        <div>
          <SubmitButton pending={pending} pendingLabel="Creating…">
            Create invitation
          </SubmitButton>
        </div>
      </ActionForm>
      {created ? (
        <section aria-label="New invitation link" className="grid gap-2 rounded-md border border-border p-3">
          <p className="text-sm">
            Share this link with <strong>{created.email}</strong>. Email is not sent.
          </p>
          {created.replaced ? (
            <p className="text-sm">The earlier pending invitation for this email was revoked and its link no longer works.</p>
          ) : null}
          <InviteLink path={created.path} />
        </section>
      ) : null}
    </div>
  );
}
