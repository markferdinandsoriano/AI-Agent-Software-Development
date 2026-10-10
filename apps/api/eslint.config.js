import { defineConfig } from 'eslint/config';
import root from '../../eslint.config.js';

/**
 * Dependency rule (docs/architecture/overview.md): the API may use only the control subpath of the orchestration
 * package. The orchestration root and the agent runtime would pull model-transport code into the API process.
 * `@aico/artifact-store` is allowed (Phase 3, C-6): the API reads artifacts through its `ArtifactReader` interface.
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
        ],
        patterns: [
          {
            group: ['@aico/orchestration/*', '!@aico/orchestration/control'],
            message: 'apps/api may import only @aico/orchestration/control.',
          },
          { group: ['@aico/agent-runtime/*'], message: 'Only apps/worker runs agents (model transports).' },
        ],
      },
    ],
  },
});
