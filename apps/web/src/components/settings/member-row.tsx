'use client';

import { useActionState } from 'react';
import { type Member, MEMBER_ROLE_LABELS, type MemberRole } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger, Select, TableCell, TableRow, TableRowHeader } from '@aico/ui';
import { requestRegionFocus, useFocusRegionOnUnmount } from '@/components/org/focus-after-delete';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { changeMemberRoleAction, removeMemberAction } from '@/lib/actions/members';
import { type ActionState, idleState, valueFor } from '@/lib/actions/state';
import { assignableRoles } from '@/lib/member-roles';

const changeRoleWithToast = withSuccessToast(changeMemberRoleAction);
const removeWithToast = withSuccessToast(async (previous: ActionState, formData: FormData) => {
  const result = await removeMemberAction(previous, formData);
  if (result.status === 'success') requestRegionFocus('Members');
  return result;
});

export function MemberRow({ member, actorRole, isSelf, joined }: { member: Member; actorRole: MemberRole; isSelf: boolean; joined: string }) {
  const [roleState, roleAction, rolePending] = useActionState(changeRoleWithToast, idleState);
  const [removeState, removeAction, removePending] = useActionState(removeWithToast, idleState);
  const roles = assignableRoles(actorRole, member.role);
  useFocusRegionOnUnmount();

  return (
    <TableRow>
      <TableRowHeader className="max-w-48">
        <p className="truncate font-medium">
          {member.name}
          {isSelf ? <span className="font-normal text-muted-foreground"> (you)</span> : null}
        </p>
        <p className="truncate text-xs font-normal text-muted-foreground">{member.email}</p>
      </TableRowHeader>
      <TableCell>
        {roles.length === 0 ? (
          MEMBER_ROLE_LABELS[member.role]
        ) : (
          <ActionForm action={roleAction} state={roleState}>
            <input type="hidden" name="membershipId" value={member.id} />
            <div className="flex items-center gap-2">
              <Select
                name="role"
                defaultValue={valueFor(roleState, 'role', member.role)}
                aria-label={`Role for ${member.name}`}
                className="w-32"
              >
                {roles.map((role) => (
                  <option key={role} value={role}>
                    {MEMBER_ROLE_LABELS[role]}
                  </option>
                ))}
              </Select>
              <SubmitButton size="sm" variant="outline" pending={rolePending} pendingLabel="Saving…" aria-label={`Save role for ${member.name}`}>
                Save
              </SubmitButton>
            </div>
          </ActionForm>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">{joined}</TableCell>
      <TableCell className="text-right">
        {roles.length > 0 ? (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm" aria-label={`Remove ${member.name}`}>
                Remove
              </Button>
            </DialogTrigger>
            <DialogContent
              title={`Remove ${member.name}?`}
              description={isSelf ? 'You will lose access to this organization immediately.' : 'They lose access to this organization immediately.'}
            >
              <ActionForm action={removeAction} state={removeState}>
                <input type="hidden" name="membershipId" value={member.id} />
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="outline">Cancel</Button>
                  </DialogClose>
                  <SubmitButton variant="destructive" pending={removePending} pendingLabel="Removing…">
                    Remove member
                  </SubmitButton>
                </DialogFooter>
              </ActionForm>
            </DialogContent>
          </Dialog>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
