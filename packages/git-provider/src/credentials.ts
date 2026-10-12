import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Credential encryption (ADR 0020): AES-256-GCM with a 12-byte random IV, a 16-byte tag, the organization id as
 * additional authenticated data (a ciphertext copied to another organization fails to decrypt) and a key version stored
 * per row so keys can rotate. The one place a stored token is decrypted: the API (verify, list, branches) and the worker
 * (providers) both call `decryptSecret` here and nowhere else.
 */
export interface EncryptedSecret {
  ciphertext: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  tag: Uint8Array<ArrayBuffer>;
  keyVersion: number;
}

/** A stored secret as read back (any byte array). */
export interface StoredSecret {
  ciphertext: Uint8Array;
  iv: Uint8Array;
  tag: Uint8Array;
  keyVersion: number;
}

export interface CredentialKey {
  version: number;
  /** Exactly 32 bytes. */
  key: Buffer;
}

export type CredentialDecryptFailure = 'key_version_mismatch' | 'authentication_failed';

/** A decrypt failure. Its message is fixed: it never contains the plaintext, the key or the ciphertext. */
export class CredentialDecryptError extends Error {
  readonly reason: CredentialDecryptFailure;
  constructor(reason: CredentialDecryptFailure) {
    super(reason === 'key_version_mismatch' ? 'The credential was encrypted with another key version.' : 'The credential could not be decrypted.');
    this.name = 'CredentialDecryptError';
    this.reason = reason;
  }
}

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** Strict base64 (standard alphabet, padded). */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** True when `value` is base64 of exactly 32 bytes (INTEGRATION_CREDENTIALS_KEY). */
export function isCredentialKeyText(value: string): boolean {
  return BASE64.test(value) && Buffer.from(value, 'base64').length === KEY_BYTES;
}

/** The key from INTEGRATION_CREDENTIALS_KEY (base64 of 32 bytes) and INTEGRATION_CREDENTIALS_KEY_VERSION; null when missing or malformed. */
export function parseCredentialKey(base64: string | undefined, version: number): CredentialKey | null {
  if (base64 === undefined || !isCredentialKeyText(base64.trim())) return null;
  if (!Number.isInteger(version) || version < 1) return null;
  return { version, key: Buffer.from(base64.trim(), 'base64') };
}

export function encryptSecret(plain: string, key: CredentialKey, aad: string): EncryptedSecret {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key.key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { ciphertext: new Uint8Array(ciphertext), iv: new Uint8Array(iv), tag: new Uint8Array(cipher.getAuthTag()), keyVersion: key.version };
}

/** Throws CredentialDecryptError on a version mismatch, a wrong key or AAD, or any tampered byte. */
export function decryptSecret(secret: StoredSecret, key: CredentialKey, aad: string): string {
  if (secret.keyVersion !== key.version) throw new CredentialDecryptError('key_version_mismatch');
  if (secret.iv.length !== IV_BYTES || secret.tag.length !== TAG_BYTES) throw new CredentialDecryptError('authentication_failed');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key.key, Buffer.from(secret.iv), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(secret.tag));
    return Buffer.concat([decipher.update(Buffer.from(secret.ciphertext)), decipher.final()]).toString('utf8');
  } catch {
    throw new CredentialDecryptError('authentication_failed');
  }
}

/** The last four characters shown to Owners and Admins (never more). */
export function tokenLast4(token: string): string {
  return token.slice(-4);
}

/**
 * S4: the fixed test key lives in `@aico/git-provider/testing` only; production code knows just its SHA-256, so the API
 * and the worker can refuse it as INTEGRATION_CREDENTIALS_KEY when NODE_ENV=production.
 */
const TEST_CREDENTIAL_KEY_SHA256 = '55ce6108599b4698840a9e1ad79348c7d0cdf4df0be592a38c6a22417f7992d0';

/** True when `base64` is the published test key (refused in production). */
export function isTestCredentialKey(base64: string | undefined): boolean {
  return base64 !== undefined && createHash('sha256').update(base64.trim()).digest('hex') === TEST_CREDENTIAL_KEY_SHA256;
}
