import { createHmac, randomBytes } from 'node:crypto';
import { isTestPath, type SecretRuleId, type Severity } from '@aico/shared';

/**
 * The in-house secret scanner (ADR 0012, REQ-18–21): added lines of the diff, the changed paths and the agent's text,
 * before any commit or push; reviewer output and the QA test plan before they are stored (S5-4). Node built-ins only.
 * Every pattern is linear-time (bounded quantifiers, character classes that cannot overlap their separators), so a 1 MB
 * single line scans in well under a second. Nothing it returns contains the secret: only the rule, the location, a
 * 12-hex fingerprint (an HMAC of the value keyed by a per-repository salt, S5-6) and a preview that is the rule's public
 * prefix and the length (known formats) or the length only (A-19). Not detected (ADR 0012): a secret split across
 * lines or string literals, concatenated at runtime, or encoded (base64, hex, compressed binary).
 */

/**
 * One added line of the change, one line of an agent text field (`path` = `agent:<field>`), or a changed path itself
 * (`line` = 0, `text` = the path; the finding's `path` is then the path with the matched value masked).
 */
export interface ScanLine {
  path: string;
  /** 1-based; 0 when `text` is the changed path itself. */
  line: number;
  text: string;
}

export interface SecretFinding {
  ruleId: SecretRuleId;
  severity: Severity;
  /** For a path finding (`line` 0) the path with the value masked: never the value. */
  path: string;
  /** 1-based; 0 for a finding in the changed path itself. */
  line: number;
  /** The first 12 hex characters of HMAC-SHA256(salt, value): stable per repository, never reversible to the value. */
  fingerprint12: string;
  /** `ghp_… (40 chars)` for known formats; `(24 chars)` for the assignment, JWT and URL rules. Never value characters. */
  preview: string;
}

export interface ScanOptions {
  /**
   * The repository's fingerprint salt (Repository.secretSalt, S5-6). Without one a random per-call salt is used: the
   * fingerprints are then stable only within the call (detection and redaction need nothing more).
   */
  salt?: string;
}

interface KnownRule {
  id: SecretRuleId;
  pattern: RegExp;
  /** The public prefix shown in the preview (from the match). */
  prefix: (match: string) => string;
}

/** Known token formats: critical everywhere, test files included (A-20). */
const KNOWN_RULES: readonly KnownRule[] = [
  { id: 'aws_access_key_id', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, prefix: (m) => m.slice(0, 4) },
  { id: 'github_fine_grained_token', pattern: /\bgithub_pat_[A-Za-z0-9_]{22,255}/g, prefix: () => 'github_pat_' },
  { id: 'github_token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g, prefix: (m) => m.slice(0, 4) },
  { id: 'anthropic_api_key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,255}/g, prefix: () => 'sk-ant-' },
  { id: 'openai_api_key', pattern: /\bsk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,255}/g, prefix: (m) => (/^sk-(proj|svcacct|admin)-/.exec(m)?.[0] ?? 'sk-') },
  { id: 'slack_token', pattern: /\bxox[abposr]-[A-Za-z0-9-]{10,255}/g, prefix: (m) => m.slice(0, 5) },
  { id: 'stripe_live_key', pattern: /\b[sr]k_live_[A-Za-z0-9]{10,255}/g, prefix: (m) => m.slice(0, 8) },
  { id: 'google_api_key', pattern: /\bAIza[0-9A-Za-z_-]{35}/g, prefix: () => 'AIza' },
  { id: 'npm_token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g, prefix: () => 'npm_' },
  { id: 'private_key', pattern: /-----BEGIN (?:[A-Z0-9]{1,20} ){0,3}PRIVATE KEY-----/g, prefix: () => '-----BEGIN PRIVATE KEY-----' },
];

/**
 * Documented placeholder values of known formats (vendor documentation examples): the only known-format matches that
 * are skipped besides a repeated tail (S5-2). Assembled so the literal never sits in the source.
 */
const KNOWN_PLACEHOLDERS = new Set(['AKIA' + 'IOSFODNN7EXAMPLE', 'AKIA' + 'I44QH8DHBEXAMPLE']);

const JWT = /\beyJ[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,8192}\.[A-Za-z0-9_-]{8,4096}/g;
/** scheme://user:password@host: the user part excludes `:`, `@`, `/` and spaces, the password `@`, `/` and spaces. */
const URL_CREDENTIALS = /\b[A-Za-z][A-Za-z0-9+.-]{1,20}:\/\/[^\s:@/'"`]{1,256}:([^\s@/'"`]{1,256})@[^\s/'"`]{1,256}/g;
/** `name = "literal"`, `name: 'literal'`, `name => "literal"`, `name := "literal"` (one line). */
const ASSIGNMENT = /([A-Za-z_$][A-Za-z0-9_.$-]{0,63})["']?\s{0,10}(?::=|=>|==?|:)\s{0,10}(["'`])([^"'`\r\n]{1,512})\2/g;
/**
 * Non-code files (S5-2): an unquoted `KEY=value`, `key: value`, `key = value` at the start of the line (`export`
 * allowed). The value stops at whitespace, a quote, `#` or `;` (comments).
 */
const BARE_ASSIGNMENT = /^[ \t]{0,40}(?:export[ \t]{1,10})?([A-Za-z_][A-Za-z0-9_.-]{0,63})[ \t]{0,10}[=:][ \t]{0,10}([^\s"'`#;]{1,512})/;
const CREDENTIAL_NAME = /(secret|password|passwd|token|apikey|accesskey|clientsecret|privatekey)/;
/** Config formats whose values are unquoted (S5-2): `.env*`, YAML, INI, TOML, properties, conf, and extensionless files. */
const CONFIG_EXTENSIONS = new Set(['yaml', 'yml', 'ini', 'toml', 'properties', 'conf', 'cfg', 'env']);
/** Code files: the only test files whose assignment hits are downgraded to low (S5-5). */
const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs']);

export const ASSIGNMENT_MIN_LENGTH = 12;
export const ASSIGNMENT_MIN_ENTROPY = 3.5;

/** Shannon entropy in bits per character. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/** A single character repeated (`xxxxxxxx`, `00000000`). */
function repeated(value: string): boolean {
  return /^(.)\1*$/s.test(value);
}

/** Words that mark a value as a placeholder only when they are a whole token of it (S5-2), never a substring. */
const PLACEHOLDER_TOKENS = new Set(['example', 'changeme', 'dummy', 'placeholder', 'redacted', 'sample', 'fake']);

/** Placeholders a developer writes instead of a value (A-20); never reported. */
export function isPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  if (repeated(value)) return true;
  if (/^<[^>]*>$/.test(value) || /\$\{[^}]*\}/.test(value) || /^\{\{.*\}\}$/.test(value)) return true;
  if (lower.includes('process.env') || lower.includes('import.meta.env') || lower.includes('****')) return true;
  // Tokens: runs of letters and digits. `change-me` and `change_me` read as the two tokens `change` and `me`.
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokens.some((token) => PLACEHOLDER_TOKENS.has(token) || /^x{3,}$/.test(token))) return true;
  if (/(?:^|[^a-z0-9])change[-_]me(?:$|[^a-z0-9])/.test(lower)) return true;
  // `your_api_key`, `your-token`: only as the start of the value or of a token.
  return /(?:^|[^a-z0-9])your[-_]/.test(lower);
}

function hmac12(salt: string, value: string): string {
  return createHmac('sha256', salt).update(value).digest('hex').slice(0, 12);
}

function decodesToJwtHeader(segment: string): boolean {
  try {
    const header = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as unknown;
    return typeof header === 'object' && header !== null && typeof (header as { alg?: unknown }).alg === 'string';
  } catch {
    return false;
  }
}

function extensionOf(path: string): { base: string; ext: string | null } {
  const base = (path.split('/').at(-1) ?? '').toLowerCase();
  const dot = base.lastIndexOf('.');
  return { base, ext: dot > 0 ? base.slice(dot + 1) : null };
}

/** A file whose values are written unquoted: `.env*`, config extensions, or no extension (a dotfile counts as none). */
export function isConfigPath(path: string): boolean {
  if (path.startsWith('agent:')) return false;
  const { base, ext } = extensionOf(path);
  if (base.startsWith('.env')) return true;
  return ext === null || CONFIG_EXTENSIONS.has(ext);
}

/** A test file of a code language (S5-5): only these downgrade the assignment rule. */
function isCodeTestPath(path: string): boolean {
  if (path.startsWith('agent:') || !isTestPath(path)) return false;
  const { ext } = extensionOf(path);
  return ext !== null && CODE_EXTENSIONS.has(ext);
}

/** Lines of agent text fields as scan lines (`agent:<field>`, 1-based lines). */
export function agentTextLines(fields: readonly { field: string; text: string }[]): ScanLine[] {
  return fields.flatMap(({ field, text }) => text.split('\n').map((line, i) => ({ path: `agent:${field}`, line: i + 1, text: line })));
}

/** Every string of a JSON value as an agent text field named by its JSON path (`findings.0.description`). */
export function agentValueLines(value: unknown, prefix = ''): ScanLine[] {
  const fields: { field: string; text: string }[] = [];
  const walk = (node: unknown, at: string) => {
    if (typeof node === 'string') fields.push({ field: at || 'value', text: node });
    else if (Array.isArray(node)) node.forEach((item, i) => walk(item, at ? `${at}.${i}` : String(i)));
    else if (node !== null && typeof node === 'object') for (const [key, item] of Object.entries(node)) walk(item, at ? `${at}.${key}` : key);
  };
  walk(value, prefix);
  return agentTextLines(fields);
}

/** One match of a rule in one line: the value's span in the text (internal: callers never see the value). */
interface Hit {
  ruleId: SecretRuleId;
  severity: Severity;
  start: number;
  end: number;
  /** What the fingerprint is computed over. */
  subject: string;
  preview: string;
}

function scanText(text: string, path: string, line: number): Hit[] {
  const hits: Hit[] = [];
  const pathItself = line === 0;
  const codeTestFile = !pathItself && isCodeTestPath(path);
  const covered: [number, number][] = [];
  const inside = (start: number, end: number) => covered.some(([a, b]) => start < b && end > a);
  for (const rule of KNOWN_RULES) {
    for (const match of text.matchAll(rule.pattern)) {
      const value = match[0];
      const body = value.replace(/^[A-Za-z]{2,6}[_-]/, '');
      if (rule.id !== 'private_key' && (KNOWN_PLACEHOLDERS.has(value) || repeated(body.slice(-16)))) continue;
      covered.push([match.index, match.index + value.length]);
      hits.push({
        ruleId: rule.id,
        severity: 'critical',
        start: match.index,
        end: match.index + value.length,
        subject: rule.id === 'private_key' ? `${path}:${line}:${value}` : value,
        preview: rule.id === 'private_key' ? '-----BEGIN … PRIVATE KEY----- (key block)' : `${rule.prefix(value)}… (${value.length} chars)`,
      });
    }
  }
  for (const match of text.matchAll(JWT)) {
    const value = match[0];
    if (inside(match.index, match.index + value.length) || !decodesToJwtHeader(value.split('.')[0] ?? '')) continue;
    covered.push([match.index, match.index + value.length]);
    hits.push({ ruleId: 'jwt', severity: 'high', start: match.index, end: match.index + value.length, subject: value, preview: `(${value.length} chars)` });
  }
  for (const match of text.matchAll(URL_CREDENTIALS)) {
    const password = match[1] ?? '';
    if (inside(match.index, match.index + match[0].length) || password.length < 3 || isPlaceholder(password) || password.startsWith('$')) continue;
    covered.push([match.index, match.index + match[0].length]);
    // The user part has no `:`, so the password starts after the first `:` past the scheme's `://`.
    const start = match.index + match[0].indexOf(':', match[0].indexOf('://') + 3) + 1;
    hits.push({ ruleId: 'url_credentials', severity: 'high', start, end: start + password.length, subject: password, preview: `(${password.length} chars)` });
  }
  const assignment = (name: string, value: string, start: number) => {
    if (!CREDENTIAL_NAME.test(name.toLowerCase().replace(/[_.$-]/g, '')) || inside(start, start + value.length)) return;
    if (value.length < ASSIGNMENT_MIN_LENGTH || shannonEntropy(value) < ASSIGNMENT_MIN_ENTROPY || isPlaceholder(value)) return;
    covered.push([start, start + value.length]);
    hits.push({ ruleId: 'credential_assignment', severity: codeTestFile ? 'low' : 'high', start, end: start + value.length, subject: value, preview: `(${value.length} chars)` });
  };
  for (const match of text.matchAll(ASSIGNMENT)) {
    const value = match[3] ?? '';
    assignment(match[1] ?? '', value, match.index + match[0].length - value.length - 1);
  }
  if (!pathItself && isConfigPath(path)) {
    const bare = BARE_ASSIGNMENT.exec(text);
    if (bare) {
      const value = bare[2] ?? '';
      assignment(bare[1] ?? '', value, bare.index + bare[0].length - value.length);
    }
  }
  return hits;
}

/** The text with each span replaced: `[redacted]` for 10 characters or more, else asterisks. Never longer than before. */
function mask(text: string, spans: readonly { start: number; end: number }[]): string {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  for (const { start, end } of sorted) {
    if (end <= at) continue;
    const from = Math.max(start, at);
    out += text.slice(at, from);
    const length = end - from;
    out += length >= 10 ? '[redacted]'.padEnd(length, '*').slice(0, length) : '*'.repeat(length);
    at = end;
  }
  return out + text.slice(at);
}

/**
 * Scans added lines, changed paths and agent text. Findings are deduplicated per rule, path, line and fingerprint. A
 * path finding (`line` 0) reports the path with the value masked.
 */
export function scanSecrets(lines: readonly ScanLine[], options: ScanOptions = {}): SecretFinding[] {
  const salt = options.salt ?? randomBytes(32).toString('hex');
  const findings: SecretFinding[] = [];
  const seen = new Set<string>();
  for (const { path, line, text } of lines) {
    const hits = scanText(text, path, line);
    const shownPath = line === 0 && hits.length > 0 ? mask(text, hits) : path;
    for (const hit of hits) {
      const finding: SecretFinding = { ruleId: hit.ruleId, severity: hit.severity, path: shownPath, line, fingerprint12: hmac12(salt, hit.subject), preview: hit.preview };
      const key = `${finding.ruleId}|${finding.path}|${finding.line}|${finding.fingerprint12}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(finding);
    }
  }
  return findings;
}

/** The changed paths as scan lines (S5-2): a secret in a file name is found like one in its content. */
export function pathScanLines(paths: readonly string[]): ScanLine[] {
  return paths.map((path) => ({ path, line: 0, text: path }));
}

/** `text` with every value the scanner would report masked (S5-4), and how many were. Never longer than `text`. */
export function redactSecrets(text: string, path = 'agent:text'): { text: string; count: number } {
  let count = 0;
  const out = text
    .split('\n')
    .map((line) => {
      const hits = scanText(line, path, 1);
      count += hits.length;
      return hits.length > 0 ? mask(line, hits) : line;
    })
    .join('\n');
  return { text: out, count };
}

/** A JSON value with every string redacted (S5-4): same shape, no string longer than before. */
export function redactSecretsDeep<T>(value: T): { value: T; count: number } {
  let count = 0;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      const redacted = redactSecrets(node);
      count += redacted.count;
      return redacted.text;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item)]));
    return node;
  };
  const out = walk(value) as T;
  return { value: out, count };
}

const RULE_WORDS: Record<SecretRuleId, string> = {
  aws_access_key_id: 'an AWS access key id',
  github_token: 'a GitHub token',
  github_fine_grained_token: 'a GitHub fine-grained token',
  anthropic_api_key: 'an Anthropic API key',
  openai_api_key: 'an OpenAI API key',
  slack_token: 'a Slack token',
  stripe_live_key: 'a Stripe live key',
  google_api_key: 'a Google API key',
  npm_token: 'an npm token',
  private_key: 'a private key block',
  jwt: 'a JSON Web Token',
  url_credentials: 'a password in a URL',
  credential_assignment: 'a credential-like value assigned to a secret-sounding name',
};

/** One corrective-prompt line per blocking hit: location and rule only, never the value (REQ-20). */
export function describeSecretFindings(findings: readonly SecretFinding[]): string[] {
  return findings.map(
    (f) =>
      `secrets: ${f.line === 0 ? `the file path ${f.path} (masked here)` : `${f.path} line ${f.line}`} contains ${RULE_WORDS[f.ruleId]} (rule ${f.ruleId}). Remove it: never write secrets into file names, files or your text; read them from configuration at runtime. The value is not repeated here.`,
  );
}

/** The `secrets` check log (A-28): the redacted findings report. */
export function secretScanReport(findings: readonly SecretFinding[], blockSeverity: Severity): string {
  const lines = [`Secret scan: ${findings.length} finding(s); findings at or above ${blockSeverity} block before any commit.`, ''];
  for (const f of findings) lines.push(`- ${f.severity} ${f.ruleId} ${f.line === 0 ? `path ${f.path}` : `${f.path}:${f.line}`} fingerprint ${f.fingerprint12} ${f.preview}`);
  if (findings.length === 0) lines.push('No secrets found in the added lines or the agent text.');
  return `${lines.join('\n')}\n`;
}
