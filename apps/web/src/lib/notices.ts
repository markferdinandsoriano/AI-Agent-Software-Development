/** Messages carried across a server-action redirect as `?notice=<key>`. Only these keys are honoured. */
export const NOTICES = {
  'agent-created': 'Agent registered.',
  'version-created': 'New configuration version saved.',
  'agent-archived': 'Agent archived.',
  'project-created': 'Project created. The CEO agent will pick it up shortly.',
  'project-imported': 'Project created from the imported tasks. The CEO agent will pick it up shortly.',
  'mcp-server-deleted': 'MCP server deleted. Imported projects were kept.',
  'invitation-accepted': 'Invitation accepted. Welcome to the organization.',
  'download-failed': 'The Markdown file couldn’t be downloaded. Try again.',
  'log-download-failed': 'The log couldn’t be downloaded. Try again.',
  'log-unavailable': 'This log failed its integrity check or is missing, so it isn’t offered for download. Other logs aren’t affected.',
  'report-unavailable': 'This report failed its integrity check or is missing, so it isn’t offered for download. Other versions aren’t affected.',
  'report-download-failed': 'The report couldn’t be downloaded. Try again.',
  // GitHub connection ux §8.3 (G-14): the repository page no longer exists after the link is removed.
  'link-removed': 'The link was removed. Its project can be linked to another repository.',
} as const;
export type NoticeKey = keyof typeof NOTICES;

export const noticeQuery = (key: NoticeKey) => `?notice=${key}`;

export function isNoticeKey(value: string | null): value is NoticeKey {
  return value !== null && Object.hasOwn(NOTICES, value);
}

export function noticeMessage(raw: string | null): string | null {
  return isNoticeKey(raw) ? NOTICES[raw] : null;
}

const ERROR_NOTICES: ReadonlySet<NoticeKey> = new Set(['download-failed', 'log-download-failed', 'log-unavailable', 'report-unavailable', 'report-download-failed']);

/** Most notices confirm an action; a few report a failure that landed on a redirect (the Markdown and log downloads). */
export function noticeTone(key: NoticeKey): 'success' | 'error' {
  return ERROR_NOTICES.has(key) ? 'error' : 'success';
}
