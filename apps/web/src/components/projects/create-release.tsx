'use client';

import { useActionState, useState } from 'react';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { createReleaseAction } from '@/lib/actions/deployments';
import { type ActionState, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { taskAnchorId } from '@/lib/projects/format';

/**
 * "Create release" (Phase 6 ux §11.3, V-20): no dialog, the hint says what happens. Success moves focus to the new
 * release block; an error shows beside the button and takes focus.
 */
export function CreateReleaseButton({ projectId, projectName, owner, targetBranch }: { projectId: string; projectName: string; owner: boolean; targetBranch: string }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await createReleaseAction(previous, formData);
    if (result.status === 'success') {
      announcePolite(`Release created for “${projectName}”. It starts shortly.`);
      const taskId = result.data?.taskId;
      if (taskId) focusWhenReady(taskAnchorId(taskId), 10_000);
    } else setTimeout(() => container?.querySelector<HTMLElement>('[data-form-alert]')?.focus(), 0);
    return result;
  }, idleState);
  return (
    <div ref={setContainer} className="grid justify-items-start gap-2">
      <FormMessage state={state.status === 'error' ? state : idleState} />
      <form action={formAction}>
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="owner" value={owner ? '1' : '0'} />
        <SubmitButton variant="outline" pending={pending} pendingLabel="Creating…">
          Create release
        </SubmitButton>
      </form>
      <p className="max-w-prose text-sm text-muted-foreground">
        It runs the release checks on <code className="font-mono text-xs [overflow-wrap:anywhere]">{targetBranch}</code>, deploys to staging and verifies there. The project reopens until the release finishes. Production follows the release policy.
      </p>
    </div>
  );
}

