/**
 * Release runs in Agent Activity (Phase 6 ux §13.1). Nested release reviews carry their purpose; the release run itself
 * is recognised by the orchestrator-written title of the Engineering Lead's release task, because run summaries don't
 * carry the task kind yet (contract gap reported). A release run makes no model call of its own.
 */
export const RELEASE_TASK_TITLE = 'Release the project';

export const isReleaseReviewPurpose = (purpose: string): boolean => purpose === 'release_security_review' || purpose === 'release_qa_verification';

export function isReleaseRun(run: { purpose: string; taskTitle: string; agent: { role: string } }): boolean {
  return run.purpose === 'task' && run.agent.role === 'ENGINEERING_LEAD' && run.taskTitle === RELEASE_TASK_TITLE;
}

/** "Release", "Release security review · candidate 2", or null for other runs. */
export function releaseRunLabel(run: { purpose: string; taskTitle: string; agent: { role: string }; round: number }): string | null {
  if (run.purpose === 'release_security_review') return `Release security review · candidate ${run.round}`;
  if (run.purpose === 'release_qa_verification') return `Release QA verification · candidate ${run.round}`;
  return isReleaseRun(run) ? 'Release' : null;
}
