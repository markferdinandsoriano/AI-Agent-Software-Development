import { BOARD_PROVIDER_REQUIRED_TOOLS } from '@aico/shared';
import { z } from 'zod';
import { listIn } from './linear.ts';
import { parseDate } from './normalize.ts';
import { AdapterShapeError, type BoardAdapter, type ExternalItemInput } from './types.ts';

/**
 * GitHub Issues through GitHub's hosted MCP server, from its documented tools (`get_me`, `search_repositories`,
 * `list_issues`). NOT RECORDED: `BOARD_PROVIDER_META.github_issues.importSupported` is false, so the registry neither
 * detects nor serves it until fixtures are recorded (REQ-21). Boards are the user's repositories (`owner/name`); items
 * are open issues (pull requests skipped), with their bodies.
 */

const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

const meSchema = z.object({ login: z.string().regex(/^[A-Za-z0-9-]{1,39}$/) });
const repoSchema = z.object({ full_name: z.string().regex(REPO), name: z.string().optional(), html_url: z.string().nullable().optional() });
const labelSchema = z.union([z.string(), z.object({ name: z.string() })]);
const issueSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  number: z.number().int().positive(),
  title: z.string(),
  body: z.string().nullable().optional(),
  state: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  labels: z.array(labelSchema).nullable().optional(),
  assignee: z.object({ login: z.string() }).nullable().optional(),
  updated_at: z.string().nullable().optional(),
  updatedAt: z.string().nullable().optional(),
  pull_request: z.unknown().optional(),
});
const pageInfoSchema = z.object({ hasNextPage: z.boolean().optional(), endCursor: z.string().nullable().optional() });

export const githubIssuesAdapter: BoardAdapter = {
  provider: 'github_issues',
  requiredTools: BOARD_PROVIDER_REQUIRED_TOOLS.github_issues,
  listIncludesDescriptions: true,

  async listBoards(session, limit) {
    const me = meSchema.safeParse(await session.callTool('get_me', {}));
    if (!me.success) throw new AdapterShapeError('Unexpected GitHub user response');
    const repos = listIn(await session.callTool('search_repositories', { query: `user:${me.data.login}`, perPage: Math.min(limit, 100), page: 1 }), ['items', 'repositories']);
    if (!repos) throw new AdapterShapeError('Unexpected GitHub repository search response');
    let skipped = 0;
    const boards = repos.flatMap((entry) => {
      const repo = repoSchema.safeParse(entry);
      if (!repo.success) {
        skipped++;
        return [];
      }
      const [owner] = repo.data.full_name.split('/');
      return [{ externalId: repo.data.full_name, name: repo.data.name ?? repo.data.full_name, path: owner ?? null, url: repo.data.html_url ?? null }];
    });
    return { boards: boards.slice(0, limit), skipped };
  },

  async listItems(session, board, cursor) {
    if (!REPO.test(board.externalId)) throw new AdapterShapeError('Not a GitHub repository id');
    const [owner, repo] = board.externalId.split('/') as [string, string];
    const raw = await session.callTool('list_issues', { owner, repo, state: 'OPEN', perPage: 100, ...(cursor ? { after: cursor } : {}) });
    const list = listIn(raw, ['issues', 'items']);
    if (!list) throw new AdapterShapeError('Unexpected GitHub issue list response');
    let skipped = 0;
    const items: ExternalItemInput[] = [];
    for (const entry of list) {
      const issue = issueSchema.safeParse(entry);
      if (!issue.success) {
        skipped++;
        continue;
      }
      const data = issue.data;
      if (data.pull_request !== undefined) continue;
      items.push({
        externalId: String(data.id ?? data.number),
        key: `#${data.number}`,
        title: data.title,
        description: data.body ?? '',
        status: data.state ?? null,
        url: data.html_url ?? null,
        labels: (data.labels ?? []).map((label) => (typeof label === 'string' ? label : label.name)),
        assignee: data.assignee?.login ?? null,
        externalUpdatedAt: parseDate(data.updated_at ?? data.updatedAt),
      });
    }
    const pageInfo = pageInfoSchema.safeParse(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).pageInfo : undefined);
    const next = pageInfo.success && pageInfo.data.hasNextPage && pageInfo.data.endCursor ? pageInfo.data.endCursor : null;
    return { items, skipped, next };
  },
};
