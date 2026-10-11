import { BRANCH_NAME_MAX, branchNameSchema, githubOwnerSchema, githubTokenSchema } from '@aico/shared';

/**
 * Field messages for the GitHub forms (GitHub connection ux §7.1, §8.4). The shared schemas decide what is valid;
 * these functions only choose the message, first match, so client and server say the same thing.
 */

export const REQUIRED = 'Required.';

/** §7.1: owner empty or malformed. */
export function ownerMessage(value: string): string | null {
  const owner = value.trim();
  if (owner === '') return REQUIRED;
  return githubOwnerSchema.safeParse(owner).success ? null : 'Enter a GitHub user or organization name: letters, numbers and single hyphens, up to 39 characters.';
}

/** §7.1: token empty, classic, or not fine-grained. Never echoes the value. */
export function tokenMessage(value: string): string | null {
  const token = value.trim();
  if (token === '') return REQUIRED;
  if (githubTokenSchema.safeParse(token).success) return null;
  if (token.startsWith('ghp_')) return 'Use a fine-grained personal access token. It starts with github_pat_.';
  return 'This doesn’t look like a fine-grained token. Copy the whole token from GitHub; it starts with github_pat_.';
}

const FORBIDDEN_CHARACTERS = 'Branch names can’t contain spaces or any of ~ ^ : ? * [ \\';

/** §8.4: one message per branch name, first match; null when the shared `branchNameSchema` accepts it. */
export function branchNameMessage(name: string): string | null {
  if (branchNameSchema.safeParse(name).success) return null;
  if (name === '') return REQUIRED;
  if (name.length > BRANCH_NAME_MAX) return `Must be at most ${BRANCH_NAME_MAX} characters.`;
  if (name.startsWith('task/')) return 'task/ is reserved for agents’ branches. Choose another name.';
  if (name.startsWith('refs/')) return 'Enter the branch name only, without refs/, for example feature/x.';
  if (name === '@' || name === 'HEAD') return '@ and HEAD can’t be branch names.';
  if ([...name].some((c) => c.charCodeAt(0) <= 0x20 || c.charCodeAt(0) === 0x7f) || /[~^:?*[\\]/.test(name)) return FORBIDDEN_CHARACTERS;
  if (name.includes('..')) return 'Can’t contain two dots in a row.';
  if (name.includes('@{')) return 'Can’t contain @{.';
  if (name.includes('//')) return 'Can’t contain two slashes in a row.';
  if (name.startsWith('-') || name.startsWith('/')) return 'Can’t start with - or /.';
  if (name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) return 'Can’t end with /, . or .lock.';
  if (name.split('/').some((part) => part.startsWith('.'))) return 'No part between slashes can start with a dot.';
  return 'Enter a valid branch name.';
}

/** §8.1: a full 40-character lower-case commit SHA. */
export function shaMessage(value: string): string | null {
  const sha = value.trim();
  if (sha === '') return REQUIRED;
  return /^[0-9a-f]{40}$/.test(sha) ? null : 'Enter all 40 characters of the commit SHA (0–9, a–f).';
}
