import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubRepositoryBranch, GitHubRepositoryItem } from '@aico/shared';
import { linkRepositoryAction } from '@/lib/actions/github';
import { LinkRepositoryDialog } from './link-repository-dialog';

vi.mock('@/lib/actions/github', () => ({ linkRepositoryAction: vi.fn() }));
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

const PROJECT = '01900000-0000-7000-8000-000000000031';
const sha = 'a'.repeat(40);
const repo = (id: string, fullName: string, overrides: Partial<GitHubRepositoryItem> = {}): GitHubRepositoryItem => ({
  id,
  fullName,
  name: fullName.split('/')[1] ?? fullName,
  defaultBranch: 'main',
  private: true,
  linkedProject: null,
  linkedProjectId: null,
  ...overrides,
});
const branch = (name: string, overrides: Partial<GitHubRepositoryBranch> = {}): GitHubRepositoryBranch => ({ name, sha, protected: false, protection: 'none', isDefault: false, ...overrides });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Routes {
  projects?: unknown;
  repositories?: unknown[];
  branches?: unknown;
}
function stubRoutes(routes: Routes) {
  const pages = [...(routes.repositories ?? [{ items: [repo('1', 'acme/shop'), repo('2', 'acme/blog', { linkedProject: { id: PROJECT, name: 'Blog' }, linkedProjectId: PROJECT })], nextCursor: null }])];
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/github/linkable-projects') return json(routes.projects ?? { items: [{ id: PROJECT, name: 'Todo App!', slug: 'todo-app', status: 'active' }] });
    if (url.startsWith('/api/github/repositories/') && url.includes('/branches')) return json(routes.branches ?? { items: [branch('main', { isDefault: true }), branch('release', { protected: true, protection: 'other' }), branch('dev')], nextCursor: null });
    if (url.startsWith('/api/github/repositories')) {
      const next = pages.length > 1 ? pages.shift() : pages[0];
      return json(next);
    }
    return json({ error: { code: 'NOT_FOUND', message: 'x' } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function open(user: ReturnType<typeof userEvent.setup>, props: Partial<Parameters<typeof LinkRepositoryDialog>[0]> = {}) {
  render(<LinkRepositoryDialog ownerLogin="acme" {...props} />);
  await user.click(screen.getByRole('button', { name: props.triggerLabel ?? 'Link repository…' }));
  const dialog = screen.getByRole('dialog', { name: 'Link a GitHub repository' });
  await within(dialog).findByLabelText('Filter loaded repositories');
  return dialog;
}

beforeEach(() => {
  vi.mocked(linkRepositoryAction).mockReset();
  push.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('Link repository dialog (GitHub ux §4)', () => {
  it('lists linkable projects and reachable repositories, a linked one disabled with its reason (AC-49)', async () => {
    stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user);
    const project = await within(dialog).findByLabelText(/^Project/);
    expect(project).toHaveAccessibleDescription('Open projects without a repository whose engineering work hasn’t started.');
    await user.selectOptions(project, PROJECT);
    expect(within(dialog).getByLabelText(/^New branch name/)).toHaveValue('aico/todo-app');
    const shop = within(dialog).getByRole('radio', { name: 'acme/shop' });
    expect(shop).toHaveAccessibleDescription('Private · default branch main');
    const blog = within(dialog).getByRole('radio', { name: 'acme/blog' });
    expect(blog).toBeDisabled();
    expect(blog).toHaveAccessibleDescription('Linked to Blog');
    expect(within(dialog).getByText('2 repositories loaded.')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('What happens when you link');
    expect(dialog).toHaveTextContent('Workflows in this repository run on agents’ branches with the repository’s secrets.');
  });

  it('filters loaded repositories without a request and says when nothing matches', async () => {
    const fetchMock = stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user);
    const calls = fetchMock.mock.calls.length;
    await user.type(within(dialog).getByLabelText('Filter loaded repositories'), 'BLO');
    expect(within(dialog).queryByRole('radio', { name: 'acme/shop' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'acme/blog' })).toBeInTheDocument();
    await user.clear(within(dialog).getByLabelText('Filter loaded repositories'));
    await user.type(within(dialog).getByLabelText('Filter loaded repositories'), 'zzz');
    expect(within(dialog).getByText('No loaded repository matches “zzz”.')).toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('loads more repositories and announces the count inside the dialog', async () => {
    stubRoutes({ repositories: [{ items: [repo('1', 'acme/shop')], nextCursor: '2' }, { items: [repo('3', 'acme/docs')], nextCursor: null }] });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Load more repositories' }));
    expect(await within(dialog).findByRole('radio', { name: 'acme/docs' })).toBeInTheDocument();
    expect(within(dialog).getByText('1 more loaded, 2 in total.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Load more repositories' })).not.toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'acme/docs' })).toHaveFocus());
  });

  it('offers existing branches, refusing ones protected by other rules and warning about the default branch (A-3)', async () => {
    stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('radio', { name: 'Use an existing branch' }));
    expect(within(dialog).getByText('Choose a repository first.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    const select = await within(dialog).findByLabelText(/^Branch \*/);
    expect(within(select).getByRole('option', { name: 'release — protected on GitHub by other rules, can’t be used' })).toBeDisabled();
    await user.selectOptions(select, 'main');
    expect(within(dialog).getByText('Agents will merge into your default branch')).toBeInTheDocument();
    await user.selectOptions(select, 'dev');
    expect(within(dialog).queryByText('Agents will merge into your default branch')).not.toBeInTheDocument();
    expect(dialog).toHaveTextContent('AI Company will protect dev. Pushes to it will need a pull request whose aico/checks passed.');
    // Switching back keeps the new branch name (G-5).
    await user.click(within(dialog).getByRole('radio', { name: 'Create a new branch (recommended)' }));
    expect(within(dialog).getByLabelText(/^New branch name/)).toBeInTheDocument();
  });

  it('validates on submit without calling the API, focusing the first invalid field', async () => {
    stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user);
    await within(dialog).findByLabelText(/^Project/);
    await user.click(within(dialog).getByRole('button', { name: 'Link repository' }));
    expect(await within(dialog).findByText('Choose a project.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose a repository.')).toBeInTheDocument();
    expect(within(dialog).getByText('Required.')).toBeInTheDocument();
    expect(linkRepositoryAction).not.toHaveBeenCalled();
    await waitFor(() => expect(within(dialog).getByLabelText(/^Project/)).toHaveFocus());
  });

  it('turns branch_exists into “Use the existing branch”, which selects it and focuses the Branch select (§4.6)', async () => {
    stubRoutes({ branches: { items: [branch('main', { isDefault: true }), branch('aico/todo-app')], nextCursor: null } });
    vi.mocked(linkRepositoryAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { newBranchName: ['A branch named aico/todo-app already exists in acme/shop.'] },
      values: { newBranchName: 'aico/todo-app' },
      reason: 'branch_exists',
    });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.selectOptions(await within(dialog).findByLabelText(/^Project/), PROJECT);
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    await user.click(within(dialog).getByRole('button', { name: 'Link repository' }));
    expect(await within(dialog).findByText('A branch named aico/todo-app already exists in acme/shop.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Use the existing branch aico/todo-app' }));
    await waitFor(() => expect(within(dialog).getByLabelText(/^Branch \*/)).toHaveFocus());
    expect(within(dialog).getByLabelText(/^Branch \*/)).toHaveValue('aico/todo-app');
  });

  it('navigates to the new repository after a successful link', async () => {
    stubRoutes({});
    vi.mocked(linkRepositoryAction).mockResolvedValue({ status: 'success', message: 'acme/shop linked to “Todo App!”. Checking it now.', data: { repositoryId: 'r1' }, announced: true });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.selectOptions(await within(dialog).findByLabelText(/^Project/), PROJECT);
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    await user.click(within(dialog).getByRole('button', { name: 'Link repository' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/repositories/r1'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const data = vi.mocked(linkRepositoryAction).mock.calls[0]![1];
    expect(Object.fromEntries(data.entries())).toMatchObject({ projectId: PROJECT, githubRepositoryId: '1', targetMode: 'create', newBranchName: 'aico/todo-app', defaultBranch: 'main' });
  });

  it('fixes the project when opened from a project page, and keeps choices after Escape', async () => {
    stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user, { fixedProject: { id: PROJECT, name: 'Todo App!', status: 'active' }, triggerLabel: 'Link a GitHub repository…' });
    expect(within(dialog).getByText('Project:')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/^Project/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Link a GitHub repository…' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Link a GitHub repository…' }));
    expect(within(screen.getByRole('dialog')).getByRole('radio', { name: 'acme/shop' })).toBeChecked();
  });

  it('replaces the form when nothing can be linked or the connection is broken', async () => {
    stubRoutes({ projects: { items: [] } });
    const user = userEvent.setup();
    render(<LinkRepositoryDialog ownerLogin="acme" />);
    await user.click(screen.getByRole('button', { name: 'Link repository…' }));
    expect(await screen.findByText(/No project can be linked right now/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/projects/new');
    expect(screen.queryByRole('button', { name: 'Link repository' })).not.toBeInTheDocument();
  });

  it('says the connection isn’t working instead of listing repositories', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/github/linkable-projects'
          ? json({ items: [{ id: PROJECT, name: 'Todo', slug: 'todo', status: 'active' }] })
          : json({ error: { code: 'GITHUB_CONNECTION_INVALID', message: 'x', details: { statusDetail: 'token_rejected' } } }, 409),
      ),
    );
    const user = userEvent.setup();
    render(<LinkRepositoryDialog ownerLogin="acme" />);
    await user.click(screen.getByRole('button', { name: 'Link repository…' }));
    expect(await screen.findByText(/The GitHub connection isn’t working, so repositories can’t be listed/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Link repository' })).not.toBeInTheDocument();
  });

  it('focuses the dialog on a cold open, then the Project select when it arrives (a11y fix 1)', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = stubRoutes({});
    const routes = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      await gate;
      return routes(url);
    });
    const user = userEvent.setup();
    render(<LinkRepositoryDialog ownerLogin="acme" />);
    await user.click(screen.getByRole('button', { name: 'Link repository…' }));
    const dialog = screen.getByRole('dialog', { name: 'Link a GitHub repository' });
    expect(dialog).toHaveFocus();
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('Loading projects and repositories from GitHub…'));
    release();
    await waitFor(() => expect(within(dialog).getByLabelText(/^Project/)).toHaveFocus());
  });

  it('counts filter matches in the hint and announces the result once typing pauses (a11y fix 2)', async () => {
    stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user);
    const filter = within(dialog).getByLabelText('Filter loaded repositories');
    await user.type(filter, 'shop');
    expect(filter).toHaveAccessibleDescription('1 of 2 repositories match.');
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('1 of 2 repositories match.'), { timeout: 2000 });
    await user.type(filter, 'zz');
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('No loaded repository matches “shopzz”.'), { timeout: 2000 });
  });

  it('describes and focuses the first choosable repository when none is chosen, and clears errors as fields change (a11y fixes 4, 6)', async () => {
    stubRoutes({});
    const user = userEvent.setup();
    const dialog = await open(user, { fixedProject: { id: PROJECT, name: 'Todo App!', status: 'active' }, triggerLabel: 'Link a GitHub repository…' });
    await user.click(within(dialog).getByRole('button', { name: 'Link repository' }));
    // ActionForm remounts the fields for each result, so elements are queried again after a submit.
    const radio = () => within(dialog).getByRole('radio', { name: 'acme/shop' });
    await waitFor(() => expect(radio()).toHaveFocus());
    const shop = radio();
    expect(shop).toHaveAccessibleDescription(/^Choose a repository\./);
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Choose a repository.');
    await user.click(shop);
    expect(within(dialog).queryByText('Choose a repository.', { selector: 'p.text-destructive' })).not.toBeInTheDocument();
    expect(shop).not.toHaveAttribute('data-invalid');
  });

  it('drops “Use the existing branch” once the failed name is edited (a11y fix 4)', async () => {
    stubRoutes({ branches: { items: [branch('main', { isDefault: true }), branch('aico/todo-app')], nextCursor: null } });
    vi.mocked(linkRepositoryAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { newBranchName: ['A branch named aico/todo-app already exists in acme/shop.'] },
      values: { newBranchName: 'aico/todo-app' },
      reason: 'branch_exists',
    });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.selectOptions(await within(dialog).findByLabelText(/^Project/), PROJECT);
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    await user.click(within(dialog).getByRole('button', { name: 'Link repository' }));
    await within(dialog).findByRole('button', { name: 'Use the existing branch aico/todo-app' });
    const name = within(dialog).getByLabelText(/^New branch name/);
    expect(name).toHaveAttribute('aria-invalid', 'true');
    await user.type(name, '-2');
    expect(within(dialog).queryByRole('button', { name: /Use the existing branch/ })).not.toBeInTheDocument();
    expect(name).not.toHaveAttribute('aria-invalid');
  });

  it('keeps “Try again” focused while a list reloads, then focuses the loaded field or says it still failed (a11y fix 5)', async () => {
    let fail = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/github/linkable-projects') return json({ items: [{ id: PROJECT, name: 'Todo', slug: 'todo', status: 'active' }] });
        if (fail) return json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'x', details: { reason: 'github_unavailable' } } }, 503);
        return json({ items: [repo('1', 'acme/shop')], nextCursor: null });
      }),
    );
    const user = userEvent.setup();
    render(<LinkRepositoryDialog ownerLogin="acme" />);
    await user.click(screen.getByRole('button', { name: 'Link repository…' }));
    const dialog = screen.getByRole('dialog');
    const retryButton = await within(dialog).findByRole('button', { name: 'Try again' });
    await user.click(retryButton);
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('Still couldn’t load. Try again.'));
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toHaveFocus();
    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(within(dialog).getByLabelText('Filter loaded repositories')).toHaveFocus());
  });

  it('mounts its status region empty and writes the loading message a tick later (a11y N2)', async () => {
    stubRoutes({});
    render(<LinkRepositoryDialog ownerLogin="acme" />);
    fireEvent.click(screen.getByRole('button', { name: 'Link repository…' }));
    const dialog = screen.getByRole('dialog', { name: 'Link a GitHub repository' });
    expect(within(dialog).getAllByRole('status').every((region) => region.textContent === '')).toBe(true);
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('Loading projects and repositories from GitHub…'));
  });

  it('says a first load that failed in the status region, beside the static note (a11y N1)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/github/linkable-projects'
          ? json({ items: [{ id: PROJECT, name: 'Todo', slug: 'todo', status: 'active' }] })
          : json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'x', details: { reason: 'github_unavailable' } } }, 503),
      ),
    );
    const user = userEvent.setup();
    render(<LinkRepositoryDialog ownerLogin="acme" />);
    await user.click(screen.getByRole('button', { name: 'Link repository…' }));
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('Couldn’t load repositories: GitHub didn’t respond. Try again.'));
    expect(within(dialog).getByRole('note')).toHaveTextContent('GitHub didn’t respond. Try again.');
  });

  it('says a branch list that failed to load (a11y N1)', async () => {
    const fetchMock = stubRoutes({});
    const routes = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('/branches') ? json({ error: { code: 'API_TIMEOUT', message: 'x' } }, 504) : routes(url),
    );
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('radio', { name: 'Use an existing branch' }));
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    await waitFor(() => expect(within(dialog).getAllByRole('status').map((region) => region.textContent)).toContain('Couldn’t load branches: GitHub didn’t answer in time. Nothing changed. Try again.'));
  });

  it('doesn’t offer “Use the existing branch” for a conflicting name that isn’t a branch (QA D2)', async () => {
    const fetchMock = stubRoutes({ branches: { items: [branch('main', { isDefault: true }), branch('aico')], nextCursor: null } });
    vi.mocked(linkRepositoryAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { newBranchName: ['A branch named aico/todo-app already exists in acme/shop, or an existing branch’s name conflicts with it (for example aico when creating aico/x).'] },
      values: { newBranchName: 'aico/todo-app' },
      reason: 'branch_exists',
    });
    const user = userEvent.setup();
    const dialog = await open(user);
    await user.selectOptions(await within(dialog).findByLabelText(/^Project/), PROJECT);
    await user.click(within(dialog).getByRole('radio', { name: 'acme/shop' }));
    await user.click(within(dialog).getByRole('button', { name: 'Link repository' }));
    expect(await within(dialog).findByText(/or an existing branch’s name conflicts with it/)).toBeInTheDocument();
    // The dialog read the branch list to check for an exact match, and found none.
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/branches'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(dialog).queryByRole('button', { name: /Use the existing branch/ })).not.toBeInTheDocument();
  });
});
