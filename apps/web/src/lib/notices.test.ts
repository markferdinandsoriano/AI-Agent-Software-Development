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

  it('carries the two log download failures as error notices (Phase 4 ux §5.4.1)', () => {
    expect(noticeMessage('log-download-failed')).toBe('The log couldn’t be downloaded. Try again.');
    expect(noticeMessage('log-unavailable')).toBe(
      'This log failed its integrity check or is missing, so it isn’t offered for download. Other logs aren’t affected.',
    );
    expect(noticeTone('log-download-failed')).toBe('error');
    expect(noticeTone('log-unavailable')).toBe('error');
  });

  it.each([null, 'toString', '__proto__', 'constructor', 'hasOwnProperty', 'unknown', '<script>', '%3Cscript%3E', ''])('ignores %s', (raw) => {
    expect(noticeMessage(raw)).toBeNull();
    expect(isNoticeKey(raw)).toBe(false);
  });
});
