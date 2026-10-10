/** Messages carried across a server-action redirect as `?notice=<key>`. Only these keys are honoured. */
export const NOTICES = {
  'agent-created': 'Agent registered.',
  'version-created': 'New configuration version saved.',
  'agent-archived': 'Agent archived.',
  'project-created': 'Project created. The CEO agent will pick it up shortly.',
  'invitation-accepted': 'Invitation accepted. Welcome to the organization.',
  'download-failed': 'The Markdown file couldn’t be downloaded. Try again.',
} as const;
export type NoticeKey = keyof typeof NOTICES;

export const noticeQuery = (key: NoticeKey) => `?notice=${key}`;

export function isNoticeKey(value: string | null): value is NoticeKey {
  return value !== null && Object.hasOwn(NOTICES, value);
}

export function noticeMessage(raw: string | null): string | null {
  return isNoticeKey(raw) ? NOTICES[raw] : null;
}

const ERROR_NOTICES: ReadonlySet<NoticeKey> = new Set(['download-failed']);

/** Most notices confirm an action; a few report a failure that landed on a redirect (the Markdown download). */
export function noticeTone(key: NoticeKey): 'success' | 'error' {
  return ERROR_NOTICES.has(key) ? 'error' : 'success';
}
