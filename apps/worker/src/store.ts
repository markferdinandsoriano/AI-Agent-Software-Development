import { fileURLToPath } from 'node:url';
import { createArtifactStore, type FilesystemArtifactStore, resolveArtifactStoreDir } from '@aico/artifact-store';
import type { WorkerEnv } from './env.ts';

/** The repository root, from this file (src/ in development, dist/ when bundled): both sit two levels below it. */
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** The configured artifact store (A-8: default `<repo>/.data/artifacts`, shared with the API). */
export function createWorkerArtifactStore(env: Pick<WorkerEnv, 'ARTIFACT_STORE_DRIVER' | 'ARTIFACT_STORE_DIR'>): FilesystemArtifactStore {
  return createArtifactStore({ driver: env.ARTIFACT_STORE_DRIVER, dir: resolveArtifactStoreDir(env.ARTIFACT_STORE_DIR, repoRoot) });
}
