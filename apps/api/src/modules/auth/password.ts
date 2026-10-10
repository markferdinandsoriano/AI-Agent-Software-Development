import { hash, verify } from '@node-rs/argon2';

// @node-rs/argon2 defaults to argon2id. Parameters follow the OWASP minimum (19 MiB, t=2, p=1).
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let timingHash: Promise<string> | undefined;

/** Spend the same time as a real verification so unknown emails are not distinguishable by latency. */
export async function burnPasswordCheck(password: string): Promise<void> {
  timingHash ??= hashPassword('timing-equaliser-not-a-real-password');
  await verifyPassword(await timingHash, password);
}
