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

  it('marks Overview, Organization, Projects and Settings as available', () => {
    expect(NAV_ITEMS.filter((i) => i.availableInPhase === null).map((i) => i.slug)).toEqual(['', 'organization', 'projects', 'settings']);
  });

  it('labels each upcoming section with the phase that delivers it', () => {
    expect(Object.fromEntries(UPCOMING_SECTIONS.map((i) => [i.slug, i.availableInPhase]))).toEqual({
      tasks: '2B',
      activity: '2B',
      conversations: '2B',
      repositories: '4',
      artifacts: '3',
      approvals: '2B',
      budget: '2B',
    });
  });

  it('finds upcoming sections by slug', () => {
    expect(findUpcomingSection('tasks')?.label).toBe('Task Board');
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
