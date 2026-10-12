import { BOARD_PROVIDER_REQUIRED_TOOLS } from '@aico/shared';
import { z } from 'zod';
import { listIn } from './linear.ts';
import { httpsUrlOrNull, parseDate } from './normalize.ts';
import { AdapterShapeError, type BoardAdapter, type ExternalBoardInput, type ExternalItemInput } from './types.ts';

/**
 * Jira through Atlassian's hosted MCP server, from its documented tools (`getAccessibleAtlassianResources`,
 * `getVisibleJiraProjects`, `searchJiraIssuesUsingJql`). NOT RECORDED: `BOARD_PROVIDER_META.jira.importSupported` is
 * false, so the registry neither detects nor serves it until fixtures are recorded (REQ-21). Boards are projects
 * (`<cloudId>/<KEY>`, path = site name); issues come newest-updated first with their descriptions (plain text or
 * Atlassian Document Format, flattened to text).
 */

const MAX_SITES = 5;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,49}$/;

const siteSchema = z.object({ id: z.string().min(1).max(200), name: z.string(), url: z.string() });
const projectSchema = z.object({ id: z.union([z.string(), z.number()]).optional(), key: z.string(), name: z.string() });
const userSchema = z.object({ displayName: z.string().nullable().optional() }).nullable().optional();
const issueSchema = z.object({
  id: z.union([z.string().min(1).max(200), z.number()]).transform(String),
  key: z.string(),
  fields: z.object({
    summary: z.string(),
    description: z.unknown().optional(),
    status: z.object({ name: z.string() }).nullable().optional(),
    labels: z.array(z.string()).nullable().optional(),
    assignee: userSchema,
    updated: z.string().nullable().optional(),
  }),
});
const searchSchema = z.object({ issues: z.array(z.unknown()), nextPageToken: z.string().nullable().optional(), isLast: z.boolean().optional() });

const ADF_BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'rule', 'tableRow']);

/** Atlassian Document Format (or a string) as plain text: text nodes joined, block nodes ending a line. */
export function adfText(node: unknown, depth = 0): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object' || depth > 30) return '';
  const value = node as { type?: unknown; text?: unknown; content?: unknown };
  if (value.type === 'hardBreak') return '\n';
  if (typeof value.text === 'string') return value.text;
  const inner = Array.isArray(value.content) ? value.content.map((child) => adfText(child, depth + 1)).join('') : '';
  return ADF_BLOCKS.has(String(value.type)) ? `${inner}\n` : inner;
}

function splitBoardId(externalId: string): { cloudId: string; key: string } {
  const index = externalId.lastIndexOf('/');
  const key = externalId.slice(index + 1);
  if (index <= 0 || !PROJECT_KEY.test(key)) throw new AdapterShapeError('Not a Jira board id');
  return { cloudId: externalId.slice(0, index), key };
}

export const jiraAdapter: BoardAdapter = {
  provider: 'jira',
  requiredTools: BOARD_PROVIDER_REQUIRED_TOOLS.jira,
  listIncludesDescriptions: true,

  async listBoards(session, limit) {
    const sites = listIn(await session.callTool('getAccessibleAtlassianResources', {}), ['resources', 'sites', 'data']);
    if (!sites) throw new AdapterShapeError('Unexpected Atlassian resources response');
    const boards: ExternalBoardInput[] = [];
    let skipped = 0;
    for (const entry of sites.slice(0, MAX_SITES)) {
      const site = siteSchema.safeParse(entry);
      if (!site.success) {
        skipped++;
        continue;
      }
      const projects = listIn(await session.callTool('getVisibleJiraProjects', { cloudId: site.data.id }), ['values', 'projects', 'data']);
      if (!projects) throw new AdapterShapeError('Unexpected Jira project list response');
      for (const raw of projects) {
        const project = projectSchema.safeParse(raw);
        if (!project.success || !PROJECT_KEY.test(project.data.key)) {
          skipped++;
          continue;
        }
        const siteUrl = httpsUrlOrNull(site.data.url);
        boards.push({
          externalId: `${site.data.id}/${project.data.key}`,
          name: project.data.name,
          path: site.data.name,
          url: siteUrl ? new URL(`/browse/${project.data.key}`, siteUrl).href : null,
        });
        if (boards.length >= limit) return { boards, skipped };
      }
    }
    return { boards, skipped };
  },

  async listItems(session, board, cursor) {
    const { cloudId, key } = splitBoardId(board.externalId);
    const raw = await session.callTool('searchJiraIssuesUsingJql', {
      cloudId,
      jql: `project = "${key}" ORDER BY updated DESC`,
      maxResults: 100,
      fields: ['summary', 'description', 'status', 'labels', 'assignee', 'updated'],
      ...(cursor ? { nextPageToken: cursor } : {}),
    });
    const parsed = searchSchema.safeParse(raw);
    if (!parsed.success) throw new AdapterShapeError('Unexpected Jira search response');
    const site = board.url ? new URL(board.url).origin : null;
    let skipped = 0;
    const items: ExternalItemInput[] = [];
    for (const entry of parsed.data.issues) {
      const issue = issueSchema.safeParse(entry);
      if (!issue.success) {
        skipped++;
        continue;
      }
      const { fields } = issue.data;
      items.push({
        externalId: issue.data.id,
        key: issue.data.key,
        title: fields.summary,
        description: adfText(fields.description ?? '').trim(),
        status: fields.status?.name ?? null,
        url: site ? `${site}/browse/${encodeURIComponent(issue.data.key)}` : null,
        labels: fields.labels ?? [],
        assignee: fields.assignee?.displayName ?? null,
        externalUpdatedAt: parseDate(fields.updated),
      });
    }
    const next = parsed.data.isLast === true ? null : (parsed.data.nextPageToken ?? null);
    return { items, skipped, next };
  },
};
