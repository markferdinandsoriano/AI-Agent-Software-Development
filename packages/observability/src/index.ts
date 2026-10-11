import { createHash, randomBytes } from 'node:crypto';
import { pino, type DestinationStream, type Logger, type LevelWithSilent } from 'pino';

export type { Logger } from 'pino';

/**
 * Fields that may carry prompts, briefs or model outputs. They are redacted at every level: logs carry ids,
 * sizes and hashes, never the text (agent prompts, briefs and outputs live only in size-capped AgentEvents).
 */
const REDACTED_FIELDS = [
  'prompt',
  'system',
  'brief',
  'output',
  'rawText',
  'stdout',
  'stderr',
  'systemInstructions',
];
/**
 * ADR 0019 (C-15): MCP and OAuth credentials, should one ever reach a log object, in both spellings (camelCase, and the
 * snake_case of OAuth token responses). Specific names only: generic `code` and `state` would hide error codes and
 * statuses.
 */
const CREDENTIAL_FIELDS = [
  'token',
  'secret',
  'bearer',
  'authorization',
  'verifier',
  'oauthCode',
  'accessToken',
  'refreshToken',
  'clientSecret',
  'codeVerifier',
  'access_token',
  'refresh_token',
  'client_secret',
  'code_verifier',
];
const REDACT_PATHS = [
  ...REDACTED_FIELDS,
  ...REDACTED_FIELDS.map((field) => `*.${field}`),
  ...CREDENTIAL_FIELDS,
  ...CREDENTIAL_FIELDS.map((field) => `*.${field}`),
  ...CREDENTIAL_FIELDS.map((field) => `*.*.${field}`),
  // An HTTP request object logged whole (e.g. `{ req }`): its headers sit three levels down.
  'req.headers.authorization',
  '*.req.headers.authorization',
];

export interface LoggerOptions {
  name: string;
  level?: LevelWithSilent;
  /** Defaults to stdout. */
  destination?: DestinationStream | NodeJS.WritableStream;
}

export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      name: options.name,
      level: options.level ?? 'info',
      redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    },
    options.destination as DestinationStream | undefined,
  );
}

export interface RunContext {
  organizationId: string;
  runId?: string;
  traceId: string;
  [key: string]: unknown;
}

/** A child logger whose every line carries the run's organizationId, runId and traceId (contract invariant 5). */
export function runLogger(logger: Logger, context: RunContext): Logger {
  return logger.child(context);
}

/** A W3C-compatible trace id: 16 random bytes as 32 lowercase hex characters. */
export function newTraceId(): string {
  let id = randomBytes(16).toString('hex');
  while (/^0+$/.test(id)) id = randomBytes(16).toString('hex');
  return id;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export interface TextSummary {
  text: string;
  truncated: boolean;
  /** Length of the full text in UTF-16 code units. */
  length: number;
  /** sha256 of the full text, so a truncated copy can still be matched to its source. */
  sha256: string;
}

export function summarizeText(text: string, maxChars: number): TextSummary {
  return {
    text: text.length > maxChars ? text.slice(0, maxChars) : text,
    truncated: text.length > maxChars,
    length: text.length,
    sha256: sha256(text),
  };
}

export const EVENT_PAYLOAD_MAX_BYTES = 16 * 1024;

export type EventPayload = Record<string, unknown>;

/** Bounds an AgentEvent payload to 16 KB. An oversize payload becomes a preview plus the hash of the full JSON. */
export function capEventPayload(payload: EventPayload, maxBytes = EVENT_PAYLOAD_MAX_BYTES): EventPayload {
  const json = JSON.stringify(payload);
  if (Buffer.byteLength(json) <= maxBytes) return payload;
  // Leave room for the wrapper; slice by characters then trim until the bytes fit (multi-byte safe).
  let preview = json.slice(0, Math.max(0, maxBytes - 256));
  const wrap = (p: string) => ({ truncated: true, bytes: Buffer.byteLength(json), sha256: sha256(json), preview: p });
  while (Buffer.byteLength(JSON.stringify(wrap(preview))) > maxBytes) preview = preview.slice(0, Math.floor(preview.length * 0.9));
  return wrap(preview);
}

/**
 * Tracing hook. OpenTelemetry export is a no-op until a collector exists (Phase 2A spec); call sites already
 * name their spans so adding an exporter later changes only this function.
 */
export async function withSpan<T>(_name: string, _attributes: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  return fn();
}
