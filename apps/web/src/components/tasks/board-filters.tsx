import Link from 'next/link';
import { AGENT_ROLE_LABELS, AGENT_ROLES } from '@aico/shared';
import { FilterSelect } from '@/components/filters/filter-select';
import type { Option } from '@/lib/tasks/agent-options';

export type { Option };

/** Project, agent and role filters for the Task Board; each applies on change (2B ux §3.1, Phase 3 ux §7.1). */
export function BoardFilters({
  projects,
  agentGroups,
  projectId,
  agentId,
  assigneeRole,
}: {
  projects: Option[];
  agentGroups: { department: string; agents: Option[] }[];
  projectId: string;
  agentId: string;
  assigneeRole: string;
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
      <FilterSelect param="assigneeRole" label="Role" value={assigneeRole}>
        <option value="">All roles</option>
        {AGENT_ROLES.map((value) => (
          <option key={value} value={value}>
            {AGENT_ROLE_LABELS[value]}
          </option>
        ))}
      </FilterSelect>
      {projectId || agentId || assigneeRole ? (
        <Link href="/tasks" className="py-2 text-sm underline underline-offset-4">
          Clear filters
        </Link>
      ) : null}
    </form>
  );
}
