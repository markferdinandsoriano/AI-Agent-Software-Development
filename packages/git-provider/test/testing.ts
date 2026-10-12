import type { CredentialKey } from '../src/credentials.ts';

/**
 * `@aico/git-provider/testing`: test-only helpers, never imported by production code (S4). The fixed credentials key
 * (refused as INTEGRATION_CREDENTIALS_KEY in production) and the REST fake GitHub.
 */
export const TEST_CREDENTIAL_KEY_BASE64 = 'YWljby10ZXN0LWNyZWRlbnRpYWwta2V5LTMyLWJ5dGU=';
export const TEST_CREDENTIAL_KEY: CredentialKey = { version: 1, key: Buffer.from(TEST_CREDENTIAL_KEY_BASE64, 'base64') };
export * from './fake-github.ts';
