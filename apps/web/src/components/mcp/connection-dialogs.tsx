'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { BOARD_PROVIDERS, type BoardProvider, INTEGRATION_LIMITS, type McpConnectionDetail } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, Input, Label, Select } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field, StateTextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { changeBoardTypeAction, deleteMcpConnectionAction, renameMcpConnectionAction, replaceMcpTokenAction } from '@/lib/actions/integrations';
import { type ActionState, errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { importSupported, plural, providerLabel } from '@/lib/integrations/format';
import { STATUS_HEADING_ID } from './status-section';

export const BOARDS_HEADING_ID = 'boards-heading';

interface DialogProps {
  connection: McpConnectionDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where focus returns on dismiss: the trigger, or the More button for menu items (§6.7). */
  returnFocus: () => void;
}

/** Closes on success and runs `after` once; the caller's dismiss focus is skipped then. */
function useSuccess(state: ActionState, onOpenChange: (open: boolean) => void, after: (state: ActionState) => void) {
  const [seen, setSeen] = useState(state);
  const succeeded = useRef(false);
  if (seen !== state) {
    setSeen(state);
    if (state.status === 'success') {
      succeeded.current = true;
      onOpenChange(false);
    }
  }
  const latest = useRef(after);
  latest.current = after;
  useEffect(() => {
    if (state.status === 'success') latest.current(state);
  }, [state]);
  return succeeded;
}

function closeFocus(succeeded: { current: boolean }, returnFocus: () => void) {
  return (event: Event) => {
    event.preventDefault();
    if (succeeded.current) {
      succeeded.current = false;
      return;
    }
    returnFocus();
  };
}

/** §6.7.1 */
export function ReplaceTokenDialog({ connection, open, onOpenChange, returnFocus }: DialogProps) {
  const [state, formAction, pending] = useActionState(replaceMcpTokenAction, idleState);
  const succeeded = useSuccess(state, onOpenChange, (done) => {
    if (done.status === 'success') announcePolite(done.message);
    focusWhenReady(STATUS_HEADING_ID);
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={`Replace the token for ${connection.name}?`}
        description={`The new token is checked right away. The old one${connection.secretLast4 ? ` (ending in ${connection.secretLast4})` : ''} is discarded and can’t be recovered here.`}
        onCloseAutoFocus={closeFocus(succeeded, returnFocus)}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="connectionId" value={connection.id} />
          <StateTextField
            state={state}
            name="token"
            label="New API token"
            required
            type="password"
            autoComplete="off"
            spellCheck={false}
            minLength={INTEGRATION_LIMITS.tokenMin}
            maxLength={INTEGRATION_LIMITS.tokenMax}
            hint="Stored encrypted. After saving, only its last 4 characters are shown."
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep the current token</Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel="Replacing…">
              Replace token
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** §6.7.2: the field opens with its text selected. */
export function RenameDialog({ connection, open, onOpenChange, returnFocus }: DialogProps) {
  const [state, formAction, pending] = useActionState(renameMcpConnectionAction, idleState);
  const formRef = useRef<HTMLDivElement>(null);
  // Success focus is the More button too (§6.7.2), so closing always returns there.
  useSuccess(state, onOpenChange, (done) => {
    if (done.status === 'success') announcePolite(done.message);
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={formRef}
        title={`Rename ${connection.name}`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const input = formRef.current?.querySelector<HTMLInputElement>('input[name="name"]');
          input?.focus();
          input?.select();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <ActionForm action={formAction} state={state}>
          <p className="text-xs text-muted-foreground">Fields marked * are required.</p>
          <input type="hidden" name="connectionId" value={connection.id} />
          <Field
            name="name"
            label="Name"
            required
            errors={errorsFor(state, 'name')}
            hint="Shown in the sidebar pages and on imported projects. Up to 60 characters, unique in this organization. Projects already imported keep the name they were imported under."
          >
            {(control) => <Input {...control} defaultValue={valueFor(state, 'name', connection.name)} maxLength={INTEGRATION_LIMITS.connectionNameMax} autoComplete="off" />}
          </Field>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel="Saving…">
              Save name
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** §6.7.3: unsupported providers are listed but not selectable; the consequence updates without moving focus. */
export function BoardTypeDialog({ connection, open, onOpenChange, returnFocus }: DialogProps) {
  const [state, formAction, pending] = useActionState(changeBoardTypeAction, idleState);
  const [choice, setChoice] = useState<BoardProvider>(connection.boardProvider);
  const selectId = useId();
  const current = providerLabel(connection.boardProvider);
  const succeeded = useSuccess(state, onOpenChange, (done) => {
    const provider = done.status === 'success' ? done.data?.boardProvider : undefined;
    const label = provider && (BOARD_PROVIDERS as readonly string[]).includes(provider) ? providerLabel(provider as BoardProvider) : providerLabel(choice);
    announcePolite(provider === 'none' ? `Board type changed to ${label}.` : `Board type changed to ${label}. Looking for boards…`);
    focusWhenReady(BOARDS_HEADING_ID);
  });
  const boards = plural(connection.boardCount, 'board', 'boards');
  const consequence =
    choice === 'none'
      ? `Its ${boards} and their tasks are removed. No boards are read.`
      : `Its ${boards} and their tasks are removed from this platform and read again as ${providerLabel(choice)}. Projects already imported keep their task list.`;
  const errors = errorsFor(state, 'boardProvider');
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setChoice(connection.boardProvider);
        onOpenChange(next);
      }}
    >
      <DialogContent
        title={`Change the board type of ${connection.name}?`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(selectId)?.focus();
        }}
        onCloseAutoFocus={closeFocus(succeeded, returnFocus)}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="connectionId" value={connection.id} />
          <input type="hidden" name="providerLabel" value={providerLabel(choice)} />
          <div className="grid gap-1.5">
            <Label htmlFor={selectId}>Board type</Label>
            <Select
              id={selectId}
              name="boardProvider"
              value={choice}
              onChange={(event) => setChoice(event.target.value as BoardProvider)}
              aria-invalid={errors ? true : undefined}
              aria-describedby={`${selectId}-consequence${errors ? ` ${selectId}-error` : ''}`}
            >
              {(['clickup', 'linear', 'jira', 'github_issues', 'none'] as const).map((provider) => {
                const unsupported = provider !== 'none' && !importSupported(provider);
                return (
                  <option key={provider} value={provider} disabled={unsupported && provider !== connection.boardProvider}>
                    {providerLabel(provider)}
                    {provider === connection.boardProvider ? ' (current)' : ''}
                    {unsupported ? ' — import not yet supported' : ''}
                  </option>
                );
              })}
            </Select>
            {errors ? (
              <p id={`${selectId}-error`} className="text-xs text-destructive">
                {errors.join(' ')}
              </p>
            ) : null}
            <p id={`${selectId}-consequence`} className="text-sm">
              {consequence}
            </p>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep {current}</Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel="Changing…">
              Change board type
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** §6.7.4: typed-name confirmation; the submit stays enabled and a mismatch is a field error (M-16). */
export function DeleteServerDialog({ connection, open, onOpenChange, returnFocus }: DialogProps) {
  const [state, formAction, pending] = useActionState(deleteMcpConnectionAction, idleState);
  const contentRef = useRef<HTMLDivElement>(null);
  const where = connection.boardProvider === 'none' ? 'the server' : providerLabel(connection.boardProvider);
  const listId = `${useId()}-consequences`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        title={`Delete ${connection.name}?`}
        aria-describedby={`${listId}`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          contentRef.current?.querySelector<HTMLInputElement>('input[name="confirmName"]')?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <ul id={listId} className="grid list-disc gap-1 pl-5 text-sm text-muted-foreground">
          <li>
            Its stored credential, {plural(connection.toolCount, 'tool', 'tools')}, {plural(connection.boardCount, 'board', 'boards')} and their tasks are deleted from
            this platform.
          </li>
          <li>Projects imported from it are kept, and so is their list of imported tasks.</li>
          <li>Nothing changes on {where} itself.</li>
          <li>You can’t undo this. To use the server again, add it again.</li>
        </ul>
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="connectionId" value={connection.id} />
          <input type="hidden" name="name" value={connection.name} />
          <StateTextField
            state={state}
            name="confirmName"
            label="Type the server name to confirm"
            required
            autoComplete="off"
            hint={
              <>
                Type <span className="font-mono">{connection.name}</span> exactly.
              </>
            }
          />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep server</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Deleting…">
              Delete server
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
