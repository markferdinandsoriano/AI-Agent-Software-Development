import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const apiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Lints source text as if it were a non-test file in apps/api/src, with apps/api's ESLint config. */
async function restrictedImports(source: string, file = 'src/modules/fixture/service.ts'): Promise<string[]> {
  const eslint = new ESLint({ cwd: apiDir });
  const [result] = await eslint.lintText(source, { filePath: path.join(apiDir, file) });
  return (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports').map((m) => m.message);
}

describe('apps/api dependency rule (docs/architecture/overview.md)', () => {
  it('rejects the orchestration root, other orchestration subpaths and the agent runtime in API source', async () => {
    const messages = await restrictedImports(
      [
        "import { Orchestrator } from '@aico/orchestration';",
        "import { createCompany } from '@aico/orchestration/testing';",
        "import { FakeTransport } from '@aico/agent-runtime';",
        'export const used = [Orchestrator, createCompany, FakeTransport];',
        '',
      ].join('\n'),
    );
    expect(messages).toHaveLength(3);
    expect(messages.filter((m) => m.includes('only @aico/orchestration/control'))).toHaveLength(2);
    expect(messages.filter((m) => m.includes('Only apps/worker runs agents'))).toHaveLength(1);
  });

  it('rejects git and sandbox packages: only the worker runs git and podman (Phase 4)', async () => {
    const messages = await restrictedImports(
      [
        "import { LocalGitProvider } from '@aico/git-provider';",
        "import { PodmanSandboxRunner } from '@aico/execution-sandbox';",
        'export const used = [LocalGitProvider, PodmanSandboxRunner];',
        '',
      ].join('\n'),
    );
    expect(messages).toHaveLength(2);
    expect(messages.filter((m) => m.includes('Only apps/worker runs'))).toHaveLength(2);
  });

  it('rejects the MCP client: only the worker talks to MCP servers (ADR 0019, REQ-37, C-16)', async () => {
    const messages = await restrictedImports(
      [
        "import { openMcpSession } from '@aico/mcp-client';",
        "import { startFakeMcpServer } from '@aico/mcp-client/testing';",
        'export const used = [openMcpSession, startFakeMcpServer];',
        '',
      ].join('\n'),
    );
    expect(messages).toHaveLength(2);
    expect(messages.every((m) => m.includes('Only apps/worker talks to MCP servers'))).toBe(true);
  });

  it('declares no MCP client or HTTP client dependency: the API makes no outbound call for integrations (AC-44)', async () => {
    const pkg = JSON.parse(await import('node:fs').then((fs) => fs.readFileSync(path.join(apiDir, 'package.json'), 'utf8'))) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const names = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)];
    expect(names).not.toContain('@aico/mcp-client');
    expect(names).not.toContain('@modelcontextprotocol/sdk');
    expect(names).not.toContain('undici');
    expect(names).toContain('@aico/credentials');
  });

  it('keeps the integrations module free of network APIs (no fetch, http or sockets)', async () => {
    const fs = await import('node:fs');
    const dir = path.join(apiDir, 'src/modules/integrations');
    const sources = fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));
    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source).not.toMatch(/\bfetch\(|node:(https?|net|tls|dns|http2)|from 'undici'/);
    }
  });

  it('allows only the @aico/git-provider/github subpath (ADR 0020, C-1, AC-14)', async () => {
    expect(await restrictedImports("import { GitHubClient } from '@aico/git-provider/github';\nexport const used = GitHubClient;\n")).toEqual([]);
    const messages = await restrictedImports(
      [
        "import { GitHubGitProvider } from '@aico/git-provider';",
        "import { git } from '@aico/git-provider/git';",
        'export const used = [GitHubGitProvider, git];',
        '',
      ].join('\n'),
    );
    expect(messages).toHaveLength(2);
    expect(messages.every((m) => m.includes('only @aico/git-provider/github'))).toBe(true);
  });

  it('allows @aico/orchestration/control', async () => {
    expect(await restrictedImports("import { retryTask } from '@aico/orchestration/control';\nexport const used = retryTask;\n")).toEqual([]);
  });

  it('gives the app only the reader (S3)', async () => {
    const { readOnlyArtifactStore, FilesystemArtifactStore } = await import('@aico/artifact-store');
    const reader = readOnlyArtifactStore(new FilesystemArtifactStore({ root: '/nonexistent/artifacts' }));
    expect(Object.keys(reader).sort()).toEqual(['exists', 'get']);
    const server = await import('node:fs').then((fs) => fs.readFileSync(path.join(apiDir, 'src/server.ts'), 'utf8'));
    expect(server).toMatch(/readOnlyArtifactStore\(/);
  });

  it('allows @aico/artifact-store (read-only artifact access, Phase 3 C-6)', async () => {
    expect(
      await restrictedImports("import { createArtifactStore } from '@aico/artifact-store';\nexport const used = createArtifactStore;\n"),
    ).toEqual([]);
  });
});
