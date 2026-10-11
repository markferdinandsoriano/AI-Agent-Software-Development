import { defineConfig } from 'eslint/config';
import root from '../../eslint.config.js';

/**
 * Dependency rule (docs/architecture/overview.md): the API may use only the control subpath of the orchestration
 * package. The orchestration root and the agent runtime would pull model-transport code into the API process.
 * `@aico/artifact-store` is allowed (Phase 3, C-6): the API reads artifacts through its `ArtifactReader` interface.
 * Phase 4: only the worker runs git and podman, so `@aico/git-provider` and `@aico/execution-sandbox` are refused.
 * ADR 0019 (REQ-37, C-16): only the worker talks to MCP servers, so `@aico/mcp-client` is refused; the API makes no
 * outbound call for integrations (it seals secrets, enqueues jobs and reads snapshots).
 */
export default defineConfig(root, {
  files: ['**/*.ts'],
  // Tests may drive the real orchestrator (fake transport) to produce runs; they are never bundled.
  ignores: ['**/*.test.ts', 'test/**'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        paths: [
          { name: '@aico/orchestration', message: 'apps/api may import only @aico/orchestration/control.' },
          { name: '@aico/agent-runtime', message: 'Only apps/worker runs agents (model transports).' },
          { name: '@aico/execution-sandbox', message: 'Only apps/worker runs sandboxes; the API reads check results from the database.' },
          { name: '@aico/git-provider', message: 'Only apps/worker runs git; the API reads repository state from the database.' },
          { name: '@aico/mcp-client', message: 'Only apps/worker talks to MCP servers; the API enqueues integration jobs and reads snapshots.' },
        ],
        patterns: [
          {
            group: ['@aico/orchestration/*', '!@aico/orchestration/control'],
            message: 'apps/api may import only @aico/orchestration/control.',
          },
          { group: ['@aico/agent-runtime/*'], message: 'Only apps/worker runs agents (model transports).' },
          { group: ['@aico/execution-sandbox/*', '@aico/git-provider/*'], message: 'Only apps/worker runs git and sandboxes.' },
          { group: ['@aico/mcp-client/*'], message: 'Only apps/worker talks to MCP servers; the API enqueues integration jobs and reads snapshots.' },
        ],
      },
    ],
  },
});
