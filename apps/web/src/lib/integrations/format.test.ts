import { describe, expect, it } from 'vitest';
import {
  authorizeLinkHost,
  connectionStatusWord,
  failureSentence,
  firstSentence,
  httpsUrl,
  importSupported,
  partialDetail,
  providerLabel,
  statusCodeOf,
  syncLineParts,
  syncShort,
  syncWord,
  toolAccess,
} from './format';

const ctx = { authType: 'bearer' as const, host: 'mcp.example.com', provider: 'ClickUp' };

describe('integration words', () => {
  it('names providers as the UX spec does, Jira without Atlassian', () => {
    expect(providerLabel('clickup')).toBe('ClickUp');
    expect(providerLabel('jira')).toBe('Jira');
    expect(providerLabel('github_issues')).toBe('GitHub Issues');
    expect(providerLabel('none')).toBe('Tools only');
  });

  it('supports import only for providers with a recorded adapter', () => {
    expect(importSupported('clickup')).toBe(true);
    expect(importSupported('linear')).toBe(false);
    expect(importSupported('none')).toBe(false);
  });

  it('gives every connection status a word, and unknown values as themselves', () => {
    expect(connectionStatusWord('connecting')).toEqual({ label: 'Connecting…', variant: 'outline' });
    expect(connectionStatusWord('connected')).toEqual({ label: 'Connected', variant: 'success' });
    expect(connectionStatusWord('pending_auth')).toEqual({ label: 'Waiting for sign-in', variant: 'warning' });
    expect(connectionStatusWord('error')).toEqual({ label: 'Connection failed', variant: 'destructive' });
    expect(connectionStatusWord('disabled')).toEqual({ label: 'Disabled', variant: 'neutral' });
    expect(connectionStatusWord('mystery')).toEqual({ label: 'mystery', variant: 'neutral' });
  });

  it('keys failure copy on the code, with a fallback from the detail prefix', () => {
    expect(statusCodeOf({ statusCode: 'timeout', statusDetail: 'whatever' })).toBe('timeout');
    expect(statusCodeOf({ statusCode: null, statusDetail: 'unreachable: no answer' })).toBe('unreachable');
    expect(statusCodeOf({ statusCode: null, statusDetail: null })).toBeNull();
    expect(failureSentence('auth_rejected', ctx)).toBe('The server refused the token. Replace the token, then the connection is checked again.');
    expect(failureSentence('auth_rejected', { ...ctx, authType: 'oauth' })).toBe('The server refused the sign-in. Sign in again, then the connection is checked again.');
    expect(failureSentence('unreachable', ctx)).toBe('The server at mcp.example.com didn’t answer. Check the address, then test the connection.');
    expect(failureSentence('key_unavailable', ctx)).toBe(
      'The stored token can’t be read: this platform’s credential key changed since it was saved. Replace the token to store it again.',
    );
    expect(failureSentence('new_code', ctx)).toBe('The last check failed (new_code).');
  });

  it('cuts the first sentence at a sentence-ending period only', () => {
    expect(firstSentence('The server sent a response larger than 2 MB, so it wasn’t read. Test again.')).toBe(
      'The server sent a response larger than 2 MB, so it wasn’t read.',
    );
    expect(firstSentence('Version 2.5 failed. Next.')).toBe('Version 2.5 failed.');
  });

  it('words board syncs, ok as neutral so healthy boards do not draw the eye', () => {
    expect(syncWord('ok')).toEqual({ label: 'Synced', variant: 'neutral' });
    expect(syncWord('partial').variant).toBe('warning');
    expect(partialDetail('3 entries skipped')).toBe('3 tasks couldn’t be read and are missing');
    expect(partialDetail('1 entry skipped')).toBe('1 task couldn’t be read and is missing');
    expect(partialDetail('Showing the 1,000 most recently updated')).toBe('only the 1,000 most recently updated tasks were read');
    expect(partialDetail('4 entries skipped; Showing the 1,000 most recently updated')).toBe(
      '4 tasks couldn’t be read and are missing, and only the 1,000 most recently updated tasks were read',
    );
    expect(syncLineParts({ syncStatus: 'error', syncDetail: 'auth_rejected', lastSyncedAt: '2026-10-11T10:00:00.000Z' }, ctx).before).toBe(
      'The last sync failed. The server refused the token. Replace the token, then the connection is checked again. Tasks from the sync before it are shown.',
    );
    expect(syncLineParts({ syncStatus: 'syncing', syncDetail: null, lastSyncedAt: null }, ctx).before).toBe('Reading tasks from ClickUp…');
    expect(syncLineParts({ syncStatus: 'partial', syncDetail: '2 entries skipped', lastSyncedAt: '2026-10-11T10:00:00.000Z' }, ctx)).toEqual({
      before: 'Synced ',
      time: '2026-10-11T10:00:00.000Z',
      after: ', with gaps: 2 tasks couldn’t be read and are missing.',
    });
    expect(syncLineParts({ syncStatus: 'error', syncDetail: 'timeout', lastSyncedAt: null }, ctx).before).toBe(
      'The last sync failed. The server at mcp.example.com took too long to answer. Test the connection to try again. No tasks were read.',
    );
    expect(syncShort({ syncStatus: 'error', lastSyncedAt: '2026-10-11T10:00:00.000Z' })).toEqual({ label: 'Sync failed', time: null });
    expect(syncShort({ syncStatus: 'ok', lastSyncedAt: '2026-10-11T10:00:00.000Z' })).toEqual({ label: 'Synced', time: '2026-10-11T10:00:00.000Z' });
  });

  it('labels tool access from the server’s declarations', () => {
    expect(toolAccess({ readOnlyHint: true, destructiveHint: null }).label).toBe('Read-only');
    expect(toolAccess({ readOnlyHint: false, destructiveHint: true }).label).toBe('Can change or delete data');
    expect(toolAccess({ readOnlyHint: false, destructiveHint: false }).label).toBe('Can change data');
    expect(toolAccess({ readOnlyHint: null, destructiveHint: null }).label).toBe('Not declared');
  });

  it('links external URLs only when https', () => {
    expect(httpsUrl('https://app.clickup.com/t/1')).toBe('https://app.clickup.com/t/1');
    expect(httpsUrl('http://app.clickup.com/t/1')).toBeNull();
    expect(httpsUrl('javascript:alert(1)')).toBeNull();
    expect(httpsUrl(null)).toBeNull();
  });

  it('offers the sign-in link for https or loopback http only (C-23)', () => {
    expect(authorizeLinkHost('https://auth.example.com/authorize?state=x')).toBe('auth.example.com');
    expect(authorizeLinkHost('http://127.0.0.1:4319/authorize?state=x')).toBe('127.0.0.1:4319');
    expect(authorizeLinkHost('http://localhost:4319/authorize')).toBe('localhost:4319');
    expect(authorizeLinkHost('http://auth.example.com/authorize')).toBeNull();
    expect(authorizeLinkHost('javascript:alert(1)')).toBeNull();
    expect(authorizeLinkHost('data:text/html,hi')).toBeNull();
  });
});
