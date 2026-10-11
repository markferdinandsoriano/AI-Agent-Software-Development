import { describe, expect, it } from 'vitest';
import { findUpcomingSection, isActivePath, NAV_ITEMS, UPCOMING_SECTIONS } from './navigation';

describe('navigation', () => {
  it('lists the eleven sections from the brief in order', () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual([
      'Company Overview',
      'Organization',
      'Projects',
      'Task Board',
      'Agent Activity',
      'Agent Conversations',
      'Repositories',
      'Artifacts',
      'Approvals',
      'Budget and Usage',
      'Settings',
    ]);
  });

  it('marks the Phase 1, 2A, 2B and 3 sections as available', () => {
    expect(NAV_ITEMS.filter((i) => i.availableInPhase === null).map((i) => i.slug)).toEqual([
      '',
      'organization',
      'projects',
      'tasks',
      'activity',
      'conversations',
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
    expect(summary('approvals')).toBe('The CEO agent’s plans, waiting for your decision before delegated work runs.');
    expect(summary('budget')).toBe('AI spend by project, agent, department and model, with the organization’s daily limit.');
    expect(summary('conversations')).toBe('Every handoff between agents in a project, in order, with the documents each one carried.');
    expect(summary('artifacts')).toBe(
      'Requirements, backlogs and technical plans written by planning agents, with versions and Markdown downloads.',
    );
  });

  it('labels each upcoming section with the phase that delivers it', () => {
    expect(Object.fromEntries(UPCOMING_SECTIONS.map((i) => [i.slug, i.availableInPhase]))).toEqual({ repositories: '4' });
  });

  it('finds upcoming sections by slug', () => {
    expect(findUpcomingSection('repositories')?.label).toBe('Repositories');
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
});
