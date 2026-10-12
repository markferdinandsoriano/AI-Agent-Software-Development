'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useActionState, useEffect, useId, useRef, useState } from 'react';
import {
  defaultTargetBranch,
  type GitHubRepositoryBranch,
  type GitHubRepositoryItem,
  githubRepositoryBranchListResponseSchema,
  githubRepositoryListResponseSchema,
  type LinkableProject,
  linkableProjectListResponseSchema,
} from '@aico/shared';
import { Alert, Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger, Input, Label, Select, Skeleton } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { useFieldErrors } from '@/components/forms/use-field-errors';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { linkRepositoryAction } from '@/lib/actions/github';
import { type ActionState, type FieldErrors, idleState } from '@/lib/actions/state';
import type { ApiError } from '@/lib/api/request';
import { readJson } from '@/lib/github/client-read';
import { GITHUB_TOKENS_PAGE, githubReadErrorText, INTEGRATIONS_GITHUB_HREF, isConnectionError } from '@/lib/github/format';
import { branchNameMessage } from '@/lib/github/validation';
import { ExternalGitHubLink } from './token-settings';

/**
 * Link a GitHub repository (GitHub ux §4): one dialog, one form, three dependent choices and "What happens" before the
 * submit (G-3). Lists load when the dialog opens and stay loaded while the page is mounted, as do the choices (§4.7).
 * Announcements are made inside the dialog: the page's live regions are hidden from assistive technology while it is open.
 */

const MAX_PAGES = 10;
const MONO = 'font-mono text-xs [overflow-wrap:anywhere]';
const RADIO = 'size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';
const LINK = 'inline-block py-1 underline underline-offset-4';

type Load<T> = { status: 'idle' } | { status: 'loading' } | { status: 'error'; error: ApiError } | { status: 'ready'; data: T };

interface Pages<T> {
  items: T[];
  nextCursor: string | null;
  pages: number;
}

/** A project fixed by the page that opens the dialog (the project page, §9). */
export interface FixedProject {
  id: string;
  name: string;
  status: string;
}

/**
 * A failed list with "Try again". The button stays mounted (aria-disabled, "Loading…") while the list reloads, so focus
 * isn't lost; afterwards the caller focuses the loaded field, or focus stays here and "Still couldn’t load" is announced.
 */
function ErrorWithRetry({ error, onRetry, retrying, owner }: { error: ApiError; onRetry: () => void; retrying: boolean; owner: string }) {
  return (
    <div className="grid justify-items-start gap-2">
      <Alert variant="destructive" role="note" className="[overflow-wrap:anywhere]">
        {githubReadErrorText(error, owner)}
      </Alert>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={retrying || undefined}
        className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        onClick={() => {
          if (!retrying) onRetry();
        }}
      >
        {retrying ? 'Loading…' : 'Try again'}
      </Button>
    </div>
  );
}

function FieldError({ id, messages }: { id: string; messages: string[] | undefined }) {
  if (!messages) return null;
  return (
    <p id={id} className="text-xs text-destructive">
      {messages.join(' ')}
    </p>
  );
}

/** Client-side check of the three choices with the shared rules (§4.5), before the 30 s request. */
function validate(input: { projectId: string; repository: GitHubRepositoryItem | null; mode: 'create' | 'existing'; newBranchName: string; existingBranch: string }): FieldErrors {
  const errors: FieldErrors = {};
  if (!input.projectId) errors.projectId = ['Choose a project.'];
  if (!input.repository) errors.githubRepositoryId = ['Choose a repository.'];
  if (input.mode === 'create') {
    const problem = branchNameMessage(input.newBranchName.trim());
    if (problem) errors.newBranchName = [problem];
  } else if (!input.existingBranch) {
    errors.existingBranch = ['Choose a branch.'];
  }
  return errors;
}

export function LinkRepositoryDialog({
  ownerLogin,
  fixedProject = null,
  triggerLabel = 'Link repository…',
  triggerVariant = 'primary',
  triggerClassName = 'w-full sm:w-auto',
}: {
  ownerLogin: string;
  fixedProject?: FixedProject | null;
  triggerLabel?: string;
  triggerVariant?: 'primary' | 'outline';
  triggerClassName?: string;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<Load<LinkableProject[]>>({ status: 'idle' });
  const [repositories, setRepositories] = useState<Load<Pages<GitHubRepositoryItem>>>({ status: 'idle' });
  const [loadingMore, setLoadingMore] = useState(false);
  const [branches, setBranches] = useState<Record<string, Load<Pages<GitHubRepositoryBranch>>>>({});
  const [loadingMoreBranches, setLoadingMoreBranches] = useState(false);
  const [projectId, setProjectId] = useState(fixedProject?.id ?? '');
  const [repositoryId, setRepositoryId] = useState('');
  const [filter, setFilter] = useState('');
  const [mode, setMode] = useState<'create' | 'existing'>('create');
  const [newBranchName, setNewBranchName] = useState(fixedProject ? defaultTargetBranch(fixedProject.name) : '');
  const [nameEdited, setNameEdited] = useState(false);
  const [existingBranch, setExistingBranch] = useState('');
  const [wantedBranch, setWantedBranch] = useState<string | null>(null);
  const [disabledIds, setDisabledIds] = useState<ReadonlySet<string>>(new Set());
  const [message, setMessage] = useState('');
  const [retrying, setRetrying] = useState<{ projects?: boolean; repositories?: boolean; branches?: boolean }>({});
  const [filterStatus, setFilterStatus] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  const announcedFilter = useRef('');
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const branchSelectRef = useRef<HTMLSelectElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const linked = useRef<{ message: string; repositoryId: string | null } | null>(null);

  const repositoryList = repositories.status === 'ready' ? repositories.data : null;
  const repository = repositoryList?.items.find((item) => item.id === repositoryId) ?? null;
  const branchLoad = repository ? (branches[repository.id] ?? { status: 'idle' as const }) : null;
  const branchList = branchLoad?.status === 'ready' ? branchLoad.data : null;
  const chosenBranch = branchList?.items.find((branch) => branch.name === existingBranch) ?? null;
  const projectList = projects.status === 'ready' ? projects.data : null;
  const project: { id: string; name: string; status: string } | null = fixedProject ?? projectList?.find((item) => item.id === projectId) ?? null;

  // Polite messages inside the dialog clear after a while, so a later reader doesn't find a stale one.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  /** `quiet`: a retry keeps the error (and its focused "Try again") on screen until the result is in. */
  async function loadProjects(quiet = false): Promise<boolean> {
    if (fixedProject) return true;
    if (!quiet) setProjects({ status: 'loading' });
    const result = await readJson('/api/github/linkable-projects', linkableProjectListResponseSchema);
    setProjects(result.ok ? { status: 'ready', data: result.data.items } : { status: 'error', error: result.error });
    if (!result.ok && !quiet) announceFailure('projects', result.error);
    return result.ok;
  }

  async function loadRepositories(quiet = false): Promise<boolean> {
    if (!quiet) setRepositories({ status: 'loading' });
    const result = await readJson('/api/github/repositories', githubRepositoryListResponseSchema);
    setRepositories(result.ok ? { status: 'ready', data: { items: result.data.items, nextCursor: result.data.nextCursor, pages: 1 } } : { status: 'error', error: result.error });
    if (!result.ok && !quiet) announceFailure('repositories', result.error);
    return result.ok;
  }

  /**
   * The failure note beside a list is static (role="note"), so a first load that fails is said in the dialog's status
   * region: "Couldn’t load {what}: {why} Try again."
   */
  function announceFailure(what: string, error: ApiError) {
    const why = githubReadErrorText(error, ownerLogin);
    setMessage(`Couldn’t load ${what}: ${why}${/try again\.$/i.test(why) ? '' : ' Try again.'}`);
  }

  /** "Try again" (§4.3): on success focus the loaded field; on failure keep focus on the button and say so. */
  async function retry(region: 'projects' | 'repositories' | 'branches', load: () => Promise<boolean>, target: string) {
    if (retrying[region]) return;
    setRetrying((current) => ({ ...current, [region]: true }));
    const ok = await load();
    setRetrying((current) => ({ ...current, [region]: false }));
    if (ok) setTimeout(() => contentRef.current?.querySelector<HTMLElement>(target)?.focus(), 0);
    else setMessage('Still couldn’t load. Try again.');
  }

  async function loadMoreRepositories() {
    if (!repositoryList?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    const result = await readJson(`/api/github/repositories?cursor=${encodeURIComponent(repositoryList.nextCursor)}`, githubRepositoryListResponseSchema);
    setLoadingMore(false);
    if (!result.ok) {
      setMessage(githubReadErrorText(result.error, ownerLogin));
      return;
    }
    const seen = new Set(repositoryList.items.map((item) => item.id));
    const added = result.data.items.filter((item) => !seen.has(item.id));
    const next = { items: [...repositoryList.items, ...added], nextCursor: result.data.nextCursor, pages: repositoryList.pages + 1 };
    setRepositories({ status: 'ready', data: next });
    setMessage(`${added.length} more loaded, ${next.items.length} in total.`);
    // When "Load more" disappears (the last page), focus moves to the last loaded repository (§11).
    if (!next.nextCursor || next.pages >= MAX_PAGES) {
      setTimeout(() => {
        const radios = listRef.current?.querySelectorAll<HTMLInputElement>('input[type="radio"]:not(:disabled)');
        radios?.[radios.length - 1]?.focus();
      }, 0);
    }
  }

  async function loadBranches(item: GitHubRepositoryItem, cursor?: string, quiet = false): Promise<boolean> {
    const current = branches[item.id];
    const previous = current?.status === 'ready' ? current.data : null;
    if (cursor) setLoadingMoreBranches(true);
    else if (!quiet) {
      setBranches((all) => ({ ...all, [item.id]: { status: 'loading' } }));
      setMessage('Loading branches…');
    }
    const url = `/api/github/repositories/${encodeURIComponent(item.id)}/branches${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`;
    const result = await readJson(url, githubRepositoryBranchListResponseSchema);
    setLoadingMoreBranches(false);
    if (!result.ok) {
      if (cursor) setMessage(githubReadErrorText(result.error, ownerLogin));
      else {
        setBranches((all) => ({ ...all, [item.id]: { status: 'error', error: result.error } }));
        if (!quiet) announceFailure('branches', result.error);
      }
      return false;
    }
    const items = cursor && previous ? [...previous.items, ...result.data.items.filter((b) => !previous.items.some((p) => p.name === b.name))] : result.data.items;
    setBranches((all) => ({ ...all, [item.id]: { status: 'ready', data: { items, nextCursor: result.data.nextCursor, pages: (cursor && previous ? previous.pages : 0) + 1 } } }));
    return true;
  }

  // "Use the existing branch {name}" (§4.6): select it once the list has it, then focus the Branch select.
  useEffect(() => {
    if (!wantedBranch || !branchList) return;
    if (branchList.items.some((branch) => branch.name === wantedBranch)) {
      setExistingBranch(wantedBranch);
      setWantedBranch(null);
      setTimeout(() => branchSelectRef.current?.focus(), 0);
    }
  }, [wantedBranch, branchList]);

  function onOpenChange(next: boolean) {
    if (next) linked.current = null;
    setOpen(next);
    if (!next) return;
    const needsProjects = !fixedProject && (projects.status === 'idle' || projects.status === 'error');
    const needsRepositories = repositories.status === 'idle' || repositories.status === 'error';
    // The dialog's one persistent status region says what is loading (never a region mounted already filled, §12).
    // One tick after the dialog mounts, so its status region exists empty first and the message is announced.
    if (needsProjects || needsRepositories) {
      const loading = needsProjects ? 'Loading projects and repositories from GitHub…' : 'Loading repositories from GitHub…';
      setTimeout(() => setMessage((current) => current || loading), 0);
    }
    if (needsProjects) void loadProjects();
    if (needsRepositories) void loadRepositories();
  }

  // Initial focus (§11): the Project select, or the filter with the project fixed. On a cold open neither exists yet, so
  // focus waits on the dialog itself and moves to the field when it first appears, only if the reader hasn't moved on.
  useEffect(() => {
    if (!open) return;
    const content = contentRef.current;
    if (!content || document.activeElement !== content) return;
    content.querySelector<HTMLElement>('[data-initial-focus="link"]')?.focus();
  }, [open, projects.status, repositories.status]);

  function chooseProject(nextId: string) {
    setProjectId(nextId);
    const next = projectList?.find((item) => item.id === nextId);
    // Re-derive the proposed branch only when the user hasn't edited it (§4.3 field 1).
    if (!nameEdited) setNewBranchName(next ? `aico/${next.slug}` : '');
  }

  function chooseRepository(item: GitHubRepositoryItem) {
    setRepositoryId(item.id);
    setExistingBranch('');
    if (mode === 'existing' && !branches[item.id]) void loadBranches(item);
  }

  function chooseMode(next: 'create' | 'existing') {
    setMode(next);
    if (next === 'existing' && repository && !branches[repository.id]) void loadBranches(repository);
  }

  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData): Promise<ActionState> => {
    const fieldErrors = validate({ projectId: fixedProject?.id ?? projectId, repository, mode, newBranchName, existingBranch });
    // The form alert names what is missing, so the reader hears it even before reaching the field (§4.5).
    if (Object.keys(fieldErrors).length > 0) return { status: 'error', message: Object.values(fieldErrors).flat().join(' '), fieldErrors, values: {} };
    const result = await linkRepositoryAction(previous, formData);
    if (result.status === 'success') {
      // Announced and navigated once the dialog has closed (the page is hidden from assistive technology while it's open).
      linked.current = { message: result.message, repositoryId: result.data?.repositoryId ?? null };
      setOpen(false);
      return result;
    }
    if (result.status === 'error') {
      if (result.reason === 'project_repository_exists' || result.reason === 'project_coding_started' || result.reason === 'project_not_open') {
        if (!fixedProject) {
          setProjectId('');
          void loadProjects();
          setMessage('The project list was refreshed.');
        }
      } else if (result.reason === 'repository_already_linked' && repository) {
        setDisabledIds((ids) => new Set([...ids, repository.id]));
        setRepositoryId('');
      } else if (result.reason === 'github_not_found') {
        setRepositoryId('');
        void loadRepositories();
      } else if (result.reason === 'branch_exists' && repository && branches[repository.id]?.status !== 'ready') {
        // Read the branches so an exact match can be offered as "Use the existing branch".
        void loadBranches(repository, undefined, true);
      } else if (result.reason === 'branch_not_found' && repository) {
        void loadBranches(repository);
      }
    }
    return result;
  }, idleState);

  const connectionBroken = (repositories.status === 'error' && isConnectionError(repositories.error)) || (state.status === 'error' && state.reason === 'connection');
  const noProject = !fixedProject && projectList !== null && projectList.length === 0;
  const errorId = (key: string) => `${id}-${key}-error`;
  const { errors: fieldErrors, clear: clearError, isCleared } = useFieldErrors(state);
  // "Use the existing branch" names the branch that failed, and goes away once the name is edited (§4.6).
  const conflictName = state.status === 'error' && state.reason === 'branch_exists' && !isCleared('newBranchName') ? (state.values.newBranchName ?? '').trim() || null : null;
  // Only an exact match can be used: a conflicting name (`aico` blocking `aico/x`) has no such branch (QA D2).
  const failedName = conflictName && branchList?.items.some((branch) => branch.name === conflictName) ? conflictName : null;
  const filterText = filter.trim().toLowerCase();
  const filtered = repositoryList ? repositoryList.items.filter((item) => item.fullName.toLowerCase().includes(filterText)) : [];
  const total = repositoryList?.items.length ?? 0;
  const countText = filterText ? `${filtered.length} of ${total} ${total === 1 ? 'repository matches' : 'repositories match'}.` : `${total} ${total === 1 ? 'repository' : 'repositories'} loaded.`;
  const noMatchText = `No loaded repository matches “${filter.trim()}”.`;
  // The filter's result is announced once typing pauses (500 ms), never on every key (§11).
  useEffect(() => {
    if (!repositoryList || announcedFilter.current === filterText) return;
    const timer = setTimeout(() => {
      announcedFilter.current = filterText;
      setFilterStatus(filtered.length === 0 ? noMatchText : countText);
    }, 500);
    return () => clearTimeout(timer);
  }, [repositoryList, filterText, filtered.length, countText, noMatchText]);

  let body: ReactNode;
  if (connectionBroken) {
    const removed = repositories.status === 'error' && repositories.error.code === 'GITHUB_NOT_CONNECTED';
    body = (
      <>
        <p className="text-sm">
          The GitHub connection {removed ? 'was removed' : 'isn’t working'}, so repositories can’t be listed. Fix it in{' '}
          <a href={INTEGRATIONS_GITHUB_HREF} className={LINK}>
            Settings → Integrations
          </a>
          .
        </p>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Close</Button>
          </DialogClose>
        </DialogFooter>
      </>
    );
  } else if (noProject) {
    body = (
      <>
        <p className="max-w-prose text-sm">
          No project can be linked right now. A repository can be linked only to an active or paused project that has no repository and whose engineering work hasn’t
          started. Link one before you approve a project’s technical plan.{' '}
          <a href="/projects/new" className={LINK}>
            New project
          </a>
        </p>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Close</Button>
          </DialogClose>
        </DialogFooter>
      </>
    );
  } else {
    const canLoadMore = repositoryList !== null && repositoryList.nextCursor !== null && repositoryList.pages < MAX_PAGES;
    const capped = repositoryList !== null && repositoryList.nextCursor !== null && repositoryList.pages >= MAX_PAGES;
    const branchName = mode === 'create' ? newBranchName.trim() || 'the chosen branch' : existingBranch || 'the chosen branch';
    const defaultBranch = repository?.defaultBranch ?? null;
    body = (
      <ActionForm action={formAction} state={state}>
        <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
        <input type="hidden" name="targetMode" value={mode} />
        {/* The choice survives filtering: a filtered-out radio is no longer in the form. */}
        <input type="hidden" name="githubRepositoryId" value={repositoryId} />
        <input type="hidden" name="fullName" value={repository?.fullName ?? ''} />
        <input type="hidden" name="defaultBranch" value={defaultBranch ?? ''} />
        <input type="hidden" name="ownerLogin" value={ownerLogin} />
        <input type="hidden" name="projectName" value={project?.name ?? ''} />
        <input type="hidden" name="projectStatus" value={project?.status ?? ''} />

        {/* 1. Project */}
        {fixedProject ? (
          <>
            <p className="text-sm [overflow-wrap:anywhere]">
              <span className="font-medium">Project:</span> {fixedProject.name}
            </p>
            <input type="hidden" name="projectId" value={fixedProject.id} />
            <FieldError id={errorId('projectId')} messages={fieldErrors('projectId')} />
          </>
        ) : (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-project`}>
              Project<span aria-hidden="true"> *</span>
            </Label>
            {projects.status === 'ready' ? (
              <Select
                id={`${id}-project`}
                name="projectId"
                required
                data-initial-focus="link"
                value={projectId}
                disabled={pending}
                onChange={(event) => {
                  chooseProject(event.target.value);
                  clearError('projectId');
                }}
                aria-invalid={fieldErrors('projectId') ? true : undefined}
                aria-describedby={[`${id}-project-hint`, fieldErrors('projectId') ? errorId('projectId') : null].filter(Boolean).join(' ')}
              >
                <option value="">Choose a project</option>
                {projects.data.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.status === 'paused' ? ' (paused)' : ''}
                  </option>
                ))}
              </Select>
            ) : projects.status === 'error' ? (
              <ErrorWithRetry
                error={projects.error}
                retrying={Boolean(retrying.projects)}
                onRetry={() => void retry('projects', () => loadProjects(true), '[data-initial-focus="link"]')}
                owner={ownerLogin}
              />
            ) : (
              <Skeleton className="h-9" />
            )}
            <p id={`${id}-project-hint`} className="text-xs text-muted-foreground">
              Open projects without a repository whose engineering work hasn’t started.
            </p>
            <FieldError id={errorId('projectId')} messages={fieldErrors('projectId')} />
          </div>
        )}

        {/* 2. Repository */}
        <fieldset className="grid min-w-0 gap-2" aria-describedby={fieldErrors('githubRepositoryId') ? errorId('githubRepositoryId') : undefined}>
          <legend className="text-sm font-medium [overflow-wrap:anywhere]">
            Repository on {ownerLogin}
            <span aria-hidden="true"> *</span>
          </legend>
          <FieldError id={errorId('githubRepositoryId')} messages={fieldErrors('githubRepositoryId')} />
          {repositories.status === 'ready' ? (
            repositories.data.items.length === 0 ? (
              <p className="text-sm">
                The token can’t reach any repository under {ownerLogin}. If the token uses “Only select repositories”, add the repository on GitHub, then open this dialog again.{' '}
                <ExternalGitHubLink href={GITHUB_TOKENS_PAGE}>Edit tokens on GitHub</ExternalGitHubLink>
              </p>
            ) : (
              <>
                <div className="grid gap-1.5">
                  <Label htmlFor={`${id}-filter`}>Filter loaded repositories</Label>
                  <Input
                    id={`${id}-filter`}
                    type="search"
                    autoComplete="off"
                    spellCheck={false}
                    value={filter}
                    data-initial-focus={fixedProject ? 'link' : undefined}
                    onChange={(event) => setFilter(event.target.value)}
                    aria-describedby={`${id}-count`}
                  />
                  <p id={`${id}-count`} className="text-xs text-muted-foreground">
                    {countText}
                  </p>
                </div>
                {filtered.length === 0 ? (
                  <p className="text-sm">{noMatchText}</p>
                ) : (
                  <div ref={listRef} className="grid gap-1 sm:max-h-72 sm:overflow-y-auto">
                    {filtered.map((item, index) => {
                      const linked = item.linkedProject !== null || disabledIds.has(item.id);
                      // A missing choice is described on, and focuses, the first choosable radio (§4.5).
                      const firstEnabled = filtered.findIndex((other) => other.linkedProject === null && !disabledIds.has(other.id)) === index;
                      const invalid = firstEnabled && fieldErrors('githubRepositoryId') !== undefined;
                      const lineId = `${id}-repo-${item.id}-line`;
                      return (
                        <label
                          key={item.id}
                          className={`grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-0.5 rounded-md px-1 py-2 text-sm ${linked ? 'text-muted-foreground' : 'cursor-pointer'}`}
                        >
                          <input
                            type="radio"
                            name={`${id}-repository`}
                            value={item.id}
                            className={`${RADIO} mt-0.5`}
                            checked={repositoryId === item.id}
                            disabled={linked || pending}
                            onChange={() => {
                              chooseRepository(item);
                              clearError('githubRepositoryId');
                            }}
                            aria-labelledby={`${lineId}-name`}
                            aria-describedby={invalid ? `${errorId('githubRepositoryId')} ${lineId}` : lineId}
                            data-invalid={invalid ? 'true' : undefined}
                          />
                          <span id={`${lineId}-name`} className={MONO}>
                            {item.fullName}
                          </span>
                          <span id={lineId} className="col-start-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {linked ? `Linked to ${item.linkedProject?.name ?? 'another project'}` : `${item.private ? 'Private' : 'Public'} · default branch ${item.defaultBranch}`}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
                {canLoadMore ? (
                  <Button ref={loadMoreRef} type="button" variant="outline" size="md" className="w-full sm:w-fit" aria-disabled={loadingMore || undefined} onClick={() => void loadMoreRepositories()}>
                    {loadingMore ? 'Loading…' : 'Load more repositories'}
                  </Button>
                ) : null}
                {capped ? (
                  <p className="text-sm text-muted-foreground">
                    Showing the first {repositories.data.items.length} repositories. Filter them, or check that the token can reach the one you want.
                  </p>
                ) : null}
              </>
            )
          ) : repositories.status === 'error' ? (
            <ErrorWithRetry
              error={repositories.error}
              retrying={Boolean(retrying.repositories)}
              onRetry={() => void retry('repositories', () => loadRepositories(true), `#${CSS.escape(`${id}-filter`)}`)}
              owner={ownerLogin}
            />
          ) : (
            <div className="grid gap-2" aria-busy="true">
              {Array.from({ length: 3 }, (_, index) => (
                <Skeleton key={index} className="h-10 motion-safe:animate-pulse" />
              ))}
            </div>
          )}
        </fieldset>

        {/* 3. Target branch */}
        <fieldset className="grid min-w-0 gap-2">
          <legend className="text-sm font-medium">
            Branch agents work against<span aria-hidden="true"> *</span>
          </legend>
          <p className="max-w-prose text-xs text-muted-foreground">
            Agents branch from it, open pull requests against it and merge into it. AI Company protects it: every change to it, including your own, needs a pull request whose{' '}
            <code className="font-mono">aico/checks</code> status passed.
          </p>
          <label className="flex items-center gap-2 py-1 text-sm">
            <input type="radio" name={`${id}-mode`} className={RADIO} checked={mode === 'create'} onChange={() => chooseMode('create')} disabled={pending} />
            Create a new branch (recommended)
          </label>
          {mode === 'create' ? (
            <div className="grid gap-1.5 pl-6">
              <Label htmlFor={`${id}-new-branch`}>
                New branch name<span aria-hidden="true"> *</span>
              </Label>
              <Input
                id={`${id}-new-branch`}
                name="newBranchName"
                required
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
                value={newBranchName}
                readOnly={pending}
                onChange={(event) => {
                  setNewBranchName(event.target.value);
                  setNameEdited(true);
                  clearError('newBranchName');
                }}
                aria-invalid={fieldErrors('newBranchName') ? true : undefined}
                aria-describedby={[`${id}-new-branch-from`, fieldErrors('newBranchName') ? errorId('newBranchName') : null].filter(Boolean).join(' ')}
              />
              <p id={`${id}-new-branch-from`} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {defaultBranch ? (
                  <>
                    Created from <span className={MONO}>{defaultBranch}</span>, the repository’s default branch. <span className={MONO}>{defaultBranch}</span> itself stays as it is.
                  </>
                ) : (
                  'Created from the repository’s default branch.'
                )}
              </p>
              <FieldError id={errorId('newBranchName')} messages={fieldErrors('newBranchName')} />
              {failedName && repository ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-8 w-fit whitespace-normal text-left [overflow-wrap:anywhere]"
                  onClick={() => {
                    setMode('existing');
                    setWantedBranch(failedName);
                    if (branches[repository.id]?.status !== 'ready') void loadBranches(repository);
                  }}
                >
                  Use the existing branch {failedName}
                </Button>
              ) : null}
            </div>
          ) : null}
          <label className="flex items-center gap-2 py-1 text-sm">
            <input type="radio" name={`${id}-mode`} className={RADIO} checked={mode === 'existing'} onChange={() => chooseMode('existing')} disabled={pending} />
            Use an existing branch
          </label>
          {mode === 'existing' ? (
            <div className="grid gap-1.5 pl-6">
              {!repository ? (
                <p className="text-sm text-muted-foreground">Choose a repository first.</p>
              ) : branchLoad?.status === 'ready' ? (
                <>
                  <Label htmlFor={`${id}-branch`}>
                    Branch<span aria-hidden="true"> *</span>
                  </Label>
                  <Select
                    ref={branchSelectRef}
                    id={`${id}-branch`}
                    name="existingBranch"
                    required
                    value={existingBranch}
                    disabled={pending}
                    onChange={(event) => {
                      setExistingBranch(event.target.value);
                      clearError('existingBranch');
                    }}
                    aria-invalid={fieldErrors('existingBranch') ? true : undefined}
                    aria-describedby={fieldErrors('existingBranch') ? errorId('existingBranch') : undefined}
                  >
                    <option value="">Choose a branch</option>
                    {branchLoad.data.items.map((branch) =>
                      branch.protection === 'other' ? (
                        <option key={branch.name} value={branch.name} disabled>
                          {branch.name} — protected on GitHub by other rules, can’t be used
                        </option>
                      ) : (
                        <option key={branch.name} value={branch.name}>
                          {branch.name}
                          {branch.isDefault ? ' (default branch)' : ''}
                          {branch.protection === 'platform' ? ' — protected by AI Company' : ''}
                        </option>
                      ),
                    )}
                  </Select>
                  <FieldError id={errorId('existingBranch')} messages={fieldErrors('existingBranch')} />
                  {branchLoad.data.nextCursor && branchLoad.data.pages < MAX_PAGES ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="w-fit"
                      aria-disabled={loadingMoreBranches || undefined}
                      onClick={() => {
                        if (!loadingMoreBranches && branchLoad.data.nextCursor) void loadBranches(repository, branchLoad.data.nextCursor);
                      }}
                    >
                      {loadingMoreBranches ? 'Loading…' : 'Load more branches'}
                    </Button>
                  ) : null}
                  {chosenBranch?.isDefault ? (
                    // role="alert": it appears in response to the choice, and a status region mounted already filled isn't announced.
                    <Alert variant="warning" role="alert" title="Agents will merge into your default branch" className="[overflow-wrap:anywhere]">
                      AI Company will protect <span className={MONO}>{chosenBranch.name}</span>: from now on, direct pushes to it are refused for everyone, including admins, and
                      every change needs a pull request whose <code className="font-mono">aico/checks</code> passed. A new branch keeps{' '}
                      <span className={MONO}>{chosenBranch.name}</span> as it is.
                    </Alert>
                  ) : chosenBranch ? (
                    <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      AI Company will protect <span className={MONO}>{chosenBranch.name}</span>. Pushes to it will need a pull request whose{' '}
                      <code className="font-mono">aico/checks</code> passed.
                    </p>
                  ) : null}
                </>
              ) : branchLoad?.status === 'error' ? (
                <ErrorWithRetry
                  error={branchLoad.error}
                  retrying={Boolean(retrying.branches)}
                  onRetry={() => void retry('branches', () => loadBranches(repository, undefined, true), `#${CSS.escape(`${id}-branch`)}`)}
                  owner={ownerLogin}
                />
              ) : (
                <Skeleton className="h-9 motion-safe:animate-pulse" />
              )}
            </div>
          ) : null}
        </fieldset>

        {/* 4. What happens */}
        <section aria-labelledby={`${id}-what`} className="grid gap-2 rounded-md border border-border p-3">
          <h3 id={`${id}-what`} className="text-sm font-semibold">
            What happens when you link
          </h3>
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="font-medium">Now</dt>
            <dd className="[overflow-wrap:anywhere]">
              {mode === 'create' ? (
                <>
                  The branch <span className={MONO}>{branchName}</span> is created on GitHub from{' '}
                  {defaultBranch ? <span className={MONO}>{defaultBranch}</span> : 'the repository’s default branch'}.{' '}
                </>
              ) : null}
              {repository ? <span className={MONO}>{repository.fullName}</span> : 'The chosen repository'} is linked to {project ? `“${project.name}”` : 'the chosen project'}.
            </dd>
            <dt className="font-medium">Then</dt>
            <dd className="[overflow-wrap:anywhere]">
              AI Company checks that it’s an npm project it can build (<code className="font-mono text-xs">package.json</code> with <code className="font-mono text-xs">build</code>{' '}
              and <code className="font-mono text-xs">test</code> scripts, and a <code className="font-mono text-xs">package-lock.json</code>) and protects{' '}
              <span className={MONO}>{branchName}</span>. The repository page shows the result; engineering tasks wait until it passes.
            </dd>
            <dt className="font-medium">Agents</dt>
            <dd className="[overflow-wrap:anywhere]">
              They push only their own <code className="font-mono text-xs">task/…</code> branches and change <span className={MONO}>{branchName}</span> only through pull requests.
              They never push to your other branches, and never overwrite a branch they didn’t create.
            </dd>
            <dt className="font-medium">Your GitHub Actions</dt>
            <dd>
              Workflows in this repository run on agents’ branches with the repository’s secrets. Agents can’t change workflow files, but a workflow can run scripts they edit.
              Remove secrets the workflows don’t need.
            </dd>
            <dt className="font-medium">Releases</dt>
            <dd>Linked repositories don’t get releases or staging and production environments yet. The project finishes when its pull requests merge.</dd>
          </dl>
        </section>

        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <SubmitButton pending={pending} pendingLabel="Linking…">
            Link repository
          </SubmitButton>
        </DialogFooter>
      </ActionForm>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button variant={triggerVariant} className={triggerClassName}>
          {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Link a GitHub repository"
        className="sm:max-w-2xl"
        description={
          <>
            Agents will work in this repository instead of a new one made from the project template. Once linked, the repository stays with the project; a link can be removed only while
            its check is failing.
          </>
        }
        ref={contentRef}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          const content = contentRef.current;
          (content?.querySelector<HTMLElement>('[data-initial-focus="link"]') ?? content)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const done = linked.current;
          if (!done) return;
          event.preventDefault();
          announcePolite(done.message);
          if (done.repositoryId) router.push(`/repositories/${done.repositoryId}`);
        }}
      >
        <p role="status" aria-live="polite" className="sr-only">
          {message}
        </p>
        <p role="status" aria-live="polite" className="sr-only">
          {filterStatus}
        </p>
        {body}
      </DialogContent>
    </Dialog>
  );
}
