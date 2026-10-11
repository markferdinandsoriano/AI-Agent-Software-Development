import type { Metadata } from 'next';
import Link from 'next/link';
import { LINK_CLASSES } from '@/components/mcp/parts';
import { PageHeader } from '@/components/states/page-header';

export const metadata: Metadata = { title: 'Server not found' };

export default function McpServerNotFound() {
  return (
    <>
      <PageHeader title="Server not found" description="This MCP server doesn’t exist, or it belongs to another organization." />
      <Link href="/mcp" className={`${LINK_CLASSES} text-sm`}>
        All MCP servers
      </Link>
    </>
  );
}
