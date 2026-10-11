import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import type { HandoffListResponse } from '@aico/shared';
import { Button } from '@aico/ui';
import { HashFocus } from '@/components/artifacts/anchor';
import { fromName, HandoffTimeline, toName } from '@/components/conversations/handoff-timeline';
import { FilterSelect } from '@/components/filters/filter-select';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { loadHandoffs } from '@/lib/data/artifacts';
import { getProjectOptions } from '@/lib/data/live-pages';
import { getProject } from '@/lib/data/projects';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Agent Conversations' };

const TITLE = 'Agent Conversations';
const DESCRIPTION =
  'Every handoff in a project, in order: who passed work to whom, what they were asked to do, and the documents that went with it. This is a record of handoffs, not a chat.';

type Props = { searchParams: Promise<{ projectId?: string }> };

function snapshotOf(project: string, handoffs: HandoffListResponse) {
  return {
    project,
    entries: handoffs.items.map((h) => ({
      id: h.task.id,
      title: h.task.title,
      status: h.task.status,
      fromRole: h.from.role,
      fromName: fromName(h),
      toName: toName(h),
      artifactsOut: h.artifactsOut.map((a) => ({ id: a.id, kind: a.kind, version: a.version })),
    })),
  };
}

function ProjectPicker({ options, value, includeChoose }: { options: { id: string; label: string }[]; value: string; includeChoose: boolean }) {
  return (
    <form role="search" aria-label="Choose a project" className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <FilterSelect param="projectId" label="Project" value={value}>
        {includeChoose ? <option value="">Choose a project</option> : null}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </FilterSelect>
    </form>
  );
}

/** The handoff timeline of one project (ux spec §5); the newest project when none is chosen (U-10). */
export default async function ConversationsPage({ searchParams }: Props) {
  const params = await searchParams;
  const [me, projects] = await Promise.all([getMe(), getProjectOptions()]);
  const header = <PageHeader title={TITLE} description={DESCRIPTION} />;
  if (!projects.ok) {
    return (
      <>
        <LiveRegion scope="conversations" projectId={undefined} snapshot={null} />
        {header}
        <ApiErrorState error={projects.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const options = projects.data.items.map((project) => ({ id: project.id, label: project.name, status: project.status }));

  if (options.length === 0 && params.projectId === undefined) {
    return (
      <>
        <LiveRegion scope="conversations" projectId={undefined} snapshot={null} />
        {header}
        <EmptyState
          title="No handoffs yet"
          description={
            manage
              ? 'Handoffs appear when a project starts: you hand the brief to the CEO agent, and the CEO hands tasks to other agents.'
              : 'Handoffs appear when an owner or admin starts a project.'
          }
          action={
            manage ? (
              <Button asChild>
                <Link href="/projects/new">New project</Link>
              </Button>
            ) : undefined
          }
        />
      </>
    );
  }

  const requested = params.projectId === undefined ? null : z.uuid().safeParse(params.projectId);
  const selectedId = requested === null ? options[0]?.id : requested.success ? requested.data : undefined;
  const handoffs = selectedId ? await loadHandoffs(selectedId) : null;

  if (!selectedId || (handoffs && !handoffs.ok && handoffs.error.code === 'NOT_FOUND')) {
    return (
      <>
        <LiveRegion scope="conversations" projectId={undefined} snapshot={null} />
        {header}
        <div className="grid gap-4">
          <ProjectPicker options={options} value="" includeChoose />
          <div className="grid gap-1">
            <h2 className="text-lg font-semibold">Project not found</h2>
            <p className="text-sm text-muted-foreground">This project doesn’t exist, or it belongs to another organization. Choose another project above.</p>
          </div>
        </div>
      </>
    );
  }
  if (!handoffs || !handoffs.ok) {
    return (
      <>
        <LiveRegion scope="conversations" projectId={selectedId} snapshot={null} />
        {header}
        {handoffs ? <ApiErrorState error={handoffs.error} /> : null}
      </>
    );
  }

  let selected = options.find((option) => option.id === selectedId);
  if (!selected) {
    // A deep-linked project outside the newest 100 (A-24): named from the project itself.
    const project = await getProject(selectedId);
    selected = { id: selectedId, label: project.ok ? project.data.name : 'Selected project', status: project.ok ? project.data.status : 'active' };
    options.unshift(selected);
  }
  const data = handoffs.data;
  const count = data.items.length;

  return (
    <>
      <LiveRegion
        scope="conversations"
        projectId={selectedId}
        snapshot={snapshotOf(selected.status, data)}
        resetKey={selectedId}
        resetMessage={`Showing ${count} ${count === 1 ? 'handoff' : 'handoffs'} for “${selected.label}”.`}
      />
      <HashFocus />
      {header}
      <div className="grid gap-4">
        <LiveLine className="-mt-4" />
        <ProjectPicker options={options} value={selectedId} includeChoose={false} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{selected.label}</h2>
          <ProjectStatusBadge status={selected.status} />
          <Link href={`/projects/${selectedId}`} className="inline-block py-0.5 text-sm underline underline-offset-4">
            Open project
          </Link>
        </div>
        <p className="text-sm text-muted-foreground tabular-nums">
          {count} {count === 1 ? 'handoff' : 'handoffs'}, in the order they were made.
        </p>
        <HandoffTimeline projectId={selectedId} projectName={selected.label} items={data.items} />
        {count <= 1 ? <p className="text-sm text-muted-foreground">The CEO agent hasn’t delegated anything yet.</p> : null}
        {data.truncated ? <p className="text-sm text-muted-foreground">Showing the first 200 handoffs.</p> : null}
      </div>
    </>
  );
}
