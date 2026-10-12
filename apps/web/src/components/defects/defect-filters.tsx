import Link from 'next/link';
import { FilterSelect } from '@/components/filters/filter-select';
import { defectsHref, type DefectFilters as Filters } from '@/lib/quality/defects';
import type { Option } from '@/lib/tasks/agent-options';

const LINK = 'inline-block py-2 text-sm underline underline-offset-4';

/**
 * Project, status, severity and source filters, each applied on change (Phase 5 ux §6.1 item 4); single-select (U-6).
 * Pull request and task filters come only from links and show as a context line with "Show all defects".
 */
export function DefectFilters({ projects, filters, context }: { projects: Option[]; filters: Filters; context: string | null }) {
  const any = Boolean(filters.projectId || filters.status || filters.severity || filters.source || filters.pullRequestId || filters.taskId || filters.releaseId);
  return (
    <form role="search" aria-label="Filter defects" className="grid gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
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
          <option value="open">Open</option>
          <option value="fixed">Fixed</option>
          <option value="accepted">Accepted</option>
          <option value="wont_fix">Won’t fix</option>
          <option value="obsolete">Obsolete</option>
        </FilterSelect>
        <FilterSelect param="severity" label="Severity" value={filters.severity ?? ''}>
          <option value="">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </FilterSelect>
        <FilterSelect param="source" label="Source" value={filters.source ?? ''}>
          <option value="">All sources</option>
          <option value="security_review">Security review</option>
          <option value="qa_review">QA review</option>
          <option value="audit">Dependency audit</option>
          <option value="secrets">Secret scan</option>
          <option value="release_security_review">Release security review</option>
          <option value="release_qa_verification">Release QA verification</option>
          <option value="smoke">Smoke test</option>
        </FilterSelect>
        {any ? (
          <Link href="/defects" className={LINK}>
            Clear filters
          </Link>
        ) : null}
      </div>
      {context ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="[overflow-wrap:anywhere]">{context}</span>
          <Link href={defectsHref({ ...filters, pullRequestId: undefined, taskId: undefined, releaseId: undefined, cursor: undefined })} className={LINK}>
            Show all defects
          </Link>
        </p>
      ) : null}
    </form>
  );
}
