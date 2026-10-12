import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';

/**
 * A local fake of the GitHub REST endpoints the API's GitHub client and the worker's link and retarget jobs call (ADR
 * 0020, REQ-57): users, the token's user, an organization's repositories, repositories by id, branches, branch
 * protection, commits, git refs, trees and contents. In-memory and dependency-free (run with `node`), it refuses to start
 * unless NODE_ENV=test, so no e2e run ever reaches api.github.com or github.com (REQ-37, C-33). Git transport (push,
 * fetch) is not served: e2e never starts a coding run on a GitHub repository.
 */

export const FAKE_GITHUB_PORT = 4390;
export const FAKE_GITHUB_URL = `http://127.0.0.1:${FAKE_GITHUB_PORT}`;
/** The organization the token reaches, and the token itself (fine-grained shape; accepted only by this fake). */
export const FAKE_GITHUB_OWNER = 'acme-e2e';
export const FAKE_GITHUB_TOKEN = `github_pat_${'E2eFakeToken0'.repeat(4)}`;
/** A fixed 32-byte test key for the API and the worker (INTEGRATION_CREDENTIALS_KEY); e2e only. */
export const E2E_CREDENTIALS_KEY = Buffer.alloc(32, 0x5a).toString('base64');
/** A repository that passes the npm compatibility check, and one that uses pnpm (fails it as `not_npm`). */
export const FAKE_REPOSITORY = { id: 4_242_001, name: 'todo-app' } as const;
export const FAKE_PNPM_REPOSITORY = { id: 4_242_002, name: 'pnpm-site' } as const;

interface Branch {
  sha: string;
  /** Required status check contexts; null when unprotected. */
  protection: string[] | null;
}
interface Repository {
  id: number;
  name: string;
  defaultBranch: string;
  private: boolean;
  branches: Map<string, Branch>;
  files: Map<string, string>;
}

const sha = (seed: string) => createHash('sha1').update(seed).digest('hex');

function seedRepositories(): Repository[] {
  const npm = new Map([
    ['package.json', JSON.stringify({ name: 'todo-app', scripts: { build: 'tsc -p .', test: 'vitest run', lint: 'eslint .' } })],
    ['package-lock.json', '{"lockfileVersion":3}'],
  ]);
  const repositories: Repository[] = [
    {
      id: FAKE_REPOSITORY.id,
      name: FAKE_REPOSITORY.name,
      defaultBranch: 'main',
      private: true,
      branches: new Map([
        ['main', { sha: sha('todo-main'), protection: null }],
        ['develop', { sha: sha('todo-develop'), protection: null }],
        ['release', { sha: sha('todo-release'), protection: ['ci/build'] }],
      ]),
      files: npm,
    },
    {
      id: FAKE_PNPM_REPOSITORY.id,
      name: FAKE_PNPM_REPOSITORY.name,
      defaultBranch: 'main',
      private: false,
      branches: new Map([['main', { sha: sha('pnpm-main'), protection: null }]]),
      files: new Map([
        ['package.json', JSON.stringify({ name: 'pnpm-site', scripts: { build: 'vite build', test: 'vitest' } })],
        ['pnpm-lock.yaml', 'lockfileVersion: 9'],
      ]),
    },
  ];
  // Enough more to page (30 per page): the dialog's "Load more repositories".
  for (let index = 1; index <= 31; index += 1) {
    const name = `service-${String(index).padStart(2, '0')}`;
    repositories.push({ id: 4_243_000 + index, name, defaultBranch: 'main', private: true, branches: new Map([['main', { sha: sha(name), protection: null }]]), files: npm });
  }
  return repositories;
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  response.end(body === null ? '' : JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

/** A page of `items` with GitHub's Link header when more follow. */
function page<T>(response: ServerResponse, url: URL, items: T[], toJson: (item: T) => unknown): void {
  const perPage = Math.min(100, Math.max(1, Number(url.searchParams.get('per_page') ?? '30') || 30));
  const number = Math.max(1, Number(url.searchParams.get('page') ?? '1') || 1);
  const slice = items.slice((number - 1) * perPage, number * perPage);
  const headers: Record<string, string> = {};
  if (number * perPage < items.length) {
    const next = new URL(url.toString());
    next.searchParams.set('page', String(number + 1));
    headers.link = `<${next.toString()}>; rel="next"`;
  }
  json(response, 200, slice.map(toJson), headers);
}

export function createFakeGitHub(): Server {
  const repositories = seedRepositories();
  const byName = (owner: string, name: string) => (owner.toLowerCase() === FAKE_GITHUB_OWNER ? repositories.find((repo) => repo.name === name) : undefined);
  const repositoryJson = (repo: Repository) => ({
    id: repo.id,
    name: repo.name,
    full_name: `${FAKE_GITHUB_OWNER}/${repo.name}`,
    owner: { login: FAKE_GITHUB_OWNER, type: 'Organization' },
    default_branch: repo.defaultBranch,
    private: repo.private,
    html_url: `https://github.com/${FAKE_GITHUB_OWNER}/${repo.name}`,
  });
  const branchJson = (name: string, branch: Branch) => ({
    name,
    commit: { sha: branch.sha },
    protected: branch.protection !== null,
    ...(branch.protection !== null ? { protection: { enabled: true, required_status_checks: { contexts: branch.protection, checks: branch.protection.map((context) => ({ context })) } } } : {}),
  });

  return createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', FAKE_GITHUB_URL);
      const segments = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
      const method = request.method ?? 'GET';
      if (url.pathname === '/__health') return json(response, 200, { ok: true });
      if (request.headers.authorization !== `Bearer ${FAKE_GITHUB_TOKEN}`) return json(response, 401, { message: 'Bad credentials' });

      if (method === 'GET' && url.pathname === '/user') return json(response, 200, { login: 'e2e-bot', type: 'User' });
      if (method === 'GET' && segments[0] === 'users' && segments.length === 2) {
        return segments[1]?.toLowerCase() === FAKE_GITHUB_OWNER ? json(response, 200, { login: FAKE_GITHUB_OWNER, type: 'Organization' }) : json(response, 404, { message: 'Not Found' });
      }
      if (method === 'GET' && segments[0] === 'orgs' && segments[2] === 'repos') {
        if (segments[1]?.toLowerCase() !== FAKE_GITHUB_OWNER) return json(response, 404, { message: 'Not Found' });
        return page(response, url, [...repositories].sort((a, b) => a.name.localeCompare(b.name)), repositoryJson);
      }
      if (method === 'GET' && segments[0] === 'repositories' && segments.length === 2) {
        const repo = repositories.find((item) => String(item.id) === segments[1]);
        return repo ? json(response, 200, repositoryJson(repo)) : json(response, 404, { message: 'Not Found' });
      }
      if (segments[0] !== 'repos' || segments.length < 4) return json(response, 404, { message: 'Not Found' });
      const repo = byName(segments[1] ?? '', segments[2] ?? '');
      if (!repo) return json(response, 404, { message: 'Not Found' });
      const [, , , resource, ...rest] = segments;

      if (resource === 'branches' && method === 'GET' && rest.length === 0) {
        const names = [...repo.branches.keys()].sort((a, b) => a.localeCompare(b));
        return page(response, url, names, (name) => branchJson(name, repo.branches.get(name) as Branch));
      }
      if (resource === 'branches' && rest.length >= 1) {
        // A branch name with "/" arrives encoded as one segment; protection is the last segment.
        const protection = rest.at(-1) === 'protection' && rest.length >= 2;
        const name = (protection ? rest.slice(0, -1) : rest).join('/');
        const branch = repo.branches.get(name);
        if (!branch) return json(response, 404, { message: 'Branch not found' });
        if (!protection && method === 'GET') return json(response, 200, branchJson(name, branch));
        if (protection && method === 'GET') {
          return branch.protection === null ? json(response, 404, { message: 'Branch not protected' }) : json(response, 200, { required_status_checks: { strict: true, contexts: branch.protection } });
        }
        if (protection && method === 'PUT') {
          const body = (await readBody(request)) as { required_status_checks?: { contexts?: unknown } } | null;
          const contexts = Array.isArray(body?.required_status_checks?.contexts) ? body.required_status_checks.contexts.filter((c): c is string => typeof c === 'string') : [];
          branch.protection = contexts;
          return json(response, 200, { required_status_checks: { strict: true, contexts } });
        }
      }
      if (resource === 'commits' && method === 'GET') {
        if (rest.at(-1) === 'statuses') return json(response, 200, []);
        const ref = rest.join('/');
        const known = [...repo.branches.values()].find((branch) => branch.sha === ref) ?? repo.branches.get(ref);
        return known ? json(response, 200, { sha: known.sha }) : json(response, 422, { message: 'No commit found for SHA' });
      }
      if (resource === 'git' && rest[0] === 'refs' && method === 'POST') {
        const body = (await readBody(request)) as { ref?: unknown; sha?: unknown } | null;
        const ref = typeof body?.ref === 'string' ? body.ref : '';
        const target = typeof body?.sha === 'string' ? body.sha : '';
        const name = ref.replace(/^refs\/heads\//, '');
        if (!ref.startsWith('refs/heads/') || !name) return json(response, 422, { message: 'Invalid ref' });
        // An existing name, or a directory/file conflict (`aico` vs `aico/x`), is "Reference already exists".
        const conflict = [...repo.branches.keys()].some((existing) => existing === name || existing.startsWith(`${name}/`) || name.startsWith(`${existing}/`));
        if (conflict) return json(response, 422, { message: 'Reference already exists' });
        if (![...repo.branches.values()].some((branch) => branch.sha === target)) return json(response, 422, { message: 'Object does not exist' });
        repo.branches.set(name, { sha: target, protection: null });
        return json(response, 201, { ref, object: { sha: target, type: 'commit' } });
      }
      if (resource === 'git' && rest[0] === 'trees' && method === 'GET') {
        return json(response, 200, { sha: rest[1], truncated: false, tree: [...repo.files.entries()].map(([path, content]) => ({ path, type: 'blob', size: Buffer.byteLength(content) })) });
      }
      if (resource === 'contents' && method === 'GET') {
        const path = rest.join('/');
        if (path === '') return json(response, 200, [...repo.files.keys()].map((name) => ({ name, path: name, type: 'file' })));
        const content = repo.files.get(path);
        return content === undefined ? json(response, 404, { message: 'Not Found' }) : json(response, 200, { path, encoding: 'base64', content: Buffer.from(content).toString('base64') });
      }
      if (resource === 'pulls' && method === 'GET' && rest.length === 0) return json(response, 200, []);
      return json(response, 404, { message: 'Not Found' });
    })().catch(() => json(response, 500, { message: 'Fake GitHub failed' }));
  });
}

/** `node e2e/fake-github.ts`: started by playwright.config.ts as a web server (test only). */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV !== 'test') {
    console.error('fake-github refuses to start unless NODE_ENV=test.');
    process.exit(1);
  }
  const server = createFakeGitHub();
  server.listen(FAKE_GITHUB_PORT, '127.0.0.1', () => console.log(`fake GitHub on ${FAKE_GITHUB_URL}`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
