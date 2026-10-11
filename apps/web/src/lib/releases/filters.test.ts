import { describe, expect, it } from 'vitest';
import { parseReleaseFilters, releasesHref } from './filters';

const id = '0190a000-0000-7000-8000-0000000000aa';

describe('release list filters (Phase 6 ux §4.1, §4.3)', () => {
  it('keeps valid values and drops anything else before the call', () => {
    expect(parseReleaseFilters({ projectId: id, status: 'verified', cursor: id })).toEqual({ projectId: id, status: 'verified', cursor: id });
    expect(parseReleaseFilters({ projectId: 'nope', status: 'shipped', cursor: ['x'] })).toEqual({ projectId: undefined, status: undefined, cursor: undefined });
    expect(parseReleaseFilters({ status: ['released', 'building'] })).toEqual({ projectId: undefined, status: 'released', cursor: undefined });
  });

  it('builds the list URL with the cursor last', () => {
    expect(releasesHref({})).toBe('/releases');
    expect(releasesHref({ status: 'released', projectId: id, cursor: id })).toBe(`/releases?projectId=${id}&status=released&cursor=${id}`);
  });
});
