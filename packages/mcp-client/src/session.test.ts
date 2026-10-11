import { afterEach, describe, expect, it } from 'vitest';
import { McpError } from './errors.ts';
import { openMcpSession } from './session.ts';
import { type FakeMcpServer, type FakeTool, startFakeMcpServer } from './testing/index.ts';

const TOKEN = 'secret-bearer-token-0001';
const servers: FakeMcpServer[] = [];
async function start(options: Parameters<typeof startFakeMcpServer>[0]): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer(options);
  servers.push(server);
  return server;
}
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const echo: FakeTool = { name: 'echo', title: 'Echo', description: 'Echoes', readOnly: true, handler: (args) => ({ echoed: args }) };
const writer: FakeTool = { name: 'write_things', destructive: true, readOnly: false, handler: () => 'plain text, not json' };
const failing: FakeTool = { name: 'fails', handler: () => { throw new Error(`leaks ${TOKEN}`); } };

describe('openMcpSession', () => {
  it('connects with the bearer token, lists tools with hints and calls a tool', async () => {
    const server = await start({ tools: [echo, writer], requireToken: TOKEN, serverName: 'fake-clickup' });
    const session = await openMcpSession({ url: server.url, accessToken: TOKEN, allowLoopback: true });
    try {
      expect(session.serverInfo).toEqual({ name: 'fake-clickup', version: '1.2.3' });
      expect(session.transport).toBe('streamable_http');
      const { tools, truncated } = await session.listTools();
      expect(truncated).toBe(false);
      expect(tools).toEqual([
        { name: 'echo', title: 'Echo', description: 'Echoes', inputSchema: { type: 'object', properties: {} }, readOnlyHint: true, destructiveHint: null },
        { name: 'write_things', title: null, description: null, inputSchema: { type: 'object', properties: {} }, readOnlyHint: false, destructiveHint: true },
      ]);
      expect(await session.callTool('echo', { a: 1 })).toEqual({ echoed: { a: 1 } });
      expect(await session.callTool('write_things', {})).toBe('plain text, not json');
      expect(server.calls).toEqual([{ name: 'echo', args: { a: 1 } }, { name: 'write_things', args: {} }]);
    } finally {
      await session.close();
    }
  });

  it('a wrong or missing token is an auth error that names no token', async () => {
    const server = await start({ tools: [echo], requireToken: TOKEN });
    const error = await openMcpSession({ url: server.url, accessToken: 'wrong-token-123456', allowLoopback: true }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).kind).toBe('auth');
    expect(String(error)).not.toContain('wrong-token');
    await expect(openMcpSession({ url: server.url, accessToken: null, allowLoopback: true })).rejects.toMatchObject({ kind: 'auth' });
  });

  it('falls back to the legacy HTTP+SSE transport', async () => {
    const server = await start({ tools: [echo], requireToken: TOKEN, legacySseOnly: true });
    const session = await openMcpSession({ url: server.url, accessToken: TOKEN, allowLoopback: true });
    try {
      expect(session.transport).toBe('sse');
      expect((await session.listTools()).tools.map((tool) => tool.name)).toEqual(['echo']);
      expect(await session.callTool('echo', { b: 2 })).toEqual({ echoed: { b: 2 } });
    } finally {
      await session.close();
    }
  });

  it('stops at 500 tools across pages and says so', async () => {
    const many: FakeTool[] = Array.from({ length: 600 }, (_, i) => ({ name: `tool_${String(i).padStart(3, '0')}` }));
    const server = await start({ tools: many, toolsPageSize: 120 });
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true });
    try {
      const { tools, truncated } = await session.listTools();
      expect(tools).toHaveLength(500);
      expect(truncated).toBe(true);
      expect(tools[499]?.name).toBe('tool_499');
    } finally {
      await session.close();
    }
  });

  it('clips long descriptions, replaces oversized schemas and strips NUL characters', async () => {
    const big: Record<string, unknown> = { type: 'object', properties: Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`p${i}`, { type: 'string', description: 'x'.repeat(20) }])) };
    const server = await start({
      tools: [
        { name: 'long', description: 'd'.repeat(5_000) },
        { name: 'huge', inputSchema: big },
        { name: 'nul\u0000name', description: 'a\u0000b', inputSchema: { type: 'object', properties: { 'k\u0000': { type: 'string' } } } },
      ],
    });
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true });
    try {
      const { tools } = await session.listTools();
      expect(tools[0]?.description).toHaveLength(2_000);
      expect(tools[1]?.inputSchema).toEqual({ type: 'object', truncated: true });
      expect(tools[2]?.name).toBe('nulname');
      expect(tools[2]?.description).toBe('ab');
      expect(JSON.stringify(tools[2]?.inputSchema)).not.toContain('\\u0000');
    } finally {
      await session.close();
    }
  });

  it('a tool error is a tool McpError without the server text', async () => {
    const server = await start({ tools: [failing] });
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true });
    try {
      const error = await session.callTool('fails', {}).catch((e: unknown) => e);
      expect(error).toMatchObject({ kind: 'tool' });
      expect(String(error)).not.toContain(TOKEN);
    } finally {
      await session.close();
    }
  });

  it('a server that is not MCP is a protocol error; a closed port is unreachable', async () => {
    const server = await start({ tools: [echo], path: '/mcp' });
    await expect(openMcpSession({ url: `${server.origin}/not-mcp`, accessToken: null, allowLoopback: true })).rejects.toMatchObject({ kind: 'protocol' });
    await expect(openMcpSession({ url: 'http://127.0.0.1:1/mcp', accessToken: null, allowLoopback: true })).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('refuses a loopback server unless loopback is allowed, without contacting it', async () => {
    const server = await start({ tools: [echo] });
    await expect(openMcpSession({ url: server.url, accessToken: null, allowLoopback: false })).rejects.toMatchObject({ kind: 'blocked_address' });
    expect(server.requests).toHaveLength(0);
  });

  it('times out a call that takes too long', async () => {
    const slow: FakeTool = { name: 'slow', handler: () => new Promise((resolve) => setTimeout(() => resolve('late'), 2_000)) };
    const server = await start({ tools: [slow] });
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true, callTimeoutMs: 300 });
    try {
      await expect(session.callTool('slow', {})).rejects.toMatchObject({ kind: 'timeout' });
    } finally {
      await session.close();
    }
  });

  it('the caller signal cuts a call in flight: the HTTP request is aborted, not left to its timeout (F4)', async () => {
    const slow: FakeTool = { name: 'slow', handler: () => new Promise((resolve) => setTimeout(() => resolve('late'), 3_000)) };
    const server = await start({ tools: [slow] });
    const abort = new AbortController();
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true, signal: abort.signal });
    try {
      const pending = session.callTool('slow', {}).catch((e: unknown) => e);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(server.inFlight).toBe(1);
      abort.abort();
      expect(await pending).toMatchObject({ kind: 'timeout' });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(server.inFlight).toBe(0);
      await expect(session.listTools()).rejects.toMatchObject({ kind: 'timeout' });
    } finally {
      await session.close();
    }
  });

  it('keeps a schema whose strings hold escape-like text, strips NUL from keys and strings and repairs lone surrogates (S2)', async () => {
    const schema = {
      type: 'object',
      properties: {
        // A literal backslash-u sequence (as a regex source has), next to a real NUL and a lone surrogate.
        pattern: { type: 'string', pattern: '[\\u0000-\\u001f]', description: 'a\u0000b \ud800 c' },
        'k\u0000ey\udc00': { type: 'string', enum: ['x\u0000', '\\u0000'] },
      },
    };
    const server = await start({ tools: [{ name: 'patterned', inputSchema: schema }] });
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true });
    try {
      const [tool] = (await session.listTools()).tools;
      expect(tool?.inputSchema).toEqual({
        type: 'object',
        properties: {
          pattern: { type: 'string', pattern: '[\\u0000-\\u001f]', description: 'ab \ufffd c' },
          'key\ufffd': { type: 'string', enum: ['x', '\\u0000'] },
        },
      });
      const json = JSON.stringify(tool?.inputSchema);
      expect(json).not.toMatch(/(?<!\\)\\u0000/);
      expect(json).not.toMatch(/\\ud[89ab][0-9a-f]{2}|\\ud[c-f][0-9a-f]{2}/i);
    } finally {
      await session.close();
    }
  });

  it('close() is idempotent and a closed session refuses calls', async () => {
    const server = await start({ tools: [echo] });
    const session = await openMcpSession({ url: server.url, accessToken: null, allowLoopback: true });
    await session.close();
    await session.close();
    await expect(session.callTool('echo', {})).rejects.toBeInstanceOf(McpError);
  });
});
