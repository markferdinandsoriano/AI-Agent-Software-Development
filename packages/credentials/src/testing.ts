import { type CredentialKeys, INTEGRATION_CREDENTIALS_KEY_PREFIX, loadCredentialKeys } from './index.ts';

/**
 * Test-only (C-14): a fixed, public, valid key so api/worker test environments and the e2e harness can seal and open
 * credentials. Never use it outside tests: it is in the repository.
 */
export const TEST_CREDENTIAL_KEY = 'dGVzdC1vbmx5LWludGVncmF0aW9uLWtleS0zMmJ5dGU=';

/** The environment variables a test process sets for the integration credential key. */
export function testCredentialEnv(): { INTEGRATION_CREDENTIALS_KEY: string; INTEGRATION_CREDENTIALS_KEY_VERSION: string } {
  return { INTEGRATION_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY, INTEGRATION_CREDENTIALS_KEY_VERSION: '1' };
}

export function testCredentialKeys(): CredentialKeys {
  return loadCredentialKeys(testCredentialEnv(), INTEGRATION_CREDENTIALS_KEY_PREFIX);
}
