import type { DefectListResponse } from '@aico/shared';
import { DEFECT_STATUSES, SEVERITIES } from '@aico/shared';
import { defectStatusBadge, severityBadge } from '@/lib/quality/format';

function Line({ label, entries }: { label: string; entries: [string, number][] }) {
  return (
    <dl aria-label={label} className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
      {entries.map(([term, value], index) => (
        <div key={term} className="flex gap-x-1 whitespace-nowrap">
          {index > 0 ? (
            <span aria-hidden="true" className="text-muted-foreground">
              ·
            </span>
          ) : null}
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Two compact count lines over the filtered set (Phase 5 ux §6.1 item 5): the API's facets, never summed from the
 * page. Zero values stay so the lines don't jump between filters.
 */
export function DefectCounts({ counts }: { counts: DefectListResponse['counts'] }) {
  return (
    <section aria-label="Defect counts" className="grid gap-1">
      <Line label="By status" entries={DEFECT_STATUSES.map((status) => [defectStatusBadge(status).label, counts.byStatus[status]])} />
      <Line label="By severity" entries={SEVERITIES.map((severity) => [severityBadge(severity).label, counts.bySeverity[severity]])} />
    </section>
  );
}
