import { describe, expect, it } from 'vitest';
import { githubIssuesAdapter } from './github-issues.ts';
import { adfText, jiraAdapter } from './jira.ts';
import { linearAdapter } from './linear.ts';
import { stubSession } from './test-session.ts';

/**
 * Linear, Jira and GitHub Issues: shapes from each vendor's tool documentation, NOT from recorded responses. These tests
 * pin the adapters' own mapping only; the providers stay out of detection until fixtures are recorded (REQ-21).
 */
describe('unrecorded adapters (documented shapes only)', () => {
  it('Linear: teams are boards, issues carry descriptions; pageInfo threads the cursor', async () => {
    const session = stubSession({
      list_teams: () => ({ teams: [{ id: 't1', name: 'Engineering', key: 'ENG' }, { name: 'broken' }] }),
      list_issues: () => ({
        issues: [{ id: 'i1', identifier: 'ENG-142', title: 'Fix login', description: 'Steps', state: { name: 'Todo' }, url: 'https://linear.app/x/issue/ENG-142', labels: [{ name: 'bug' }], assignee: { name: 'dana' }, updatedAt: '2026-10-01T00:00:00Z' }],
        pageInfo: { hasNextPage: true, endCursor: 'abc' },
      }),
    });
    expect(await linearAdapter.listBoards(session, 50)).toEqual({ boards: [{ externalId: 't1', name: 'Engineering', path: 'ENG', url: null }], skipped: 1 });
    const items = await linearAdapter.listItems(session, { externalId: 't1', url: null }, null);
    expect(items.next).toBe('abc');
    expect(items.items[0]).toMatchObject({ key: 'ENG-142', description: 'Steps', status: 'Todo', labels: ['bug'], assignee: 'dana' });
  });

  it('Jira: projects of each site are boards; ADF descriptions become text', async () => {
    const session = stubSession({
      getAccessibleAtlassianResources: () => [{ id: 'cloud-1', name: 'acme', url: 'https://acme.atlassian.net' }],
      getVisibleJiraProjects: () => ({ values: [{ id: '1', key: 'ENG', name: 'Engineering' }, { id: '2', key: 'bad key', name: 'x' }] }),
      searchJiraIssuesUsingJql: () => ({
        issues: [{ id: '10001', key: 'ENG-7', fields: { summary: 'Fix', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] }, status: { name: 'To Do' }, labels: ['a'], assignee: { displayName: 'Dana' }, updated: '2026-10-01T00:00:00.000+0000' } }],
        isLast: true,
      }),
    });
    const boards = await jiraAdapter.listBoards(session, 50);
    expect(boards).toEqual({ boards: [{ externalId: 'cloud-1/ENG', name: 'Engineering', path: 'acme', url: 'https://acme.atlassian.net/browse/ENG' }], skipped: 1 });
    const items = await jiraAdapter.listItems(session, boards.boards[0]!, null);
    expect(session.calls.at(-1)?.args).toMatchObject({ cloudId: 'cloud-1', jql: 'project = "ENG" ORDER BY updated DESC' });
    expect(items.items[0]).toMatchObject({ key: 'ENG-7', description: 'Hello', url: 'https://acme.atlassian.net/browse/ENG-7', assignee: 'Dana' });
    expect(items.next).toBeNull();
    expect(adfText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }] }] })).toBe('a\nb\n');
  });

  it('GitHub Issues: repositories are boards; pull requests are skipped', async () => {
    const session = stubSession({
      get_me: () => ({ login: 'octo' }),
      search_repositories: () => ({ items: [{ full_name: 'octo/app', name: 'app', html_url: 'https://github.com/octo/app' }] }),
      list_issues: () => ({ issues: [{ id: 1, number: 5, title: 'Bug', body: 'Body', state: 'open', html_url: 'https://github.com/octo/app/issues/5', labels: ['bug'], updated_at: '2026-10-01T00:00:00Z' }, { number: 6, title: 'PR', pull_request: {} }] }),
    });
    expect((await githubIssuesAdapter.listBoards(session, 50)).boards).toEqual([{ externalId: 'octo/app', name: 'app', path: 'octo', url: 'https://github.com/octo/app' }]);
    const items = await githubIssuesAdapter.listItems(session, { externalId: 'octo/app', url: null }, null);
    expect(items.items).toHaveLength(1);
    expect(items.items[0]).toMatchObject({ externalId: '1', key: '#5', description: 'Body', labels: ['bug'] });
    expect(session.calls.at(-1)).toEqual({ name: 'list_issues', args: { owner: 'octo', repo: 'app', state: 'OPEN', perPage: 100 } });
  });
});
