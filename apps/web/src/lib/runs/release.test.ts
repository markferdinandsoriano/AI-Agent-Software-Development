import { describe, expect, it } from 'vitest';
import { isReleaseRun, releaseRunLabel } from './release';

describe('release run labels (Phase 6 ux §13.1)', () => {
  it('labels release runs and nested release reviews with their candidate', () => {
    const lead = { role: 'ENGINEERING_LEAD' };
    expect(releaseRunLabel({ purpose: 'task', taskTitle: 'Release the project', agent: lead, round: 0 })).toBe('Release');
    expect(releaseRunLabel({ purpose: 'release_security_review', taskTitle: 'Release the project', agent: { role: 'SECURITY' }, round: 2 })).toBe('Release security review · candidate 2');
    expect(releaseRunLabel({ purpose: 'release_qa_verification', taskTitle: 'x', agent: { role: 'QA' }, round: 1 })).toBe('Release QA verification · candidate 1');
    expect(releaseRunLabel({ purpose: 'task', taskTitle: 'Technical plan', agent: lead, round: 0 })).toBeNull();
    expect(isReleaseRun({ purpose: 'task', taskTitle: 'Release the project', agent: { role: 'BACKEND' } })).toBe(false);
  });
});
