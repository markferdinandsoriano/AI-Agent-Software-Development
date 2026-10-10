import { describe, expect, it } from 'vitest';
import { isNoticeKey, noticeMessage } from './notices';

describe('noticeMessage', () => {
  it('returns the message for a known key', () => {
    expect(noticeMessage('agent-created')).toBe('Agent registered.');
    expect(isNoticeKey('agent-deleted')).toBe(true);
  });

  it.each([null, 'toString', '__proto__', 'constructor', 'hasOwnProperty', 'unknown', '<script>', '%3Cscript%3E', ''])('ignores %s', (raw) => {
    expect(noticeMessage(raw)).toBeNull();
    expect(isNoticeKey(raw)).toBe(false);
  });
});
