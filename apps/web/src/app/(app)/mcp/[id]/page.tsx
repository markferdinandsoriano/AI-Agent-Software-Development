import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { BoardList } from '@/components/mcp/board-list';
import { ConnectionActions, EnableButton } from '@/components/mcp/connection-actions';
import { DetailsList } from '@/components/mcp/details-list';
import { ConnectionStatusBadge, LINK_CLASSES, ProviderText } from '@/components/mcp/parts';
import { SignInParamCleaner } from '@/components/mcp/sign-in-param-cleaner';
import { SignInAgain, SignInSection } from '@/components/mcp/sign-in-section';
import { showsSignIn, signInPhase } from '@/components/mcp/sign-in-state';
import { StatusSection } from '@/components/mcp/status-section';
import { ToolList } from '@/components/mcp/tool-list';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getMcpConnection } from '@/lib/data/integrations';
import { authorizeLinkHost, failureSentence, firstSentence, statusCodeOf } from '@/lib/integrations/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ signin?: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  if (!UUID.test(id)) return { title: 'Server not found' };
  const result = await getMcpConnection(id);
  return { title: result.ok ? result.data.name : result.error.code === 'NOT_FOUND' ? 'Server not found' : 'MCP server' };
}

function NotFoundState() {
  return (
    <>
      <PageHeader title="Server not found" description="This MCP server doesn’t exist, or it belongs to another organization." />
      <Link href="/mcp" className={`${LINK_CLASSES} text-sm`}>
        All MCP servers
      </Link>
    </>
  );
}

/**
 * One MCP server (MCP UX §6): status, sign-in, boards, tools and details, live on its connection and board events.
 * A non-uuid id is a 404 (C-5: `/mcp/oauth` is a route handler's parent, not a server); a 404 from the API renders the
 * not-found state in place so the live region can say the server was deleted while open.
 */
export default async function McpServerPage({ params, searchParams }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const { signin: rawSignin } = await searchParams;
  const signin = rawSignin === 'started' || rawSignin === 'finishing' ? rawSignin : null;
  const [me, result] = await Promise.all([getMe(), getMcpConnection(id)]);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') {
      return (
        <>
          <LiveRegion
            scope="mcpConnection"
            connectionId={id}
            snapshot={{ name: '', status: '', failure: null, failureFull: null, signIn: null, authorizeHost: null, toolCount: 0, boards: [], deleted: true }}
          />
          <NotFoundState />
        </>
      );
    }
    return (
      <>
        <LiveRegion scope="mcpConnection" connectionId={id} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const connection = result.data;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const viewerId = me.ok ? me.data.user.id : null;
  const signInShown = showsSignIn(connection);
  const failureFull =
    connection.status === 'error' ? failureSentence(statusCodeOf(connection), { authType: connection.authType, host: connection.host }) : null;
  const snapshot = {
    name: connection.name,
    status: connection.status,
    failure: failureFull ? firstSentence(failureFull) : null,
    failureFull,
    signIn: signInPhase(connection, viewerId, signin === 'finishing'),
    authorizeHost: authorizeLinkHost(connection.authorizeUrl),
    toolCount: connection.toolCount,
    boards: connection.boards.map((board) => ({ id: board.id, name: board.name, syncStatus: board.syncStatus, itemCount: board.itemCount })),
  };
  // §1.2: "Sign in again to store it again" beside an unreadable OAuth credential (sign-in failures have their own section;
  // Replace token… sits in the header for bearer servers).
  const recovery =
    manage && connection.status === 'error' && connection.authType === 'oauth' && statusCodeOf(connection) === 'key_unavailable' ? (
      <SignInAgain connectionId={connection.id} label="Sign in again" variant="outline" />
    ) : null;

  return (
    <>
      <LiveRegion scope="mcpConnection" connectionId={connection.id} snapshot={snapshot} />
      <SignInParamCleaner status={connection.status} />
      <PageHeader
        wrapTitle
        title={connection.name}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ConnectionStatusBadge status={connection.status} />
            <span aria-hidden="true">·</span>
            <span className="font-mono [overflow-wrap:anywhere]">{connection.host}</span>
            <span aria-hidden="true">·</span>
            <ProviderText provider={connection.boardProvider} />
          </span>
        }
        actions={manage ? <ConnectionActions connection={connection} signInShown={signInShown} /> : null}
      />
      <div className="grid gap-8">
        <LiveLine className="-mt-4" />
        <StatusSection
          connection={connection}
          manage={manage}
          recovery={recovery}
          enable={manage && connection.status === 'disabled' ? <EnableButton connectionId={connection.id} name={connection.name} /> : null}
        />
        {signInShown ? <SignInSection connection={connection} manage={manage} viewerId={viewerId} signin={signin} /> : null}
        <BoardList connection={connection} boards={connection.boards} manage={manage} />
        <ToolList
          connectionId={connection.id}
          tools={connection.tools}
          toolsTruncated={connection.toolsTruncated}
          provider={connection.boardProvider}
          checked={connection.lastCheckedAt !== null}
        />
        <DetailsList connection={connection} />
        <Link href="/mcp" className={`${LINK_CLASSES} w-fit text-sm`}>
          All MCP servers
        </Link>
      </div>
    </>
  );
}
