import Link from 'next/link';
import { AGENT_ROLE_LABELS, type ArtifactSummary } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { KindBadge } from './kind-badge';

const WIDE = 'hidden sm:table-cell';

/** The artifact list (ux spec §3.2): the document title is each row's only link; a phone shows Document and Kind. */
export function ArtifactTable({ items }: { items: readonly ArtifactSummary[] }) {
  return (
    <Table containerLabel="Artifacts">
      <TableHeader>
        <TableRow>
          <TableHead>Document</TableHead>
          <TableHead>Kind</TableHead>
          <TableHead className={WIDE}>Project</TableHead>
          <TableHead className={WIDE}>Version</TableHead>
          <TableHead className={WIDE}>Written by</TableHead>
          <TableHead className={WIDE}>Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((artifact) => (
          <TableRow key={artifact.id}>
            <TableRowHeader className="min-w-40 align-top">
              <Link href={`/artifacts/${artifact.id}`} className="inline-block py-1 font-medium underline-offset-4 [overflow-wrap:anywhere] hover:underline">
                {artifact.title}
              </Link>
              <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere] sm:hidden">
                {artifact.project.name} · Version {artifact.version}
              </span>
            </TableRowHeader>
            <TableCell className="align-top">
              <KindBadge kind={artifact.kind} />
            </TableCell>
            <TableCell className={`${WIDE} align-top [overflow-wrap:anywhere]`}>{artifact.project.name}</TableCell>
            <TableCell className={`${WIDE} align-top tabular-nums`}>{artifact.version}</TableCell>
            <TableCell className={`${WIDE} align-top [overflow-wrap:anywhere]`}>
              <span>{artifact.createdByAgent.name}</span> <span className="text-muted-foreground">· {AGENT_ROLE_LABELS[artifact.createdByAgent.role]}</span>
            </TableCell>
            <TableCell className={`${WIDE} whitespace-nowrap align-top text-muted-foreground`}>
              <time dateTime={artifact.createdAt}>{formatDateTime(artifact.createdAt)}</time>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
