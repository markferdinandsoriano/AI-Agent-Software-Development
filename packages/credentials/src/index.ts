import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Stored credentials (ADR 0019): AES-256-GCM with a random 12-byte IV and a 16-byte tag, the AAD binding each secret
 * to a purpose and the ids of the row that owns it, and a per-row key version for rotation. Node built-ins only.
 *
 * Keys come from environment variables named by a prefix (REQ-49), so any credential kind can use this package:
 * `<PREFIX>` (base64, 32 bytes) is the current key, `<PREFIX>_VERSION` (integer ≥ 1, default 1) its version, and
 * `<PREFIX>_V<n>` older keys kept so rows sealed before a rotation still decrypt.
 */

export const INTEGRATION_CREDENTIALS_KEY_PREFIX = 'INTEGRATION_CREDENTIALS_KEY';
/** The AAD purpose of MCP connection secrets (A-12). */
export const MCP_CONNECTION_CREDENTIAL_PURPOSE = 'mcp_connection';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_KEY_VERSION = 1_000_000;
const ALGORITHM = 'aes-256-gcm';

export interface CredentialKeys {
  readonly current: { readonly version: number; readonly key: Buffer };
  /** Every key this process can decrypt with, the current one included. */
  readonly byVersion: ReadonlyMap<number, Buffer>;
}

export interface SealedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
  keyVersion: number;
}

/** A stored secret could not be opened: wrong key or version, wrong AAD, or tampered bytes. Carries no detail. */
export class CredentialDecryptError extends Error {
  constructor() {
    super('Stored credential could not be decrypted');
    this.name = 'CredentialDecryptError';
  }
}

/** A key variable is missing or invalid. The message names the variable, never its value. */
export class CredentialKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CredentialKeyError';
  }
}

export type CredentialKeyEnv = Readonly<Record<string, string | undefined>>;

const PREFIX_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

function checkPrefix(prefix: string): void {
  if (!PREFIX_PATTERN.test(prefix)) throw new CredentialKeyError('Credential key prefix must be an upper-case environment variable name');
}

function parseKey(name: string, value: string): Buffer {
  // Buffer.from(…, 'base64') silently skips invalid characters, so the shape is checked first.
  if (!BASE64_32_BYTES.test(value)) throw new CredentialKeyError(`${name} must be 32 bytes, base64 (generate one with: openssl rand -base64 32)`);
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES) throw new CredentialKeyError(`${name} must be 32 bytes, base64 (generate one with: openssl rand -base64 32)`);
  return key;
}

function parseVersion(name: string, value: string | undefined): number {
  if (value === undefined) return 1;
  const version = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(version) || version < 1 || version > MAX_KEY_VERSION)
    throw new CredentialKeyError(`${name} must be an integer from 1 to ${MAX_KEY_VERSION}`);
  return version;
}

/**
 * Loads the keys named by `prefix` (e.g. `loadCredentialKeys(process.env, 'INTEGRATION_CREDENTIALS_KEY')`).
 * Throws CredentialKeyError when the current key is missing or any key or version is invalid.
 */
export function loadCredentialKeys(env: CredentialKeyEnv, prefix: string): CredentialKeys {
  checkPrefix(prefix);
  const raw = env[prefix];
  if (raw === undefined || raw === '') throw new CredentialKeyError(`${prefix} is required (32 bytes, base64; generate one with: openssl rand -base64 32)`);
  const key = parseKey(prefix, raw);
  const version = parseVersion(`${prefix}_VERSION`, env[`${prefix}_VERSION`]);
  const byVersion = new Map<number, Buffer>([[version, key]]);
  const oldKeyName = new RegExp(`^${prefix}_V([1-9]\\d{0,6})$`);
  for (const [name, value] of Object.entries(env)) {
    const match = oldKeyName.exec(name);
    if (!match || value === undefined || value === '') continue;
    const oldVersion = parseVersion(name, match[1]);
    const oldKey = parseKey(name, value);
    if (oldVersion === version) {
      if (!oldKey.equals(key)) throw new CredentialKeyError(`${name} differs from ${prefix}, which has the same version`);
      continue;
    }
    byVersion.set(oldVersion, oldKey);
  }
  return { current: { version, key }, byVersion };
}

/**
 * Like loadCredentialKeys, but null when `<prefix>` is absent or empty (REQ-41: outside production the platform runs
 * without stored credentials). A present but invalid key still throws.
 */
export function loadOptionalCredentialKeys(env: CredentialKeyEnv, prefix: string): CredentialKeys | null {
  checkPrefix(prefix);
  const raw = env[prefix];
  if (raw === undefined || raw === '') return null;
  return loadCredentialKeys(env, prefix);
}

/**
 * The additional authenticated data of a secret: `<purpose>:<part>:<part>…`. The purpose separates credential kinds
 * that may share a key; the parts (row ids) bind the secret to its owner, so a sealed value copied to another row,
 * organization or kind never opens.
 */
export function credentialAad(purpose: string, ...parts: string[]): string {
  if (!/^[a-z][a-z0-9_]*$/.test(purpose)) throw new Error('Credential AAD purpose must be lower_snake_case');
  if (parts.length === 0 || parts.some((part) => part === '' || part.includes(':')))
    throw new Error('Credential AAD needs at least one part, none empty or containing ":"');
  return [purpose, ...parts].join(':');
}

/** The sealed column groups of an MCP connection: the stored secret, a pending sign-in, an authorization code. */
export const MCP_CONNECTION_SEALED_COLUMNS = ['secret', 'pending', 'oauthCode'] as const;
export type McpConnectionSealedColumn = (typeof MCP_CONNECTION_SEALED_COLUMNS)[number];

/**
 * AAD of an MCP connection's secrets: `mcp_connection:<organizationId>:<connectionId>:<column>` (REQ-35). The column
 * part binds each value to its column group too, so a sealed `pending` or `oauthCode` value copied into `secret` (or
 * the other way round) never opens.
 */
export function mcpConnectionAad(organizationId: string, connectionId: string, column: McpConnectionSealedColumn): string {
  if (!(MCP_CONNECTION_SEALED_COLUMNS as readonly string[]).includes(column)) throw new Error('Unknown MCP connection sealed column');
  return credentialAad(MCP_CONNECTION_CREDENTIAL_PURPOSE, organizationId, connectionId, column);
}

export function encryptSecret(keys: CredentialKeys, aad: string, plaintext: string): SealedSecret {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keys.current.key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return { ciphertext, iv, tag: cipher.getAuthTag(), keyVersion: keys.current.version };
}

/** Opens a sealed secret; any failure is a CredentialDecryptError without detail (no oracle, nothing echoed). */
export function decryptSecret(keys: CredentialKeys, aad: string, sealed: SealedSecret): string {
  const key = keys.byVersion.get(sealed.keyVersion);
  // GCM accepts truncated tags unless the length is pinned: a 4-byte tag is forgeable, so exact lengths are required.
  if (!key || sealed.iv.length !== IV_BYTES || sealed.tag.length !== TAG_BYTES) throw new CredentialDecryptError();
  try {
    const decipher = createDecipheriv(ALGORITHM, key, sealed.iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(sealed.tag);
    return Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new CredentialDecryptError();
  }
}

/** Secrets shorter than this show no last four characters: four of a short token is too large a share of it. */
export const SECRET_LAST4_MIN_LENGTH = 16;

/** The last four characters shown to admins (`secretLast4`), only for secrets of at least 16 characters. */
export function secretLast4(secret: string): string | null {
  return secret.length >= SECRET_LAST4_MIN_LENGTH ? secret.slice(-4) : null;
}
