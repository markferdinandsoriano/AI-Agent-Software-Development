import { promises as dns } from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { McpError } from './errors.ts';

/**
 * The outbound guard of every MCP and OAuth request (ADR 0019, REQ-38): scheme check, DNS resolution with every answer
 * checked against a deny list (private, loopback, link-local, CGNAT, multicast, reserved, documentation; IPv4, IPv6,
 * IPv4-mapped and NAT64), the connection pinned to the checked addresses (no second resolution an attacker could
 * rebind; TLS still verifies the certificate against the host name, which stays the SNI), redirects followed only
 * within the same origin (at most three), a deadline, and a body cap (per event for an event stream).
 *
 * It uses undici's own `fetch` and `Agent` (one package instance, C-31), never the global fetch.
 */

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type LookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

export interface GuardOptions {
  /** Loopback addresses (and plain http to them) are allowed: development and e2e only (WORKER_MCP_ALLOW_LOOPBACK). */
  allowLoopback: boolean;
  /** DNS resolution; defaults to `dns.lookup(host, { all: true, verbatim: true })`. Tests stub it. */
  lookup?: LookupFn;
  /** Cap of a response body, or of each event of a `text/event-stream` body. */
  maxBodyBytes: number;
  /** Deadline of one request: until the whole body is read, or until the headers for an event stream. */
  timeoutMs: number;
  /** TCP + TLS connect deadline (default the request deadline). */
  connectTimeoutMs?: number;
  /** When set, every request (redirects included) must stay on this origin, else `protocol` (legacy SSE endpoint). */
  sameOrigin?: string;
  /**
   * Aborts every request of this fetch (with the request's own signal, if any): the job's deadline, so a request still
   * in flight when the job is given up is cut instead of running to its own timeout.
   */
  signal?: AbortSignal;
}

export type GuardedFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

// ---------------------------------------------------------------------------------------------------------------------
// Address checks

const BLOCKED_V4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network", unspecified
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT
  ['169.254.0.0', 16], // link-local (cloud metadata)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  BLOCKED_V4.addSubnet(network, prefix, 'ipv4');
}
const LOOPBACK_V4 = new BlockList();
LOOPBACK_V4.addSubnet('127.0.0.0', 8, 'ipv4');

const BLOCKED_V6 = new BlockList();
for (const [network, prefix] of [
  ['::', 96], // unspecified and IPv4-compatible (::1 is handled as loopback first)
  ['64:ff9b::', 96], // NAT64 well-known prefix
  ['64:ff9b:1::', 48], // NAT64 local use
  ['100::', 64], // discard-only
  ['2001::', 32], // Teredo (embeds an IPv4 address)
  ['2001:2::', 48], // benchmarking (RFC 5180)
  ['2001:10::', 28], // ORCHID (deprecated, not routable)
  ['2001:20::', 28], // ORCHIDv2 (RFC 7343, not routable)
  ['2001:db8::', 32], // documentation
  ['3fff::', 20], // documentation (RFC 9637)
  ['2002::', 16], // 6to4 (embeds an IPv4 address)
  ['2620:4f:8000::', 48], // AS112-v6 (RFC 7534; DNS sink, never an MCP server)
  ['5f00::', 16], // segment routing SIDs (RFC 9602)
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // site-local (deprecated)
  ['ff00::', 8], // multicast
] as const) {
  BLOCKED_V6.addSubnet(network, prefix, 'ipv6');
}

/** The eight 16-bit groups of an IPv6 address (with an optional dotted IPv4 tail), or null. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase();
  const groups: number[] = [];
  const dotted = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  let tail: number[] = [];
  if (dotted) {
    const octets = (dotted[2] as string).split('.').map(Number);
    if (octets.some((octet) => octet > 255)) return null;
    tail = [((octets[0] as number) << 8) | (octets[1] as number), ((octets[2] as number) << 8) | (octets[3] as number)];
    text = (dotted[1] as string).endsWith('::') ? (dotted[1] as string) : (dotted[1] as string).slice(0, -1);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === '' ? [] : part.split(':').map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN)));
  const head = parse(halves[0] as string);
  const rest = halves.length === 2 ? parse(halves[1] as string) : [];
  if ([...head, ...rest].some(Number.isNaN)) return null;
  const missing = 8 - head.length - rest.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  groups.push(...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => 0), ...rest, ...tail);
  return groups.length === 8 ? groups : null;
}

function v4FromGroups(high: number, low: number): string {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

function isBlockedV4(address: string, allowLoopback: boolean): boolean {
  if (LOOPBACK_V4.check(address, 'ipv4')) return !allowLoopback;
  return BLOCKED_V4.check(address, 'ipv4');
}

/** True when a request must not go to `ip` (anything that is not a valid public unicast address). */
export function isBlockedAddress(ip: string, options: { allowLoopback: boolean }): boolean {
  const version = isIP(ip);
  if (version === 4) return isBlockedV4(ip, options.allowLoopback);
  if (version !== 6 || ip.includes('%')) return true; // not an address, or scoped (link-local by nature)
  const groups = ipv6Groups(ip);
  if (!groups) return true;
  const zeros = (from: number, to: number) => groups.slice(from, to).every((group) => group === 0);
  // IPv4-mapped (::ffff:a.b.c.d, also in hex form) and IPv4-translated (SIIT, ::ffff:0:a.b.c.d, RFC 6052/7915): the
  // embedded IPv4 address decides, by the IPv4 rules.
  const mapped = zeros(0, 5) && groups[5] === 0xffff;
  const translated = zeros(0, 4) && groups[4] === 0xffff && groups[5] === 0;
  if (mapped || translated) return isBlockedV4(v4FromGroups(groups[6] as number, groups[7] as number), options.allowLoopback);
  if (zeros(0, 7) && groups[7] === 1) return !options.allowLoopback;
  return BLOCKED_V6.check(groups.map((group) => group.toString(16)).join(':'), 'ipv6');
}

function isLoopbackAddress(ip: string): boolean {
  return !isBlockedAddress(ip, { allowLoopback: true }) && isBlockedAddress(ip, { allowLoopback: false });
}

const defaultLookup: LookupFn = async (hostname) => {
  const answers = await dns.lookup(hostname, { all: true, verbatim: true });
  return answers.map((answer) => ({ address: answer.address, family: answer.family === 6 ? 6 : 4 }));
};

const DNS_UNREACHABLE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'EAI_FAIL', 'EAI_NODATA', 'ENODATA', 'ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED']);

/** Scheme, credentials and every resolved address of `url`; the checked addresses the connection is pinned to. */
async function checkedAddresses(url: URL, options: GuardOptions): Promise<ResolvedAddress[]> {
  const plainHttp = url.protocol === 'http:';
  if (url.protocol !== 'https:' && !(plainHttp && options.allowLoopback)) throw new McpError('blocked_address', 'Only https server addresses are allowed');
  if (url.username !== '' || url.password !== '') throw new McpError('blocked_address', 'Server addresses must not carry credentials');
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  let addresses: ResolvedAddress[];
  const literal = isIP(host);
  if (literal !== 0) {
    addresses = [{ address: host, family: literal === 6 ? 6 : 4 }];
  } else {
    try {
      addresses = await (options.lookup ?? defaultLookup)(host);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && DNS_UNREACHABLE.has(code)) throw new McpError('unreachable', 'The server name could not be resolved');
      throw new McpError('unreachable', 'The server name could not be resolved');
    }
  }
  if (addresses.length === 0) throw new McpError('unreachable', 'The server name could not be resolved');
  if (addresses.some((answer) => isBlockedAddress(answer.address, options))) {
    throw new McpError('blocked_address', 'The server address resolves to a private or local network address');
  }
  // Plain http is a development convenience for loopback servers only.
  if (plainHttp && !addresses.every((answer) => isLoopbackAddress(answer.address))) {
    throw new McpError('blocked_address', 'Only https server addresses are allowed');
  }
  return addresses;
}

/** A lookup for net/tls.connect that answers with the already-checked addresses only (DNS rebinding cannot apply). */
function pinnedLookup(addresses: ResolvedAddress[]): LookupFunction {
  return ((_hostname: string, options: { all?: boolean; family?: number }, callback: (...args: unknown[]) => void) => {
    const wanted = options.family === 4 || options.family === 6 ? addresses.filter((answer) => answer.family === options.family) : addresses;
    const list = wanted.length > 0 ? wanted : addresses;
    if (options.all) callback(null, list.map((answer) => ({ address: answer.address, family: answer.family })));
    else callback(null, (list[0] as ResolvedAddress).address, (list[0] as ResolvedAddress).family);
  }) as unknown as LookupFunction;
}

// ---------------------------------------------------------------------------------------------------------------------
// Errors

const TIMEOUT_CODES = new Set(['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ETIMEDOUT']);

function errorCodes(error: unknown, depth = 0): string[] {
  if (!error || typeof error !== 'object' || depth > 4) return [];
  const own = typeof (error as { code?: unknown }).code === 'string' ? [(error as { code: string }).code] : [];
  const nested = (error as { errors?: unknown }).errors;
  const fromList = Array.isArray(nested) ? nested.flatMap((item) => errorCodes(item, depth + 1)) : [];
  return [...own, ...fromList, ...errorCodes((error as { cause?: unknown }).cause, depth + 1)];
}

class Deadline {
  timedOut = false;
}

/** Network failures become McpError kinds; the original error (which may name the URL) is not kept. */
function classify(error: unknown, deadline: Deadline, callerSignal: AbortSignal | null | undefined): unknown {
  if (error instanceof McpError) return error;
  if (deadline.timedOut) return new McpError('timeout', 'The server did not answer in time');
  if (callerSignal?.aborted) return callerSignal.reason ?? error;
  const codes = errorCodes(error);
  if (codes.some((code) => TIMEOUT_CODES.has(code))) return new McpError('timeout', 'The server did not answer in time');
  return new McpError('unreachable', 'The server could not be reached');
}

// ---------------------------------------------------------------------------------------------------------------------
// Body cap

/**
 * Re-streams `source`, failing with `too_large` past `maxBytes` (counted per event for an event stream: bytes since
 * the last blank line) and translating a deadline abort into `timeout`.
 */
function cappedBody(source: ReadableStream<Uint8Array>, input: { maxBytes: number; eventStream: boolean; deadline: Deadline; done: () => void; callerSignal: AbortSignal | null | undefined }): ReadableStream<Uint8Array> {
  const reader = source.getReader();
  let count = 0;
  let previous = -1; // last byte that was not '\r', for the blank-line check
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      input.done();
    }
  };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch (error) {
        finish();
        controller.error(classify(error, input.deadline, input.callerSignal));
        return;
      }
      if (chunk.done) {
        finish();
        controller.close();
        return;
      }
      const bytes = chunk.value;
      if (input.eventStream) {
        for (const byte of bytes) {
          if (byte === 0x0d) continue;
          count = byte === 0x0a && previous === 0x0a ? 0 : count + 1;
          previous = byte;
          if (count > input.maxBytes) break;
        }
      } else {
        count += bytes.byteLength;
      }
      if (count > input.maxBytes) {
        finish();
        await reader.cancel().catch(() => undefined);
        controller.error(new McpError('too_large', 'The server sent a response that is too large'));
        return;
      }
      controller.enqueue(bytes);
    },
    async cancel(reason) {
      finish();
      await reader.cancel(reason).catch(() => undefined);
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Fetch

function headerRecord(headers: RequestInit['headers']): Record<string, string> {
  return Object.fromEntries(new Headers(headers).entries());
}

/** A fetch for MCP and OAuth traffic with the guard applied to the first request and every redirect. */
export function createGuardedFetch(options: GuardOptions): GuardedFetch {
  const sameOrigin = options.sameOrigin === undefined ? null : new URL(options.sameOrigin).origin;
  return async (input, init = {}) => {
    let url = new URL(String(input));
    let method = (init.method ?? 'GET').toUpperCase();
    let body = init.body ?? null;
    const headers = headerRecord(init.headers);
    const callerSignal = init.signal && options.signal ? AbortSignal.any([init.signal, options.signal]) : (init.signal ?? options.signal);
    for (let hop = 0; ; hop++) {
      if (sameOrigin !== null && url.origin !== sameOrigin) throw new McpError('protocol', 'The server pointed to another address');
      const addresses = await checkedAddresses(url, options);
      const agent = new Agent({ connect: { timeout: options.connectTimeoutMs ?? options.timeoutMs, lookup: pinnedLookup(addresses) } });
      const deadline = new Deadline();
      const controller = new AbortController();
      const timer = setTimeout(() => {
        deadline.timedOut = true;
        controller.abort();
      }, options.timeoutMs);
      const onCallerAbort = () => controller.abort(callerSignal?.reason);
      if (callerSignal?.aborted) onCallerAbort();
      else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
      const release = () => {
        clearTimeout(timer);
        callerSignal?.removeEventListener('abort', onCallerAbort);
      };

      let response: Awaited<ReturnType<typeof undiciFetch>>;
      try {
        response = await undiciFetch(url, {
          method,
          headers,
          body: body as UndiciRequestInit['body'],
          redirect: 'manual',
          signal: controller.signal,
          dispatcher: agent,
        });
      } catch (error) {
        release();
        void agent.destroy().catch(() => undefined);
        throw classify(error, deadline, callerSignal);
      }
      // The agent takes no new request and closes once this response's body is read or cancelled.
      void agent.close().catch(() => undefined);

      const location = response.headers.get('location');
      if (REDIRECT_STATUSES.has(response.status) && location !== null) {
        release();
        await response.body?.cancel().catch(() => undefined);
        const next = URL.canParse(location, url.href) ? new URL(location, url.href) : null;
        if (!next || next.origin !== url.origin) throw new McpError('blocked_address', 'The server redirected to another address');
        if (hop >= MAX_REDIRECTS) throw new McpError('protocol', 'The server redirected too many times');
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method !== 'GET' && method !== 'HEAD')) {
          method = 'GET';
          body = null;
          delete headers['content-type'];
          delete headers['content-length'];
        }
        url = next;
        continue;
      }

      const eventStream = (response.headers.get('content-type') ?? '').toLowerCase().startsWith('text/event-stream');
      // An event stream lives as long as the session needs it: its deadline ends with the headers (the session's call
      // timeout governs the reads); any other body must be read within the deadline.
      if (eventStream) clearTimeout(timer);
      if (!response.body || NULL_BODY_STATUSES.has(response.status)) {
        release();
        return new Response(null, { status: response.status, statusText: response.statusText, headers: response.headers as unknown as Headers });
      }
      const stream = cappedBody(response.body as ReadableStream<Uint8Array>, { maxBytes: options.maxBodyBytes, eventStream, deadline, done: release, callerSignal });
      return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers as unknown as Headers });
    }
  };
}
