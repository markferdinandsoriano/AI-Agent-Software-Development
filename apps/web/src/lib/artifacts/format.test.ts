import { describe, expect, it } from 'vitest';
import type { AgentRole, TaskBlockedReason } from '@aico/shared';
import {
  artifactRefLabel,
  backlogCountSentence,
  engineeringTasksIntro,
  estimateLabel,
  joinWords,
  kindLabel,
  kindLower,
  pageCountSentence,
  phaseForReason,
  phaseForRole,
  projectEngineeringIntro,
  referenceHref,
} from './format';

const requirements = { id: '0190a000-0000-7000-8000-0000000000a1', kind: 'requirements' as const, version: 1, title: 'Specify requirements' };
const backlog = { id: '0190a000-0000-7000-8000-0000000000a2', kind: 'backlog' as const, version: 1, title: 'Plan the backlog' };

describe('kind words', () => {
  it('maps each kind to one word, and shows an unknown kind as its raw value', () => {
    expect(kindLabel('requirements')).toBe('Requirements');
    expect(kindLabel('backlog')).toBe('Backlog');
    expect(kindLabel('technical_plan')).toBe('Technical plan');
    expect(kindLabel('design_spec')).toBe('Design spec');
    expect(kindLabel('code_change')).toBe('Code change');
    expect(kindLower('design_spec')).toBe('design spec');
    expect(kindLower('code_change')).toBe('code change');
    expect(kindLabel('design')).toBe('design');
    expect(kindLower('technical_plan')).toBe('technical plan');
    expect(artifactRefLabel({ kind: 'backlog', version: 2 })).toBe('Backlog, version 2');
  });
  it('formats estimates in upper case', () => {
    expect(estimateLabel('m')).toBe('Estimate: M');
    expect(estimateLabel('xl')).toBe('Estimate: XL');
  });
});

describe('phaseForRole', () => {
  it('names Phase 5 for security and QA, and null for roles that run now (UI/UX, frontend and backend run from Phase 4)', () => {
    expect(phaseForRole('FRONTEND')).toBeNull();
    expect(phaseForRole('UI_UX')).toBeNull();
    expect(phaseForRole('BACKEND')).toBeNull();
    expect(phaseForRole('SECURITY')).toBe(5);
    expect(phaseForRole('QA')).toBe(5);
    expect(phaseForRole('PRODUCT_MANAGER')).toBeNull();
  });
});

describe('phaseForReason', () => {
  it('names the phase of a later-phase block, and null for any other reason', () => {
    expect(phaseForReason('role_not_runnable_until_phase_4')).toBe(4);
    expect(phaseForReason('role_not_runnable_until_phase_5')).toBe(5);
    expect(phaseForReason('role_not_runnable_until_phase_3')).toBeNull();
    expect(phaseForReason('no_eligible_agent')).toBeNull();
    expect(phaseForReason(null)).toBeNull();
  });
});

describe('joinWords', () => {
  it('joins one, two and three items', () => {
    expect(joinWords(['A'])).toBe('A');
    expect(joinWords(['A', 'B'])).toBe('A and B');
    expect(joinWords(['A', 'B', 'C'])).toBe('A, B and C');
  });
});

describe('referenceHref', () => {
  it('links requirement ids to the requirements input and story ids to the backlog input', () => {
    const ctx = { selfKind: 'technical_plan', inputs: [requirements, backlog] };
    expect(referenceHref('FR-3', ctx)).toBe(`/artifacts/${requirements.id}#FR-3`);
    expect(referenceHref('US-1', ctx)).toBe(`/artifacts/${requirements.id}#US-1`);
    expect(referenceHref('NFR-12', ctx)).toBe(`/artifacts/${requirements.id}#NFR-12`);
    expect(referenceHref('ST-40', ctx)).toBe(`/artifacts/${backlog.id}#ST-40`);
  });
  it('links story ids in-page on the backlog itself', () => {
    expect(referenceHref('ST-4', { selfKind: 'backlog', inputs: [requirements] })).toBe('#ST-4');
    expect(referenceHref('EP-2', { selfKind: 'backlog', inputs: [requirements] })).toBe('#EP-2');
  });
  it('uses the latest input version when several are given', () => {
    const v2 = { ...requirements, id: '0190a000-0000-7000-8000-0000000000b1', version: 2 };
    expect(referenceHref('FR-1', { selfKind: 'backlog', inputs: [v2, requirements] })).toBe(`/artifacts/${v2.id}#FR-1`);
  });
  it('returns null when the id is malformed or its artifact is unknown', () => {
    expect(referenceHref('ST-1', { selfKind: 'technical_plan', inputs: [requirements] })).toBeNull();
    expect(referenceHref('FR-1', { selfKind: 'backlog', inputs: [] })).toBeNull();
    for (const bad of ['FR-0', 'fr-1', 'FR-1"><script>', 'javascript:alert(1)', 'XX-1', 'FR-12345']) {
      expect(referenceHref(bad, { selfKind: 'backlog', inputs: [requirements] })).toBeNull();
    }
  });
});

describe('backlogCountSentence', () => {
  it('counts epics and stories by priority, keeping zero parts', () => {
    const story = (priority: 'must' | 'should' | 'could' | 'wont') => ({ priority });
    expect(
      backlogCountSentence({ epics: [{ stories: [story('must'), story('should')] }, { stories: [story('must')] }] }),
    ).toBe('2 epics and 3 stories: 2 must, 1 should, 0 could, 0 won’t.');
    expect(backlogCountSentence({ epics: [{ stories: [story('wont')] }] })).toBe('1 epic and 1 story: 0 must, 0 should, 0 could, 1 won’t.');
  });
});

describe('pageCountSentence', () => {
  it('counts the rows shown and says when more are on the next page', () => {
    expect(pageCountSentence(3, false, 'artifact', 'artifacts')).toBe('3 artifacts.');
    expect(pageCountSentence(1, false, 'artifact', 'artifacts')).toBe('1 artifact.');
    expect(pageCountSentence(25, true, 'artifact', 'artifacts')).toBe('25 artifacts shown, more on the next page.');
  });
});

describe('engineering intros', () => {
  const t = (role: AgentRole, blockedReason: TaskBlockedReason | null = null) => ({ role, blockedReason });
  it('words the technical plan intro and omits zero parts', () => {
    expect(engineeringTasksIntro([t('UI_UX'), t('BACKEND'), t('FRONTEND'), t('SECURITY'), t('QA')])).toBe(
      '5 engineering tasks: 3 for UI/UX, Frontend and Backend run in this phase, and 2 for Security and QA run in Phase 5.',
    );
    expect(engineeringTasksIntro([t('FRONTEND')])).toBe('1 engineering task: 1 for UI/UX, Frontend and Backend runs in this phase.');
    expect(engineeringTasksIntro([t('QA'), t('QA')])).toBe('2 engineering tasks: 2 for Security and QA run in Phase 5.');
    expect(engineeringTasksIntro([])).toBe('0 engineering tasks.');
  });
  it('words the project page intro (ux §7.2) and omits zero parts', () => {
    expect(projectEngineeringIntro([t('UI_UX'), t('BACKEND'), t('QA')])).toBe(
      '3 engineering tasks proposed in the technical plan: 2 run in this phase and 1 in Phase 5.',
    );
    expect(projectEngineeringIntro([t('FRONTEND')])).toBe('1 engineering task proposed in the technical plan: 1 runs in this phase.');
    expect(projectEngineeringIntro([t('QA')])).toBe('1 engineering task proposed in the technical plan: 1 runs in Phase 5.');
    expect(projectEngineeringIntro([])).toBe('0 engineering tasks proposed in the technical plan.');
  });
  it('words legacy projects (rows recorded before engineering roles ran) without "Phase 4"', () => {
    expect(
      projectEngineeringIntro([t('BACKEND', 'role_not_runnable_until_phase_4'), t('FRONTEND', 'role_not_runnable_until_phase_4'), t('QA', 'role_not_runnable_until_phase_5')]),
    ).toBe('3 engineering tasks proposed in the technical plan: 2 recorded before their roles could run and 1 in Phase 5.');
  });
});
