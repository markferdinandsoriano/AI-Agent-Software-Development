import { fileURLToPath } from 'node:url';

/**
 * The artifact store root shared by the e2e API (reads) and worker (writes): one absolute path, so both processes see
 * the same objects (A-8, edge 11). `e2e/reset-db.ts` wipes it before each run.
 */
export const E2E_ARTIFACT_STORE_DIR = fileURLToPath(new URL('../../../.data/artifacts-e2e', import.meta.url));

/**
 * The local git provider's bare repositories and the run workspaces (with their git dirs) for e2e: isolated from the
 * development worker's `.data/repos` and `.data/workspaces`, and wiped by `e2e/reset-db.ts` (REQ-30). The worker's
 * startup sweep only ever sees these.
 */
export const E2E_GIT_REPOS_DIR = fileURLToPath(new URL('../../../.data/repos-e2e', import.meta.url));
export const E2E_WORKSPACE_DIR = fileURLToPath(new URL('../../../.data/workspaces-e2e', import.meta.url));

/** Phase 6: the environment edges' run files of the fake deployment driver, wiped like the other e2e directories. */
export const E2E_ENV_DIR = fileURLToPath(new URL('../../../.data/environments-e2e', import.meta.url));
