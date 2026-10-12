import { describe, expect, it } from 'vitest';
import { environmentSummary, releaseRef } from '../../../test/release-fixtures';
import { groupByProject, releaseStopTag, servedTag } from './group';

describe('groupByProject (Phase 6 ux §8.1)', () => {
  it('pairs staging and production per project, most recently deployed first', () => {
    const a = { id: 'a0000000-0000-7000-8000-000000000000', name: 'Alpha', status: 'active' as const };
    const b = { id: 'b0000000-0000-7000-8000-000000000000', name: 'Beta', status: 'active' as const };
    const last = (createdAt: string) => ({ id: 'd', action: 'deploy' as const, trigger: 'manual' as const, status: 'succeeded' as const, createdAt, finishedAt: createdAt });
    const groups = groupByProject([
      environmentSummary({ project: a, name: 'staging', lastDeployment: last('2026-10-10T00:00:00.000Z') }),
      environmentSummary({ project: b, name: 'production', lastDeployment: last('2026-10-11T00:00:00.000Z') }),
      environmentSummary({ project: a, name: 'production', lastDeployment: last('2026-10-09T00:00:00.000Z') }),
    ]);
    expect(groups.map((g) => [g.project.name, g.staging !== null, g.production !== null])).toEqual([
      ['Beta', false, true],
      ['Alpha', true, true],
    ]);
  });

  it('names the released tag behind the automatic staging stop', () => {
    expect(servedTag(releaseRef({ status: 'released', version: '0.1.0' }))).toBe('v0.1.0');
    expect(servedTag(releaseRef({ status: 'verified', tag: 'v0.1.0-rc.2' }))).toBe('v0.1.0-rc.2');
    const [group] = groupByProject([
      environmentSummary({ status: 'stopped', lastDeployment: { id: 'd', action: 'stop', trigger: 'release_pipeline', status: 'succeeded', createdAt: '2026-10-11T00:00:00.000Z', finishedAt: null } }),
      environmentSummary({ name: 'production', currentRelease: releaseRef({ status: 'released', version: '0.1.0' }) }),
    ]);
    expect(releaseStopTag(group!)).toBe('v0.1.0');
  });
});
