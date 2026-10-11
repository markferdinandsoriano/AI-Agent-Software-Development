import { type CredentialKeys, decryptSecret, encryptSecret, mcpConnectionAad, type SealedSecret } from '@aico/credentials';
import type { McpConnection, Prisma } from '@aico/database';
import { createOAuthFetch, isMcpError, type McpSession, oauthMetadataSchema, openMcpSession, refreshTokens } from '@aico/mcp-client';
import { z } from 'zod';
import type { IntegrationsContext } from './context.ts';
import { RefreshFailedError, StaleConnectionError } from './failures.ts';

/**
 * Stored MCP credentials in the worker (ADR 0019). Sealed groups of McpConnection (AAD
 * `mcp_connection:<organizationId>:<connectionId>`):
 * - `secret*`: `{ bearer }` (bearer) or `{ accessToken, refreshToken, expiresAt, clientSecret }` (OAuth);
 * - `pending*`: `{ state, verifier?, clientSecret? }` while sign-in is pending;
 * - `oauthCode*`: the callback's authorization code, as a plain string.
 *
 * Opened values live only in memory for the job; nothing here logs or returns them past the session.
 */

type Tx = Prisma.TransactionClient;
type SealedPrefix = 'secret' | 'pending' | 'oauthCode';

/** Access tokens closer than this to their expiry are refreshed before use (REQ-15). */
export const REFRESH_MARGIN_MS = 60_000;

/** A refresh calls the token endpoint while holding the connection's row lock, so it gets more than TX_OPTIONS. */
const REFRESH_TX_OPTIONS = { timeout: 45_000, maxWait: 30_000 } as const;

export function sealedColumns(prefix: SealedPrefix, sealed: SealedSecret | null): Record<string, Uint8Array<ArrayBuffer> | number | null> {
  return {
    [`${prefix}Ciphertext`]: sealed ? new Uint8Array(sealed.ciphertext) : null,
    [`${prefix}Iv`]: sealed ? new Uint8Array(sealed.iv) : null,
    [`${prefix}Tag`]: sealed ? new Uint8Array(sealed.tag) : null,
    [`${prefix}KeyVersion`]: sealed ? sealed.keyVersion : null,
  };
}

type SealedRow = Pick<McpConnection, 'id' | 'organizationId'> & Partial<Record<`${SealedPrefix}${'Ciphertext' | 'Iv' | 'Tag'}`, Uint8Array | null>> & Partial<Record<`${SealedPrefix}KeyVersion`, number | null>>;

/** The plaintext of a sealed group, or null when the group is empty. Throws CredentialDecryptError. */
export function openSealed(keys: CredentialKeys, row: SealedRow, prefix: SealedPrefix): string | null {
  const ciphertext = row[`${prefix}Ciphertext`];
  const iv = row[`${prefix}Iv`];
  const tag = row[`${prefix}Tag`];
  const keyVersion = row[`${prefix}KeyVersion`];
  if (!ciphertext || !iv || !tag || keyVersion === null || keyVersion === undefined) return null;
  return decryptSecret(keys, mcpConnectionAad(row.organizationId, row.id), { ciphertext: Buffer.from(ciphertext), iv: Buffer.from(iv), tag: Buffer.from(tag), keyVersion });
}

export function seal(keys: CredentialKeys, row: Pick<McpConnection, 'id' | 'organizationId'>, plaintext: string): SealedSecret {
  return encryptSecret(keys, mcpConnectionAad(row.organizationId, row.id), plaintext);
}

const bearerSecretSchema = z.object({ bearer: z.string().min(1) });
export const oauthSecretSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().nullable().default(null),
  expiresAt: z.string().nullable().default(null),
  clientSecret: z.string().nullable().default(null),
});
export type OAuthSecret = z.infer<typeof oauthSecretSchema>;
export const pendingSchema = z.object({ state: z.string().min(1), verifier: z.string().optional(), clientSecret: z.string().optional() });

/** The decrypted secret of a connection: the bearer token, or the OAuth token set. Null when none is stored. */
export function openConnectionSecret(keys: CredentialKeys, row: McpConnection): { kind: 'bearer'; token: string } | { kind: 'oauth'; secret: OAuthSecret } | null {
  const plaintext = openSealed(keys, row, 'secret');
  if (plaintext === null) return null;
  const json: unknown = JSON.parse(plaintext);
  if (row.authType === 'bearer') return { kind: 'bearer', token: bearerSecretSchema.parse(json).bearer };
  return { kind: 'oauth', secret: oauthSecretSchema.parse(json) };
}

/**
 * Locks the connection row (FOR NO KEY UPDATE) and re-reads it. Null when it is gone or disabled; StaleConnectionError
 * when its credential changed since `revision` was read (A-11).
 */
export async function lockConnection(tx: Tx, input: { connectionId: string; organizationId: string; revision: number }): Promise<McpConnection | null> {
  await tx.$queryRaw`SELECT id FROM "McpConnection" WHERE id = ${input.connectionId}::uuid AND "organizationId" = ${input.organizationId}::uuid FOR NO KEY UPDATE`;
  const row = await tx.mcpConnection.findFirst({ where: { id: input.connectionId, organizationId: input.organizationId } });
  if (!row || row.status === 'disabled') return null;
  if (row.credentialRevision !== input.revision) throw new StaleConnectionError();
  return row;
}

/**
 * An OAuth access token fit for use: the stored one unless it expires within REFRESH_MARGIN_MS (or `rejected` names it
 * as refused by the server), in which case it is refreshed under the connection's row lock. The secret is re-read after
 * the lock, so concurrent jobs refresh once and the others reuse the new token (REQ-15, Review Focus 5).
 */
export async function freshAccessToken(ctx: IntegrationsContext, conn: McpConnection, rejected: string | null): Promise<string> {
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockConnection(tx, { connectionId: conn.id, organizationId: conn.organizationId, revision: conn.credentialRevision });
    if (!row) throw new StaleConnectionError();
    const opened = openConnectionSecret(ctx.keys, row);
    if (opened?.kind !== 'oauth') throw new RefreshFailedError();
    const { secret } = opened;
    const expiring = secret.expiresAt !== null && Date.parse(secret.expiresAt) - Date.now() < REFRESH_MARGIN_MS;
    if (rejected === null ? !expiring : secret.accessToken !== rejected) return secret.accessToken;
    const meta = oauthMetadataSchema.safeParse(row.oauthMetadata);
    if (!secret.refreshToken || !meta.success || !row.oauthClientId) throw new RefreshFailedError();
    let tokens;
    try {
      tokens = await refreshTokens(
        meta.data,
        { clientId: row.oauthClientId, clientSecret: secret.clientSecret, refreshToken: secret.refreshToken },
        createOAuthFetch({ allowLoopback: ctx.allowLoopback, ...(ctx.lookup ? { lookup: ctx.lookup } : {}) }),
      );
    } catch (error) {
      if (isMcpError(error) && error.kind === 'auth') throw new RefreshFailedError();
      throw error;
    }
    const next: OAuthSecret = { ...secret, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt };
    // Not a credential change: credentialRevision stays, so jobs that read it before the refresh still write.
    await tx.mcpConnection.update({ where: { id: row.id }, data: sealedColumns('secret', seal(ctx.keys, row, JSON.stringify(next))) });
    return tokens.accessToken;
  }, REFRESH_TX_OPTIONS);
}

/** The token to present: the bearer token, or an OAuth access token refreshed when about to expire. */
async function accessTokenOf(ctx: IntegrationsContext, conn: McpConnection): Promise<string> {
  const opened = openConnectionSecret(ctx.keys, conn);
  if (!opened) throw new StaleConnectionError();
  if (opened.kind === 'bearer') return opened.token;
  const { expiresAt, accessToken } = opened.secret;
  if (expiresAt !== null && Date.parse(expiresAt) - Date.now() < REFRESH_MARGIN_MS) return freshAccessToken(ctx, conn, null);
  return accessToken;
}

/**
 * Opens a session for `conn` (read at job start), runs `fn` and always closes it. A disabled connection is never
 * contacted (callers check). An OAuth access token the server refuses is refreshed once (under the lock) and retried.
 */
export async function withConnectionSession<T>(ctx: IntegrationsContext, conn: McpConnection, fn: (session: McpSession) => Promise<T>): Promise<T> {
  const open = (accessToken: string) =>
    openMcpSession({
      url: conn.url,
      accessToken,
      allowLoopback: ctx.allowLoopback,
      ...(ctx.lookup ? { lookup: ctx.lookup } : {}),
      ...(ctx.session?.connectTimeoutMs ? { connectTimeoutMs: ctx.session.connectTimeoutMs } : {}),
      ...(ctx.session?.callTimeoutMs ? { callTimeoutMs: ctx.session.callTimeoutMs } : {}),
    });
  const token = await accessTokenOf(ctx, conn);
  let session: McpSession;
  try {
    session = await open(token);
  } catch (error) {
    if (conn.authType !== 'oauth' || !isMcpError(error) || error.kind !== 'auth') throw error;
    session = await open(await freshAccessToken(ctx, conn, token));
  }
  try {
    return await fn(session);
  } finally {
    await session.close();
  }
}
