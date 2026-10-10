import { fileURLToPath } from 'node:url';

/**
 * The artifact store root shared by the e2e API (reads) and worker (writes): one absolute path, so both processes see
 * the same objects (A-8, edge 11). `e2e/reset-db.ts` wipes it before each run.
 */
export const E2E_ARTIFACT_STORE_DIR = fileURLToPath(new URL('../../../.data/artifacts-e2e', import.meta.url));
