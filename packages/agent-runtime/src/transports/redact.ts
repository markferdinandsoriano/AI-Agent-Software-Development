/**
 * Masks credential-shaped values in CLI diagnostics before they reach an event (REQ-57: the capture of an unclassified
 * rate-limit signal keeps redacted stdout and stderr tails). Deliberately broad: API keys, bearer and JWT tokens, long
 * hex or base64 runs, e-mail addresses and absolute home paths. Diagnostics are operator-only and never served by the
 * API, so over-masking is the safe side.
 */
const PATTERNS: [RegExp, string][] = [
  [/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|glpat|AKIA)[-_A-Za-z0-9]{8,}/g, '[redacted-key]'],
  [/\bBearer\s+[-._~+/A-Za-z0-9]+=*/gi, 'Bearer [redacted]'],
  [/\beyJ[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+\.[-_A-Za-z0-9]*/g, '[redacted-jwt]'],
  [/"(?:access_token|refresh_token|id_token|api_key|apiKey|token|password|secret|session_id|account_id|email)"\s*:\s*"[^"]*"/gi, '"[redacted-field]":"[redacted]"'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]'],
  [/\b[0-9a-fA-F]{32,}\b/g, '[redacted-hex]'],
  [/\b[A-Za-z0-9+/]{40,}={0,2}/g, '[redacted-b64]'],
  [/\/(?:home|Users|root)\/[^\s"']+/g, '[redacted-path]'],
];

export function redactDiagnostics(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}
