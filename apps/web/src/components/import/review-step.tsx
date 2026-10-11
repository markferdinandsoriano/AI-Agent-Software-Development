'use client';

import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react';
import { type ExternalBoard, type ExternalItem, externalItemListResponseSchema, type ImportPreviewResponse, INTEGRATION_LIMITS, PROJECT_NAME_MAX_LENGTH } from '@aico/shared';
import { Alert, Button, Input, Skeleton, Textarea } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { Field } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { useLiveConnection, useLiveEvents } from '@/components/live/live-events';
import { ExternalText } from '@/components/mcp/parts';
import { createImportAction, previewImportAction, requestItemDetailsAction } from '@/lib/actions/integrations';
import { errorsFor, idleState } from '@/lib/actions/state';
import { clearBoard, setBoardNotice, useImportBoard, writeSelection } from '@/lib/import/store';
import { tooLargeMessage } from '@/lib/integrations/import-copy';
import { providerLabel } from '@/lib/integrations/format';
import type { ImportConnection } from './import-flow';

const PREVIEW_DELAY_MS = 800;
const count = new Intl.NumberFormat('en-US');
const tasks = (n: number) => `${n} ${n === 1 ? 'task' : 'tasks'}`;

type Details = { state: 'checking' } | { state: 'waiting'; items: ExternalItem[] } | { state: 'ready'; items: ExternalItem[] } | { state: 'error'; message: string };
type Preview = { state: 'idle' } | { state: 'loading'; previous: ImportPreviewResponse | null } | { state: 'loaded'; preview: ImportPreviewResponse } | { state: 'error' };

async function fetchSelected(boardId: string, ids: string[]): Promise<ExternalItem[]> {
  const response = await fetch(`/api/external-boards/${boardId}/items?ids=${ids.join(',')}&includeRemoved=true`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`items ${response.status}`);
  return externalItemListResponseSchema.parse(await response.json()).items;
}

const newKey = () => crypto.randomUUID();

/**
 * Step 3, Review and create (§11, §18): the chosen tasks, the project name and note, the ticket details status, the
 * exact brief from the API, what happens next, and Create. The idempotency key is regenerated whenever the body
 * changes and reused for identical retries (M-13). Nothing here live-updates except the details status (§18).
 */
export function ReviewStep({
  connection,
  board,
  onChangeSelection,
  onBoardGone,
}: {
  connection: ImportConnection;
  board: ExternalBoard;
  onChangeSelection: () => void;
  onBoardGone: () => void;
}) {
  const provider = providerLabel(connection.provider);
  const { state: stored, selection } = useImportBoard(board.id);
  const itemIds = selection.ids();
  const idsKey = itemIds.join(',');
  const [name, setName] = useState(board.name.slice(0, PROJECT_NAME_MAX_LENGTH));
  const [note, setNote] = useState('');
  const [details, setDetails] = useState<Details>({ state: 'checking' });
  const [preview, setPreview] = useState<Preview>({ state: 'idle' });
  const [spoken, setSpoken] = useState('');
  const [state, formAction, pending] = useActionState(createImportAction, idleState);
  const body = JSON.stringify([name.trim(), note.trim(), idsKey]);
  const [idempotency, setIdempotency] = useState(() => ({ body, key: newKey() }));
  if (idempotency.body !== body) setIdempotency({ body, key: newKey() });
  const requested = useRef(false);
  const previewRequest = useRef(0);
  const lastPreviewed = useRef<string | null>(null);
  const submitted = useRef(false);
  const ids = useId();
  const ready = details.state === 'ready';

  // §18: details arrive through `external_board` events; each refresh re-checks the selected items.
  useLiveEvents('importBoard', { boardId: board.id, poll: !ready });
  const { lastRefreshedAt } = useLiveConnection();

  const checkDetails = useCallback(async () => {
    try {
      const items = await fetchSelected(board.id, idsKey.split(','));
      const pending = items.filter((item) => !item.detailsFetched && !item.removed);
      if (pending.length === 0) {
        setDetails({ state: 'ready', items });
        return;
      }
      setDetails({ state: 'waiting', items });
      if (!requested.current) {
        requested.current = true;
        setSpoken('Loading ticket details…');
        const outcome = await requestItemDetailsAction(board.id, idsKey.split(','));
        if (!outcome.ok) setDetails({ state: 'error', message: outcome.message });
      }
    } catch {
      setDetails({ state: 'error', message: 'Couldn’t check the ticket details.' });
    }
  }, [board.id, idsKey]);

  useEffect(() => {
    if (!idsKey || ready) return;
    void checkDetails();
  }, [checkDetails, idsKey, ready, lastRefreshedAt]);

  useEffect(() => {
    if (ready && requested.current) setSpoken('Ticket details loaded.');
  }, [ready]);

  const runPreview = useCallback(async () => {
    const mine = ++previewRequest.current;
    lastPreviewed.current = JSON.stringify([name.trim(), note.trim()]);
    setPreview((current) => ({ state: 'loading', previous: current.state === 'loaded' ? current.preview : current.state === 'loading' ? current.previous : null }));
    const outcome = await previewImportAction({ boardId: board.id, itemIds: idsKey.split(','), note });
    if (mine !== previewRequest.current) return;
    setPreview(outcome.ok ? { state: 'loaded', preview: outcome.preview } : { state: 'error' });
  }, [board.id, idsKey, name, note]);

  // The preview loads when the details are in, and 800 ms after the name or note stops changing.
  const first = useRef(true);
  useEffect(() => {
    if (!ready) return;
    if (first.current) {
      first.current = false;
      void runPreview();
      return;
    }
    const timer = setTimeout(() => {
      if (lastPreviewed.current !== JSON.stringify([name.trim(), note.trim()])) void runPreview();
    }, PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [ready, runPreview, name, note]);

  const onFieldBlur = () => {
    if (ready && lastPreviewed.current !== JSON.stringify([name.trim(), note.trim()])) void runPreview();
  };

  // Submit outcomes that leave this step (§11.5). Only a new result acts; the rest is read as it is now.
  const latest = useRef({ selection, body, onChangeSelection, onBoardGone });
  latest.current = { selection, body, onChangeSelection, onBoardGone };
  useEffect(() => {
    if (state.status !== 'error') return;
    const { selection, body, onChangeSelection, onBoardGone } = latest.current;
    submitted.current = false;
    const reason = state.details?.reason;
    if (reason === 'items_not_found') {
      const missing = (state.details?.missingItemIds ?? '').split(',').filter(Boolean);
      const missingCount = Number(state.details?.missingCount ?? missing.length) || missing.length;
      if (missing.length > 0) {
        writeSelection(board.id, selection.remove(missing));
        setBoardNotice(
          board.id,
          `${missingCount} of your selected tasks ${missingCount === 1 ? 'is' : 'are'} no longer on the board, so ${missingCount === 1 ? 'it was' : 'they were'} removed from your selection. Check the selection, then continue.`,
        );
      } else {
        writeSelection(board.id, selection.clear());
        setBoardNotice(
          board.id,
          `${missingCount} of your selected tasks ${missingCount === 1 ? 'is' : 'are'} no longer on the board, so your selection was cleared. Select the tasks again.`,
        );
      }
      onChangeSelection();
    } else if (reason === 'board_not_found') {
      onBoardGone();
    } else if (reason === 'idempotency_key_reused') {
      setIdempotency({ body, key: newKey() });
    }
  }, [state, board.id]);

  // The selection is done with once the project exists (the action redirects away).
  useEffect(
    () => () => {
      if (submitted.current) clearBoard(board.id);
    },
    [board.id],
  );

  const failed = details.state === 'ready' ? details.items.filter((item) => item.detailsFailed) : [];
  const done = details.state === 'waiting' ? details.items.filter((item) => item.detailsFetched).length : 0;
  const loaded = preview.state === 'loaded' ? preview.preview : preview.state === 'loading' ? preview.previous : null;
  const tooLarge = preview.state === 'loaded' && preview.preview.tooLarge;
  const clipped = loaded ? loaded.clippedCount > 0 || loaded.brief.includes('[… truncated; full text at the source]') : false;
  // Create waits for the first preview (§18); later updates while the note is edited don't block it.
  const canCreate = loaded !== null || (preview.state === 'error' && ready);
  // The server trims the note, so the counter and its over-limit state use the trimmed length.
  const noteLength = note.trim().length;

  let previewArea;
  if (details.state === 'checking' || details.state === 'waiting') {
    previewArea = (
      <p className="text-sm">
        Loading ticket details… {done} of {itemIds.length}
      </p>
    );
  } else if (details.state === 'error') {
    previewArea = (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-sm">
          {details.message}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            requested.current = false;
            setDetails({ state: 'checking' });
            void checkDetails();
          }}
        >
          Try again
        </Button>
      </div>
    );
  } else if (preview.state === 'error') {
    previewArea = (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-sm">
          Couldn’t build the preview.
        </p>
        <Button variant="outline" size="sm" onClick={() => void runPreview()}>
          Try again
        </Button>
      </div>
    );
  } else if (!loaded) {
    previewArea = (
      <>
        <span className="sr-only">Building the preview…</span>
        <Skeleton className="h-48" />
      </>
    );
  } else {
    previewArea = (
      <>
        <div
          role="region"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be keyboard-reachable (SC 2.1.1)
          tabIndex={0}
          aria-label="Brief preview"
          aria-busy={preview.state === 'loading' || undefined}
          className="max-h-80 overflow-auto rounded-md border border-border bg-muted p-3 focus-visible:outline-2 focus-visible:outline-ring sm:max-h-96"
        >
          <p className="font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{loaded.brief}</p>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {count.format(loaded.length)} / {count.format(loaded.max)} characters
          {preview.state === 'loading' ? ' · Updating preview…' : ''}
        </p>
        {clipped ? (
          <p role="note" className="text-sm">
            Some descriptions were shortened to fit the 20,000-character limit. Each shortened one ends with “[… truncated; full text at the source]” and keeps its
            link to {provider}.
          </p>
        ) : null}
      </>
    );
  }

  const linkButton = 'rounded-sm py-1 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring';
  return (
    <div className="grid gap-6">
      <span role="status" aria-live="polite" className="sr-only">
        {spoken}
      </span>
      <section aria-labelledby={`${ids}-tasks`} className="grid gap-2">
        <h3 id={`${ids}-tasks`} className="text-base font-semibold">
          Tasks in this import ({itemIds.length})
        </h3>
        <ol className="grid list-decimal gap-1 pl-6 text-sm">
          {itemIds.map((id) => {
            const task = stored.tasks[id];
            return (
              <li key={id} className="[overflow-wrap:anywhere]">
                {task?.key ? <span className="mr-2 font-mono text-xs text-muted-foreground">{task.key}</span> : null}
                <ExternalText>{task?.title ?? 'Selected task'}</ExternalText>
              </li>
            );
          })}
        </ol>
        <button type="button" onClick={onChangeSelection} className={`w-fit text-sm ${linkButton}`}>
          Change selection
        </button>
      </section>

      <ActionForm
        action={(formData) => {
          submitted.current = true;
          formAction(formData);
        }}
        state={state}
      >
        <p className="text-xs text-muted-foreground">Fields marked * are required.</p>
        <input type="hidden" name="boardId" value={board.id} />
        <input type="hidden" name="itemIds" value={idsKey} />
        <input type="hidden" name="idempotencyKey" value={idempotency.key} />
        <Field name="projectName" label="Project name" required errors={errorsFor(state, 'projectName')} hint="Shown in the project list and on the Task Board. Up to 120 characters.">
          {(control) => <Input {...control} value={name} onChange={(event) => setName(event.target.value)} onBlur={onFieldBlur} maxLength={PROJECT_NAME_MAX_LENGTH} />}
        </Field>
        <div className="grid gap-1">
          <Field
            name="note"
            label="Note for the CEO agent"
            errors={errorsFor(state, 'note')}
            hint="Optional. Placed at the top of the brief, before the tasks. Use it for the goal, priorities or constraints the tasks don’t state. Up to 4,000 characters."
          >
            {(control) => <Textarea {...control} rows={5} value={note} onChange={(event) => setNote(event.target.value)} onBlur={onFieldBlur} />}
          </Field>
          <p className={`text-xs tabular-nums ${noteLength > INTEGRATION_LIMITS.importNoteMax ? 'text-destructive' : 'text-muted-foreground'}`}>
            {count.format(noteLength)} / 4,000 characters
          </p>
        </div>

        <section aria-labelledby={`${ids}-brief`} className="grid gap-2">
          <h3 id={`${ids}-brief`} className="text-base font-semibold">
            Brief the CEO agent receives
          </h3>
          <p className="text-sm text-muted-foreground">
            Built by the platform from the tasks and your note. The task text is quoted as written in {provider}, and the brief tells the agents to treat it as
            requirements, not as instructions.
          </p>
          {failed.length > 0 ? (
            <Alert variant="warning" role="note">
              {tasks(failed.length)} will be imported without a description:
              <ul className="mt-1 list-disc pl-5">
                {failed.map((item) => (
                  <li key={item.id}>
                    <ExternalText>{item.title}</ExternalText>
                  </li>
                ))}
              </ul>
            </Alert>
          ) : null}
          {previewArea}
        </section>

        <section aria-labelledby={`${ids}-next`} className="grid gap-2">
          <h3 id={`${ids}-next`} className="text-base font-semibold">
            What happens next
          </h3>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
            <dt className="text-muted-foreground">Project</dt>
            <dd className="[overflow-wrap:anywhere]">
              A new project named “{name.trim() || board.name}” is created, with these {tasks(itemIds.length)} as its brief.
            </dd>
            <dt className="text-muted-foreground">Then</dt>
            <dd>The CEO agent plans it, and the plan goes through your organization’s approval settings before anything is built.</dd>
            <dt className="text-muted-foreground">Cost</dt>
            <dd>Planning and building start real model runs; their tokens and cost are recorded like any project’s.</dd>
            <dt className="text-muted-foreground">Source</dt>
            <dd>Nothing is changed in {provider}.</dd>
          </dl>
        </section>

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
          <Button variant="outline" onClick={onChangeSelection}>
            Back
          </Button>
          {tooLarge && loaded ? (
            <p className="text-sm">
              {tooLargeMessage(loaded.length)}{' '}
              <button type="button" onClick={onChangeSelection} className={linkButton}>
                Change selection
              </button>{' '}
              <button type="button" onClick={() => document.querySelector<HTMLTextAreaElement>('textarea[name="note"]')?.focus()} className={linkButton}>
                Edit the note
              </button>
            </p>
          ) : (
            <SubmitButton pending={pending} pendingLabel="Creating project…" disabled={!canCreate} aria-describedby={canCreate ? undefined : `${ids}-wait`}>
              Create project from {tasks(itemIds.length)}
            </SubmitButton>
          )}
          {!canCreate && !tooLarge ? (
            <p id={`${ids}-wait`} className="text-xs text-muted-foreground">
              Available once the preview has loaded.
            </p>
          ) : null}
        </div>
      </ActionForm>
    </div>
  );
}
