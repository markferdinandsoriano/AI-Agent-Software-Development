import { describe, expect, it } from 'vitest';
import type { TechnicalPlanTask } from '@aico/shared';
import { costNote, isTestPlanTask, missingReviewerLine, nextSteps, notRunnableSuffix, orderPlanTasks, whatWillRunLead } from './technical-plan';

const t = (role: TechnicalPlanTask['role'], runnable = true, key = role.toLowerCase(), extra: Partial<TechnicalPlanTask> = {}) => ({
  role,
  runnable,
  key,
  dependsOn: [] as string[],
  estimate: 'm' as TechnicalPlanTask['estimate'],
  ...extra,
});
const plan = (runnable = true) => t('QA', runnable, 'qa-test-plan', { estimate: null });

describe('technical-plan card wording (Phase 5 ux §8)', () => {
  it('recognises the orchestrator-added test plan task and lists it first', () => {
    expect(isTestPlanTask(plan())).toBe(true);
    expect(isTestPlanTask(t('QA', true, 'qa-test-plan-2'))).toBe(true);
    expect(isTestPlanTask(t('QA'))).toBe(false);
    expect(orderPlanTasks([t('BACKEND'), plan()]).map((task) => task.key)).toEqual(['qa-test-plan', 'backend']);
  });

  it('counts what will run, the test plan first, and omits zero parts', () => {
    expect(whatWillRunLead([plan(), t('UI_UX'), t('FRONTEND'), t('BACKEND'), t('BACKEND', true, 'b2'), t('SECURITY'), t('QA')])).toBe(
      '7 tasks will run when the technical plan is approved: 1 test plan, 1 UI/UX, 1 frontend, 2 backend, 1 security and 1 QA.',
    );
    expect(whatWillRunLead([t('BACKEND')])).toBe('1 task will run when the technical plan is approved: 1 backend.');
    expect(whatWillRunLead([t('FRONTEND', false), t('SECURITY', false)])).toBe('No task will run: none of these roles has an agent available.');
  });

  it('says why a task won’t run now, never with a phase', () => {
    expect(notRunnableSuffix({ role: 'QA', key: 'qa' })).toBe('· no QA Engineer agent is available, so it will be blocked');
    expect(notRunnableSuffix({ role: 'SECURITY', key: 'sec' })).toBe('· no Security Engineer agent is available, so it will be blocked');
    expect(notRunnableSuffix({ role: 'QA', key: 'qa-test-plan', estimate: null })).toBe(
      '· no QA agent is available, so it will be blocked, and every coding task waits on it',
    );
  });

  it('names missing reviewers when reviews are on', () => {
    expect(missingReviewerLine(['SECURITY', 'QA'])).toBe('Reviews need Security and QA agents: without them, coding tasks stop before any model call.');
    expect(missingReviewerLine(['QA'])).toBe('Reviews need a QA agent: without it, coding tasks stop before any model call.');
    expect(missingReviewerLine([])).toBeNull();
  });

  it('lists only the next steps whose roles are present', () => {
    const steps = nextSteps([plan(), t('UI_UX'), t('BACKEND')], { maxRounds: 2, reviewsOn: true });
    expect(steps).toEqual([
      'The QA agent writes a test plan that traces test cases to the requirements and to each task.',
      'The UI/UX agent writes a design spec from the backlog and this technical plan.',
      'Frontend, backend, security and QA agents each change code on their own branch. QA agents change only test files.',
      'Before anything is pushed, the change is scanned for secrets. Then install, build, lint and test run in isolated containers, and the dependencies are audited.',
      'The Security and QA agents review each pull request. Blocking findings go back to the coding agent for up to 2 fix rounds; if any remain, an owner or admin decides.',
      'A pull request merges into the project’s target branch automatically once its quality gate passes and the tasks it depends on have merged.',
    ]);
    expect(nextSteps([t('UI_UX'), t('BACKEND', false)], null)).toEqual(['The UI/UX agent writes a design spec from the backlog and this technical plan.']);
    expect(nextSteps([t('FRONTEND')], null)[2]).toBe(
      'The Security and QA agents review each pull request. Blocking findings go back to the coding agent for a limited number of fix rounds; if any remain, an owner or admin decides.',
    );
    expect(nextSteps([t('FRONTEND')], { maxRounds: 1, reviewsOn: false })).not.toContain(expect.stringContaining('review each pull request'));
  });

  it('names only the roles that run in the usage note, with no money language (Phase 7 ux §8.15)', () => {
    expect(costNote([plan(), t('UI_UX'), t('FRONTEND'), t('BACKEND')])).toBe(
      'Approving starts runs for the QA, UI/UX, frontend and backend agents. Each pull request also starts a security and a QA review run, and each fix round adds a coding run and two more reviews, so one task can use several times the usage of one coding run. No estimate is shown because usage depends on what each agent changes and finds.',
    );
    expect(costNote([t('BACKEND')])).toMatch(/^Approving starts runs for the backend agent\./);
    expect(costNote([t('QA', false)])).toBeNull();
    expect(costNote([t('BACKEND')], { maxRounds: 2, reviewsOn: false })).toBe(
      'Approving starts runs for the backend agent. No estimate is shown because usage depends on what each agent changes.',
    );
  });
});
