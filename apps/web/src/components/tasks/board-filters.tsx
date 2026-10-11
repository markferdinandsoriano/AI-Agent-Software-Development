import Link from 'next/link';
import { FilterSelect } from '@/components/filters/filter-select';
import type { Option } from '@/lib/tasks/agent-options';

export type { Option };

/** Project and agent filters for the Task Board; each applies on change (ux spec §3.1). */
export function BoardFilters({
  projects,
  agentGroups,
  projectId,
  agentId,
}: {
  projects: Option[];
  agentGroups: { department: string; agents: Option[] }[];
  projectId: string;
  agentId: string;
}) {
  return (
    <form role="search" aria-label="Filter tasks" className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <FilterSelect param="projectId" label="Project" value={projectId}>
        <option value="">All projects</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect param="agentId" label="Agent" value={agentId}>
        <option value="">All agents</option>
        {agentGroups.map((group) => (
          <optgroup key={group.department} label={group.department}>
            {group.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.label}
              </option>
            ))}
          </optgroup>
        ))}
      </FilterSelect>
      {projectId || agentId ? (
        <Link href="/tasks" className="py-2 text-sm underline underline-offset-4">
          Clear filters
        </Link>
      ) : null}
    </form>
  );
}
