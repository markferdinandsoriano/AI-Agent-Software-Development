import { type AgentConfigVersion, diffAgentConfig } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@aico/ui';
import { formatDateTime } from '@/lib/format';
import { providerTitle } from '@/lib/usage/format';

/** A provider change reads "Claude → OpenAI Codex", never the raw values (Phase 7 ux §4.3, §0.1). */
const shown = (field: string, value: string) => (field === 'provider' ? (providerTitle(value) ?? value) : value);

/** Newest first. Each version is compared with the one before it; all values are rendered as text. */
export function VersionHistory({ versions }: { versions: AgentConfigVersion[] }) {
  const ordered = [...versions].sort((a, b) => b.version - a.version);
  return (
    <ol className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {ordered.map((version, index) => {
        const previous = ordered[index + 1];
        const changes = previous ? diffAgentConfig(previous, version) : null;
        const summary = changes === null ? 'Initial configuration' : `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`;
        return (
          <li key={version.id} className="min-w-0 rounded-md border border-border">
            <details open={index === 0}>
              <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                <span className="font-medium">Version {version.version}</span>
                <span className="text-muted-foreground">
                  {version.createdBy.name} · <time dateTime={version.createdAt}>{formatDateTime(version.createdAt)}</time>
                </span>
                <span className="ml-auto text-xs text-muted-foreground">{summary}</span>
              </summary>
              <div className="border-t border-border px-3 py-3">
                {changes === null ? (
                  <p className="text-sm text-muted-foreground">First version of this agent’s configuration.</p>
                ) : changes.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No differences from version {previous?.version}.</p>
                ) : (
                  <Table containerLabel={`Changes in version ${version.version}`}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Field</TableHead>
                        <TableHead>Before</TableHead>
                        <TableHead>After</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {changes.map((change) => (
                        <TableRow key={change.field}>
                          <TableHead scope="row" className="h-auto py-2.5 font-medium text-foreground">
                            {change.label}
                          </TableHead>
                          <TableCell className="min-w-40 max-w-xs whitespace-pre-wrap break-words">{shown(change.field, change.before)}</TableCell>
                          <TableCell className="min-w-40 max-w-xs whitespace-pre-wrap break-words">{shown(change.field, change.after)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </details>
          </li>
        );
      })}
    </ol>
  );
}
