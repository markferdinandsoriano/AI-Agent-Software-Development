import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { McpError } from './errors.ts';
import { createGuardedFetch, isBlockedAddress, type LookupFn } from './guard.ts';

describe('isBlockedAddress', () => {
  it.each([
    '10.0.0.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '127.0.0.1',
    '127.8.9.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
    '192.0.0.8',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a00:1',
    '64:ff9b:1::1',
    '2002:a00:1::1',
    '2001:db8::1',
    '::10.0.0.1',
    // S6: IPv4-translated (SIIT) addresses carry their IPv4 address like mapped ones do.
    '::ffff:0:127.0.0.1',
    '::ffff:0:a00:1',
    '::ffff:0:a9fe:a9fe',
    '::ffff:0:c0a8:101',
    // S6: documentation (RFC 9637) and ORCHID.
    '3fff::1',
    '3fff:fff:ffff::1',
    '2001:10::1',
    '2001:1f:ffff::1',
    // Reserved: benchmarking, ORCHIDv2, segment routing SIDs, AS112-v6.
    '2001:2::1',
    '2001:2:0:ffff::1',
    '2001:20::1',
    '2001:2f:ffff::1',
    '5f00::1',
    '5f00:ffff::1',
    '2620:4f:8000::1',
    '2620:4f:8000:ffff::1',
    'not-an-ip',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip, { allowLoopback: false })).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:0:808:808', '3fff:1000::1', '2001:3::1', '2001:30::1', '5f01::1', '2620:4f:8001::1'])('allows %s', (ip) =>
    expect(isBlockedAddress(ip, { allowLoopback: false })).toBe(false),
  );

  it('allows loopback only when asked, and nothing else private', () => {
    expect(isBlockedAddress('127.0.0.1', { allowLoopback: true })).toBe(false);
    expect(isBlockedAddress('::1', { allowLoopback: true })).toBe(false);
    expect(isBlockedAddress('::ffff:127.0.0.1', { allowLoopback: true })).toBe(false);
    expect(isBlockedAddress('::ffff:0:127.0.0.1', { allowLoopback: true })).toBe(false);
    expect(isBlockedAddress('::ffff:0:a00:1', { allowLoopback: true })).toBe(true);
    expect(isBlockedAddress('10.0.0.1', { allowLoopback: true })).toBe(true);
    expect(isBlockedAddress('169.254.169.254', { allowLoopback: true })).toBe(true);
  });
});

/** A lookup that records every name it was asked for. */
function stubLookup(answers: { address: string; family: 4 | 6 }[]): LookupFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = async (host: string) => {
    calls.push(host);
    return answers;
  };
  return Object.assign(fn, { calls });
}

describe('createGuardedFetch', () => {
  const base = { allowLoopback: false, maxBodyBytes: 1024, timeoutMs: 2_000 };
  let server: Server;
  let port: number;
  let hits: string[];

  beforeAll(async () => {
    hits = [];
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/redirect-out') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
        return;
      }
      if (req.url === '/redirect-other-port') {
        res.writeHead(302, { location: `http://127.0.0.1:1/` }).end();
        return;
      }
      if (req.url === '/redirect-same') {
        res.writeHead(307, { location: '/ok' }).end();
        return;
      }
      if (req.url === '/redirect-loop') {
        res.writeHead(302, { location: '/redirect-loop' }).end();
        return;
      }
      if (req.url === '/big') {
        res.end('x'.repeat(4096));
        return;
      }
      if (req.url === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        // Many small events: the total exceeds the cap, each event stays under it.
        for (let i = 0; i < 20; i++) res.write(`data: ${'y'.repeat(200)}\n\n`);
        res.end();
        return;
      }
      if (req.url === '/big-event') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${'z'.repeat(4096)}\n\n`);
        return;
      }
      if (req.url === '/slow') return; // never answers
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('refuses a public name that resolves to a private address, before connecting (Review Focus 1)', async () => {
    const lookup = stubLookup([{ address: '10.0.0.5', family: 4 }]);
    const before = hits.length;
    const f = createGuardedFetch({ ...base, lookup });
    await expect(f('https://evil.example/mcp')).rejects.toMatchObject({ kind: 'blocked_address' });
    expect(lookup.calls).toEqual(['evil.example']);
    expect(hits.length).toBe(before);
  });

  it('refuses an IPv4-mapped IPv6 loopback answer (Review Focus 1)', async () => {
    const f = createGuardedFetch({ ...base, lookup: stubLookup([{ address: '::ffff:127.0.0.1', family: 6 }]) });
    await expect(f('https://mapped.example/mcp')).rejects.toMatchObject({ kind: 'blocked_address' });
  });

  it('refuses when any resolved address is private (mixed answers)', async () => {
    const f = createGuardedFetch({ ...base, lookup: stubLookup([{ address: '8.8.8.8', family: 4 }, { address: '::ffff:127.0.0.1', family: 6 }]) });
    const error = await f('https://mixed.example/mcp').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(McpError);
    expect((error as McpError).kind).toBe('blocked_address');
  });

  it('refuses a literal private address without a lookup', async () => {
    const lookup = stubLookup([]);
    const f = createGuardedFetch({ ...base, lookup });
    await expect(f('https://10.1.2.3/mcp')).rejects.toMatchObject({ kind: 'blocked_address' });
    await expect(f('https://[::1]/mcp')).rejects.toMatchObject({ kind: 'blocked_address' });
    expect(lookup.calls).toEqual([]);
  });

  it('refuses http unless loopback is allowed, and http to a public host even then', async () => {
    const lookup = stubLookup([{ address: '8.8.8.8', family: 4 }]);
    await expect(createGuardedFetch({ ...base, lookup })('http://plain.example/mcp')).rejects.toMatchObject({ kind: 'blocked_address' });
    await expect(createGuardedFetch({ ...base, allowLoopback: true, lookup })('http://plain.example/mcp')).rejects.toMatchObject({ kind: 'blocked_address' });
    await expect(createGuardedFetch({ ...base, lookup })(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ kind: 'blocked_address' });
  });

  it('refuses other schemes and userinfo', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true });
    await expect(f('ftp://127.0.0.1/')).rejects.toMatchObject({ kind: 'blocked_address' });
    await expect(f(`http://user:pass@127.0.0.1:${port}/`)).rejects.toMatchObject({ kind: 'blocked_address' });
  });

  it('a no-answer DNS name is unreachable', async () => {
    const f = createGuardedFetch({ ...base, lookup: stubLookup([]) });
    await expect(f('https://nothing.example/')).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('does not follow a cross-origin redirect (other host or other port)', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true });
    await expect(f(`http://127.0.0.1:${port}/redirect-out`)).rejects.toMatchObject({ kind: 'blocked_address' });
    await expect(f(`http://127.0.0.1:${port}/redirect-other-port`)).rejects.toMatchObject({ kind: 'blocked_address' });
  });

  it('follows a same-origin redirect, at most three times', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true });
    const response = await f(`http://127.0.0.1:${port}/redirect-same`, { method: 'POST', body: 'hello' });
    expect(await response.text()).toBe('ok');
    const before = hits.length;
    await expect(f(`http://127.0.0.1:${port}/redirect-loop`)).rejects.toMatchObject({ kind: 'protocol' });
    expect(hits.length - before).toBe(4);
  });

  it('refuses a request outside the pinned origin when sameOrigin is set', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true, sameOrigin: `http://127.0.0.1:${port}` });
    expect(await (await f(`http://127.0.0.1:${port}/`)).text()).toBe('ok');
    await expect(f('http://localhost:1/')).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('caps a body, and an event-stream per event', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true });
    await expect((await f(`http://127.0.0.1:${port}/big`)).text()).rejects.toMatchObject({ kind: 'too_large' });
    const events = await (await f(`http://127.0.0.1:${port}/events`)).text();
    expect(events.length).toBeGreaterThan(1024);
    await expect((await f(`http://127.0.0.1:${port}/big-event`)).text()).rejects.toMatchObject({ kind: 'too_large' });
  });

  it('times out a server that never answers', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true, timeoutMs: 300 });
    const started = Date.now();
    await expect(f(`http://127.0.0.1:${port}/slow`)).rejects.toMatchObject({ kind: 'timeout' });
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('honours a fetch-wide signal from its options, with or without a request signal (F4)', async () => {
    const controller = new AbortController();
    const f = createGuardedFetch({ ...base, allowLoopback: true, timeoutMs: 5_000, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    const started = Date.now();
    await expect(f(`http://127.0.0.1:${port}/slow`, { signal: new AbortController().signal })).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2_000);
    await expect(f(`http://127.0.0.1:${port}/slow`)).rejects.toThrow();
  });

  it('honours the caller abort signal', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true, timeoutMs: 5_000 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await expect(f(`http://127.0.0.1:${port}/slow`, { signal: controller.signal })).rejects.toThrow();
  });

  it('a refused connection is unreachable', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true });
    await expect(f('http://127.0.0.1:1/')).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('serves a normal request', async () => {
    const f = createGuardedFetch({ ...base, allowLoopback: true });
    const response = await f(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
  });
});
