/**
 * Test-only: the fake MCP + OAuth server as a process for the e2e harness (Playwright `webServer`). Runs with Node's
 * type stripping: `node src/testing/serve.ts` (package script `fake-server`).
 *
 * Environment: FAKE_MCP_PORT (default 4310), FAKE_MCP_HOST (default 127.0.0.1), FAKE_MCP_TOKEN (the static bearer
 * token, default `e2e-clickup-token-0001`). OAuth is always on: connections added with "Sign in with OAuth" discover
 * it, register, and `GET /authorize` approves at once. Health: `GET /health`. The MCP endpoint is `/mcp`.
 */
import { clickupFakeTools, type FakeClickUpData } from './clickup.ts';
import { startFakeMcpServer } from './fake-server.ts';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

/** A small ClickUp-shaped workspace: two spaces, a folder, three lists. */
export const E2E_CLICKUP_DATA: FakeClickUpData = {
  lists: [
    { id: '901600000001', name: 'Sprint backlog', space: 'Product', folder: 'Engineering' },
    { id: '901600000002', name: 'Bugs', space: 'Product', folder: 'Engineering' },
    { id: '901600000003', name: 'Ideas', space: 'Marketing' },
  ],
  tasks: {
    '901600000001': [
      { id: 'e2e0001', name: 'Add a sign-up form', status: 'to do', description: 'Users can create an account with an email and a password.', updatedAt: now - 1 * DAY, tags: ['frontend'], assignees: ['dana'] },
      { id: 'e2e0002', name: 'Send a welcome email', status: 'to do', description: 'After sign-up, send one welcome email.', updatedAt: now - 2 * DAY, tags: ['backend'] },
      { id: 'e2e0003', name: 'Show a dashboard after login', status: 'in progress', description: 'A simple dashboard with the user name.', updatedAt: now - 3 * DAY },
      { id: 'e2e0004', name: 'Password reset', status: 'to do', description: 'Reset by email link, valid for one hour.', updatedAt: now - 4 * DAY, tags: ['backend', 'security'] },
      { id: 'e2e0005', name: 'Profile page', status: 'complete', description: 'Edit the display name.', updatedAt: now - 5 * DAY },
    ],
    '901600000002': [{ id: 'e2e0101', name: 'Login button misaligned on phones', status: 'open', description: 'At 375 px the button overflows.', updatedAt: now - 1 * DAY, tags: ['bug'] }],
    '901600000003': [],
  },
};

const port = Number(process.env.FAKE_MCP_PORT ?? '4310');
const server = await startFakeMcpServer({
  tools: clickupFakeTools(E2E_CLICKUP_DATA),
  requireToken: process.env.FAKE_MCP_TOKEN ?? 'e2e-clickup-token-0001',
  oauth: {},
  port,
  host: process.env.FAKE_MCP_HOST ?? '127.0.0.1',
  serverName: 'fake-clickup',
});
process.stdout.write(`Fake MCP server listening on ${server.url}\n`);

const stop = () => {
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
