import { describe, expect, it } from 'vitest';
import { findUpcomingSection, isActivePath, NAV_ITEMS, UPCOMING_SECTIONS } from './navigation';

describe('navigation', () => {
  it('lists the sections in order, Defects after Repositories (Phase 5 ux §2)', () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual([
      'Company Overview',
      'Organization',
      'Projects',
      'Task Board',
      'Agent Activity',
      'Agent Conversations',
      'Repositories',
      'Defects',
      'Artifacts',
      'Approvals',
      'Budget and Usage',
      'Settings',
    ]);
  });

  it('marks every section as available, Repositories included (Phase 4)', () => {
    expect(NAV_ITEMS.filter((i) => i.availableInPhase === null).map((i) => i.slug)).toEqual([
      '',
      'organization',
      'projects',
      'tasks',
      'activity',
      'conversations',
      'repositories',
      'defects',
      'artifacts',
      'approvals',
      'budget',
      'settings',
    ]);
  });

  it('summarises the new pages without promising tool calls, logs or channels', () => {
    const summary = (slug: string) => NAV_ITEMS.find((i) => i.slug === slug)?.summary;
    expect(summary('tasks')).toBe('Every task by status, across projects.');
    expect(summary('activity')).toBe('Runs in progress and recent runs, with tokens, cost and each run’s events.');
    expect(summary('approvals')).toBe('Project plans, technical plans and quality-gate decisions, waiting for an owner or admin.');
    expect(summary('repositories')).toBe('Each project’s code repository: pull requests, quality gates, reviews and merge state.');
    expect(summary('defects')).toBe(
      'Problems found by security and QA reviews, the dependency audit and the secret scan, with what was fixed and what was accepted.',
    );
    expect(summary('budget')).toBe('AI spend by project, agent, department and model, with the organization’s daily limit.');
    expect(summary('conversations')).toBe('Every handoff between agents in a project, in order, with the documents each one carried.');
    expect(summary('artifacts')).toBe(
      'Documents written by agents: requirements, backlogs, technical plans, test plans, design specs and code-change summaries, with versions and Markdown downloads.',
    );
    expect(NAV_ITEMS.some((i) => i.summary.includes('GitHub'))).toBe(false);
  });

  it('has no upcoming section left, so the placeholder route serves nothing', () => {
    expect(UPCOMING_SECTIONS).toEqual([]);
  });

  it('finds upcoming sections by slug', () => {
    expect(findUpcomingSection('repositories')).toBeUndefined();
    expect(findUpcomingSection('conversations')).toBeUndefined();
    expect(findUpcomingSection('artifacts')).toBeUndefined();
    expect(findUpcomingSection('tasks')).toBeUndefined();
    expect(findUpcomingSection('projects')).toBeUndefined();
    expect(findUpcomingSection('organization')).toBeUndefined();
  });

  it('matches active paths without treating / as a prefix of everything', () => {
    expect(isActivePath('/', '/')).toBe(true);
    expect(isActivePath('/organization', '/')).toBe(false);
    expect(isActivePath('/organization/agents/1', '/organization')).toBe(true);
    expect(isActivePath('/organizations', '/organization')).toBe(false);
    expect(isActivePath('/projects/new', '/projects')).toBe(true);
    expect(isActivePath('/projects/0190a000-0000-7000-8000-000000000000', '/projects')).toBe(true);
  });

  it('marks Repositories active on its pages and on a pull request page (ux §2)', () => {
    const id = '0190a000-0000-7000-8000-000000000000';
    expect(isActivePath('/repositories', '/repositories')).toBe(true);
    expect(isActivePath(`/repositories/${id}`, '/repositories')).toBe(true);
    expect(isActivePath(`/pull-requests/${id}`, '/repositories')).toBe(true);
    expect(isActivePath(`/pull-requests/${id}`, '/projects')).toBe(false);
    expect(isActivePath('/pull-requestsx', '/repositories')).toBe(false);
  });
});
