import { createHash, randomBytes } from 'node:crypto';

export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Short, non-reversible identifier for correlating log lines without recording the raw value. */
export function fingerprint(value: string): string {
  return hashToken(value).slice(0, 16);
}
