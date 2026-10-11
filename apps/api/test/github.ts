import { createHash } from 'node:crypto';
import type { GitHubFetch, GitHubPermission } from '@aico/git-provider/github';

/**
 * An in-memory GitHub REST API at the fetch layer (ADR 0019 tests): the API's real GitHubClient runs against it, so
 * request shapes and error mapping are exercised end to end and nothing reaches api.github.com.
 */
export interface FakeBranch {
  sha: string;
  protected: boolean;
  /** Required status checks reported inline (null: protected but not reported, read from /protection). */
  checks: string[] | null;
  /** More protection rules returned by /protection (S2: e.g. required approvals). */
  extra?: Record<string, unknown>;
}

export interface FakeRepository {
  id: number;
  owner: string;
  name: string;
  defaultBranch: string;
  private: boolean;
  branches: Map<string, FakeBranch>;
}

export interface FakeCall {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export const sha = (seed: string) => createHash('sha1').update(seed).digest('hex');

export class FakeGitHub {
  /** token → login of the token's user. */
  readonly tokens = new Map<string, string>();
  /** lowercased login → canonical login and type. */
  readonly owners = new Map<string, { login: string; type: 'User' | 'Organization' }>();
  readonly repositories: FakeRepository[] = [];
  readonly calls: FakeCall[] = [];
  /** Permissions the probes report as missing (403). */
  readonly missing = new Set<GitHubPermission>();
  /** Answer every request with this status (rate limits, outages); null to behave. */
  failWith: { status: number; headers?: Record<string, string> } | null = null;
  expiration: string | null = null;
  private nextId = 1000;

  user(login: string, token: string): this {
    this.owners.set(login.toLowerCase(), { login, type: 'User' });
    this.tokens.set(token, login);
    return this;
  }

  organization(login: string): this {
    this.owners.set(login.toLowerCase(), { login, type: 'Organization' });
    return this;
  }

  repository(owner: string, name: string, options: { defaultBranch?: string; branches?: string[]; id?: number } = {}): FakeRepository {
    const defaultBranch = options.defaultBranch ?? 'main';
    const repository: FakeRepository = { id: options.id ?? this.nextId++, owner, name, defaultBranch, private: true, branches: new Map() };
    for (const branch of [defaultBranch, ...(options.branches ?? [])]) repository.branches.set(branch, { sha: sha(`${name}:${branch}`), protected: false, checks: null });
    this.repositories.push(repository);
    return repository;
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  callsTo(fragment: string): FakeCall[] {
    return this.calls.filter((call) => call.path.includes(fragment));
  }

  /** F1: simulated latency of every call, and the most calls seen in flight at once. */
  delayMs = 0;
  maxInFlight = 0;
  private inFlight = 0;

  /** AC-58: calls whose path contains a key wait that long; `onDelayed` fires when such a call starts waiting. */
  readonly delays = new Map<string, number>();
  onDelayed: (() => void) | null = null;

  readonly fetch: GitHubFetch = async (url, init) => {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
      const path = new URL(url).pathname;
      const delay = [...this.delays.entries()].find(([fragment]) => path.includes(fragment))?.[1];
      if (delay !== undefined) {
        this.onDelayed?.();
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      return await this.respond(url, init);
    } finally {
      this.inFlight--;
    }
  };

  private readonly respond: GitHubFetch = async (url, init) => {
    const parsed = new URL(url);
    const authorization = init.headers.authorization;
    this.calls.push({ method: init.method, path: `${parsed.pathname}${parsed.search}`, authorization, body: init.body ? JSON.parse(init.body) : undefined });
    const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => ({
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => body ?? {},
    });
    if (this.failWith) return reply(this.failWith.status, { message: 'fake failure' }, this.failWith.headers);
    const token = authorization?.replace(/^Bearer /, '') ?? '';
    const login = this.tokens.get(token);
    if (!login) return reply(401, { message: 'Bad credentials' });
    const segments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const page = Number(parsed.searchParams.get('page') ?? '1');
    const perPage = Number(parsed.searchParams.get('per_page') ?? '30');
    const paged = <T>(items: T[]) => {
      const slice = items.slice((page - 1) * perPage, page * perPage);
      return reply(200, slice, items.length > page * perPage ? { link: `<${parsed.origin}${parsed.pathname}?page=${page + 1}>; rel="next"` } : {});
    };
    const repoJson = (r: FakeRepository) => ({
      id: r.id,
      name: r.name,
      full_name: `${r.owner}/${r.name}`,
      owner: { login: r.owner },
      default_branch: r.defaultBranch,
      private: r.private,
      html_url: `https://github.com/${r.owner}/${r.name}`,
    });
    const branchJson = (name: string, b: FakeBranch) => ({
      name,
      commit: { sha: b.sha },
      protected: b.protected,
      ...(b.protected && b.checks ? { protection: { enabled: true, required_status_checks: { contexts: b.checks } } } : {}),
    });
    const probe = (permission: GitHubPermission, ok: () => ReturnType<typeof reply>) => (this.missing.has(permission) ? reply(403, { message: 'Resource not accessible' }, { 'x-accepted-github-permissions': `${permission}=read` }) : ok());

    if (init.method === 'GET' && parsed.pathname === '/user') {
      return reply(200, { login }, this.expiration ? { 'github-authentication-token-expiration': this.expiration } : {});
    }
    if (init.method === 'GET' && segments[0] === 'users' && segments.length === 2) {
      const owner = this.owners.get(segments[1]!.toLowerCase());
      return owner ? reply(200, { login: owner.login, type: owner.type }) : reply(404, { message: 'Not Found' });
    }
    if (init.method === 'GET' && segments[0] === 'orgs' && segments[2] === 'repos') {
      return paged(this.repositories.filter((r) => r.owner.toLowerCase() === segments[1]!.toLowerCase()).map(repoJson));
    }
    if (init.method === 'GET' && parsed.pathname === '/user/repos') {
      return paged(this.repositories.filter((r) => r.owner.toLowerCase() === login.toLowerCase()).map(repoJson));
    }
    if (init.method === 'GET' && segments[0] === 'repositories' && segments.length === 2) {
      const repository = this.repositories.find((r) => String(r.id) === segments[1]);
      return repository ? reply(200, repoJson(repository)) : reply(404, { message: 'Not Found' });
    }
    if (segments[0] !== 'repos') return reply(404, { message: 'Not Found' });
    const repository = this.repositories.find((r) => r.owner.toLowerCase() === segments[1]!.toLowerCase() && r.name === segments[2]);
    if (!repository) return reply(404, { message: 'Not Found' });
    const rest = segments.slice(3);
    if (init.method === 'GET' && rest[0] === 'branches' && rest.length === 1) {
      return paged([...repository.branches.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, b]) => branchJson(name, b)));
    }
    if (init.method === 'GET' && rest[0] === 'branches' && rest.length >= 2) {
      const protection = rest.at(-1) === 'protection';
      const name = protection ? rest.slice(1, -1).join('/') : rest.slice(1).join('/');
      const branch = repository.branches.get(name);
      if (protection) {
        return probe('administration', () =>
          branch?.protected ? reply(200, { required_status_checks: { contexts: branch.checks ?? [] }, ...branch.extra }) : reply(404, { message: 'Branch not protected' }),
        );
      }
      return branch ? reply(200, branchJson(name, branch)) : reply(404, { message: 'Branch not found' });
    }
    if (init.method === 'GET' && rest[0] === 'contents') return probe('contents', () => reply(200, []));
    if (init.method === 'GET' && rest[0] === 'pulls') return probe('pull_requests', () => reply(200, []));
    if (init.method === 'GET' && rest[0] === 'commits' && rest.at(-1) === 'statuses') return probe('statuses', () => reply(200, []));
    if (init.method === 'GET' && rest[0] === 'commits' && rest.length === 2) {
      const found = [...repository.branches.values()].some((b) => b.sha === rest[1]);
      return found ? reply(200, { sha: rest[1] }) : reply(422, { message: 'No commit found' });
    }
    if (init.method === 'POST' && rest[0] === 'git' && rest[1] === 'refs') {
      const body = JSON.parse(init.body ?? '{}') as { ref: string; sha: string };
      const name = body.ref.replace(/^refs\/heads\//, '');
      if (repository.branches.has(name) || [...repository.branches.keys()].some((b) => b.startsWith(`${name}/`) || name.startsWith(`${b}/`))) {
        return reply(422, { message: 'Reference already exists' });
      }
      repository.branches.set(name, { sha: body.sha, protected: false, checks: null });
      return reply(201, { ref: body.ref, object: { sha: body.sha } });
    }
    return reply(404, { message: 'Not Found' });
  };
}

/** Fine-grained-shaped tokens for tests (never real). */
export const testToken = (label: string) => `github_pat_${createHash('sha256').update(label).digest('hex').slice(0, 60)}`;

/** The default for apps built in tests: any GitHub call fails loudly instead of reaching the network. */
export const noGitHub: GitHubFetch = async () => {
  throw new Error('GitHub was called by a test that did not set up a fake GitHub.');
};
