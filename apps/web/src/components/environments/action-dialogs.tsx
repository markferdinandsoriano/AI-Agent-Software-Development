'use client';

import { type ReactNode, useActionState, useId, useRef, useState } from 'react';
import { APPROVAL_REASON_MAX_LENGTH } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger, Label, Select } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { TextareaField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { cancelDeploymentAction, requestDeploymentAction } from '@/lib/actions/deployments';
import { type ActionState, errorsFor, idleState } from '@/lib/actions/state';
import { environmentLower, environmentWord } from '@/lib/environments/format';
import { focusWhenReady } from '@/lib/focus';

/**
 * Environment actions (Phase 6 ux §9.5): confirmation dialogs with a "Keep …" exit, the typed reason and the chosen
 * release kept while the page stays mounted, focus to the Current operation heading (detail) or the card heading (list)
 * after a request, and the dialog's form alert on error. None of the triggers is primary-coloured (V-14).
 */

export const OPERATION_HEADING_ID = 'operation-heading';
export const ENVIRONMENT_STATUS_HEADING_ID = 'environment-status-heading';
const count = new Intl.NumberFormat('en-US');

type ReasonMode = 'required' | 'optional' | 'none';

export interface TargetFields {
  /** Hidden fields naming the environment (`environmentId`, or `projectId` + `environmentName`) and the error copy context. */
  fields: Record<string, string>;
  /** Where focus goes after a request: the Current operation heading or the card's heading. */
  focusAfterId: string;
}

function ReasonField({ mode, environment, reason, onChange, errors, fieldId }: { mode: ReasonMode; environment: string; reason: string; onChange: (value: string) => void; errors: string[] | undefined; fieldId: string }) {
  if (mode === 'none') return null;
  const length = reason.trim().length;
  const tooLong = length > APPROVAL_REASON_MAX_LENGTH;
  const required = mode === 'required';
  const hint = required
    ? 'Recorded with the deployment and in the audit log. Owners and admins can read it; viewers can’t. Up to 1,000 characters.'
    : environment === 'staging'
      ? 'Optional. Recorded with the deployment.'
      : 'Optional. Recorded with the deployment.';
  return (
    <div className="grid gap-1">
      <TextareaField
        name="reason"
        label={required ? 'Reason' : 'Reason (optional)'}
        required={required}
        rows={3}
        value={reason}
        onChange={(event) => onChange(event.target.value)}
        data-reason-field={fieldId}
        describedBy={`${fieldId}-count`}
        hint={hint}
        errors={errors}
      />
      <p id={`${fieldId}-count`} className={`text-xs tabular-nums ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
        {count.format(length)} / 1,000 characters{tooLong ? ' — too long' : ''}
      </p>
    </div>
  );
}

interface RequestDialogProps extends TargetFields {
  triggerLabel: string;
  /** Read after the visible text (sr-only), so the name starts with what is seen (SC 2.5.3). */
  triggerContext: string;
  triggerClassName?: string;
  title: string;
  description?: string;
  action: 'deploy' | 'rollback' | 'stop' | 'start';
  environment: string;
  reasonMode: ReasonMode;
  dismissLabel: string;
  submitLabel: string | ((releaseId: string) => string);
  submitVariant?: 'primary' | 'destructive';
  pendingLabel: string;
  initialFocus: 'reason' | 'dismiss' | 'release';
  /** Extra fields before the reason (the release select, the environment radios). */
  renderFields?: (state: ActionState) => ReactNode;
  releaseId?: string;
}

/** The shared request dialog: one Server Action, one reason, focus rules (§9.5.5, §19). */
function RequestDialog(props: RequestDialogProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const succeeded = useRef(false);
  const fieldId = useId();
  const dismissId = `${fieldId}-dismiss`;
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await requestDeploymentAction(previous, formData);
    if (result.status === 'success') {
      succeeded.current = true;
      setOpen(false);
      setReason('');
      announcePolite(result.message);
    }
    return result;
  }, idleState);
  const submit = typeof props.submitLabel === 'function' ? props.submitLabel(props.releaseId ?? '') : props.submitLabel;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) succeeded.current = false;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className={props.triggerClassName ?? 'w-full sm:w-auto'}>
          {props.triggerLabel.replace(/…$/, '')}
          <span className="sr-only">: {props.triggerContext}</span>…
        </Button>
      </DialogTrigger>
      <DialogContent
        title={props.title}
        {...(props.description ? { description: props.description } : {})}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const target =
            props.initialFocus === 'release'
              ? document.querySelector<HTMLElement>('[role="dialog"] [data-release-select]')
              : props.initialFocus === 'reason'
                ? document.querySelector<HTMLElement>(`[data-reason-field="${fieldId}"]`)
                : document.getElementById(dismissId);
          (target ?? document.getElementById(dismissId))?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!succeeded.current) return;
          event.preventDefault();
          focusWhenReady(props.focusAfterId);
        }}
      >
        <ActionForm action={formAction} state={state}>
          {Object.entries(props.fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <input type="hidden" name="action" value={props.action} />
          {props.reasonMode === 'required' ? <p className="text-sm text-muted-foreground">Fields marked * are required.</p> : null}
          {props.renderFields?.(state)}
          <ReasonField mode={props.reasonMode} environment={props.environment} reason={reason} onChange={setReason} errors={errorsFor(state, 'reason')} fieldId={fieldId} />
          <DialogFooter>
            <DialogClose asChild>
              <Button id={dismissId} variant="outline">
                {props.dismissLabel}
              </Button>
            </DialogClose>
            <SubmitButton variant={props.submitVariant ?? 'primary'} pending={pending} pendingLabel={props.pendingLabel}>
              {submit}
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export interface ReleaseOption {
  id: string;
  tag: string;
  statusWord: string;
  date: string;
  commitShort: string;
  verdictWord: string | null;
  /** The environment serves it now ("(running now)"; not selectable for production, H5). */
  current: boolean;
}

interface DeployTarget {
  name: 'staging' | 'production';
  /** Null before the project's first deploy there (the request goes by project and name, A-41). */
  environmentId: string | null;
  options: ReleaseOption[];
  currentTag: string | null;
  /** Production "What happens" and staging notes (static, server-built). */
  notes: ReactNode;
}

/**
 * Deploy a release (§9.5.1): from the environment page (one target) or the release page (the release preselected and
 * an environment choice). The select has no default ("Choose a release"); the summary and the submit text follow the
 * choice without moving focus (SC 3.2.2).
 */
export function DeployDialog({
  projectId,
  projectName,
  targets,
  preselectedReleaseId,
  approverRole,
  focusAfterId,
  triggerLabel = 'Deploy a release…',
}: {
  projectId: string;
  projectName: string;
  targets: DeployTarget[];
  preselectedReleaseId?: string;
  approverRole: 'ADMIN' | 'OWNER';
  focusAfterId: string;
  triggerLabel?: string;
}) {
  const [targetName, setTargetName] = useState<DeployTarget['name']>(targets[0]?.name ?? 'staging');
  const target = targets.find((entry) => entry.name === targetName) ?? targets[0];
  const [releaseId, setReleaseId] = useState(preselectedReleaseId ?? '');
  const selectId = useId();
  const groupId = useId();
  if (!target) return null;
  const chosen = target.options.find((option) => option.id === releaseId);
  const fields: Record<string, string> = {
    projectId,
    environment: target.name,
    approverRole,
    tag: chosen?.tag ?? '',
    ...(target.environmentId ? { environmentId: target.environmentId } : { environmentName: target.name }),
  };
  const eligible = target.options.filter((option) => !(option.current && target.name === 'production'));
  const preselected = preselectedReleaseId !== undefined;
  const single = targets.length === 1;
  return (
    <RequestDialog
      triggerLabel={triggerLabel}
      triggerContext={preselected ? `${chosen?.tag ?? ''} of ${projectName}` : `${projectName} ${environmentLower(target.name)}`}
      title={`Deploy a release to ${projectName} ${environmentLower(target.name)}?`}
      action="deploy"
      environment={target.name}
      reasonMode={target.name === 'production' ? 'required' : 'optional'}
      dismissLabel={target.currentTag ? `Keep ${target.currentTag}` : 'Keep it empty'}
      submitLabel={chosen ? `Deploy ${chosen.tag}` : 'Deploy'}
      pendingLabel="Requesting…"
      initialFocus={preselected ? 'reason' : 'release'}
      fields={fields}
      focusAfterId={focusAfterId}
      releaseId={releaseId}
      renderFields={(state) => (
        <>
          {single ? (
            preselected ? <p className="text-sm">Environment: {environmentWord(target.name)}</p> : null
          ) : (
            <fieldset className="grid gap-2">
              <legend className="text-sm font-medium">Environment</legend>
              <div className="flex flex-wrap gap-4">
                {targets.map((entry) => (
                  <label key={entry.name} className="flex min-h-6 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name={`${groupId}-environment`}
                      value={entry.name}
                      checked={targetName === entry.name}
                      onChange={() => setTargetName(entry.name)}
                      className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    />
                    {environmentWord(entry.name)}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {eligible.length === 0 && !preselected ? (
            <p className="text-sm">No release of this project can be deployed here yet.</p>
          ) : preselected ? (
            <input type="hidden" name="releaseId" value={releaseId} />
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor={selectId}>
                Release<span aria-hidden="true"> *</span>
              </Label>
              <Select
                id={selectId}
                name="releaseId"
                required
                value={releaseId}
                onChange={(event) => setReleaseId(event.target.value)}
                data-release-select=""
                aria-invalid={errorsFor(state, 'releaseId') ? true : undefined}
                aria-describedby={errorsFor(state, 'releaseId') ? `${selectId}-error` : undefined}
              >
                <option value="">Choose a release</option>
                {target.options.map((option) => (
                  <option key={option.id} value={option.id} disabled={option.current && target.name === 'production'}>
                    {option.tag} · {option.statusWord} · {option.date}
                    {option.current ? ' (running now)' : ''}
                  </option>
                ))}
              </Select>
              {errorsFor(state, 'releaseId') ? (
                <p id={`${selectId}-error`} className="text-xs text-destructive">
                  {errorsFor(state, 'releaseId')?.join(' ')}
                </p>
              ) : null}
            </div>
          )}
          {chosen ? (
            <p className="text-sm text-muted-foreground">
              Commit <code className="font-mono text-xs">{chosen.commitShort}</code> · verdict {chosen.verdictWord ?? 'none yet'} · cut {chosen.date}
            </p>
          ) : null}
          {target.notes}
        </>
      )}
    />
  );
}

export function RollbackDialog({
  target,
  projectName,
  environment,
  currentTag,
  previousTag,
}: {
  target: TargetFields;
  projectName: string;
  environment: string;
  currentTag: string | null;
  previousTag: string;
}) {
  const current = currentTag ?? 'The current release';
  return (
    <RequestDialog
      {...target}
      fields={{ ...target.fields, tag: previousTag }}
      triggerLabel={`Roll back to ${previousTag}…`}
      triggerContext={`${projectName} ${environmentLower(environment)}`}
      title={`Roll back ${projectName} ${environmentLower(environment)} to ${previousTag}?`}
      description={`${current} stops serving; ${previousTag} is started again from its saved image, checked, and switched in. No approval is needed and a freeze doesn’t apply. Afterwards ${currentTag ?? 'the current release'} becomes the release you can roll back to.`}
      action="rollback"
      environment={environment}
      reasonMode={environment === 'production' ? 'optional' : 'none'}
      dismissLabel={currentTag ? `Keep ${currentTag}` : 'Keep it as it is'}
      submitLabel={`Roll back to ${previousTag}`}
      pendingLabel="Requesting…"
      initialFocus={environment === 'production' ? 'reason' : 'dismiss'}
    />
  );
}

export function StopDialog({ target, projectName, environment, currentTag }: { target: TargetFields; projectName: string; environment: string; currentTag: string | null }) {
  const tag = currentTag ?? 'Its release';
  const production = environment === 'production' ? ' Anyone using the production app loses it until it’s started.' : '';
  return (
    <RequestDialog
      {...target}
      fields={{ ...target.fields, tag: currentTag ?? '' }}
      triggerLabel="Stop…"
      triggerContext={`${projectName} ${environmentLower(environment)}`}
      title={`Stop ${projectName} ${environmentLower(environment)}?`}
      description={`The app stops answering: its address refuses connections until someone starts it. ${tag} and its image are kept, so Start brings it back. It frees an environment slot.${production}`}
      action="stop"
      environment={environment}
      reasonMode="optional"
      dismissLabel="Keep it running"
      submitLabel={`Stop ${environmentLower(environment)}`}
      submitVariant="destructive"
      pendingLabel="Stopping…"
      initialFocus="dismiss"
    />
  );
}

export function StartDialog({
  target,
  projectName,
  environment,
  currentTag,
  slots,
  waitNote,
}: {
  target: TargetFields;
  projectName: string;
  environment: string;
  currentTag: string | null;
  /** "({running} of {max} in use)" from the capacity formatter, or null when the page doesn't know. */
  slots: string | null;
  /** Production while frozen or outside a window: why it will wait. */
  waitNote: string | null;
}) {
  return (
    <RequestDialog
      {...target}
      fields={{ ...target.fields, tag: currentTag ?? '' }}
      triggerLabel="Start…"
      triggerContext={`${projectName} ${environmentLower(environment)}`}
      title={`Start ${projectName} ${environmentLower(environment)} again?`}
      description={`${currentTag ?? 'Its release'} is started from its saved image and checked before it serves. It takes an environment slot${slots ? ` ${slots}` : ''}.${waitNote ? ` ${waitNote}` : ''}`}
      action="start"
      environment={environment}
      reasonMode="optional"
      dismissLabel="Keep it stopped"
      submitLabel={`Start ${environmentLower(environment)}`}
      pendingLabel="Requesting…"
      initialFocus="dismiss"
    />
  );
}

/**
 * Cancel request (§9.5.6): no dialog; success moves focus to the Status heading. The accessible name starts with the
 * visible text (SC 2.5.3, V-30): "Cancel request: {subject}", e.g. "Cancel request: deploy v1.0.0-rc.1".
 */
export function CancelRequestButton({
  deploymentId,
  environmentId,
  projectId,
  subject,
  focusAfterId = ENVIRONMENT_STATUS_HEADING_ID,
}: {
  deploymentId: string;
  environmentId: string;
  projectId: string;
  /** What the request would do, lower case: "deploy v1.0.0-rc.1". */
  subject: string;
  focusAfterId?: string;
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await cancelDeploymentAction(previous, formData);
    if (result.status === 'success') {
      announcePolite(result.message);
      focusWhenReady(focusAfterId);
    } else setTimeout(() => container?.querySelector<HTMLElement>('[data-form-alert]')?.focus(), 0);
    return result;
  }, idleState);
  return (
    <div ref={setContainer} className="grid justify-items-start gap-2">
      <FormMessage state={state.status === 'error' ? state : idleState} />
      <form action={formAction}>
        <input type="hidden" name="deploymentId" value={deploymentId} />
        <input type="hidden" name="environmentId" value={environmentId} />
        <input type="hidden" name="projectId" value={projectId} />
        <SubmitButton variant="outline" pending={pending} pendingLabel="Cancelling…">
          Cancel request<span className="sr-only">: {subject}</span>
        </SubmitButton>
      </form>
    </div>
  );
}
