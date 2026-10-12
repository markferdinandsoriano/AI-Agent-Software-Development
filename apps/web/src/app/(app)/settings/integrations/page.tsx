import type { Metadata } from 'next';
import { Card, CardContent } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { type GitHubRepositoriesSeen, GitHubConnectionCard } from '@/components/github/connection-card';
import { ApiErrorState } from '@/components/states/api-error-state';
import { getGitHubConnection } from '@/lib/data/github';
import { loadRepositories, REPOSITORIES_PAGE } from '@/lib/data/repositories';
import { GITHUB_HEADING_ID } from '@/lib/github/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Integrations' };

/**
 * Settings → Integrations (GitHub connection ux §5, §7): one GitHub card. Every member reads it; Owners and Admins
 * connect, verify, replace and disconnect. No live refresh (A-15): the page reflects the state at load.
 */
export default async function IntegrationsPage() {
  const [me, connection, repositories] = await Promise.all([getMe(), getGitHubConnection(), loadRepositories(undefined)]);
  if (!connection.ok) return <ApiErrorState error={connection.error} />;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const github = repositories.ok ? repositories.data.items.filter((item) => item.provider === 'github') : [];
  const seen: GitHubRepositoriesSeen = {
    count: github.length,
    more: repositories.ok && repositories.data.items.length >= REPOSITORIES_PAGE && repositories.data.nextCursor !== null && github.length > 0,
    owners: [...new Set(github.map((item) => item.githubOwner).filter((owner): owner is string => owner !== null))],
  };
  return (
    <Card>
      <CardContent className="grid gap-6 pt-5">
        <HashFocus />
        <div className="grid gap-2">
          <h2 id={GITHUB_HEADING_ID} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
            GitHub
          </h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            Connect a GitHub account to keep this organization’s project repositories there and to link repositories you already have. One account per organization.
            Without a connection, new repositories are kept on the AI Company worker’s machine.
          </p>
        </div>
        <GitHubConnectionCard connection={connection.data} manage={manage} seen={seen} now={new Date()} />
      </CardContent>
    </Card>
  );
}
