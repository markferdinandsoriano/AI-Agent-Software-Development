'use client';

import { type ReactNode, useActionState, useCallback, useEffect, useState } from 'react';
import type { Department } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { saveDepartmentAction } from '@/lib/actions/departments';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { departmentOptions, descendantIds } from '@/lib/org-tree';
import { withSuccessToast } from './toast-action';

interface DepartmentDialogProps {
  mode: 'create' | 'edit';
  departments: Department[];
  department?: Department;
  defaultParentId?: string | null;
  trigger: ReactNode;
}

const saveWithToast = withSuccessToast(saveDepartmentAction);

function DepartmentForm({
  mode,
  departments,
  department,
  defaultParentId,
  onDone,
}: Omit<DepartmentDialogProps, 'trigger'> & { onDone: () => void }) {
  const [state, formAction, pending] = useActionState(saveWithToast, idleState);
  useEffect(() => {
    if (state.status === 'success') onDone();
  }, [state, onDone]);
  const excluded = department ? descendantIds(departments, department.id) : new Set<string>();
  const parentDefault = department ? (department.parentDepartmentId ?? '') : (defaultParentId ?? '');

  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="departmentId" value={department?.id ?? ''} />
      <TextField
        name="name"
        label="Name"
        required
        maxLength={80}
        autoComplete="off"
        defaultValue={valueFor(state, 'name', department?.name ?? '')}
        errors={errorsFor(state, 'name')}
      />
      <TextareaField
        name="description"
        label="Description"
        hint="Optional. What this department is responsible for."
        maxLength={500}
        defaultValue={valueFor(state, 'description', department?.description ?? '')}
        errors={errorsFor(state, 'description')}
      />
      <SelectField
        name="parentDepartmentId"
        label="Parent department"
        hint={mode === 'edit' ? 'Choose a different parent to move this department and its sub-departments.' : undefined}
        defaultValue={valueFor(state, 'parentDepartmentId', parentDefault)}
        errors={errorsFor(state, 'parentDepartmentId')}
      >
        <option value="">None (top level)</option>
        {departmentOptions(departments, excluded).map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </SelectField>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          {mode === 'create' ? 'Create department' : 'Save changes'}
        </SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

export function DepartmentDialog({ trigger, ...props }: DepartmentDialogProps) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent title={props.mode === 'create' ? 'New department' : `Edit ${props.department?.name ?? 'department'}`}>
        {open ? <DepartmentForm {...props} onDone={close} /> : null}
      </DialogContent>
    </Dialog>
  );
}
