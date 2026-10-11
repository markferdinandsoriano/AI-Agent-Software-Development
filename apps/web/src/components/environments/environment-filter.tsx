import { FilterSelect } from '@/components/filters/filter-select';
import type { Option } from '@/lib/tasks/agent-options';

/** The project filter on Environments (Phase 6 ux §8.1 item 7): applied on change. */
export function EnvironmentFilter({ projects, value }: { projects: Option[]; value: string }) {
  return (
    <form role="search" aria-label="Filter environments" className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <FilterSelect param="projectId" label="Project" value={value}>
        <option value="">All projects</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.label}
          </option>
        ))}
      </FilterSelect>
    </form>
  );
}
