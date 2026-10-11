import { E2E_DATABASE_URL, resetArtifactDirectory, resetDatabase } from '@aico/database/testing';
import { E2E_ARTIFACT_STORE_DIR } from './artifact-store';

await resetDatabase(E2E_DATABASE_URL);
resetArtifactDirectory(E2E_ARTIFACT_STORE_DIR);
console.log('E2E database reset and migrated; artifact store wiped.');
