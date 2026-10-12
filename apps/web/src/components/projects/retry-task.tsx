'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { retryTaskAction } from '@/lib/actions/controls';
import { type ActionState, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { taskAnchorId } from '@/lib/projects/format';
import type { RetryView } from '@/lib/projects/retry';

/** The Retry control of a task block, or the sentence explaining why there is none (ux spec §2.6). */
export function RetryTask({
  view,
  projectId,
  task,
}: {
  view: RetryView;
  projectId: string;
  task: { id: string; title: string; assignee: { id: string; name: string } | null; assigneeRole?: string };
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await retryTaskAction(previous, formData);
    // The button is gone once the task is queued: focus the task block instead.
    if (result.status === 'success') focusWhenReady(taskAnchorId(task.id));
    else setTimeout(() => container?.querySelector<HTMLElement>('[data-form-alert]')?.focus(), 0);
    return result;
  }, idleState);

  switch (view.kind) {
    case 'none':
      return null;
    case 'viewer':
      return <p className="text-sm text-muted-foreground">An owner or admin can retry it.</p>;
    case 'archived':
      return <p className="text-sm">{view.agentName} is archived, so this task can’t be retried.</p>;
    case 'reenable':
      return (
        <p className="text-sm">
          Re-enable{' '}
          <Link href={`/organization/agents/${view.agentId}`} className="underline underline-offset-4">
            {view.agentName}
          </Link>{' '}
          before retrying this task.
        </p>
      );
    case 'button':
      return (
        <div ref={setContainer} className="grid justify-items-start gap-2">
          <form action={formAction}>
            <input type="hidden" name="projectId" value={projectId} />
            <input type="hidden" name="taskId" value={task.id} />
            <input type="hidden" name="agentId" value={task.assignee?.id ?? ''} />
            <input type="hidden" name="agentName" value={task.assignee?.name ?? ''} />
            <input type="hidden" name="taskRole" value={task.assigneeRole ?? ''} />
            <SubmitButton variant="outline" size="sm" pending={pending} pendingLabel="Retrying…">
              Retry{' '}<span className="sr-only">“{task.title}”</span>
            </SubmitButton>
          </form>
          <FormMessage state={state.status === 'error' ? state : idleState} />
        </div>
      );
  }
}
