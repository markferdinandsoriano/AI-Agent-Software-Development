import { describe, expect, it } from 'vitest';
import { GitHubClientError } from '@aico/git-provider/github';
import { assertCredentialKeyConfigured, gitHubError } from './github.ts';
import { AppError } from './errors.ts';

describe('assertCredentialKeyConfigured (REQ-9, AC-12)', () => {
  it('refuses production without a key once a connection exists, naming INTEGRATION_CREDENTIALS_KEY', async () => {
    await expect(assertCredentialKeyConfigured({ NODE_ENV: 'production', INTEGRATION_CREDENTIALS_KEY: undefined }, async () => 1)).rejects.toThrow(/INTEGRATION_CREDENTIALS_KEY/);
    await expect(assertCredentialKeyConfigured({ NODE_ENV: 'production', INTEGRATION_CREDENTIALS_KEY: undefined }, async () => 0)).resolves.toBeUndefined();
    await expect(assertCredentialKeyConfigured({ NODE_ENV: 'production', INTEGRATION_CREDENTIALS_KEY: 'k' }, async () => 1)).resolves.toBeUndefined();
    let counted = false;
    await assertCredentialKeyConfigured({ NODE_ENV: 'development', INTEGRATION_CREDENTIALS_KEY: undefined }, async () => ((counted = true), 1));
    expect(counted).toBe(false);
  });
});

describe('gitHubError (REQ-41)', () => {
  it('maps each failure to the one error shape', () => {
    const cases: [ConstructorParameters<typeof GitHubClientError>, 'connect' | 'use', number, string, unknown][] = [
      [['rate_limited', { retryAfterSeconds: 9 }], 'use', 429, 'RATE_LIMITED', { reason: 'github_rate_limited', retryAfterSeconds: 9 }],
      [['token_rejected'], 'connect', 400, 'GITHUB_TOKEN_REJECTED', undefined],
      [['token_rejected'], 'use', 409, 'GITHUB_CONNECTION_INVALID', { statusDetail: 'token_rejected' }],
      [['permission_missing', { permission: 'contents' }], 'connect', 400, 'GITHUB_PERMISSION_MISSING', { permission: 'contents' }],
      [['permission_missing', { permission: 'statuses' }], 'use', 409, 'GITHUB_PERMISSION_MISSING', { permission: 'statuses' }],
      [['not_found'], 'use', 404, 'NOT_FOUND', { reason: 'github_not_found' }],
      [['branch_exists'], 'use', 409, 'CONFLICT', { reason: 'branch_exists' }],
      [['unavailable'], 'use', 503, 'SERVICE_UNAVAILABLE', { reason: 'github_unavailable' }],
      [['rejected'], 'use', 503, 'SERVICE_UNAVAILABLE', { reason: 'github_unavailable' }],
      [['invalid_input'], 'use', 400, 'VALIDATION_FAILED', undefined],
    ];
    for (const [args, context, status, code, details] of cases) {
      const mapped = gitHubError(new GitHubClientError(...args), context) as AppError;
      expect(mapped).toBeInstanceOf(AppError);
      expect({ status: mapped.statusCode, code: mapped.code, details: mapped.details }, args[0]).toEqual({ status, code, details });
    }
    const other = new Error('x');
    expect(gitHubError(other)).toBe(other);
  });
});
