import type { ComponentProps, ReactNode } from 'react';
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
  children: (props: ControlProps) => ReactNode;
}

export function Field({ name, label, hint, errors, children }: FieldProps) {
  const id = `field-${name}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = errors && errors.length > 0 ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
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

type Shared = { name: string; label: string; hint?: ReactNode; errors?: string[] | undefined };

export function TextField({ name, label, hint, errors, ...props }: Shared & Omit<ComponentProps<'input'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors}>
      {(control) => <Input {...control} {...props} />}
    </Field>
  );
}

export function TextareaField({
  name,
  label,
  hint,
  errors,
  ...props
}: Shared & Omit<ComponentProps<'textarea'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors}>
      {(control) => <Textarea {...control} {...props} />}
    </Field>
  );
}

export function SelectField({
  name,
  label,
  hint,
  errors,
  children,
  ...props
}: Shared & Omit<ComponentProps<'select'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors}>
      {(control) => (
        <Select {...control} {...props}>
          {children}
        </Select>
      )}
    </Field>
  );
}
