import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubConnection, RepositoryGitHubBranch } from '@aico/shared';
import { createBranchAction, retryLinkAction, setTargetBranchAction } from '@/lib/actions/github';
import { connectionState } from '@/lib/github/format';
import { announcePolite } from '@/components/live/polite-announcer';
import { FocusRescue } from '@/components/forms/focus-rescue';
import { RepositoryTable } from '@/components/repositories/repository-table';
import { repository, repositoryDetail, sha } from '../../../test/repository-fixtures';
import { ConnectionBanner } from './connection-banner';
import { GitHubBranchesSection } from './github-branches';
import { ProjectRepositorySection } from './project-repository-section';
import { RepositoryStatusNotes } from './repository-status';

vi.mock('@/lib/actions/github', () => ({
  retryLinkAction: vi.fn(),
  removeLinkAction: vi.fn(),
  createBranchAction: vi.fn(),
  setTargetBranchAction: vi.fn(),
  linkRepositoryAction: vi.fn(),
}));
vi.mock('@/components/live/polite-announcer', () => ({ announcePolite: vi.fn() }));
const params = { current: new URLSearchParams() };
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/repositories/r', useSearchParams: () => params.current }));

const NOW = new Date('2026-10-11T12:00:00.000Z');
const connected = (overrides: Partial<Extract<GitHubConnection, { connected: true }>> = {}) =>
  connectionState(
    {
      connected: true,
      ownerLogin: 'acme',
      ownerType: 'Organization',
      status: 'active',
      statusDetail: null,
      verifiedAt: '2026-10-10T00:00:00.000Z',
      tokenLast4: 'wxyz',
      tokenExpiresAt: null,
      ...overrides,
    },
    NOW,
  );
const linked = (overrides: Parameters<typeof repositoryDetail>[0] = {}) =>
  repositoryDetail({
    provider: 'github',
    origin: 'linked',
    name: 'shop',
    githubOwner: 'acme',
    targetBranch: 'aico/shop',
    templateVersion: null,
    externalUrl: 'https://github.com/acme/shop',
    pullRequestCounts: { open: 0, merged: 0, closed: 0 },
    ...overrides,
  });
const branch = (name: string, overrides: Partial<RepositoryGitHubBranch> = {}): RepositoryGitHubBranch => ({
  name,
  sha: sha('a'),
  protected: false,
  protection: 'none',
  isDefault: false,
  isTarget: false,
  ...overrides,
});

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  params.current = new URLSearchParams();
  vi.mocked(retryLinkAction).mockReset();
  vi.mocked(createBranchAction).mockReset();
  vi.mocked(setTargetBranchAction).mockReset();
});
afterEach(() => vi.unstubAllGlobals());

describe('Repositories table (GitHub ux §3.3)', () => {
  it('adds Origin and Target branch, with the switching line and the linked status words', () => {
    render(
      <RepositoryTable
        items={[
          repository({ name: 'shop', origin: 'linked', provider: 'github', status: 'provisioning', targetBranch: 'aico/shop' }),
          repository({ name: 'blog', origin: 'linked', provider: 'github', status: 'provisioning', targetBranch: 'main', pendingTargetBranch: 'aico/blog' }),
          repository({ name: 'local', status: 'failed' }),
        ]}
      />,
    );
    expect(screen.getByRole('columnheader', { name: 'Origin' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Target branch' })).toBeInTheDocument();
    const [shop, blog, local] = screen.getAllByRole('row').slice(1);
    expect(within(shop!).getByText('Checking')).toBeInTheDocument();
    expect(within(shop!).getByText('Spring launch · GitHub · Linked')).toBeInTheDocument();
    expect(within(blog!).getByText('Switching branch')).toBeInTheDocument();
    expect(within(blog!).getByText(/Switching to/)).toHaveTextContent('Switching to aico/blog');
    expect(within(local!).getByText('Setup failed')).toBeInTheDocument();
    expect(within(local!).getAllByText('Created').length).toBeGreaterThan(0);
  });
});

describe('Connection banner (GitHub ux §3.4)', () => {
  it('tells Owners and Admins how to fix an invalid connection and Viewers who can', () => {
    const state = connected({ status: 'invalid', statusDetail: 'token_rejected' });
    const { rerender } = render(<ConnectionBanner state={state} manage />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('The GitHub connection isn’t working');
    expect(note).toHaveTextContent('GitHub rejected the token. Agents can’t work on acme’s repositories');
    expect(within(note).getByRole('link', { name: 'Fix the connection' })).toHaveAttribute('href', '/settings/integrations#github-heading');
    rerender(<ConnectionBanner state={state} manage={false} />);
    expect(screen.getByRole('note')).toHaveTextContent('An owner or admin can fix it in Settings → Integrations.');
  });

  it('warns Owners and Admins of an expiring or expired token, and shows nothing when not connected (G-2)', () => {
    const { rerender, container } = render(<ConnectionBanner state={connected({ tokenExpiresAt: '2026-10-14T12:00:00.000Z' })} manage />);
    expect(screen.getByRole('note')).toHaveTextContent('The GitHub token expires in 3 days');
    rerender(<ConnectionBanner state={connected({ tokenExpiresAt: '2026-10-01T00:00:00.000Z' })} manage />);
    expect(screen.getByRole('note')).toHaveTextContent('The GitHub token has expired');
    rerender(<ConnectionBanner state={connected({ tokenExpiresAt: '2026-10-01T00:00:00.000Z' })} manage={false} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ConnectionBanner state={{ kind: 'none' }} manage />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Repository status notes (GitHub ux §6.2)', () => {
  it('says what a linked repository is being checked for, and what a switch protects', () => {
    const { rerender } = render(<RepositoryStatusNotes repository={linked({ status: 'provisioning' })} manage connection={connected()} />);
    expect(screen.getByRole('note')).toHaveTextContent('Checking the repository');
    expect(screen.getByRole('note')).toHaveTextContent('AI Company is checking that shop is an npm project it can build and is protecting aico/shop.');
    rerender(<RepositoryStatusNotes repository={linked({ status: 'provisioning', pendingTargetBranch: 'feature/x' })} manage connection={connected()} />);
    expect(screen.getByRole('note')).toHaveTextContent('Switching the target branch to feature/x');
    expect(screen.getByRole('note')).toHaveTextContent('Until it finishes, the target stays aico/shop');
  });

  it('explains a failed check with Check again and Remove link for Owners and Admins only', async () => {
    vi.mocked(retryLinkAction).mockResolvedValue({ status: 'success', message: 'Checking shop again.', announced: true });
    const failed = linked({ status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'not_npm' });
    const { rerender } = render(<RepositoryStatusNotes repository={failed} manage connection={connected()} />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('This repository can’t be used yet');
    expect(note).toHaveTextContent('The repository uses pnpm or Yarn: it has their lockfile but no package-lock.json. AI Company installs with npm only. Agents haven’t changed anything in it.');
    const user = userEvent.setup();
    await user.click(within(note).getByRole('button', { name: 'Remove link…' }));
    const dialog = screen.getByRole('dialog', { name: 'Remove the link between shop and “Spring launch”?' });
    expect(within(dialog).getByRole('button', { name: 'Keep the link' })).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Remove link' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(within(screen.getByRole('note')).getByRole('button', { name: 'Check again' }));
    expect(retryLinkAction).toHaveBeenCalled();
    rerender(<RepositoryStatusNotes repository={failed} manage={false} connection={connected()} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('An owner or admin can check it again once it’s fixed, or remove the link.');
  });

  it('keeps the old target after a failed switch and says why', () => {
    render(
      <RepositoryStatusNotes
        repository={linked({ status: 'ready', retargetFailureDetail: 'branch_protection_unavailable', retargetFailedBranch: 'feature/x', retargetFailedAt: '2026-10-11T10:00:00.000Z' })}
        manage
        connection={connected()}
      />,
    );
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('The target branch wasn’t changed');
    expect(note).toHaveTextContent('Switching to feature/x failed on');
    expect(note).toHaveTextContent('GitHub wouldn’t protect feature/x');
    expect(note).toHaveTextContent('Agents still work against aico/shop. You can try again from GitHub branches below.');
  });

  it('adds the connection note for a GitHub repository whose owner isn’t connected or whose connection is broken', () => {
    const { rerender } = render(<RepositoryStatusNotes repository={linked({ status: 'ready' })} manage connection={{ kind: 'none' }} />);
    expect(screen.getByRole('note')).toHaveTextContent('No GitHub connection for acme');
    expect(screen.getByRole('link', { name: 'Connect GitHub' })).toHaveAttribute('href', '/settings/integrations');
    rerender(<RepositoryStatusNotes repository={linked({ status: 'ready' })} manage={false} connection={connected({ status: 'invalid', statusDetail: 'owner_not_found' })} />);
    expect(screen.getByRole('note')).toHaveTextContent('Agents can’t work on this repository right now');
    expect(screen.getByRole('note')).toHaveTextContent('The GitHub connection isn’t working: GitHub no longer finds acme. An owner or admin can fix it.');
    rerender(<RepositoryStatusNotes repository={linked({ status: 'ready' })} manage connection={connected()} />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});

describe('GitHub branches section (GitHub ux §6.5)', () => {
  const props = {
    repositoryId: '01900000-0000-7000-8000-000000000010',
    repositoryName: 'shop',
    targetBranch: 'aico/shop',
    githubOwner: 'acme',
    manage: true,
    unavailableLine: null,
    canCreate: true,
  };

  it('loads in the browser, marks the target from the page and offers Set as agent base on other rows', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      respond({ items: [branch('aico/shop', { protected: true, protection: 'platform', isTarget: true }), branch('main', { isDefault: true }), branch('release', { protected: true, protection: 'other' })], nextCursor: '2' }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(<GitHubBranchesSection {...props} />);
    expect(screen.getByText('Loading branches from GitHub…')).toBeInTheDocument();
    const table = await screen.findByRole('table');
    expect(fetchMock).toHaveBeenCalledWith(`/api/repositories/${props.repositoryId}/branches`, expect.anything());
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0]!).getByText('Target')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('Protected by AI Company')).toBeInTheDocument();
    expect(within(rows[0]!).getAllByText('Agents’ target').length).toBeGreaterThan(0);
    expect(within(rows[1]!).getByText('Default')).toBeInTheDocument();
    expect(within(rows[1]!).getAllByRole('button', { name: 'Set as agent base…: main' }).length).toBeGreaterThan(0);
    expect(within(rows[2]!).getAllByText('Can’t be the target: protected on GitHub by other rules.').length).toBeGreaterThan(0);
    expect(screen.getByRole('navigation', { name: 'GitHub branch pages' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'More branches' })).toHaveAttribute('href', '/repositories/r?branches=2#github-branches-heading');
  });

  it('confirms Set as agent base with the dismiss button focused and what changes listed', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop'), branch('main', { isDefault: true })], nextCursor: null })));
    const user = userEvent.setup();
    render(<GitHubBranchesSection {...props} />);
    const [button] = await screen.findAllByRole('button', { name: 'Set as agent base…: main' });
    await user.click(button!);
    const dialog = screen.getByRole('dialog', { name: 'Make main the agents’ target branch?' });
    expect(within(dialog).getByRole('button', { name: 'Keep aico/shop' })).toHaveFocus();
    expect(dialog).toHaveTextContent('It’s GitHub’s default branch, so direct pushes to it will be refused for everyone, including admins.');
    vi.mocked(setTargetBranchAction).mockResolvedValue({ status: 'error', message: 'main is already the target branch. The page has been refreshed.', fieldErrors: {}, values: {} });
    await user.click(within(dialog).getByRole('button', { name: 'Set as agent base' }));
    expect(await within(dialog).findByText('main is already the target branch. The page has been refreshed.')).toBeInTheDocument();
  });

  it('replaces row actions with one availability line, and Viewers get no action column', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop'), branch('main')], nextCursor: null })));
    const line = 'Set as agent base: not available while an agent pull request is open (1). It becomes available when they merge or close.';
    const { rerender } = render(<GitHubBranchesSection {...props} unavailableLine={line} />);
    await screen.findByRole('table');
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Set as agent base/ })).not.toBeInTheDocument();
    rerender(<GitHubBranchesSection {...props} manage={false} />);
    expect(screen.queryByRole('columnheader', { name: 'Action' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New branch…' })).not.toBeInTheDocument();
  });

  it('fails alone: connection errors without Try again, limits and outages with it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond({ error: { code: 'GITHUB_NOT_CONNECTED', message: 'x', details: { githubOwner: 'acme' } } }, 409))
      .mockResolvedValueOnce(respond({ error: { code: 'RATE_LIMITED', message: 'x', details: { reason: 'github_proxy_limit', retryAfterSeconds: 30 } } }, 429))
      .mockResolvedValueOnce(respond({ error: { code: 'API_TIMEOUT', message: 'x' } }, 504))
      .mockResolvedValueOnce(respond({ items: [branch('aico/shop')], nextCursor: null }));
    vi.stubGlobal('fetch', fetchMock);
    const { unmount } = render(<GitHubBranchesSection {...props} />);
    expect(await screen.findByText(/Branches can’t be read: there’s no GitHub connection for acme\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    unmount();
    const user = userEvent.setup();
    render(<GitHubBranchesSection {...props} />);
    expect(await screen.findByText('Branch lists were read too often in the last minute for this organization. Try again in a minute.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('GitHub didn’t answer in time. Nothing changed.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No other branches yet. Create one with New branch.')).toBeInTheDocument();
  });

  it('opens New branch with focus on the name, the target as the default source, and SHA as the alternative', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop'), branch('main')], nextCursor: null })));
    vi.mocked(createBranchAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { name: ['task/ is reserved for agents’ branches. Choose another name.'] },
      values: {},
    });
    const user = userEvent.setup();
    render(<GitHubBranchesSection {...props} />);
    await user.click(await screen.findByRole('button', { name: 'New branch…' }));
    const dialog = screen.getByRole('dialog', { name: 'New branch in shop' });
    const name = within(dialog).getByLabelText(/^Branch name/);
    expect(name).toHaveFocus();
    expect(within(dialog).getByRole('group', { name: /Start from/ })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Branch \*/)).toHaveValue('aico/shop');
    await user.click(within(dialog).getByRole('radio', { name: 'A commit' }));
    expect(within(dialog).getByLabelText(/^Commit SHA/)).toHaveAttribute('maxlength', '40');
    await user.type(name, 'task/x');
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }));
    await waitFor(() => expect(within(dialog).getByLabelText(/^Branch name/)).toHaveFocus());
    expect(within(dialog).getByLabelText(/^Branch name/)).toHaveValue('task/x');
    expect(within(dialog).getByLabelText(/^Branch name/)).toHaveAccessibleDescription(/task\/ is reserved for agents’ branches/);
  });
});

describe('Project page Repository section (GitHub ux §9)', () => {
  const project = { id: '01900000-0000-7000-8000-000000000020', name: 'Shop', status: 'active' };
  it('offers the link dialog when connected, Connect GitHub when not, and Fix the connection when broken', () => {
    const { rerender } = render(<ProjectRepositorySection project={project} connection={connected()} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Repository' })).toBeInTheDocument();
    expect(screen.getByText(/AI Company creates one under acme on GitHub/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Link a GitHub repository…' })).toBeInTheDocument();
    rerender(<ProjectRepositorySection project={project} connection={{ kind: 'none' }} />);
    expect(screen.getByRole('link', { name: 'Connect GitHub' })).toHaveAttribute('href', '/settings/integrations');
    rerender(<ProjectRepositorySection project={project} connection={connected({ status: 'invalid', statusDetail: 'token_rejected' })} />);
    expect(screen.getByRole('link', { name: 'Fix the connection' })).toHaveAttribute('href', '/settings/integrations#github-heading');
  });
});

describe('Focus and announcements when live state removes a control (a11y fixes 3, 7, 8, 9)', () => {
  const props = {
    repositoryId: '01900000-0000-7000-8000-000000000010',
    repositoryName: 'shop',
    targetBranch: 'aico/shop',
    githubOwner: 'acme',
    manage: true,
    unavailableLine: null,
    canCreate: true,
  };
  const statusTarget = <div id="repository-status" tabIndex={-1} />;
  beforeEach(() => vi.mocked(announcePolite).mockReset());

  it('moves focus to the status note when the focused control unmounts', async () => {
    const { rerender } = render(
      <>
        {statusTarget}
        <FocusRescue targetId="repository-status">
          <button type="button">Check again</button>
        </FocusRescue>
      </>,
    );
    screen.getByRole('button', { name: 'Check again' }).focus();
    rerender(<>{statusTarget}</>);
    await waitFor(() => expect(document.getElementById('repository-status')).toHaveFocus());
  });

  it('leaves focus alone when the removed control wasn’t focused', async () => {
    const { rerender } = render(
      <>
        {statusTarget}
        <input aria-label="elsewhere" />
        <FocusRescue targetId="repository-status">
          <button type="button">Check again</button>
        </FocusRescue>
      </>,
    );
    screen.getByLabelText('elsewhere').focus();
    rerender(
      <>
        {statusTarget}
        <input aria-label="elsewhere" />
      </>,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByLabelText('elsewhere')).toHaveFocus();
  });

  it('keeps Set as agent base out of the row header and names the branch after the visible text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop'), branch('main')], nextCursor: null })));
    render(<GitHubBranchesSection {...props} />);
    const row = (await screen.findAllByRole('row'))[2]!;
    expect(within(within(row).getByRole('rowheader')).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Set as agent base…: main' })).toBeInTheDocument();
  });

  it('announces a new availability line, and explains an open confirmation that went away', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop'), branch('main')], nextCursor: null })));
    const line = 'Set as agent base: not available while an agent pull request is open (1). It becomes available when they merge or close.';
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        {statusTarget}
        <GitHubBranchesSection {...props} />
      </>,
    );
    await user.click(await screen.findByRole('button', { name: 'Set as agent base…: main' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    rerender(
      <>
        {statusTarget}
        <GitHubBranchesSection {...props} unavailableLine={line} />
      </>,
    );
    await waitFor(() =>
      expect(announcePolite).toHaveBeenCalledWith('This action is no longer available: while an agent pull request is open (1). It becomes available when they merge or close.'),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(document.getElementById('repository-status')).toHaveFocus());
    const later = 'Set as agent base: not available while an engineering task is running.';
    rerender(
      <>
        {statusTarget}
        <GitHubBranchesSection {...props} unavailableLine={later} />
      </>,
    );
    await waitFor(() => expect(announcePolite).toHaveBeenLastCalledWith(later));
  });

  it('writes loading and retry results into a persistent status region; focus moves only after a successful retry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(respond({ error: { code: 'SERVICE_UNAVAILABLE', message: 'x', details: { reason: 'github_unavailable' } } }, 503))
      .mockResolvedValueOnce(respond({ error: { code: 'SERVICE_UNAVAILABLE', message: 'x', details: { reason: 'github_unavailable' } } }, 503))
      .mockResolvedValueOnce(respond({ items: [branch('aico/shop')], nextCursor: null }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<GitHubBranchesSection {...props} />);
    const region = within(screen.getByRole('region', { name: 'GitHub branches' }));
    expect(region.getAllByRole('status').some((node) => node.textContent === 'Loading branches from GitHub…')).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(region.getAllByRole('status').some((node) => node.textContent === 'Still couldn’t load. Try again.')).toBe(true));
    expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'GitHub branches' })).toHaveFocus());
  });

  it('clears a New branch field error as the name is edited (a11y fix 4)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop')], nextCursor: null })));
    vi.mocked(createBranchAction).mockResolvedValue({ status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { name: ['Required.'] }, values: {} });
    const user = userEvent.setup();
    render(<GitHubBranchesSection {...props} />);
    await user.click(await screen.findByRole('button', { name: 'New branch…' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create branch' }));
    await waitFor(() => expect(within(dialog).getByLabelText(/^Branch name/)).toHaveAttribute('aria-invalid', 'true'));
    await user.type(within(dialog).getByLabelText(/^Branch name/), 'f');
    expect(within(dialog).getByLabelText(/^Branch name/)).not.toHaveAttribute('aria-invalid');
    expect(within(dialog).queryByText('Required.')).not.toBeInTheDocument();
  });

  it('closes Remove link with an explanation when the failure ends live, and rescues focus from Check again', async () => {
    const failed = linked({ status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'not_npm' });
    const user = userEvent.setup();
    const { rerender } = render(<RepositoryStatusNotes repository={failed} manage connection={connected()} />);
    await user.click(screen.getByRole('button', { name: 'Remove link…' }));
    rerender(<RepositoryStatusNotes repository={linked({ status: 'ready' })} manage connection={connected()} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(announcePolite).toHaveBeenCalledWith('This action is no longer available: the repository isn’t failing its check any more.');
    rerender(<RepositoryStatusNotes repository={failed} manage connection={connected()} />);
    screen.getByRole('button', { name: 'Check again' }).focus();
    rerender(<RepositoryStatusNotes repository={linked({ status: 'provisioning' })} manage connection={connected()} />);
    await waitFor(() => expect(document.getElementById('repository-status')).toHaveFocus());
  });

  it('marks a linked repository’s target as not protected yet while its check hasn’t passed (QA D3)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ items: [branch('aico/shop'), branch('main')], nextCursor: null })));
    render(<GitHubBranchesSection {...props} targetProtected={false} unavailableLine="Set as agent base: not available until the repository passes its check." />);
    const row = (await screen.findAllByRole('row'))[1]!;
    expect(within(row).getByText('Target (not protected yet)')).toBeInTheDocument();
  });
});
