import { describe, expect, it } from 'vitest';
import { isNoticeKey, noticeMessage, noticeTone } from './notices';

describe('noticeMessage', () => {
  it('returns the message for a known key', () => {
    expect(noticeMessage('agent-created')).toBe('Agent registered.');
    expect(noticeMessage('agent-archived')).toBe('Agent archived.');
    expect(noticeMessage('project-created')).toBe('Project created. The CEO agent will pick it up shortly.');
    expect(isNoticeKey('agent-deleted')).toBe(false);
  });

  it('carries the Markdown download failure as an error notice', () => {
    expect(noticeMessage('download-failed')).toBe('The Markdown file couldn’t be downloaded. Try again.');
    expect(noticeTone('download-failed')).toBe('error');
    expect(noticeTone('agent-created')).toBe('success');
  });

  it.each([null, 'toString', '__proto__', 'constructor', 'hasOwnProperty', 'unknown', '<script>', '%3Cscript%3E', ''])('ignores %s', (raw) => {
    expect(noticeMessage(raw)).toBeNull();
    expect(isNoticeKey(raw)).toBe(false);
  });
});
