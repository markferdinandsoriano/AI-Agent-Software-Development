'use client';

import { useActionState, useId, useRef, useState } from 'react';
import { MAX_RELEASE_WINDOWS, type ReleasePolicyDto, type ReleaseWindow, type Weekday, WEEKDAYS } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger, Input, Label, Select, Switch } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field, TextareaField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { withSuccessToast } from '@/components/org/toast-action';
import { useTimeZone } from '@/components/releases/local-time';
import { freezeAction, liftFreezeAction, saveReleasePolicyAction, saveWindowsAction } from '@/lib/actions/release-settings';
import { type ActionState, errorsFor, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { DAY_FULL, dayWord, localWindowHint } from '@/lib/releases/windows';

export const FREEZE_HEADING_ID = 'freeze-heading';
const count = new Intl.NumberFormat('en-US');
const RADIO = 'size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

// Freeze (§14.3) ---------------------------------------------------------------------------------------------------

/** The owner freezes production deploys with a reason: one field and one button, no dialog (reversible). */
export function FreezeForm() {
  const [reason, setReason] = useState('');
  const fieldId = useId();
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await freezeAction(previous, formData);
    if (result.status === 'success') {
      announcePolite(result.message);
      focusWhenReady(FREEZE_HEADING_ID);
    }
    return result;
  }, idleState);
  const length = reason.trim().length;
  const tooLong = length > 300;
  return (
    <ActionForm action={formAction} state={state}>
      <div className="grid gap-1">
        <TextareaField
          name="reason"
          label="Reason"
          required
          rows={2}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          describedBy={`${fieldId}-count`}
          hint="Shown to every member on the Environments page and on production approvals. Up to 300 characters."
          errors={errorsFor(state, 'reason')}
        />
        <p id={`${fieldId}-count`} className={`text-xs tabular-nums ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
          {count.format(length)} / 300 characters{tooLong ? ' — too long' : ''}
        </p>
      </div>
      <div>
        <SubmitButton variant="outline" pending={pending} pendingLabel="Freezing…">
          Freeze production deploys
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

/** Lift the freeze…: a confirmation, because waiting production deploys start at once. */
export function LiftFreezeDialog({ windowsSet }: { windowsSet: boolean }) {
  const [open, setOpen] = useState(false);
  const succeeded = useRef(false);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await liftFreezeAction(previous, formData);
    if (result.status === 'success') {
      succeeded.current = true;
      setOpen(false);
      announcePolite(result.message);
    }
    return result;
  }, idleState);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) succeeded.current = false;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full sm:w-auto">
          Lift the freeze…
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Lift the freeze?"
        description={`Production deploys that were waiting start now${windowsSet ? ', inside the next deploy window when windows are set' : ''}. Releases waiting for a decision still wait for it.`}
        onCloseAutoFocus={(event) => {
          if (!succeeded.current) return;
          event.preventDefault();
          focusWhenReady(FREEZE_HEADING_ID);
        }}
      >
        <ActionForm action={formAction} state={state}>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep frozen</Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel="Lifting…">
              Lift the freeze
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

// Releases and production (§14.4) ----------------------------------------------------------------------------------

const policyAction = withSuccessToast(saveReleasePolicyAction);

export const APPROVAL_OPTIONS = [
  {
    value: 'risk_accepted',
    label: 'When a risk was accepted (recommended)',
    hint: 'Production waits for a decision only when the release includes accepted or won’t-fix defects, or blocking release defects are still open. Releases without either go to production automatically.',
  },
  { value: 'always', label: 'Always', hint: 'Every release waits for a decision before production.' },
  {
    value: 'never',
    label: 'Only when blocking defects are open',
    hint: 'Releases go to production automatically even when risks were accepted earlier. Open blocking release defects always need a decision.',
  },
] as const;

export const FIX_ROUND_OPTIONS = [
  { value: '0', label: '0 — a failed release comes straight to you' },
  { value: '1', label: '1 (recommended)' },
  { value: '2', label: '2' },
] as const;

type SwitchKey = 'enabled' | 'separationOfDuties' | 'securityReview' | 'qaVerification';

function PolicySwitch({ name, label, hint, off, on, onToggle, errors, extra }: { name: SwitchKey; label: string; hint: string; off?: string; on: boolean; onToggle: () => void; errors?: string[] | undefined; extra?: string | null }) {
  const id = useId();
  const errorId = errors ? `${id}-error` : undefined;
  // The consequence line that applies now (off, or on with an extra) is part of the switch's description.
  const consequenceId = (!on && off) || (on && extra) ? `${id}-consequence` : undefined;
  return (
    <div className="grid gap-1.5">
      <div className="flex flex-wrap items-center gap-3">
        <input type="hidden" name={name} value={on ? 'on' : 'off'} />
        <Switch id={id} checked={on} onClick={onToggle} aria-describedby={[`${id}-hint`, consequenceId, errorId].filter(Boolean).join(' ')} aria-invalid={errors ? true : undefined} />
        <Label htmlFor={id}>{label}</Label>
      </div>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
      {!on && off ? (
        <p id={consequenceId} className="text-xs text-foreground">
          {off}
        </p>
      ) : null}
      {on && extra ? (
        <p id={consequenceId} className="text-xs text-foreground">
          {extra}
        </p>
      ) : null}
      {errors ? (
        <p id={errorId} className="text-xs text-destructive">
          {errors.join(' ')}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The owner's release policy form (§14.4): four groups, native radios for the approval mode (three choices whose
 * difference is the explanation, H6), native selects, switches with off-lines. The freeze and windows keep their own
 * forms (V-21); the action merges this part into the stored policy.
 */
export function ReleasePolicyForm({ policy, singleApprover }: { policy: ReleasePolicyDto; singleApprover: boolean }) {
  const [state, formAction, pending] = useActionState(policyAction, idleState);
  const [switches, setSwitches] = useState<Record<SwitchKey, boolean>>({
    enabled: policy.enabled,
    separationOfDuties: policy.separationOfDuties,
    securityReview: policy.securityReview,
    qaVerification: policy.qaVerification,
  });
  const [mode, setMode] = useState<string>(policy.productionApproval);
  const [approver, setApprover] = useState<string>(policy.approverRole);
  const [rounds, setRounds] = useState<string>(String(policy.maxFixRounds));
  const groupId = useId();
  const toggle = (key: SwitchKey) => () => setSwitches((current) => ({ ...current, [key]: !current[key] }));
  const modeErrors = errorsFor(state, 'productionApproval');
  return (
    <ActionForm action={formAction} state={state}>
      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-semibold">Releases</legend>
        <PolicySwitch
          name="enabled"
          label="Release projects when their work is done"
          hint="When every engineering task has merged, the system cuts a release from the project’s target branch, verifies it on staging and promotes it to production under the rules below."
          off="Projects finish when their pull requests merge; nothing is deployed. Projects already releasing finish without a release."
          on={switches.enabled}
          onToggle={toggle('enabled')}
        />
      </fieldset>
      <fieldset className="grid gap-3" aria-describedby={modeErrors ? `${groupId}-error` : undefined}>
        <legend className="mb-2 text-base font-semibold">Production approval</legend>
        {APPROVAL_OPTIONS.map((option) => (
          <div key={option.value} className="grid gap-0.5">
            <label className="flex min-h-6 items-center gap-2 text-sm font-medium">
              <input
                type="radio"
                name="productionApproval"
                value={option.value}
                checked={mode === option.value}
                onChange={() => setMode(option.value)}
                aria-describedby={`${groupId}-${option.value}`}
                className={RADIO}
              />
              {option.label}
            </label>
            <p id={`${groupId}-${option.value}`} className="pl-6 text-xs text-muted-foreground">
              {option.hint}
            </p>
          </div>
        ))}
        {modeErrors ? (
          <p id={`${groupId}-error`} className="text-xs text-destructive">
            {modeErrors.join(' ')}
          </p>
        ) : null}
      </fieldset>
      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-semibold">Who decides</legend>
        <Field
          name="approverRole"
          label="Approve production releases"
          hint="The same people can request production deploys. Roll back, stop and start stay open to owners and admins."
          errors={errorsFor(state, 'approverRole')}
        >
          {(control) => (
            <Select {...control} value={approver} onChange={(event) => setApprover(event.target.value)} className="w-full sm:w-64">
              <option value="ADMIN">Owners and admins</option>
              <option value="OWNER">Owners only</option>
            </Select>
          )}
        </Field>
        <PolicySwitch
          name="separationOfDuties"
          label="Separation of duties"
          hint="The approver can’t be someone who accepted a risk included in the release, or who requested the deployment. Needs at least two members who can approve."
          on={switches.separationOfDuties}
          onToggle={toggle('separationOfDuties')}
          errors={errorsFor(state, 'separationOfDuties')}
          extra={singleApprover ? 'Only one member can approve now; see the note below.' : null}
        />
      </fieldset>
      <fieldset className="grid gap-4">
        <legend className="mb-2 text-base font-semibold">Verification on staging</legend>
        <PolicySwitch
          name="securityReview"
          label="Security release review"
          hint="A Security agent reviews the whole app at the release commit. Each review is a model run on your AI subscription."
          off="Releases reach production without a security review of the whole app."
          on={switches.securityReview}
          onToggle={toggle('securityReview')}
        />
        <PolicySwitch
          name="qaVerification"
          label="QA release verification"
          hint="A QA agent checks every must-have requirement and story against the code, tests and smoke results. Each review is a model run on your AI subscription."
          off="Releases reach production without checking the requirements."
          on={switches.qaVerification}
          onToggle={toggle('qaVerification')}
        />
        <Field
          name="maxFixRounds"
          label="Fix rounds per release"
          hint="How many times the system turns blocking release defects into fix tasks and cuts a new candidate. Each round adds coding runs, their reviews and two release reviews."
          errors={errorsFor(state, 'maxFixRounds')}
        >
          {(control) => (
            <Select {...control} value={rounds} onChange={(event) => setRounds(event.target.value)} className="w-full sm:w-64">
              {FIX_ROUND_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <p className="text-sm text-muted-foreground">Health checks, platform checks and smoke tests always run on staging. They can’t be turned off.</p>
      </fieldset>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save release policy
        </SubmitButton>
      </div>
    </ActionForm>
  );
}

// Deploy windows (§14.5) -------------------------------------------------------------------------------------------

const windowsAction = withSuccessToast(saveWindowsAction);

interface Row {
  key: number;
  days: Weekday[];
  start: string;
  end: string;
}

function WindowRow({ row, index, state, zone, onChange, onRemove }: { row: Row; index: number; state: ActionState; zone: string | null; onChange: (next: Row) => void; onRemove: () => void }) {
  const id = useId();
  const n = index + 1;
  const dayErrors = errorsFor(state, `windows.${index}.days`);
  const hint = zone ? localWindowHint({ days: row.days, start: row.start, end: row.end } as ReleaseWindow, zone) : null;
  return (
    <li>
      <fieldset className="grid gap-3 rounded-md border border-border p-3" data-window-row={row.key}>
        <legend className="px-1 text-sm font-semibold">Window {n}</legend>
        <fieldset className="grid gap-1" aria-describedby={dayErrors ? `${id}-days-error` : undefined}>
          <legend className="text-sm font-medium">
            Days<span aria-hidden="true"> *</span>
          </legend>
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {WEEKDAYS.map((day) => (
              <label key={day} className="flex min-h-6 items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  name={`windows.${index}.days`}
                  value={day}
                  checked={row.days.includes(day)}
                  aria-invalid={dayErrors ? true : undefined}
                  data-first-day={day === 'mon' ? 'true' : undefined}
                  onChange={(event) => onChange({ ...row, days: event.target.checked ? [...row.days, day] : row.days.filter((d) => d !== day) })}
                  className={RADIO}
                />
                <span aria-hidden="true">{dayWord(day)}</span>
                <span className="sr-only">{DAY_FULL[day]}</span>
              </label>
            ))}
          </div>
          {dayErrors ? (
            <p id={`${id}-days-error`} className="text-xs text-destructive">
              {dayErrors.join(' ')}
            </p>
          ) : null}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-[repeat(2,9rem)]">
          <Field name={`windows.${index}.start`} label="Start (UTC)" required errors={errorsFor(state, `windows.${index}.start`)}>
            {(control) => <Input {...control} type="time" step={60} value={row.start} onChange={(event) => onChange({ ...row, start: event.target.value })} />}
          </Field>
          <Field name={`windows.${index}.end`} label="End (UTC)" required errors={errorsFor(state, `windows.${index}.end`)}>
            {(control) => <Input {...control} type="time" step={60} value={row.end} onChange={(event) => onChange({ ...row, end: event.target.value })} />}
          </Field>
        </div>
        {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
        <div>
          <Button type="button" variant="ghost" onClick={onRemove} aria-label={`Remove window ${n}`}>
            Remove
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

/**
 * Deploy windows (§14.5): rows of days and UTC times with the reader's local time beside them; add and remove move
 * focus to the row's Monday box (or "Add a window") and are announced; typed values of other rows survive.
 */
export function WindowsForm({ windows }: { windows: readonly ReleaseWindow[] }) {
  const [state, formAction, pending] = useActionState(windowsAction, idleState);
  const next = useRef(windows.length);
  const [rows, setRows] = useState<Row[]>(() => windows.map((window, key) => ({ key, days: [...window.days], start: window.start, end: window.end })));
  const zone = useTimeZone();
  const addRef = useRef<HTMLButtonElement>(null);
  const focusRow = (key: number) =>
    focusWhenReady(() => document.querySelector<HTMLElement>(`[data-window-row="${key}"] [data-first-day="true"]`));
  const add = () => {
    const key = next.current++;
    setRows((current) => [...current, { key, days: [], start: '22:00', end: '02:00' }]);
    announcePolite(`Window ${rows.length + 1} added.`);
    focusRow(key);
  };
  const remove = (index: number) => {
    const after = rows[index + 1] ?? rows[index - 1];
    setRows((current) => current.filter((_, i) => i !== index));
    announcePolite(`Window ${index + 1} removed. ${rows.length - 1} left.`);
    if (after) focusRow(after.key);
    else focusWhenReady(() => addRef.current);
  };
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="windowCount" value={rows.length} />
      {rows.length === 0 ? <p className="text-sm">No windows: production deploys may start at any time.</p> : null}
      {rows.length > 0 ? (
        <ol aria-label="Deploy windows" className="grid gap-3">
          {rows.map((row, index) => (
            <WindowRow
              key={row.key}
              row={row}
              index={index}
              state={state}
              zone={zone}
              onChange={(changed) => setRows((current) => current.map((r) => (r.key === row.key ? changed : r)))}
              onRemove={() => remove(index)}
            />
          ))}
        </ol>
      ) : null}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {rows.length >= MAX_RELEASE_WINDOWS ? (
          <p className="text-sm text-muted-foreground">At most {MAX_RELEASE_WINDOWS} windows.</p>
        ) : (
          <Button ref={addRef} type="button" variant="outline" onClick={add}>
            Add a window
          </Button>
        )}
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save deploy windows
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
