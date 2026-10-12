import Link from 'next/link';
import { FilterSelect } from '@/components/filters/filter-select';
import { RELEASE_STATUS_FILTER_ORDER, releaseStatusBadge } from '@/lib/releases/format';
import type { ReleaseFilters as Filters } from '@/lib/releases/filters';
import type { Option } from '@/lib/tasks/agent-options';

const LINK = 'inline-block py-2 text-sm underline underline-offset-4';

/** Project and status, each applied on change (Phase 6 ux §4.1 item 4); single-select, none by default (V-4). */
export function ReleaseFilters({ projects, filters }: { projects: Option[]; filters: Filters }) {
  const any = Boolean(filters.projectId || filters.status);
  return (
    <form role="search" aria-label="Filter releases" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <FilterSelect param="projectId" label="Project" value={filters.projectId ?? ''}>
        <option value="">All projects</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect param="status" label="Status" value={filters.status ?? ''}>
        <option value="">All statuses</option>
        {RELEASE_STATUS_FILTER_ORDER.map((status) => (
          <option key={status} value={status}>
            {releaseStatusBadge(status).label}
          </option>
        ))}
      </FilterSelect>
      {any ? (
        <Link href="/releases" className={LINK}>
          Clear filters
        </Link>
      ) : null}
    </form>
  );
}
