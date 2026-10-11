import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CredentialDecryptError,
  CredentialKeyError,
  credentialAad,
  decryptSecret,
  encryptSecret,
  INTEGRATION_CREDENTIALS_KEY_PREFIX,
  loadCredentialKeys,
  loadOptionalCredentialKeys,
  MCP_CONNECTION_CREDENTIAL_PURPOSE,
  mcpConnectionAad,
  secretLast4,
} from './index.ts';
import { TEST_CREDENTIAL_KEY, testCredentialEnv, testCredentialKeys } from './testing.ts';

const PREFIX = INTEGRATION_CREDENTIALS_KEY_PREFIX;
const keyB64 = () => randomBytes(32).toString('base64');
const keys = loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64() }, PREFIX);
const ORG = '0190f5d4-0000-7000-8000-000000000001';
const CONN = '0190f5d4-0000-7000-8000-000000000002';
const aad = mcpConnectionAad(ORG, CONN, 'secret');

function errorText(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return `${String(error)} ${JSON.stringify(error)} ${(error as Error).stack ?? ''}`;
  }
  throw new Error('expected a throw');
}

describe('encryptSecret / decryptSecret', () => {
  it('round-trips with a fresh 12-byte IV and a 16-byte tag each time', () => {
    const a = encryptSecret(keys, aad, 'tok_123456');
    const b = encryptSecret(keys, aad, 'tok_123456');
    expect(a.iv).toHaveLength(12);
    expect(a.tag).toHaveLength(16);
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(a.ciphertext.includes(Buffer.from('tok_123456'))).toBe(false);
    expect(decryptSecret(keys, aad, a)).toBe('tok_123456');
    expect(a.keyVersion).toBe(1);
  });

  it('round-trips unicode and empty plaintexts', () => {
    expect(decryptSecret(keys, aad, encryptSecret(keys, aad, 'päss ✓ 秘密'))).toBe('päss ✓ 秘密');
    expect(decryptSecret(keys, aad, encryptSecret(keys, aad, ''))).toBe('');
  });

  it("refuses another organization's or connection's AAD", () => {
    const sealed = encryptSecret(keys, aad, 'x');
    const OTHER = '0190f5d4-0000-7000-8000-000000000003';
    expect(() => decryptSecret(keys, mcpConnectionAad(OTHER, CONN, 'secret'), sealed)).toThrow(CredentialDecryptError);
    expect(() => decryptSecret(keys, mcpConnectionAad(ORG, OTHER, 'secret'), sealed)).toThrow(CredentialDecryptError);
  });

  it("refuses a value sealed for another column group of the same connection (S7: pending or oauthCode moved into secret)", () => {
    const pending = encryptSecret(keys, mcpConnectionAad(ORG, CONN, 'pending'), '{"state":"s"}');
    const code = encryptSecret(keys, mcpConnectionAad(ORG, CONN, 'oauthCode'), 'code');
    expect(() => decryptSecret(keys, mcpConnectionAad(ORG, CONN, 'secret'), pending)).toThrow(CredentialDecryptError);
    expect(() => decryptSecret(keys, mcpConnectionAad(ORG, CONN, 'secret'), code)).toThrow(CredentialDecryptError);
    expect(() => decryptSecret(keys, mcpConnectionAad(ORG, CONN, 'pending'), code)).toThrow(CredentialDecryptError);
    expect(decryptSecret(keys, mcpConnectionAad(ORG, CONN, 'pending'), pending)).toBe('{"state":"s"}');
  });

  it('refuses the same ids under a different purpose prefix (domain separation, A-12)', () => {
    const sealed = encryptSecret(keys, aad, 'x');
    expect(() => decryptSecret(keys, credentialAad('git_connection', ORG, CONN), sealed)).toThrow(CredentialDecryptError);
    expect(() => decryptSecret(keys, `${ORG}:${CONN}`, sealed)).toThrow(CredentialDecryptError);
  });

  it('detects a tampered ciphertext, IV or tag', () => {
    for (const field of ['ciphertext', 'iv', 'tag'] as const) {
      const sealed = encryptSecret(keys, aad, 'secret');
      sealed[field][0]! ^= 1;
      expect(() => decryptSecret(keys, aad, sealed)).toThrow(CredentialDecryptError);
    }
  });

  it('refuses a truncated tag (GCM would otherwise accept short tags) and a wrong IV length', () => {
    const sealed = encryptSecret(keys, aad, 'secret');
    expect(() => decryptSecret(keys, aad, { ...sealed, tag: sealed.tag.subarray(0, 4) })).toThrow(CredentialDecryptError);
    expect(() => decryptSecret(keys, aad, { ...sealed, iv: Buffer.concat([sealed.iv, Buffer.from([0])]) })).toThrow(CredentialDecryptError);
  });

  it('refuses a key version it does not hold, and a different key', () => {
    const sealed = encryptSecret(keys, aad, 'secret');
    expect(() => decryptSecret(keys, aad, { ...sealed, keyVersion: 9 })).toThrow(CredentialDecryptError);
    const other = loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64() }, PREFIX);
    expect(() => decryptSecret(other, aad, sealed)).toThrow(CredentialDecryptError);
  });

  it('never puts the plaintext or the key into the decrypt error', () => {
    const sealed = encryptSecret(keys, aad, 'tok_SUPERSECRET');
    sealed.tag[0]! ^= 1;
    const text = errorText(() => decryptSecret(keys, aad, sealed));
    expect(text).not.toContain('tok_SUPERSECRET');
    expect(text).not.toContain(keys.current.key.toString('base64'));
  });
});

describe('loadCredentialKeys', () => {
  it('decrypts rows sealed with an older key version after rotation and seals with the current one', () => {
    const v1 = keyB64();
    const old = loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: v1 }, PREFIX);
    const sealed = encryptSecret(old, aad, 'legacy');
    const rotated = loadCredentialKeys(
      { INTEGRATION_CREDENTIALS_KEY: keyB64(), INTEGRATION_CREDENTIALS_KEY_VERSION: '2', INTEGRATION_CREDENTIALS_KEY_V1: v1 },
      PREFIX,
    );
    expect(decryptSecret(rotated, aad, sealed)).toBe('legacy');
    expect(encryptSecret(rotated, aad, 'new').keyVersion).toBe(2);
    expect([...rotated.byVersion.keys()].sort()).toEqual([1, 2]);
  });

  it('loads any prefix identically (REQ-49: the GitHub connection can adopt it)', () => {
    const key = keyB64();
    const git = loadCredentialKeys({ GIT_CREDENTIALS_KEY: key, GIT_CREDENTIALS_KEY_VERSION: '3', INTEGRATION_CREDENTIALS_KEY: keyB64() }, 'GIT_CREDENTIALS_KEY');
    expect(git.current.version).toBe(3);
    expect(git.current.key.equals(Buffer.from(key, 'base64'))).toBe(true);
    expect(git.byVersion.size).toBe(1);
    const integration = loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: key, INTEGRATION_CREDENTIALS_KEY_VERSION: '3' }, PREFIX);
    const sealed = encryptSecret(integration, aad, 'same');
    expect(decryptSecret(git, aad, sealed)).toBe('same');
  });

  it('ignores variables of another prefix that merely start with this one', () => {
    const loaded = loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64(), INTEGRATION_CREDENTIALS_KEYRING_V2: 'junk', INTEGRATION_CREDENTIALS_KEY_VX: 'junk' }, PREFIX);
    expect([...loaded.byVersion.keys()]).toEqual([1]);
  });

  it('rejects a missing, short, long or non-base64 key, naming the variable and never echoing the value', () => {
    expect(() => loadCredentialKeys({}, PREFIX)).toThrow(/INTEGRATION_CREDENTIALS_KEY is required/);
    expect(() => loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: '' }, PREFIX)).toThrow(CredentialKeyError);
    const bad = [
      Buffer.from('short-key-value').toString('base64'),
      randomBytes(48).toString('base64'),
      `${keyB64().slice(0, 40)}!!!=`,
      ` ${keyB64()}`,
    ];
    for (const value of bad) {
      const text = errorText(() => loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: value }, PREFIX));
      expect(text).toMatch(/INTEGRATION_CREDENTIALS_KEY must be 32 bytes, base64/);
      expect(text).not.toContain(value.trim());
    }
  });

  it('rejects an invalid old key with its own variable name', () => {
    const text = errorText(() =>
      loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64(), INTEGRATION_CREDENTIALS_KEY_VERSION: '2', INTEGRATION_CREDENTIALS_KEY_V1: 'c2hvcnQ=' }, PREFIX),
    );
    expect(text).toMatch(/INTEGRATION_CREDENTIALS_KEY_V1 must be 32 bytes, base64/);
    expect(text).not.toContain('c2hvcnQ=');
  });

  it('rejects a version that is not a positive integer', () => {
    for (const version of ['0', '-1', '1.5', 'two', '', '99999999999'])
      expect(() => loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64(), INTEGRATION_CREDENTIALS_KEY_VERSION: version }, PREFIX)).toThrow(
        /INTEGRATION_CREDENTIALS_KEY_VERSION must be an integer from 1/,
      );
  });

  it('rejects an old-version variable that disagrees with the current key of the same version', () => {
    expect(() =>
      loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64(), INTEGRATION_CREDENTIALS_KEY_V1: keyB64() }, PREFIX),
    ).toThrow(/INTEGRATION_CREDENTIALS_KEY_V1 differs from INTEGRATION_CREDENTIALS_KEY/);
    const same = keyB64();
    expect(loadCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: same, INTEGRATION_CREDENTIALS_KEY_V1: same }, PREFIX).byVersion.size).toBe(1);
  });

  it('rejects a malformed prefix', () => {
    expect(() => loadCredentialKeys({}, 'lower_case')).toThrow(/prefix/);
    expect(() => loadCredentialKeys({}, '')).toThrow(/prefix/);
  });
});

describe('loadOptionalCredentialKeys', () => {
  it('returns null when the key is absent or empty (REQ-41 outside production), and validates it when present', () => {
    expect(loadOptionalCredentialKeys({}, PREFIX)).toBeNull();
    expect(loadOptionalCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: '' }, PREFIX)).toBeNull();
    expect(loadOptionalCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: keyB64() }, PREFIX)?.current.version).toBe(1);
    expect(() => loadOptionalCredentialKeys({ INTEGRATION_CREDENTIALS_KEY: 'c2hvcnQ=' }, PREFIX)).toThrow(CredentialKeyError);
  });
});

describe('credentialAad', () => {
  it('binds a purpose prefix and the ids (REQ-35)', () => {
    expect(MCP_CONNECTION_CREDENTIAL_PURPOSE).toBe('mcp_connection');
    expect(mcpConnectionAad(ORG, CONN, 'secret')).toBe(`mcp_connection:${ORG}:${CONN}:secret`);
    expect(mcpConnectionAad(ORG, CONN, 'pending')).toBe(`mcp_connection:${ORG}:${CONN}:pending`);
    expect(mcpConnectionAad(ORG, CONN, 'oauthCode')).toBe(`mcp_connection:${ORG}:${CONN}:oauthCode`);
    expect(() => mcpConnectionAad(ORG, CONN, 'other' as never)).toThrow(/column/);
    expect(credentialAad('git_connection', ORG)).toBe(`git_connection:${ORG}`);
  });

  it('refuses ambiguous parts (a separator or an empty part) and a malformed purpose', () => {
    expect(() => credentialAad('mcp_connection', 'a:b', 'c')).toThrow(/part/);
    expect(() => credentialAad('mcp_connection', '')).toThrow(/part/);
    expect(() => credentialAad('mcp_connection')).toThrow(/part/);
    expect(() => credentialAad('MCP', ORG)).toThrow(/purpose/);
  });
});

describe('secretLast4', () => {
  it('shows the last four characters only of secrets of at least 16 characters (S4)', () => {
    expect(secretLast4('pk_1234567890abcdef')).toBe('cdef');
    expect(secretLast4('abcdefghijklmnop')).toBe('mnop');
    expect(secretLast4('abcdefghijklmno')).toBeNull();
    expect(secretLast4('pk_123456789')).toBeNull();
    expect(secretLast4('')).toBeNull();
  });
});

describe('@aico/credentials/testing', () => {
  it('exposes a fixed valid key for test environments', () => {
    expect(Buffer.from(TEST_CREDENTIAL_KEY, 'base64')).toHaveLength(32);
    expect(testCredentialEnv()).toEqual({ INTEGRATION_CREDENTIALS_KEY: TEST_CREDENTIAL_KEY, INTEGRATION_CREDENTIALS_KEY_VERSION: '1' });
    const sealed = encryptSecret(testCredentialKeys(), aad, 'x');
    expect(decryptSecret(loadCredentialKeys(testCredentialEnv(), PREFIX), aad, sealed)).toBe('x');
  });
});
