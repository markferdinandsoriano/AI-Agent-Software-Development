import { createHash } from 'node:crypto';
import { isTestPath, type SecretRuleId, type Severity } from '@aico/shared';

/**
 * The in-house secret scanner (ADR 0012, REQ-18–21): added lines of the diff and the agent's text, before any commit or
 * push. Node built-ins only. Every pattern is linear-time (bounded quantifiers, character classes that cannot overlap
 * their separators), so a 1 MB single line scans in well under a second. Nothing it returns contains the secret: only
 * the rule, the location, a 12-hex fingerprint of the value and a preview that is the rule's public prefix and the
 * length (known formats) or the length only (A-19).
 */

/** One added line of the change, or one line of an agent text field (`path` = `agent:<field>`). */
export interface ScanLine {
  path: string;
  /** 1-based. */
  line: number;
  text: string;
}

export interface SecretFinding {
  ruleId: SecretRuleId;
  severity: Severity;
  path: string;
  line: number;
  /** The first 12 hex characters of sha256(value): stable across scans, never reversible to the value. */
  fingerprint12: string;
  /** `ghp_… (40 chars)` for known formats; `(24 chars)` for the assignment, JWT and URL rules. Never value characters. */
  preview: string;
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

const JWT = /\beyJ[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,8192}\.[A-Za-z0-9_-]{8,4096}/g;
/** scheme://user:password@host: the user part excludes `:`, `@`, `/` and spaces, the password `@`, `/` and spaces. */
const URL_CREDENTIALS = /\b[A-Za-z][A-Za-z0-9+.-]{1,20}:\/\/[^\s:@/'"`]{1,256}:([^\s@/'"`]{1,256})@[^\s/'"`]{1,256}/g;
/** `name = "literal"`, `name: 'literal'`, `name => "literal"`, `name := "literal"` (one line). */
const ASSIGNMENT = /([A-Za-z_$][A-Za-z0-9_.$-]{0,63})["']?\s{0,10}(?::=|=>|==?|:)\s{0,10}(["'`])([^"'`\r\n]{1,512})\2/g;
const CREDENTIAL_NAME = /(secret|password|passwd|token|apikey|accesskey|clientsecret|privatekey)/;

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

/** Placeholders a developer writes instead of a value (A-20); never reported. */
export function isPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  if (repeated(value)) return true;
  if (/^<[^>]*>$/.test(value) || /\$\{[^}]*\}/.test(value) || /^\{\{.*\}\}$/.test(value)) return true;
  if (lower.includes('process.env') || lower.includes('import.meta.env')) return true;
  return ['example', 'changeme', 'change-me', 'change_me', 'dummy', 'xxx', 'placeholder', 'your_', 'your-', 'redacted', '****'].some((word) => lower.includes(word));
}

function fingerprint12(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 12);
}

function decodesToJwtHeader(segment: string): boolean {
  try {
    const header = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as unknown;
    return typeof header === 'object' && header !== null && typeof (header as { alg?: unknown }).alg === 'string';
  } catch {
    return false;
  }
}

/** Lines of agent text fields as scan lines (`agent:<field>`, 1-based lines). */
export function agentTextLines(fields: readonly { field: string; text: string }[]): ScanLine[] {
  return fields.flatMap(({ field, text }) => text.split('\n').map((line, i) => ({ path: `agent:${field}`, line: i + 1, text: line })));
}

/** Scans added lines and agent text. Findings are deduplicated per rule, path, line and fingerprint. */
export function scanSecrets(lines: readonly ScanLine[]): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const seen = new Set<string>();
  const add = (finding: SecretFinding) => {
    const key = `${finding.ruleId}|${finding.path}|${finding.line}|${finding.fingerprint12}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(finding);
  };
  for (const { path, line, text } of lines) {
    const testFile = !path.startsWith('agent:') && isTestPath(path);
    const covered: [number, number][] = [];
    for (const rule of KNOWN_RULES) {
      for (const match of text.matchAll(rule.pattern)) {
        const value = match[0];
        const body = value.replace(/^[A-Za-z]{2,6}[_-]/, '');
        if (rule.id !== 'private_key' && (/example/i.test(body) || repeated(body.slice(-16)))) continue;
        covered.push([match.index, match.index + value.length]);
        add({
          ruleId: rule.id,
          severity: 'critical',
          path,
          line,
          fingerprint12: fingerprint12(rule.id === 'private_key' ? `${path}:${line}:${value}` : value),
          preview: rule.id === 'private_key' ? '-----BEGIN … PRIVATE KEY----- (key block)' : `${rule.prefix(value)}… (${value.length} chars)`,
        });
      }
    }
    const inside = (start: number, end: number) => covered.some(([a, b]) => start < b && end > a);
    for (const match of text.matchAll(JWT)) {
      const value = match[0];
      if (inside(match.index, match.index + value.length) || !decodesToJwtHeader(value.split('.')[0] ?? '')) continue;
      covered.push([match.index, match.index + value.length]);
      add({ ruleId: 'jwt', severity: 'high', path, line, fingerprint12: fingerprint12(value), preview: `(${value.length} chars)` });
    }
    for (const match of text.matchAll(URL_CREDENTIALS)) {
      const password = match[1] ?? '';
      if (inside(match.index, match.index + match[0].length) || password.length < 3 || isPlaceholder(password) || password.startsWith('$')) continue;
      covered.push([match.index, match.index + match[0].length]);
      add({ ruleId: 'url_credentials', severity: 'high', path, line, fingerprint12: fingerprint12(password), preview: `(${password.length} chars)` });
    }
    for (const match of text.matchAll(ASSIGNMENT)) {
      const name = (match[1] ?? '').toLowerCase().replace(/[_.$-]/g, '');
      const value = match[3] ?? '';
      const start = match.index + match[0].length - value.length - 1;
      if (!CREDENTIAL_NAME.test(name) || inside(start, start + value.length)) continue;
      if (value.length < ASSIGNMENT_MIN_LENGTH || shannonEntropy(value) < ASSIGNMENT_MIN_ENTROPY || isPlaceholder(value)) continue;
      add({
        ruleId: 'credential_assignment',
        severity: testFile ? 'low' : 'high',
        path,
        line,
        fingerprint12: fingerprint12(value),
        preview: `(${value.length} chars)`,
      });
    }
  }
  return findings;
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
      `secrets: ${f.path} line ${f.line} contains ${RULE_WORDS[f.ruleId]} (rule ${f.ruleId}). Remove it: never write secrets into files or your text; read them from configuration at runtime. The value is not repeated here.`,
  );
}

/** The `secrets` check log (A-28): the redacted findings report. */
export function secretScanReport(findings: readonly SecretFinding[], blockSeverity: Severity): string {
  const lines = [`Secret scan: ${findings.length} finding(s); findings at or above ${blockSeverity} block before any commit.`, ''];
  for (const f of findings) lines.push(`- ${f.severity} ${f.ruleId} ${f.path}:${f.line} fingerprint ${f.fingerprint12} ${f.preview}`);
  if (findings.length === 0) lines.push('No secrets found in the added lines or the agent text.');
  return `${lines.join('\n')}\n`;
}
