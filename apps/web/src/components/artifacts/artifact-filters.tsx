import Link from 'next/link';
import { FilterSelect } from '@/components/filters/filter-select';
import type { Option } from '@/lib/tasks/agent-options';

/** Project and kind filters, each applied on change (ux spec §3.1). */
export function ArtifactFilters({ projects, projectId, kind }: { projects: Option[]; projectId: string; kind: string }) {
  return (
    <form role="search" aria-label="Filter artifacts" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <FilterSelect param="projectId" label="Project" value={projectId}>
        <option value="">All projects</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect param="kind" label="Kind" value={kind}>
        <option value="">All kinds</option>
        <option value="requirements">Requirements</option>
        <option value="backlog">Backlog</option>
        <option value="technical_plan">Technical plan</option>
        <option value="test_plan">Test plan</option>
        <option value="design_spec">Design spec</option>
        <option value="code_change">Code change</option>
      </FilterSelect>
      {projectId || kind ? (
        <Link href="/artifacts" className="py-2 text-sm underline underline-offset-4">
          Clear filters
        </Link>
      ) : null}
    </form>
  );
}
