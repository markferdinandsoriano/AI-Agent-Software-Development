import { E2E_DATABASE_URL, resetArtifactDirectory, resetDatabase } from '@aico/database/testing';
import { E2E_ARTIFACT_STORE_DIR, E2E_ENV_DIR, E2E_GIT_REPOS_DIR, E2E_WORKSPACE_DIR } from './artifact-store';

await resetDatabase(E2E_DATABASE_URL);
// The same guarded wipe (absolute, inside <repo>/.data, named *-e2e, never through a symlink) for every e2e directory.
for (const dir of [E2E_ARTIFACT_STORE_DIR, E2E_GIT_REPOS_DIR, E2E_WORKSPACE_DIR, E2E_ENV_DIR]) resetArtifactDirectory(dir);
console.log('E2E database reset and migrated; artifact store, repositories, workspaces and environments wiped.');
