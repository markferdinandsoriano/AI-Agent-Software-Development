'use client';

import { useActionState, useId, useRef, useState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { connectGitHubAction, disconnectGitHubAction, verifyGitHubAction } from '@/lib/actions/github';
import { type ActionState, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { GITHUB_HEADING_ID } from '@/lib/github/format';
import { ConnectionFields } from './connect-form';
import { TokenSettings } from './token-settings';

const ACTION = 'w-full sm:w-auto';

/**
 * "Verify again" (ux §7.2 item 4): a read-only check without a dialog. The result is announced and focus stays on the
 * button; when the connection was already removed, focus moves to the "GitHub" heading.
 */
export function VerifyButton() {
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await verifyGitHubAction(previous, formData);
    if (result.status === 'success') announcePolite(result.message);
    if (result.status === 'error' && result.reason === 'stale') focusWhenReady(GITHUB_HEADING_ID);
    return result;
  }, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <SubmitButton variant="outline" pending={pending} pendingLabel="Checking with GitHub…" className={ACTION}>
        Verify again
      </SubmitButton>
    </ActionForm>
  );
}

/**
 * A dialog whose success closes it, announces, and moves focus to the "GitHub" heading (ux §11). The announcement is
 * made once the dialog has closed: while it is open the rest of the page is hidden from assistive technology.
 */
function useConnectionDialog(action: (previous: ActionState, formData: FormData) => Promise<ActionState>) {
  const [open, setOpen] = useState(false);
  const succeeded = useRef<string | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await action(previous, formData);
    if (result.status === 'success') {
      succeeded.current = result.message;
      setOpen(false);
    }
    return result;
  }, idleState);
  const onOpenChange = (next: boolean) => {
    if (next) succeeded.current = null;
    setOpen(next);
  };
  // The trigger can be replaced while the dialog is open (a revalidation re-renders the card): then Radix would return
  // focus to a detached button, leaving it on <body>. Fall back to the "GitHub" heading (QA D4).
  const triggerRef = useRef<HTMLButtonElement>(null);
  const onCloseAutoFocus = (event: Event) => {
    if (succeeded.current !== null) {
      event.preventDefault();
      announcePolite(succeeded.current);
      focusWhenReady(GITHUB_HEADING_ID);
      return;
    }
    // Focus the trigger ourselves (the current one, if it was re-rendered), or the heading when it is gone.
    event.preventDefault();
    focusWhenReady(() => (triggerRef.current?.isConnected ? triggerRef.current : document.getElementById(GITHUB_HEADING_ID)));
  };
  return { open, onOpenChange, onCloseAutoFocus, state, formAction, pending, triggerRef };
}

/** "Replace token…" (ux §8.5): the owner prefilled and editable, the token never prefilled. Initial focus: Token. */
export function ReplaceTokenDialog({ login }: { login: string }) {
  const dialog = useConnectionDialog(connectGitHubAction);
  return (
    <Dialog open={dialog.open} onOpenChange={dialog.onOpenChange}>
      <DialogTrigger asChild>
        <Button ref={dialog.triggerRef} variant="outline" className={ACTION}>
          Replace token…
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Replace the GitHub token?"
        description={`Paste a new fine-grained token for ${login} with the same settings (Settings → step 1). The current token keeps working until GitHub accepts the new one.`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.querySelector<HTMLElement>('[role="dialog"] [data-initial-focus="token"]')?.focus();
        }}
        onCloseAutoFocus={dialog.onCloseAutoFocus}
      >
        <ActionForm action={dialog.formAction} state={dialog.state} autoComplete="off">
          <input type="hidden" name="mode" value="replace" />
          <input type="hidden" name="currentOwner" value={login} />
          <ConnectionFields state={dialog.state} ownerDefault={login} ownerHint={`Changing it works only while no repository of this organization is under ${login}.`} />
          <details className="rounded-md border border-border px-3">
            <summary className="cursor-pointer py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Token settings to choose on GitHub
            </summary>
            <div className="pb-3">
              <TokenSettings />
            </div>
          </details>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep the current token</Button>
            </DialogClose>
            <SubmitButton pending={dialog.pending} pendingLabel="Checking with GitHub…">
              Replace token
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** "Disconnect…" (ux §8.6): destructive submit, initial focus on "Keep connected". */
export function DisconnectDialog({ login, affected }: { login: string; affected: number }) {
  const dialog = useConnectionDialog(disconnectGitHubAction);
  const dismissId = useId();
  const affectedText = affected > 0 ? ` ${affected} ${affected === 1 ? 'repository is' : 'repositories are'} affected.` : '';
  return (
    <Dialog open={dialog.open} onOpenChange={dialog.onOpenChange}>
      <DialogTrigger asChild>
        <Button ref={dialog.triggerRef} variant="outline" className={ACTION}>
          Disconnect…
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Disconnect GitHub (${login})?`}
        description={`The token is deleted from AI Company. Repositories stay on GitHub and stay listed here, but agents can’t work on ${login}’s repositories until GitHub is connected again: their runs fail with “GitHub isn’t connected”. New projects get repositories on the AI Company worker’s machine instead.${affectedText} To revoke the token itself, delete it on GitHub.`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(dismissId)?.focus();
        }}
        onCloseAutoFocus={dialog.onCloseAutoFocus}
      >
        <ActionForm action={dialog.formAction} state={dialog.state}>
          <DialogFooter>
            <DialogClose asChild>
              <Button id={dismissId} variant="outline">
                Keep connected
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={dialog.pending} pendingLabel="Disconnecting…">
              Disconnect
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
