import type { Department } from '@aico/shared';
import { SelectField } from '@/components/forms/field';
import { type ActionState, errorsFor, valueFor } from '@/lib/actions/state';
import { departmentOptions } from '@/lib/org-tree';

/** After a failed submit the entered value wins; otherwise `defaultValue` (the latest server value). */
export function DepartmentSelectField({ departments, state, defaultValue }: { departments: Department[]; state: ActionState; defaultValue: string }) {
  return (
    <SelectField name="departmentId" label="Department" defaultValue={valueFor(state, 'departmentId', defaultValue)} errors={errorsFor(state, 'departmentId')}>
      {departmentOptions(departments).map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </SelectField>
  );
}
