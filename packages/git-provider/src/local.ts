import { chmod, mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git, gitText, SHA_PATTERN } from './git.ts';
import {
  type CommitStatusState,
  type GitProvider,
  GitProviderError,
  type LinkedRepositoryInfo,
  RELEASE_TAG_PATTERN,
  type RepositoryInfo,
  type ResolvedRepository,
} from './provider.ts';
import { createTemplateCommit, TEMPLATE_MARKER_PATH, templateDir as defaultTemplateDir } from './template.ts';
import type { GitWorkspace } from './workspace.ts';

const PROJECT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Refuses every push that would change the default branch (REQ-16): main moves only through the orchestrator's merge,
 * a compare-and-swap `update-ref` on the bare repository that does not run hooks. Phase 6 (REQ-27): pushes to
 * `refs/tags/*` are refused too; release tags are written create-only by the orchestrator.
 */
export const PRE_RECEIVE_HOOK = `#!/bin/sh
# AI Company: changes reach main only through a merged pull request; release tags only through the orchestrator.
while read -r old new ref; do
  if [ "$ref" = "refs/heads/main" ]; then
    echo "Direct pushes to main are refused; changes reach main only through a merged pull request." >&2
    exit 1
  fi
  case "$ref" in
    refs/tags/*)
      echo "Pushes to tags are refused; release tags are created by AI Company only." >&2
      exit 1
      ;;
  esac
done
exit 0
`;

/**
 * The `local` driver (default; ADR 0011): one bare repository per project under `reposDir`, pull requests and checks
 * as database rows, a pre-receive hook refusing pushes to main.
 */
export class LocalGitProvider implements GitProvider {
  readonly kind = 'local' as const;
  readonly protocol = 'file' as const;
  private readonly templateDir: string;

  constructor(private readonly options: { reposDir: string; templateDir?: string }) {
    if (!path.isAbsolute(options.reposDir)) throw new Error('The repositories directory must be an absolute path.');
    this.templateDir = options.templateDir ?? defaultTemplateDir();
  }

  /** The bare repository of a project (its name is the project id). */
  repositoryPath(name: string): string {
    if (!PROJECT_ID.test(name)) throw new Error('A local repository name is its project id.');
    return path.join(this.options.reposDir, `${name}.git`);
  }

  remoteUrl(name: string): string {
    return this.repositoryPath(name);
  }

  gitAuthEnv(): Record<string, string> {
    return {};
  }

  async ensureRepository(input: { projectId: string }): Promise<RepositoryInfo> {
    const bare = this.repositoryPath(input.projectId);
    const info = (mainSha: string, created: boolean): RepositoryInfo => ({
      name: input.projectId,
      defaultBranch: 'main',
      targetBranch: 'main',
      externalUrl: null,
      mainSha,
      created,
      githubRepositoryId: null,
      githubOwner: null,
    });
    const existing = await this.mainSha(input.projectId).catch(() => null);
    if (existing) {
      // Adopt only a repository created from the template (S-L5).
      const marked = await git(['cat-file', '-e', `${existing}:${TEMPLATE_MARKER_PATH}`], { gitDir: bare }).then(
        () => true,
        () => false,
      );
      if (!marked) throw new GitProviderError('repository_not_adopted', 'A repository with this name already exists and was not created by AI Company (no template marker); it is not used.', false);
      await this.installHook(bare);
      return info(existing, false);
    }
    await mkdir(this.options.reposDir, { recursive: true, mode: 0o700 });
    const exists = await stat(bare).then(() => true, () => false);
    if (!exists) await mkdir(bare, { mode: 0o700 });
    await git(['init', '--quiet', '--bare'], { gitDir: bare });
    await git(['config', 'receive.denyNonFastForwards', 'false'], { gitDir: bare });
    await this.installHook(bare);
    const commit = await createTemplateCommit({ gitDir: bare, templateDir: this.templateDir });
    // Create main only if it does not exist (a concurrent provisioning that won keeps its commit).
    await git(['update-ref', 'refs/heads/main', commit, '0'.repeat(40)], { gitDir: bare }).catch(() => undefined);
    const mainSha = await this.mainSha(input.projectId);
    if (!mainSha) throw new GitProviderError('provider_unavailable', 'The repository could not be created.', true);
    return info(mainSha, true);
  }

  private async installHook(bare: string): Promise<void> {
    await mkdir(path.join(bare, 'hooks'), { recursive: true, mode: 0o700 });
    const hook = path.join(bare, 'hooks', 'pre-receive');
    await writeFile(hook, PRE_RECEIVE_HOOK, { mode: 0o700 });
    await chmod(hook, 0o700);
  }

  async mainSha(name: string): Promise<string | null> {
    const sha = await gitText(['rev-parse', '--verify', '--quiet', 'refs/heads/main^{commit}'], { gitDir: this.repositoryPath(name) }).catch(() => '');
    return SHA_PATTERN.test(sha) ? sha : null;
  }

  /** ADR 0020 (C-9): linking is GitHub-only. */
  async linkRepository(): Promise<LinkedRepositoryInfo> {
    throw new GitProviderError('provider_refused', 'Only GitHub repositories can be linked.', false);
  }

  /** The pre-receive hook protects `main`, the only target branch of a local repository (C-9). */
  async protectBranch(input: { name: string; branch: string }): Promise<void> {
    if (input.branch !== 'main') throw new GitProviderError('provider_refused', 'A local repository targets main only.', false);
    await this.installHook(this.repositoryPath(input.name));
  }

  async branchHead(input: { name: string; branch: string }): Promise<string | null> {
    if (input.branch !== 'main') return null;
    return this.mainSha(input.name);
  }

  async resolveRepository(): Promise<ResolvedRepository | null> {
    return null;
  }

  async openPullRequest(): Promise<{ number: number | null; externalUrl: string | null }> {
    return { number: null, externalUrl: null };
  }

  /** The pull request row holds the body; the orchestrator updates it. */
  async updatePullRequestBody(_input: { name: string; number: number; body: string; signal?: AbortSignal }): Promise<void> {}

  async publishStatus(_input: { name: string; sha: string; state: CommitStatusState; description: string }): Promise<void> {}

  /**
   * Stages the squash commit in the bare repository under `refs/aico/merge/<n>` (a push the hook allows), then moves
   * main with `update-ref <new> <expected>`: it fails, changing nothing, unless main is still `expectedMainSha`.
   */
  async merge(input: { name: string; number: number; squashSha: string; expectedMainSha: string; baseBranch: string; workspace: GitWorkspace }): Promise<{ mergedSha: string }> {
    // C-9: a local repository's target branch is always main (a database CHECK holds it too).
    if (input.baseBranch !== 'main') throw new GitProviderError('provider_refused', 'A local repository merges into main only.', false);
    const bare = this.repositoryPath(input.name);
    const stagingRef = `refs/aico/merge/${input.number}`;
    await input.workspace.pushRef(input.squashSha, stagingRef);
    try {
      await git(['update-ref', '-m', `merge pull request #${input.number}`, 'refs/heads/main', input.squashSha, input.expectedMainSha], { gitDir: bare });
    } catch {
      throw new GitProviderError('provider_unavailable', 'Main changed while the pull request was merging; the merge was not applied.', true);
    } finally {
      await git(['update-ref', '-d', stagingRef], { gitDir: bare }).catch(() => undefined);
    }
    return { mergedSha: input.squashSha };
  }

  async mergedState(): Promise<null> {
    return null;
  }

  async closePullRequest(): Promise<void> {}

  async deleteBranch(input: { name: string; branch: string; workspace: GitWorkspace }): Promise<void> {
    await input.workspace.deleteRemoteBranch(input.branch);
  }

  /** Create-only: `update-ref refs/tags/<tag> <sha> <zero>` fails when the tag exists; then its sha decides (A-39). */
  async createTag(input: { name: string; tag: string; sha: string }): Promise<{ created: boolean }> {
    if (!RELEASE_TAG_PATTERN.test(input.tag) || !SHA_PATTERN.test(input.sha)) throw new Error('Invalid tag or commit.');
    const bare = this.repositoryPath(input.name);
    const ref = `refs/tags/${input.tag}`;
    try {
      await git(['update-ref', '-m', `release tag ${input.tag}`, ref, input.sha, '0'.repeat(40)], { gitDir: bare });
      return { created: true };
    } catch {
      const existing = await this.tagSha(input.name, input.tag);
      if (existing === input.sha) return { created: false };
      if (existing) throw new GitProviderError('provider_refused', `The tag ${input.tag} already exists at another commit.`, false, null, 'tag_conflict');
      throw new GitProviderError('provider_unavailable', `The tag ${input.tag} could not be created.`, true);
    }
  }

  /** The commit a tag points at (null when absent). */
  async tagSha(name: string, tag: string): Promise<string | null> {
    if (!RELEASE_TAG_PATTERN.test(tag)) throw new Error('Invalid tag.');
    const sha = await gitText(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { gitDir: this.repositoryPath(name) }).catch(() => '');
    return SHA_PATTERN.test(sha) ? sha : null;
  }

  /** The local provider has no release pages: the tag and the platform's records are the release. */
  async publishRelease(): Promise<{ created: boolean; externalUrl: string | null }> {
    return { created: false, externalUrl: null };
  }
}
