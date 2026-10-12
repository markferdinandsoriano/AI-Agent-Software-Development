'use client';

import { MoreHorizontal } from 'lucide-react';
import { startTransition, useActionState, useEffect, useRef, useState } from 'react';
import type { McpConnectionDetail } from '@aico/shared';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@aico/ui';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { setMcpConnectionEnabledAction, testMcpConnectionAction } from '@/lib/actions/integrations';
import { type ActionState, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { markAlreadyQueued } from './already-queued';
import { BoardTypeDialog, DeleteServerDialog, RenameDialog, ReplaceTokenDialog } from './connection-dialogs';
import { SignInAgain } from './sign-in-section';
import { STATUS_HEADING_ID } from './status-section';

export const TEST_BUTTON_ID = 'mcp-test-connection';
export const ENABLE_BUTTON_ID = 'mcp-enable';

function ErrorAlert({ state }: { state: ActionState }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === 'error') ref.current?.focus();
  }, [state]);
  return (
    <div ref={ref} role="alert" tabIndex={-1} className="empty:hidden w-full rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm outline-none">
      {state.status === 'error' ? state.message : null}
    </div>
  );
}

/** Enable (§6.2 and the More menu): focus then moves to Test connection (§6.4). */
export function EnableButton({ connectionId, name }: { connectionId: string; name: string }) {
  const [state, formAction, pending] = useActionState(setMcpConnectionEnabledAction, idleState);
  useEffect(() => {
    if (state.status !== 'success') return;
    announcePolite(`${name} enabled. Checking the connection…`);
    return focusWhenReady(TEST_BUTTON_ID);
  }, [state, name]);
  return (
    <form action={formAction} className="grid gap-2">
      <input type="hidden" name="connectionId" value={connectionId} />
      <input type="hidden" name="enabled" value="true" />
      <SubmitButton id={ENABLE_BUTTON_ID} variant="outline" size="sm" pending={pending} pendingLabel="Enabling…">
        Enable
      </SubmitButton>
      <ErrorAlert state={state} />
    </form>
  );
}

type OpenDialog = 'token' | 'rename' | 'boardType' | 'delete' | null;

/**
 * Header actions of a server (§6.4, M-8): Test connection and Replace token / Sign in again stay visible; Rename,
 * Change board type, Disable/Enable and Delete sit in More. A control the state forbids is replaced by a sentence.
 * Errors show in one alert under the actions, which takes focus.
 */
export function ConnectionActions({ connection, signInShown }: { connection: McpConnectionDetail; signInShown: boolean }) {
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const tokenRef = useRef<HTMLButtonElement>(null);
  const [testState, testAction, testing] = useActionState(testMcpConnectionAction, idleState);
  const [toggleState, toggleAction, toggling] = useActionState(setMcpConnectionEnabledAction, idleState);
  const [lastError, setLastError] = useState<ActionState>(idleState);
  const [seen, setSeen] = useState({ testState, toggleState });
  const disabled = connection.status === 'disabled';
  const status = useRef(connection.status);
  status.current = connection.status;
  const name = useRef(connection.name);
  name.current = connection.name;

  if (seen.testState !== testState || seen.toggleState !== toggleState) {
    const changed = seen.testState !== testState ? testState : toggleState;
    setSeen({ testState, toggleState });
    setLastError(changed.status === 'error' ? changed : idleState);
  }

  useEffect(() => {
    if (testState.status !== 'success') return;
    announcePolite('Checking the connection…');
    if (testState.data?.enqueued === 'false') markAlreadyQueued(`test:${connection.id}`, status.current);
  }, [testState, connection.id]);

  useEffect(() => {
    if (toggleState.status !== 'success') return;
    if (toggleState.data?.enabled === 'false') return focusWhenReady(ENABLE_BUTTON_ID);
    announcePolite(`${name.current} enabled. Checking the connection…`);
    return focusWhenReady(TEST_BUTTON_ID);
  }, [toggleState]);

  // Test connection disappears when the server is disabled elsewhere: don't leave focus on <body> (§14).
  const testWasFocused = useRef(false);
  useEffect(() => {
    if (disabled && testWasFocused.current) {
      testWasFocused.current = false;
      focusWhenReady(STATUS_HEADING_ID);
    }
  }, [disabled]);

  function toggleEnabled(enabled: boolean) {
    const data = new FormData();
    data.set('connectionId', connection.id);
    data.set('enabled', String(enabled));
    startTransition(() => toggleAction(data));
  }

  const returnToMore = () => moreRef.current?.focus();
  const showSignInAgain = connection.authType === 'oauth' && !disabled && !signInShown;

  return (
    <div className="grid w-full gap-2 sm:w-auto">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
        {disabled ? (
          <p className="self-center text-sm text-muted-foreground">Test connection: not available while disabled.</p>
        ) : (
          <form action={testAction}>
            <input type="hidden" name="connectionId" value={connection.id} />
            <SubmitButton
              id={TEST_BUTTON_ID}
              variant="outline"
              className="w-full sm:w-auto"
              pending={testing}
              pendingLabel="Checking…"
              onFocus={() => {
                testWasFocused.current = true;
              }}
              onBlur={() => {
                testWasFocused.current = false;
              }}
            >
              Test connection
            </SubmitButton>
          </form>
        )}
        {connection.authType === 'bearer' ? (
          <Button ref={tokenRef} variant="outline" className="w-full sm:w-auto" onClick={() => setDialog('token')}>
            Replace token…
          </Button>
        ) : null}
        {showSignInAgain ? <SignInAgain connectionId={connection.id} label="Sign in again" variant="outline" /> : null}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button ref={moreRef} variant="outline" className="w-full sm:w-auto" aria-label={`More actions for ${connection.name}`}>
              More
              <MoreHorizontal aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="py-2" onSelect={() => setDialog('rename')}>
              Rename…
            </DropdownMenuItem>
            <DropdownMenuItem className="py-2" onSelect={() => setDialog('boardType')}>
              Change board type…
            </DropdownMenuItem>
            <DropdownMenuItem className="py-2" disabled={toggling} onSelect={() => toggleEnabled(disabled)}>
              {toggling ? (disabled ? 'Enabling…' : 'Disabling…') : disabled ? 'Enable' : 'Disable'}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="py-2" onSelect={() => setDialog('delete')}>
              Delete…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ErrorAlert state={lastError} />
      {connection.authType === 'bearer' ? (
        <ReplaceTokenDialog
          connection={connection}
          open={dialog === 'token'}
          onOpenChange={(open) => setDialog(open ? 'token' : null)}
          returnFocus={() => tokenRef.current?.focus()}
        />
      ) : null}
      <RenameDialog connection={connection} open={dialog === 'rename'} onOpenChange={(open) => setDialog(open ? 'rename' : null)} returnFocus={returnToMore} />
      <BoardTypeDialog connection={connection} open={dialog === 'boardType'} onOpenChange={(open) => setDialog(open ? 'boardType' : null)} returnFocus={returnToMore} />
      <DeleteServerDialog connection={connection} open={dialog === 'delete'} onOpenChange={(open) => setDialog(open ? 'delete' : null)} returnFocus={returnToMore} />
    </div>
  );
}
