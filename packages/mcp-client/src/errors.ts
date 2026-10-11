/**
 * Every failure of MCP and OAuth traffic is an McpError of one kind (ADR 0019). Messages are fixed text written here,
 * never a server's response body, a URL with its query, a token, a code or a verifier: callers may log them and map
 * the kind to a connection's status code.
 */
export const MCP_ERROR_KINDS = ['auth', 'blocked_address', 'unreachable', 'timeout', 'protocol', 'tool', 'too_large'] as const;
export type McpErrorKind = (typeof MCP_ERROR_KINDS)[number];

export class McpError extends Error {
  readonly kind: McpErrorKind;

  constructor(kind: McpErrorKind, message: string) {
    super(message);
    this.name = 'McpError';
    this.kind = kind;
  }
}

export function isMcpError(error: unknown): error is McpError {
  return error instanceof McpError;
}

/** OAuth error codes are echoed only when they look like one (RFC 6749 §5.2: a short ASCII token). */
export function safeOAuthErrorCode(value: unknown): string {
  return typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : 'error';
}
