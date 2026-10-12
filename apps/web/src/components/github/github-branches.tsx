'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { useActionState, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { githubPageCursorSchema, type RepositoryGitHubBranch, repositoryGitHubBranchListResponseSchema } from '@aico/shared';
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTrigger,
  Input,
  Label,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
} from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { FocusRescue } from '@/components/forms/focus-rescue';
import { useFieldErrors } from '@/components/forms/use-field-errors';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { createBranchAction, setTargetBranchAction } from '@/lib/actions/github';
import { type ActionState, idleState } from '@/lib/actions/state';
import type { ApiError } from '@/lib/api/request';
import { focusWhenReady } from '@/lib/focus';
import { readJson } from '@/lib/github/client-read';
import { errorDetails, formatRetry, githubReadErrorText, INTEGRATIONS_PATH, isConnectionError } from '@/lib/github/format';
import { shortSha } from '@/lib/repositories/format';
import { REPOSITORY_STATUS_ID } from './repository-actions';

export const GITHUB_BRANCHES_HEADING_ID = 'github-branches-heading';
const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
const LINK = 'inline-block py-1 underline underline-offset-4';
const RADIO = 'size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
const TABLET_UP = 'hidden sm:table-cell';

type Load = { status: 'loading' } | { status: 'error'; error: ApiError } | { status: 'ready'; items: RepositoryGitHubBranch[]; nextCursor: string | null };

export interface GitHubBranchesProps {
  repositoryId: string;
  repositoryName: string;
  /** The current target, from the page (live): the "Target" word follows it without refetching GitHub (G-10). */
  targetBranch: string;
  /** False while a linked repository's check hasn't passed: its target isn't protected yet (QA D3). */
  targetProtected?: boolean;
  githubOwner: string | null;
  manage: boolean;
  /** "Set as agent base: not available while …" (§6.5), or null when rows carry the action. */
  unavailableLine: string | null;
  /** "New branch…" is offered (ready or failed, connection usable). */
  canCreate: boolean;
}

/** The words of a branch row (§6.5): Target, Default, Protected (with who protected it where known). */
function BranchWords({ branch, target, targetProtected }: { branch: RepositoryGitHubBranch; target: boolean; targetProtected: boolean }) {
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {target ? <Badge variant="outline">{targetProtected ? 'Target' : 'Target (not protected yet)'}</Badge> : null}
      {branch.isDefault ? <Badge variant="outline">Default</Badge> : null}
      {branch.protected ? (
        <Badge variant="outline">{branch.protection === 'platform' ? 'Protected by AI Company' : branch.protection === 'other' ? 'Protected on GitHub' : 'Protected'}</Badge>
      ) : null}
    </span>
  );
}

/** "Set as agent base…" (§8.2): a confirmation with "What changes", dismiss-first focus, focus to the status note after. */
function SetAgentBaseDialog({
  repositoryId,
  branch,
  currentTarget,
  dialogs,
}: {
  repositoryId: string;
  branch: RepositoryGitHubBranch;
  currentTarget: string;
  /** The section's record of an open dialog and of its own request, for the live "no longer available" message (§6.7). */
  dialogs: { open: number; requestedAt: number; lostOpen: boolean };
}) {
  const [open, setOpenState] = useState(false);
  const openRef = useRef(false);
  const setOpen = (next: boolean) => {
    if (next !== openRef.current) dialogs.open += next ? 1 : -1;
    openRef.current = next;
    setOpenState(next);
  };
  // A live refresh can remove this row's action while the dialog is open; the section then says why.
  useLayoutEffect(
    () => () => {
      if (!openRef.current) return;
      dialogs.open -= 1;
      dialogs.lostOpen = true;
    },
    [dialogs],
  );
  const dismissId = useId();
  const succeeded = useRef<string | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await setTargetBranchAction(previous, formData);
    if (result.status === 'success') {
      succeeded.current = result.message;
      dialogs.requestedAt = Date.now();
      setOpen(false);
    }
    return result;
  }, idleState);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) succeeded.current = null;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        {/* The visible text first, then the branch (SC 2.5.3): "Set as agent base…: feature/x". */}
        <Button variant="outline" size="sm" className="w-full sm:w-auto">
          Set as agent base…<span className="sr-only">: {branch.name}</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Make ${branch.name} the agents’ target branch?`}
        description="Agents will start from this branch and merge into it. Nothing moves until it is protected."
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(dismissId)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (succeeded.current === null) return;
          event.preventDefault();
          announcePolite(succeeded.current);
          focusWhenReady(REPOSITORY_STATUS_ID);
        }}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="repositoryId" value={repositoryId} />
          <input type="hidden" name="branch" value={branch.name} />
          <section aria-label="What changes" className="grid gap-2">
            <h3 className="text-sm font-semibold">What changes</h3>
            <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="font-medium">Agents</dt>
              <dd className="[overflow-wrap:anywhere]">
                Starting with the next engineering task, agents branch from <span className={MONO}>{branch.name}</span>, open pull requests against it and merge into it.
              </dd>
              <dt className={`font-medium ${MONO}`}>{branch.name}</dt>
              <dd>
                AI Company protects it: every change, including your own, needs a pull request whose <code className="font-mono text-xs">aico/checks</code> passed.
                {branch.isDefault ? ' It’s GitHub’s default branch, so direct pushes to it will be refused for everyone, including admins.' : null}
              </dd>
              <dt className={`font-medium ${MONO}`}>{currentTarget}</dt>
              <dd>Keeps its protection and everything already merged into it. Remove the protection on GitHub if you no longer want it.</dd>
              <dt className="font-medium">While it switches</dt>
              <dd className="[overflow-wrap:anywhere]">
                Engineering tasks wait a few seconds until <span className={MONO}>{branch.name}</span> is protected. If protecting it fails, the target stays{' '}
                <span className={MONO}>{currentTarget}</span>.
              </dd>
            </dl>
          </section>
          <DialogFooter>
            <DialogClose asChild>
              <Button id={dismissId} variant="outline" className="h-auto min-h-9 whitespace-normal [overflow-wrap:anywhere]">
                Keep {currentTarget}
              </Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel="Requesting…">
              Set as agent base
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** "New branch…" (§8.1): from a loaded branch (default: the target) or a full commit SHA. Typed input is kept. */
function NewBranchDialog({
  repositoryId,
  repositoryName,
  targetBranch,
  branches,
  nextCursor,
  onLoadMore,
  onCreated,
}: {
  repositoryId: string;
  repositoryName: string;
  targetBranch: string;
  branches: readonly RepositoryGitHubBranch[];
  nextCursor: string | null;
  onLoadMore: () => Promise<void>;
  onCreated: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [fromMode, setFromMode] = useState<'branch' | 'sha'>('branch');
  const [fromBranch, setFromBranch] = useState(targetBranch);
  const [fromSha, setFromSha] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const succeeded = useRef<string | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await createBranchAction(previous, formData);
    if (result.status === 'success') {
      succeeded.current = result.message;
      setName('');
      setFromSha('');
      setOpen(false);
      onCreated();
    }
    return result;
  }, idleState);
  const names = branches.some((branch) => branch.name === fromBranch) ? branches : [{ name: fromBranch } as RepositoryGitHubBranch, ...branches];
  const errorId = (key: string) => `${id}-${key}-error`;
  const { errors: error, clear } = useFieldErrors(state);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) succeeded.current = null;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="w-full sm:w-auto">
          New branch…
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`New branch in ${repositoryName}`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(`${id}-name`)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (succeeded.current === null) return;
          event.preventDefault();
          announcePolite(succeeded.current);
          focusWhenReady(GITHUB_BRANCHES_HEADING_ID);
        }}
      >
        <ActionForm action={formAction} state={state}>
          <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
          <input type="hidden" name="repositoryId" value={repositoryId} />
          <input type="hidden" name="fromMode" value={fromMode} />
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>
              Branch name<span aria-hidden="true"> *</span>
            </Label>
            <Input
              id={`${id}-name`}
              name="name"
              required
              className="font-mono"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              value={name}
              readOnly={pending}
              onChange={(event) => {
                setName(event.target.value);
                clear('name');
              }}
              aria-invalid={error('name') ? true : undefined}
              aria-describedby={[`${id}-name-hint`, error('name') ? errorId('name') : null].filter(Boolean).join(' ')}
            />
            <p id={`${id}-name-hint`} className="text-xs text-muted-foreground">
              For example <code className="font-mono">feature/login</code>. Names starting with <code className="font-mono">task/</code> are reserved for agents.
            </p>
            {error('name') ? (
              <p id={errorId('name')} className="text-xs text-destructive [overflow-wrap:anywhere]">
                {error('name')?.join(' ')}
              </p>
            ) : null}
          </div>
          <fieldset className="grid gap-2">
            <legend className="text-sm font-medium">
              Start from<span aria-hidden="true"> *</span>
            </legend>
            <label className="flex items-center gap-2 py-1 text-sm">
              <input type="radio" name={`${id}-from`} className={RADIO} checked={fromMode === 'branch'} onChange={() => setFromMode('branch')} />A branch
            </label>
            {fromMode === 'branch' ? (
              <div className="grid gap-1.5 pl-6">
                <Label htmlFor={`${id}-from-branch`}>
                  Branch<span aria-hidden="true"> *</span>
                </Label>
                <Select
                  id={`${id}-from-branch`}
                  name="fromBranch"
                  value={fromBranch}
                  onChange={(event) => {
                    setFromBranch(event.target.value);
                    clear('fromBranch');
                  }}
                  aria-invalid={error('fromBranch') ? true : undefined}
                  aria-describedby={error('fromBranch') ? errorId('fromBranch') : undefined}
                >
                  {names.map((branch) => (
                    <option key={branch.name} value={branch.name}>
                      {branch.name}
                    </option>
                  ))}
                </Select>
                {error('fromBranch') ? (
                  <p id={errorId('fromBranch')} className="text-xs text-destructive [overflow-wrap:anywhere]">
                    {error('fromBranch')?.join(' ')}
                  </p>
                ) : null}
                {nextCursor ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    aria-disabled={loadingMore || undefined}
                    onClick={async () => {
                      if (loadingMore) return;
                      setLoadingMore(true);
                      await onLoadMore();
                      setLoadingMore(false);
                    }}
                  >
                    {loadingMore ? 'Loading…' : 'Load more branches'}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <label className="flex items-center gap-2 py-1 text-sm">
              <input type="radio" name={`${id}-from`} className={RADIO} checked={fromMode === 'sha'} onChange={() => setFromMode('sha')} />A commit
            </label>
            {fromMode === 'sha' ? (
              <div className="grid gap-1.5 pl-6">
                <Label htmlFor={`${id}-sha`}>
                  Commit SHA<span aria-hidden="true"> *</span>
                </Label>
                <Input
                  id={`${id}-sha`}
                  name="fromSha"
                  required
                  maxLength={40}
                  className="font-mono"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  value={fromSha}
                  onChange={(event) => {
                    setFromSha(event.target.value);
                    clear('fromSha');
                  }}
                  aria-invalid={error('fromSha') ? true : undefined}
                  aria-describedby={[`${id}-sha-hint`, error('fromSha') ? errorId('fromSha') : null].filter(Boolean).join(' ')}
                />
                <p id={`${id}-sha-hint`} className="text-xs text-muted-foreground">
                  The full 40-character SHA, for example from the repository’s history on GitHub.
                </p>
                {error('fromSha') ? (
                  <p id={errorId('fromSha')} className="text-xs text-destructive">
                    {error('fromSha')?.join(' ')}
                  </p>
                ) : null}
              </div>
            ) : null}
          </fieldset>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton pending={pending} pendingLabel="Creating…">
              Create branch
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** The section's failure (§6.5 states): connection codes without "Try again", limits and outages with it. */
function SectionError({ error, githubOwner, manage, onRetry, retrying }: { error: ApiError; githubOwner: string | null; manage: boolean; onRetry: () => void; retrying: boolean }) {
  const details = errorDetails(error);
  if (isConnectionError(error)) {
    const why = error.code === 'GITHUB_NOT_CONNECTED' ? `there’s no GitHub connection for ${details.githubOwner ?? githubOwner ?? 'its GitHub owner'}` : 'the GitHub connection isn’t working';
    return (
      <p className="text-sm [overflow-wrap:anywhere]">
        Branches can’t be read: {why}.
        {manage ? (
          <>
            {' '}
            <Link href={INTEGRATIONS_PATH} className={LINK}>
              Settings → Integrations
            </Link>
          </>
        ) : null}
      </p>
    );
  }
  let text: string;
  if (error.code === 'RATE_LIMITED' && details.reason === 'github_proxy_limit') text = 'Branch lists were read too often in the last minute for this organization. Try again in a minute.';
  else if (error.code === 'RATE_LIMITED') text = `GitHub asked to slow down. Try again in ${formatRetry(details.retryAfterSeconds ?? 60)}.`;
  else text = githubReadErrorText(error, githubOwner);
  return (
    <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-border bg-card p-4">
      <h3 className="text-base font-semibold">{error.code === 'API_UNREACHABLE' ? 'Can’t reach the API' : 'Branches couldn’t be loaded'}</h3>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{text}</p>
      <Button variant="outline" onClick={onRetry} aria-disabled={retrying || undefined}>
        {retrying ? 'Loading…' : 'Try again'}
      </Button>
    </div>
  );
}

/**
 * GitHub branches (GitHub ux §6.5): read from GitHub in the browser after the page renders, so the rest of the page never
 * waits for GitHub and the section fails alone (REQ-59). Live refreshes of the page don't refetch it (G-10); its own
 * actions and "Try again" do. Pages through `?branches=` (the pull request `cursor` is kept).
 */
export function GitHubBranchesSection(props: GitHubBranchesProps) {
  const { repositoryId, repositoryName, targetBranch, githubOwner, manage, unavailableLine, canCreate, targetProtected = true } = props;
  const params = useSearchParams();
  const pathname = usePathname();
  const rawCursor = params.get('branches');
  const cursor = githubPageCursorSchema.safeParse(rawCursor).success ? (rawCursor as string) : null;
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [retrying, setRetrying] = useState(false);
  const [status, setStatus] = useState('');
  // Mutable on purpose: dialogs report into it without re-rendering the table.
  const [dialogs] = useState(() => ({ open: 0, requestedAt: 0, lostOpen: false }));
  const previousLine = useRef(unavailableLine);
  const [extra, setExtra] = useState<{ items: RepositoryGitHubBranch[]; nextCursor: string | null } | null>(null);

  const fetchPage = useCallback(
    async (page: string | null) => readJson(`/api/repositories/${repositoryId}/branches${page ? `?cursor=${encodeURIComponent(page)}` : ''}`, repositoryGitHubBranchListResponseSchema),
    [repositoryId],
  );

  const refetch = useCallback(async () => {
    const result = await fetchPage(cursor);
    setExtra(null);
    setLoad(result.ok ? { status: 'ready', items: result.data.items, nextCursor: result.data.nextCursor } : { status: 'error', error: result.error });
    return result.ok;
  }, [fetchPage, cursor]);

  // Synchronises the section with GitHub for this page of branches (the URL's `branches` cursor).
  useEffect(() => {
    let cancelled = false;
    setLoad({ status: 'loading' });
    // Written into the section's persistent status region (one mounted empty is announced; one mounted filled isn't).
    setStatus('Loading branches from GitHub…');
    void fetchPage(cursor).then((result) => {
      if (cancelled) return;
      setExtra(null);
      setLoad(result.ok ? { status: 'ready', items: result.data.items, nextCursor: result.data.nextCursor } : { status: 'error', error: result.error });
      setStatus(result.ok ? (cursor ? 'Showing more branches.' : '') : '');
    });
    return () => {
      cancelled = true;
    };
  }, [fetchPage, cursor]);

  // §6.7: when a live refresh makes "Set as agent base" unavailable, say so; an open confirmation closed with it.
  // (Our own request is announced by its dialog, so a line that follows it within a few seconds isn't repeated.)
  useEffect(() => {
    if (previousLine.current === unavailableLine) return;
    previousLine.current = unavailableLine;
    const lostOpen = dialogs.lostOpen;
    dialogs.lostOpen = false;
    if (!manage || !unavailableLine || Date.now() - dialogs.requestedAt < 10_000) return;
    announcePolite(lostOpen ? `This action is no longer available: ${unavailableLine.replace(/^Set as agent base: not available /, '')}` : unavailableLine);
    if (lostOpen) focusWhenReady(REPOSITORY_STATUS_ID);
  }, [unavailableLine, manage, dialogs]);

  const href = (branches: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (branches) next.set('branches', branches);
    else next.delete('branches');
    const query = next.toString();
    return `${pathname}${query ? `?${query}` : ''}#${GITHUB_BRANCHES_HEADING_ID}`;
  };

  const ready = load.status === 'ready' ? load : null;
  const rows = ready?.items ?? [];
  const showActions = manage && unavailableLine === null;
  const dialogBranches = [...rows, ...(extra?.items ?? [])];
  const dialogCursor = extra ? extra.nextCursor : (ready?.nextCursor ?? null);

  return (
    <section aria-labelledby={GITHUB_BRANCHES_HEADING_ID} className="grid min-w-0 gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="grid gap-1">
          <h2 id={GITHUB_BRANCHES_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
            GitHub branches
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            Every branch in the repository on GitHub, in alphabetical order. Agents use only the target branch and their own <code className="font-mono text-xs">task/…</code>{' '}
            branches.
          </p>
        </div>
        {manage && canCreate && ready ? (
          <FocusRescue targetId={REPOSITORY_STATUS_ID}>
          <NewBranchDialog
            repositoryId={repositoryId}
            repositoryName={repositoryName}
            targetBranch={targetBranch}
            branches={dialogBranches}
            nextCursor={dialogCursor}
            onLoadMore={async () => {
              if (!dialogCursor) return;
              const result = await fetchPage(dialogCursor);
              if (result.ok) setExtra({ items: [...(extra?.items ?? []), ...result.data.items], nextCursor: result.data.nextCursor });
            }}
            onCreated={() => void refetch()}
          />
          </FocusRescue>
        ) : null}
      </div>
      {manage && unavailableLine ? <p className="text-sm">{unavailableLine}</p> : null}
      <p role="status" aria-live="polite" className="sr-only">
        {status}
      </p>
      {load.status === 'loading' ? (
        <div className="grid gap-2" aria-busy="true">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-10 motion-safe:animate-pulse" />
          ))}
        </div>
      ) : load.status === 'error' ? (
        <SectionError
          error={load.error}
          githubOwner={githubOwner}
          manage={manage}
          retrying={retrying}
          onRetry={async () => {
            if (retrying) return;
            setRetrying(true);
            const ok = await refetch();
            setRetrying(false);
            // Only a loaded section takes focus; a second failure keeps it on "Try again" and says so (§11).
            if (ok) focusWhenReady(GITHUB_BRANCHES_HEADING_ID);
            else setStatus('Still couldn’t load. Try again.');
          }}
        />
      ) : (
        <>
          <Table containerLabel={`GitHub branches of ${repositoryName}`}>
            <TableHeader>
              <TableRow>
                <TableHead>Branch</TableHead>
                <TableHead className={TABLET_UP}>Commit</TableHead>
                {manage ? <TableHead>Action</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((branch) => {
                const target = branch.name === targetBranch;
                const action = !showActions ? null : target ? (
                  <span className="text-sm text-muted-foreground">Agents’ target</span>
                ) : branch.protection === 'other' ? (
                  <span className="text-sm text-muted-foreground">Can’t be the target: protected on GitHub by other rules.</span>
                ) : (
                  <FocusRescue targetId={REPOSITORY_STATUS_ID}>
                    <SetAgentBaseDialog repositoryId={repositoryId} branch={branch} currentTarget={targetBranch} dialogs={dialogs} />
                  </FocusRescue>
                );
                return (
                  <TableRow key={branch.name}>
                    <TableRowHeader className="align-top">
                      <span className={MONO}>{branch.name}</span>
                      <BranchWords branch={branch} target={target} targetProtected={targetProtected} />
                      <span className="mt-1 block text-xs text-muted-foreground sm:hidden">
                        commit <code className="font-mono">{shortSha(branch.sha)}</code>
                      </span>
                    </TableRowHeader>
                    <TableCell className={`${TABLET_UP} align-top`}>
                      <code title={branch.sha} className="font-mono text-xs">
                        {shortSha(branch.sha)}
                      </code>
                    </TableCell>
                    {manage ? <TableCell className="align-top">{action}</TableCell> : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {rows.length <= 1 && !cursor && !ready?.nextCursor ? (
            <p className="text-sm text-muted-foreground">No other branches yet.{manage && canCreate ? ' Create one with New branch.' : ''}</p>
          ) : null}
          {cursor || ready?.nextCursor ? (
            <>
              <nav aria-label="GitHub branch pages" className="flex gap-2">
                {cursor ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={href(null)}>First branches</Link>
                  </Button>
                ) : null}
                {ready?.nextCursor ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={href(ready.nextCursor)}>More branches</Link>
                  </Button>
                ) : null}
              </nav>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
