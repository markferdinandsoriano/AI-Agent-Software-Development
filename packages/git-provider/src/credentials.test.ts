import { TEST_CREDENTIAL_KEY, TEST_CREDENTIAL_KEY_BASE64 } from '../test/testing.ts';
import { describe, expect, it } from 'vitest';
import {
  CredentialDecryptError,
  decryptSecret,
  encryptSecret,
  isCredentialKeyText,
  parseCredentialKey,
  isTestCredentialKey,
  tokenLast4,
} from './credentials.ts';

const TOKEN = `github_pat_${'A1b2C3d4'.repeat(8)}`;
const ORG_A = '01900000-0000-7000-8000-00000000000a';
const ORG_B = '01900000-0000-7000-8000-00000000000b';

function failure(fn: () => unknown): CredentialDecryptError {
  try {
    fn();
  } catch (error) {
    if (error instanceof CredentialDecryptError) return error;
    throw error;
  }
  throw new Error('expected a CredentialDecryptError');
}

describe('credential encryption (ADR 0018, TS-1)', () => {
  it('round-trips with the same key and organization', () => {
    const secret = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    expect(secret.iv).toHaveLength(12);
    expect(secret.tag).toHaveLength(16);
    expect(secret.keyVersion).toBe(1);
    expect(Buffer.from(secret.ciphertext).toString('utf8')).not.toContain('github_pat_');
    expect(decryptSecret(secret, TEST_CREDENTIAL_KEY, ORG_A)).toBe(TOKEN);
  });

  it('binds the ciphertext to the organization (AAD)', () => {
    const secret = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    expect(failure(() => decryptSecret(secret, TEST_CREDENTIAL_KEY, ORG_B)).reason).toBe('authentication_failed');
  });

  it('refuses any tampered byte of the ciphertext, iv or tag', () => {
    const secret = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    for (const field of ['ciphertext', 'iv', 'tag'] as const) {
      const copy = { ...secret, [field]: Uint8Array.from(secret[field]) };
      copy[field][0] = copy[field][0]! ^ 0xff;
      expect(failure(() => decryptSecret(copy, TEST_CREDENTIAL_KEY, ORG_A)).reason, field).toBe('authentication_failed');
    }
    expect(failure(() => decryptSecret({ ...secret, iv: secret.iv.slice(0, 8) }, TEST_CREDENTIAL_KEY, ORG_A)).reason).toBe('authentication_failed');
  });

  it('refuses another key version and another key', () => {
    const secret = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    expect(failure(() => decryptSecret(secret, { ...TEST_CREDENTIAL_KEY, version: 2 }, ORG_A)).reason).toBe('key_version_mismatch');
    const other = parseCredentialKey(Buffer.alloc(32, 7).toString('base64'), 1)!;
    expect(failure(() => decryptSecret(secret, other, ORG_A)).reason).toBe('authentication_failed');
  });

  it('uses a fresh IV for every encryption', () => {
    const one = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    const two = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    expect(Buffer.from(one.iv).equals(Buffer.from(two.iv))).toBe(false);
    expect(Buffer.from(one.ciphertext).equals(Buffer.from(two.ciphertext))).toBe(false);
  });

  it('never puts the plaintext in a decrypt error', () => {
    const secret = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, ORG_A);
    const error = failure(() => decryptSecret(secret, TEST_CREDENTIAL_KEY, ORG_B));
    expect(`${String(error)} ${error.message} ${JSON.stringify(error)}`).not.toContain(TOKEN.slice(11, 19));
  });

  it('parses only base64 of exactly 32 bytes with a positive version', () => {
    expect(parseCredentialKey(undefined, 1)).toBeNull();
    expect(parseCredentialKey('', 1)).toBeNull();
    expect(parseCredentialKey(Buffer.alloc(16).toString('base64'), 1)).toBeNull();
    expect(parseCredentialKey(Buffer.alloc(33).toString('base64'), 1)).toBeNull();
    expect(parseCredentialKey('not base64 at all!!!', 1)).toBeNull();
    expect(parseCredentialKey(TEST_CREDENTIAL_KEY_BASE64, 0)).toBeNull();
    expect(parseCredentialKey(TEST_CREDENTIAL_KEY_BASE64, 3)).toMatchObject({ version: 3 });
    expect(parseCredentialKey(TEST_CREDENTIAL_KEY_BASE64, 1)!.key.length).toBe(32);
    expect(isCredentialKeyText(TEST_CREDENTIAL_KEY_BASE64)).toBe(true);
    // S4: production code recognizes the published test key (to refuse it) without carrying it.
    expect(isTestCredentialKey(TEST_CREDENTIAL_KEY_BASE64)).toBe(true);
    expect(isTestCredentialKey(Buffer.alloc(32, 7).toString('base64'))).toBe(false);
    expect(isTestCredentialKey(undefined)).toBe(false);
  });

  it('shows the last four characters only', () => {
    expect(tokenLast4(TOKEN)).toBe('C3d4');
  });
});
