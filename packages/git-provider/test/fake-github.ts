import { createHash } from 'node:crypto';
import type { FetchLike } from '../src/github.ts';

/**
 * An in-memory GitHub REST API at the fetch layer for worker and orchestration tests (ADR 0019): repositories by id and
 * name, branches, branch protection (read and write), git trees and contents (package.json), refs, pull requests and
 * statuses. Tokens map to users; a revoked token answers 401; a permission can be made to answer 403. Nothing reaches
 * api.github.com. REST only: git transport is never served (C-33).
 */
export interface FakeGitHubBranch {
  sha: string;
  /** Required status checks when protected (null: unprotected). */
  protection: string[] | null;
}

export interface FakeGitHubRepository {
  id: number;
  owner: string;
  name: string;
  defaultBranch: string;
  branches: Map<string, FakeGitHubBranch>;
  /** Root files at every branch head: path → content (lockfiles may be empty strings). */
  files: Map<string, string>;
}

export interface FakeGitHubCall {
  method: string;
  path: string;
  authorization: string | undefined;
  body: unknown;
}

export const fakeSha = (seed: string) => createHash('sha1').update(seed).digest('hex');

export class FakeGitHub {
  readonly tokens = new Map<string, string>();
  readonly repositories: FakeGitHubRepository[] = [];
  readonly calls: FakeGitHubCall[] = [];
  /** Routes answering 403 with this permission named (by path fragment). */
  readonly forbidden = new Map<string, string>();
  private nextId = 1000;

  token(login: string, token: string): this {
    this.tokens.set(token, login);
    return this;
  }

  revoke(token: string): void {
    this.tokens.delete(token);
  }

  repository(
    owner: string,
    name: string,
    options: { id?: number; defaultBranch?: string; branches?: string[]; files?: Record<string, string> } = {},
  ): FakeGitHubRepository {
    const defaultBranch = options.defaultBranch ?? 'main';
    const repository: FakeGitHubRepository = {
      id: options.id ?? this.nextId++,
      owner,
      name,
      defaultBranch,
      branches: new Map(),
      files: new Map(Object.entries(options.files ?? { 'package.json': JSON.stringify({ scripts: { build: 'tsc', test: 'vitest run' } }), 'package-lock.json': '{}' })),
    };
    for (const branch of [defaultBranch, ...(options.branches ?? [])]) repository.branches.set(branch, { sha: fakeSha(`${name}:${branch}`), protection: null });
    this.repositories.push(repository);
    return repository;
  }

  callsTo(fragment: string, method?: string): FakeGitHubCall[] {
    return this.calls.filter((call) => call.path.includes(fragment) && (!method || call.method === method));
  }

  readonly fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    const authorization = init.headers.authorization;
    this.calls.push({ method: init.method, path: `${parsed.pathname}${parsed.search}`, authorization, body: init.body ? JSON.parse(init.body) : undefined });
    const reply = (status: number, body?: unknown, headers: Record<string, string> = {}) => ({
      status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      json: async () => body ?? {},
    });
    const login = this.tokens.get(authorization?.replace(/^Bearer /, '') ?? '');
    if (!login) return reply(401, { message: 'Bad credentials' });
    for (const [fragment, permission] of this.forbidden) {
      if (parsed.pathname.includes(fragment)) return reply(403, { message: 'Resource not accessible' }, { 'x-accepted-github-permissions': `${permission}=write` });
    }
    const segments = parsed.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const json = (r: FakeGitHubRepository) => ({ id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, owner: { login: r.owner }, default_branch: r.defaultBranch, html_url: `https://github.com/${r.owner}/${r.name}` });
    if (init.method === 'GET' && segments[0] === 'repositories') {
      const repository = this.repositories.find((r) => String(r.id) === segments[1]);
      return repository ? reply(200, json(repository)) : reply(404);
    }
    if (segments[0] !== 'repos') return reply(404);
    const repository = this.repositories.find((r) => r.owner.toLowerCase() === segments[1]?.toLowerCase() && r.name === segments[2]);
    if (!repository) return reply(404);
    const rest = segments.slice(3);
    if (rest.length === 0 && init.method === 'GET') return reply(200, json(repository));
    if (rest[0] === 'branches' && rest.length >= 2) {
      const protection = rest.at(-1) === 'protection';
      const name = (protection ? rest.slice(1, -1) : rest.slice(1)).join('/');
      const branch = repository.branches.get(name);
      if (!branch) return reply(404, { message: 'Branch not found' });
      if (!protection) return reply(200, { name, commit: { sha: branch.sha }, protected: branch.protection !== null });
      if (init.method === 'GET') return branch.protection ? reply(200, { required_status_checks: { contexts: branch.protection } }) : reply(404, { message: 'Branch not protected' });
      if (init.method === 'PUT') {
        const body = JSON.parse(init.body ?? '{}') as { required_status_checks?: { contexts?: string[] } };
        branch.protection = body.required_status_checks?.contexts ?? [];
        return reply(200, {});
      }
    }
    if (init.method === 'GET' && rest[0] === 'git' && rest[1] === 'trees') {
      const sha = rest[2];
      if (![...repository.branches.values()].some((b) => b.sha === sha)) return reply(404);
      return reply(200, { sha, tree: [...repository.files.entries()].map(([path, content]) => ({ path, type: 'blob', size: Buffer.byteLength(content) })) });
    }
    if (init.method === 'GET' && rest[0] === 'contents') {
      const content = repository.files.get(rest.slice(1).join('/'));
      return content === undefined ? reply(404) : reply(200, { encoding: 'base64', content: Buffer.from(content).toString('base64') });
    }
    return reply(404, { message: 'Not Found' });
  };
}
