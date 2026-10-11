/**
 * `@aico/git-provider/github` (ADR 0018, C-1): the only part of this package the API may import. Credentials, the
 * interactive GitHub client and the compatibility check; nothing that runs git, touches workspaces or the template
 * (`github-entry-boundary.test.ts` keeps it that way).
 */
export * from './compatibility.ts';
export * from './credentials.ts';
export * from './github-client.ts';
