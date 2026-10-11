import { describe, expect, it } from 'vitest';
import type { LiveEvent } from '@aico/shared';
import { liveFilter } from './announcements';
import { describeImportChanges, describeMcpConnectionChanges, describeMcpListChanges, type McpConnectionSnapshot } from './mcp-announcements';

const org = '0190a000-0000-7000-8000-000000000001';
const c1 = '0190a000-0000-7000-8000-0000000000c1';
const c2 = '0190a000-0000-7000-8000-0000000000c2';
const b1 = '0190a000-0000-7000-8000-0000000000b1';
const b2 = '0190a000-0000-7000-8000-0000000000b2';
const event = (type: LiveEvent['type'], extra: Partial<LiveEvent> = {}): LiveEvent => ({ v: 1, organizationId: org, type, ...extra }) as LiveEvent;

describe('MCP live filters (C-19)', () => {
  it('refreshes the list on any connection change only', () => {
    const matches = liveFilter('mcp');
    expect(matches(event('mcp_connection.status', { connectionId: c1 }))).toBe(true);
    expect(matches(event('external_board.status', { boardId: b1 }))).toBe(false);
    expect(matches(event('task.status'))).toBe(false);
  });

  it('follows one connection and its boards on the server page', () => {
    const matches = liveFilter('mcpConnection', { connectionId: c1 });
    expect(matches(event('mcp_connection.status', { connectionId: c1 }))).toBe(true);
    expect(matches(event('mcp_connection.status', { connectionId: c2 }))).toBe(false);
    expect(matches(event('external_board.status', { connectionId: c1, boardId: b1 }))).toBe(true);
    expect(matches(event('external_board.status', { connectionId: c2, boardId: b2 }))).toBe(false);
  });

  it('follows everything on step 1 and one board on step 2', () => {
    const any = liveFilter('importBoard');
    expect(any(event('external_board.status', { boardId: b2 }))).toBe(true);
    expect(any(event('mcp_connection.status', { connectionId: c2 }))).toBe(true);
    const one = liveFilter('importBoard', { connectionId: c1, boardId: b1 });
    expect(one(event('external_board.status', { boardId: b1 }))).toBe(true);
    expect(one(event('external_board.status', { boardId: b2 }))).toBe(false);
    expect(one(event('mcp_connection.status', { connectionId: c1 }))).toBe(true);
    expect(one(event('mcp_connection.status', { connectionId: c2 }))).toBe(false);
    expect(one(event('project.status'))).toBe(false);
  });
});

describe('describeMcpListChanges', () => {
  it('announces status flips and removals, two sentences at most, never connecting', () => {
    const before = { items: [{ id: c1, name: 'ClickUp', status: 'connecting' }, { id: c2, name: 'Linear', status: 'connected' }] };
    expect(describeMcpListChanges(before, { items: [{ id: c1, name: 'ClickUp', status: 'connected' }] })).toBe('ClickUp is connected. Linear was removed.');
    expect(describeMcpListChanges({ items: [{ id: c1, name: 'A', status: 'connected' }] }, { items: [{ id: c1, name: 'A', status: 'connecting' }] })).toBe('');
    expect(describeMcpListChanges({ items: [{ id: c1, name: 'A', status: 'connecting' }] }, { items: [{ id: c1, name: 'A', status: 'error' }] })).toBe('A: connection failed.');
    expect(describeMcpListChanges({ items: [] }, { items: [{ id: c1, name: 'A', status: 'connecting' }] })).toBe('');
  });
});

describe('describeMcpConnectionChanges', () => {
  const base: McpConnectionSnapshot = {
    name: 'ClickUp',
    status: 'pending_auth',
    failure: null,
    failureFull: null,
    signIn: 'preparing',
    authorizeHost: null,
    toolCount: 0,
    boards: [],
  };

  it('announces the sign-in link when it becomes ready', () => {
    expect(describeMcpConnectionChanges(base, { ...base, signIn: 'ready', authorizeHost: 'auth.clickup.com' })).toBe(
      'Sign-in is ready. Continue to sign in at auth.clickup.com.',
    );
  });

  it('tells a failed start from a failed finish', () => {
    const failed = { ...base, status: 'error', failure: 'The server at x didn’t answer.', failureFull: 'The server at x didn’t answer. Check it.' };
    expect(describeMcpConnectionChanges(base, failed)).toBe('Sign-in couldn’t start: The server at x didn’t answer.');
    expect(describeMcpConnectionChanges({ ...base, signIn: 'finishing' }, failed)).toBe('Sign-in didn’t finish: The server at x didn’t answer. Check it.');
  });

  it('says signed in once, on reaching connected after the callback', () => {
    expect(describeMcpConnectionChanges({ ...base, status: 'connecting', signIn: 'finishing' }, { ...base, status: 'connected', signIn: 'finishing' })).toBe(
      'Signed in. ClickUp is connected.',
    );
    expect(describeMcpConnectionChanges({ ...base, status: 'connecting', signIn: null }, { ...base, status: 'connected', signIn: null })).toBe('ClickUp is connected.');
  });

  it('announces discovered boards, board syncs and tool count changes, capped at two', () => {
    const connected = { ...base, status: 'connected', signIn: null };
    const boards = [
      { id: b1, name: 'Sprint 12', syncStatus: 'syncing', itemCount: 0 },
      { id: b2, name: 'Backlog', syncStatus: 'syncing', itemCount: 0 },
    ];
    expect(describeMcpConnectionChanges(connected, { ...connected, boards })).toBe('2 boards found on ClickUp.');
    const synced = [
      { id: b1, name: 'Sprint 12', syncStatus: 'ok', itemCount: 12 },
      { id: b2, name: 'Backlog', syncStatus: 'error', itemCount: 0 },
    ];
    expect(describeMcpConnectionChanges({ ...connected, boards }, { ...connected, boards: synced, toolCount: 4 })).toBe(
      'Sprint 12 synced: 12 tasks. Backlog: sync failed.',
    );
    expect(describeMcpConnectionChanges({ ...connected, toolCount: 3 }, { ...connected, toolCount: 4 })).toBe('Tools updated: 4 tools.');
  });

  it('says the server was deleted when a refresh returns 404', () => {
    expect(describeMcpConnectionChanges({ ...base, status: 'connected' }, { ...base, deleted: true })).toBe('This server was deleted.');
  });
});

describe('describeImportChanges', () => {
  it('announces boards found and connections connected on step 1', () => {
    const before = { step: 1 as const, connections: [{ id: c1, name: 'ClickUp', status: 'connecting', boardCount: 0 }], board: null };
    const after = { step: 1 as const, connections: [{ id: c1, name: 'ClickUp', status: 'connected', boardCount: 3 }], board: null };
    expect(describeImportChanges(before, after)).toBe('ClickUp is connected. 3 boards found on ClickUp.');
  });

  it('announces a board refresh once on step 2', () => {
    const board: { id: string; syncStatus: string; itemCount: number; failure: string | null } = { id: b1, syncStatus: 'syncing', itemCount: 4, failure: null };
    const at = (over: Partial<typeof board>) => ({ step: 2 as const, connections: [], board: { ...board, ...over } });
    expect(describeImportChanges(at({}), at({ syncStatus: 'ok', itemCount: 5 }))).toBe('Board refreshed: 5 tasks.');
    expect(describeImportChanges(at({}), at({ syncStatus: 'partial' }))).toBe('Board partly refreshed.');
    expect(describeImportChanges(at({}), at({ syncStatus: 'error', failure: 'The server at x took too long to answer.' }))).toBe(
      'Refresh failed: The server at x took too long to answer.',
    );
    expect(describeImportChanges(at({ syncStatus: 'ok' }), at({ syncStatus: 'ok', itemCount: 9 }))).toBe('');
  });
});
