'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { type ProjectTask, taskOutputResponseSchema } from '@aico/shared';
import { Button, Skeleton } from '@aico/ui';
import { TaskOutput } from './task-output';

type Load = { state: 'idle' } | { state: 'loading' } | { state: 'loaded'; outputSchemaId: string; output: unknown } | { state: 'error'; gone: boolean };

/**
 * "Output" disclosure (ux spec §2.11): the output is fetched on first expand and kept (collapse and re-expand never
 * refetch). The component is keyed by task id inside the task block, so open state and content survive live refreshes.
 */
export function TaskOutputDisclosure({ projectId, task, delegatedTasks }: { projectId: string; task: ProjectTask; delegatedTasks: readonly ProjectTask[] }) {
  const [open, setOpen] = useState(false);
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const regionId = `task-${task.id}-output`;

  async function fetchOutput() {
    setLoad({ state: 'loading' });
    try {
      const response = await fetch(`/api/projects/${projectId}/tasks/${task.id}/output`, { cache: 'no-store' });
      if (response.status === 404) {
        setLoad({ state: 'error', gone: true });
        return;
      }
      const parsed = taskOutputResponseSchema.safeParse(response.ok ? await response.json() : null);
      setLoad(parsed.success ? { state: 'loaded', outputSchemaId: parsed.data.outputSchemaId, output: parsed.data.output } : { state: 'error', gone: false });
    } catch {
      setLoad({ state: 'error', gone: false });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && (load.state === 'idle' || load.state === 'error')) void fetchOutput();
  }

  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="rounded-md border border-border px-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={toggle}
        className="flex w-full items-center gap-1.5 rounded-sm py-2 text-left text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <Chevron aria-hidden="true" className="size-4 shrink-0" />
        Output
      </button>
      <div id={regionId} hidden={!open} aria-busy={load.state === 'loading' || undefined} className="pb-3">
        {load.state === 'loading' ? (
          <div className="grid gap-2">
            <p className="text-sm text-muted-foreground">Loading output…</p>
            <Skeleton className="h-16" />
          </div>
        ) : load.state === 'error' ? (
          load.gone ? (
            <p className="text-sm">This output is no longer available.</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm">Couldn’t load this output.</p>
              <Button variant="outline" size="sm" onClick={() => void fetchOutput()}>
                Try again
              </Button>
            </div>
          )
        ) : load.state === 'loaded' ? (
          <TaskOutput outputSchemaId={load.outputSchemaId} output={load.output} delegatedTasks={delegatedTasks} />
        ) : null}
      </div>
    </div>
  );
}
