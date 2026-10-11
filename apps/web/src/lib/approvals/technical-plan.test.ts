import { describe, expect, it } from 'vitest';
import type { TechnicalPlanTask } from '@aico/shared';
import { costNote, dependsOnPhase5, nextSteps, notRunnableSuffix, whatWillRunLead } from './technical-plan';

const t = (role: TechnicalPlanTask['role'], runnable = true, key = role.toLowerCase(), dependsOn: string[] = []) => ({ role, runnable, key, dependsOn });

describe('technical-plan card wording (Phase 4 ux §6.2)', () => {
  it('counts what will run by role and omits zero parts', () => {
    expect(whatWillRunLead([t('UI_UX'), t('FRONTEND'), t('BACKEND'), t('BACKEND', true, 'b2'), t('QA', false)])).toBe(
      '4 tasks will run when the technical plan is approved: 1 UI/UX, 1 frontend and 2 backend.',
    );
    expect(whatWillRunLead([t('BACKEND')])).toBe('1 task will run when the technical plan is approved: 1 backend.');
    expect(whatWillRunLead([t('FRONTEND', false), t('SECURITY', false)])).toBe('No task will run: none of these roles has an agent available.');
  });

  it('says why a task won’t run now', () => {
    expect(notRunnableSuffix({ role: 'QA' })).toBe('· runs in Phase 5');
    expect(notRunnableSuffix({ role: 'SECURITY' })).toBe('· runs in Phase 5');
    expect(notRunnableSuffix({ role: 'FRONTEND' })).toBe('· no Frontend Developer agent is available, so it will be blocked');
  });

  it('notices a runnable task that depends on a Phase 5 task', () => {
    expect(dependsOnPhase5([t('QA', false, 'qa'), t('FRONTEND', true, 'web', ['qa'])])).toBe(true);
    expect(dependsOnPhase5([t('QA', false, 'qa', ['web']), t('FRONTEND', true, 'web')])).toBe(false);
  });

  it('lists only the next steps whose roles run, and names only those roles in the cost note', () => {
    expect(nextSteps([t('UI_UX'), t('BACKEND')])).toHaveLength(4);
    expect(nextSteps([t('UI_UX'), t('BACKEND', false)])).toEqual(['The UI/UX agent writes a design spec from the backlog and this technical plan.']);
    expect(nextSteps([t('FRONTEND')])[0]).toBe('Frontend and backend agents each change code on their own branch, in a workspace that holds only this project’s code.');
    expect(costNote([t('UI_UX'), t('FRONTEND'), t('BACKEND')])).toMatch(/^Approving starts paid runs for the UI\/UX, frontend and backend agents\. Coding runs take longer/);
    expect(costNote([t('BACKEND')])).toMatch(/^Approving starts paid runs for the backend agent\./);
    expect(costNote([t('QA', false)])).toBeNull();
  });
});
