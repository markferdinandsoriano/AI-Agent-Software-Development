import { type ComponentProps, type ReactNode, useId } from 'react';
import { errorsFor, type ActionState, valueFor } from '@/lib/actions/state';
import { Input, Label, Select, Textarea } from '@aico/ui';

interface ControlProps {
  id: string;
  name: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

interface FieldProps {
  name: string;
  label: string;
  hint?: ReactNode;
  errors?: string[] | undefined;
  required?: boolean | undefined;
  /** Ids of further static descriptions (for example a character counter), read after the hint and the error. */
  describedBy?: string | undefined;
  children: (props: ControlProps) => ReactNode;
}

export function Field({ name, label, hint, errors, required, describedBy: extra, children }: FieldProps) {
  const id = `${useId()}-${name}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = errors && errors.length > 0 ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId, extra].filter(Boolean).join(' ') || undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </Label>
      {children({ id, name, 'aria-invalid': errorId ? true : undefined, 'aria-describedby': describedBy })}
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {errorId ? (
        <p id={errorId} className="text-xs text-destructive">
          {errors?.join(' ')}
        </p>
      ) : null}
    </div>
  );
}

type Shared = { name: string; label: string; hint?: ReactNode; errors?: string[] | undefined; describedBy?: string | undefined };

export function TextField({ name, label, hint, errors, describedBy, ...props }: Shared & Omit<ComponentProps<'input'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors} required={props.required} describedBy={describedBy}>
      {(control) => <Input {...props} {...control} />}
    </Field>
  );
}

export function TextareaField({
  name,
  label,
  hint,
  errors,
  describedBy,
  ...props
}: Shared & Omit<ComponentProps<'textarea'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors} required={props.required} describedBy={describedBy}>
      {(control) => <Textarea {...props} {...control} />}
    </Field>
  );
}

export function SelectField({
  name,
  label,
  hint,
  errors,
  describedBy,
  children,
  ...props
}: Shared & Omit<ComponentProps<'select'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors} describedBy={describedBy}>
      {(control) => (
        <Select {...props} {...control}>
          {children}
        </Select>
      )}
    </Field>
  );
}

/** TextField wired to an ActionState: errors and the re-shown value come from the state. Never re-shows passwords. */
export function StateTextField({
  state,
  name,
  ...props
}: { state: ActionState; name: string; label: string; hint?: ReactNode } & Omit<ComponentProps<'input'>, 'id' | 'name' | 'defaultValue'>) {
  return (
    <TextField
      name={name}
      errors={errorsFor(state, name)}
      {...(props.type === 'password' ? {} : { defaultValue: valueFor(state, name) })}
      {...props}
    />
  );
}
