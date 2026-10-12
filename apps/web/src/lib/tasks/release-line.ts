import type { BoardTask } from '@aico/shared';
import { phaseShort, releaseFailureShort } from '../releases/format';
import { candidateTag } from '@aico/shared';

/**
 * The release task's card line on the Task Board (Phase 6 ux §12); null for other tasks. The release's phase words
 * come from the shared vocabulary; waiting states requeue the job, so they show under Queued.
 */
export function releaseCardLine(task: BoardTask, column: string, ctx: { freezeActive: boolean }): string | null {
  if (task.kind !== 'release') return null;
  const release = task.release;
  const tag = release ? candidateTag(release.version, release.candidate) : null;
  switch (column) {
    case 'running':
      return release && release.phase ? `Release ${tag}: ${phaseShort(release.phase, { freezeActive: ctx.freezeActive })}` : 'Release: starting';
    case 'queued':
      // Phase 7 ux §1.6: a release waiting for a usage window shows under Queued, like the other waits.
      if (release?.phase === 'waiting_for_capacity' || release?.phase === 'waiting_for_window' || release?.phase === 'waiting_for_usage_window') {
        return `Release ${tag}: ${phaseShort(release.phase, { freezeActive: ctx.freezeActive })}`;
      }
      return 'Queued';
    case 'pending':
      return release?.phase === 'fixing' ? 'Waiting for fix tasks' : 'Waiting for engineering tasks';
    case 'awaiting':
      return task.approvalKind === 'production_release' || (task.approvalKind === null && release?.phase === 'awaiting_approval')
        ? 'Production release waiting for a decision'
        : null;
    case 'done':
      return release?.status === 'released' ? `Released v${release.version}` : 'Finished without a new release';
    case 'failed': {
      // The board has no repository, so a build failure can't name the target branch (GitHub ux §13).
      if (release?.status === 'build_failed') return 'Release didn’t build or pass its checks';
      const short = release ? releaseFailureShort(release.status === 'verification_failed' ? 'verification_failed' : release.status === 'rejected' ? 'release_rejected' : null) : null;
      return short ? `Release ${short}` : null;
    }
    default:
      return null;
  }
}
