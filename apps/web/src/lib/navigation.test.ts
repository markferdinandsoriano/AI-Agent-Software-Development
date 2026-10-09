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

  it('marks only Overview, Organization and Settings as available in Phase 1', () => {
    expect(NAV_ITEMS.filter((i) => i.availableInPhase === null).map((i) => i.slug)).toEqual(['', 'organization', 'settings']);
    expect(UPCOMING_SECTIONS.every((i) => (i.availableInPhase ?? 0) >= 2)).toBe(true);
  });

  it('finds upcoming sections by slug', () => {
    expect(findUpcomingSection('projects')?.label).toBe('Projects');
    expect(findUpcomingSection('organization')).toBeUndefined();
  });

  it('matches active paths without treating / as a prefix of everything', () => {
    expect(isActivePath('/', '/')).toBe(true);
    expect(isActivePath('/organization', '/')).toBe(false);
    expect(isActivePath('/organization/agents/1', '/organization')).toBe(true);
    expect(isActivePath('/organizations', '/organization')).toBe(false);
  });
});
