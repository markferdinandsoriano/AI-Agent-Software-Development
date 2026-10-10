import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { agentTextLines, agentValueLines, describeSecretFindings, isConfigPath, isPlaceholder, pathScanLines, redactSecrets, redactSecretsDeep, scanSecrets, secretScanReport, shannonEntropy } from './secrets.ts';

/** Token-shaped test values are assembled at runtime so no literal secret-looking string sits in the repository. */
const mix = (n: number, alphabet = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY') => Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('');
const join = (...parts: string[]) => parts.join('');
const at = (text: string, path = 'api/src/config.ts') => scanSecrets([{ path, line: 3, text }]);
const rules = (text: string, path?: string) => at(text, path).map((f) => `${f.ruleId}:${f.severity}`);

const GH = join('gh', 'p_', mix(36));
const values = {
  aws: join('AK', 'IA', mix(16, 'ABCDEFGHJKLMNPQRSTUVWXYZ234567')),
  github: GH,
  githubPat: join('github', '_pat_', mix(30, 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY_')),
  anthropic: join('sk-', 'ant-', 'api03-', mix(40)),
  openai: join('sk-', 'proj-', mix(40)),
  slack: join('xo', 'xb-', '1234567890-', mix(20)),
  stripe: join('sk', '_live_', mix(24)),
  google: join('AI', 'za', mix(35)),
  npm: join('np', 'm_', mix(36)),
};

describe('secret scanner rules (REQ-18, AC-14)', () => {
  it.each([
    ['aws_access_key_id', `const id = "${values.aws}";`],
    ['github_token', `token: ${values.github}`],
    ['github_fine_grained_token', `use ${values.githubPat} here`],
    ['anthropic_api_key', `key=${values.anthropic}`],
    ['openai_api_key', `key=${values.openai}`],
    ['slack_token', `hook ${values.slack}`],
    ['stripe_live_key', `stripe(${values.stripe})`],
    ['google_api_key', `maps?key=${values.google}`],
    ['npm_token', `//registry/:_authToken=${values.npm}`],
    ['private_key', join('-----BEGIN RSA ', 'PRIVATE KEY-----')],
  ])('finds %s as critical', (rule, text) => {
    expect(rules(text)).toEqual([`${rule}:critical`]);
  });

  it.each([
    ['too short a GitHub token', join('gh', 'p_', mix(20))],
    ['a word starting like a key', 'AKIAtest is not a key id'],
    ['an Anthropic key is not also OpenAI', ''],
    ['sk- followed by too little', 'sk-abc'],
    ['a Slack prefix without a body', 'xoxb-'],
    ['a test-mode Stripe key', join('sk', '_test_', mix(24))],
    ['a public key block', join('-----BEGIN ', 'PUBLIC KEY-----')],
    ['an npm token of the wrong length', join('np', 'm_', mix(12))],
  ])('does not report %s', (_label, text) => {
    expect(at(text).filter((f) => f.severity === 'critical')).toEqual([]);
  });

  it('reports an Anthropic key once, never also as OpenAI', () => {
    expect(rules(`k=${values.anthropic}`)).toEqual(['anthropic_api_key:critical']);
  });

  it('finds JWTs whose header decodes to JSON with alg, and URLs with a password', () => {
    const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url');
    const jwt = `${header}.${mix(40)}.${mix(43)}`;
    expect(rules(`Authorization: Bearer ${jwt}`)).toEqual(['jwt:high']);
    const notJwt = `eyJ${mix(20)}.${mix(20)}.${mix(20)}`;
    expect(rules(notJwt)).toEqual([]);
    expect(rules(`postgres://admin:${mix(14)}@db.internal:5432/app`)).toEqual(['url_credentials:high']);
    expect(rules('postgres://admin:${DB_PASSWORD}@db/app')).toEqual([]);
    expect(rules('https://user:@example.org')).toEqual([]);
  });

  it('finds credential-like assignments with high entropy, and no placeholders, env lookups or low-entropy values', () => {
    expect(rules(`const apiKey = "${mix(24)}";`)).toEqual(['credential_assignment:high']);
    expect(rules(`client_secret: '${mix(20)}'`)).toEqual(['credential_assignment:high']);
    expect(rules(`DB_PASSWORD=\`${mix(16)}\``)).toEqual(['credential_assignment:high']);
    expect(rules(`const name = "${mix(24)}";`)).toEqual([]);
    expect(rules('const password = "aaaaaaaaaaaaaaaaaaaa";')).toEqual([]);
    expect(rules('const password = "abababababababab";')).toEqual([]);
    expect(rules(`const token = "${mix(11)}";`)).toEqual([]);
    expect(rules('const secret = "changeme-please-now";')).toEqual([]);
    expect(rules('const token = "<your token here>";')).toEqual([]);
    expect(rules('const token = `${process.env.TOKEN}`;')).toEqual([]);
    expect(rules('password: "dummy-value-for-local"')).toEqual([]);
  });

  it('drops the assignment rule to low in test files; known formats never drop', () => {
    expect(rules(`const token = "${mix(24)}";`, 'api/src/x.test.ts')).toEqual(['credential_assignment:low']);
    expect(rules(`const token = "${values.github}";`, 'web/__tests__/a.tsx')).toEqual(['github_token:critical']);
  });

  it('ignores known-format placeholders', () => {
    expect(rules(join('AKIA', 'IOSFODNN7', 'EXAMPLE'))).toEqual([]);
    expect(rules(join('gh', 'p_', 'x'.repeat(36)))).toEqual([]);
  });

  it('measures entropy and placeholders', () => {
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('abcd')).toBe(2);
    expect(isPlaceholder('xxxxxxxxxxxx')).toBe(true);
    expect(isPlaceholder('${SECRET}')).toBe(true);
    expect(isPlaceholder(mix(20))).toBe(false);
  });
});

describe('redaction (REQ-19, AC-15)', () => {
  it('never returns the value or any 8-character piece of it; previews show the public prefix and length only', () => {
    const findings = scanSecrets([
      { path: 'api/src/a.ts', line: 1, text: `const t = "${GH}";` },
      { path: 'api/src/a.ts', line: 2, text: `const apiToken = "${mix(30)}";` },
      ...agentTextLines([{ field: 'summary', text: `Used ${GH} to test.` }]),
    ]);
    expect(findings.map((f) => [f.ruleId, f.path, f.line, f.preview])).toEqual([
      ['github_token', 'api/src/a.ts', 1, 'ghp_… (40 chars)'],
      ['credential_assignment', 'api/src/a.ts', 2, '(30 chars)'],
      ['github_token', 'agent:summary', 1, 'ghp_… (40 chars)'],
    ]);
    const outputs = [JSON.stringify(findings), describeSecretFindings(findings).join('\n'), secretScanReport(findings, 'high')].join('\n');
    for (const secret of [GH, mix(30)]) {
      for (let i = 0; i + 8 <= secret.length; i++) expect(outputs).not.toContain(secret.slice(i, i + 8));
    }
    expect(findings[0]!.fingerprint12).toMatch(/^[0-9a-f]{12}$/);
    expect(findings[0]!.fingerprint12).toBe(findings[2]!.fingerprint12);
  });
});

describe('scanner performance (REQ-21, AC-17)', () => {
  it('scans a 1 MB single line and 400 KB of changed text in under a second', () => {
    const adversarial = ['a'.repeat(1024 * 1024), `${'password'.repeat(1)}=${'"'.repeat(1)}${'ab'.repeat(500_000)}`, `${'eyJ'.repeat(1)}${'a'.repeat(1024 * 1024)}`, `x://${'a'.repeat(300_000)}:${'b'.repeat(300_000)}`];
    for (const text of adversarial) {
      const started = performance.now();
      scanSecrets([{ path: 'api/src/big.ts', line: 1, text }]);
      expect(performance.now() - started, text.slice(0, 20)).toBeLessThan(1000);
    }
    const lines = Array.from({ length: 8000 }, (_, i) => ({ path: 'api/src/many.ts', line: i + 1, text: `export const value${i} = "${mix(40)}"; // token-ish comment` }));
    const started = performance.now();
    scanSecrets(lines);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('Phase 5 fixes: scanner false negatives (S5-2, S5-5, S5-6)', () => {
  it('finds unquoted KEY=value and key: value assignments in config files, not in code files', () => {
    const value = mix(24);
    expect(rules(`DB_PASSWORD=${value}`, '.env')).toEqual(['credential_assignment:high']);
    expect(rules(`export API_TOKEN=${value} # local`, '.env.production')).toEqual(['credential_assignment:high']);
    expect(rules(`  client_secret: ${value}`, 'deploy/values.yaml')).toEqual(['credential_assignment:high']);
    expect(rules(`password = ${value}`, 'config/app.ini')).toEqual(['credential_assignment:high']);
    expect(rules(`api.token=${value}`, 'conf/app.properties')).toEqual(['credential_assignment:high']);
    expect(rules(`secret = ${value}`, 'settings.toml')).toEqual(['credential_assignment:high']);
    expect(rules(`token ${value}`, 'Procfile')).toEqual([]);
    expect(rules(`TOKEN=${value}`, 'Procfile')).toEqual(['credential_assignment:high']);
    expect(rules(`TOKEN=${value}`, 'nginx/site.conf')).toEqual(['credential_assignment:high']);
    // Placeholders and references stay quiet; code files keep the quoted rule only.
    expect(rules('DB_PASSWORD=${DB_PASSWORD}', '.env')).toEqual([]);
    expect(rules('DB_PASSWORD=changeme', '.env')).toEqual([]);
    expect(rules('API_TOKEN=your_api_token_here', '.env.example')).toEqual([]);
    expect(rules(`const password = ${value};`, 'api/src/x.ts')).toEqual([]);
    expect(isConfigPath('Dockerfile')).toBe(true);
    expect(isConfigPath('.netrc')).toBe(true);
    expect(isConfigPath('api/src/x.ts')).toBe(false);
    expect(isConfigPath('agent:summary')).toBe(false);
  });

  it('treats example and the other placeholder words as whole tokens only', () => {
    expect(isPlaceholder('my-example-key-value')).toBe(true);
    expect(isPlaceholder('dummy_secret_value')).toBe(true);
    expect(isPlaceholder('change_me_please')).toBe(true);
    expect(isPlaceholder('sk-xxxxxxxx-yyyy')).toBe(true);
    expect(isPlaceholder(`${mix(10)}example${mix(6)}`)).toBe(false);
    expect(isPlaceholder(`counterexample${mix(8)}`)).toBe(false);
    expect(rules(`const apiKey = "${mix(10)}Example${mix(8)}";`)).toEqual(['credential_assignment:high']);
  });

  it('reports known-format tokens with valid structure even when they contain "example"; only documented placeholders are skipped', () => {
    expect(rules(join('gh', 'p_', mix(26), 'example123'))).toEqual(['github_token:critical']);
    expect(rules(join('sk-', 'proj-', mix(20), 'EXAMPLE', mix(10)))).toEqual(['openai_api_key:critical']);
    expect(rules(join('AKIA', 'IOSFODNN7', 'EXAMPLE'))).toEqual([]);
  });

  it('drops the assignment rule only in code test files (x.test.env stays high)', () => {
    const value = mix(24);
    expect(rules(`const token = "${value}";`, 'api/src/x.test.ts')).toEqual(['credential_assignment:low']);
    expect(rules(`const token = "${value}";`, 'api/src/x.test.mjs')).toEqual(['credential_assignment:low']);
    expect(rules(`TOKEN=${value}`, 'api/src/x.test.env')).toEqual(['credential_assignment:high']);
    expect(rules(`token: "${value}"`, 'api/__tests__/fixture.yaml')).toEqual(['credential_assignment:high']);
  });

  it('scans changed file paths and masks the value in the reported path', () => {
    const findings = scanSecrets(pathScanLines([`api/fixtures/${GH}.json`, 'api/src/ok.ts']));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'github_token', line: 0 });
    expect(findings[0]!.path).toMatch(/^api\/fixtures\/\[redacted\]\**\.json$/);
    expect(findings[0]!.path).not.toContain(GH.slice(4, 12));
    expect(describeSecretFindings(findings)[0]).toMatch(/^secrets: the file path api\/fixtures\/\[redacted\]/);
    expect(secretScanReport(findings, 'high')).toContain('path api/fixtures/[redacted]');
  });

  it('fingerprints are an HMAC keyed by the repository salt: stable per salt, different across salts, 12 hex', () => {
    const line = [{ path: 'api/src/a.ts', line: 1, text: `const t = "${GH}";` }];
    const a1 = scanSecrets(line, { salt: 'salt-a' })[0]!.fingerprint12;
    const a2 = scanSecrets(line, { salt: 'salt-a' })[0]!.fingerprint12;
    const b = scanSecrets(line, { salt: 'salt-b' })[0]!.fingerprint12;
    expect(a1).toMatch(/^[0-9a-f]{12}$/);
    expect(a1).toBe(a2);
    expect(b).not.toBe(a1);
    // Never the unkeyed sha256 of the value.
    expect(a1).not.toBe(createHash('sha256').update(GH).digest('hex').slice(0, 12));
    // Without a salt a random one is used per call.
    expect(scanSecrets(line)[0]!.fingerprint12).not.toBe(scanSecrets(line)[0]!.fingerprint12);
  });
});

describe('redaction of agent text (S5-4)', () => {
  it('masks every value the scanner reports and never lengthens the text', () => {
    const text = `Found ${GH} in config.ts and password: "${mix(20)}" plus postgres://u:${mix(14)}@db/app`;
    const { text: out, count } = redactSecrets(text);
    expect(count).toBe(3);
    expect(out.length).toBeLessThanOrEqual(text.length);
    for (const secret of [GH, mix(20), mix(14)]) expect(out).not.toContain(secret.slice(4, 12));
    expect(out).toContain('[redacted]');
    expect(redactSecrets('nothing to see').count).toBe(0);
    expect(scanSecrets(agentTextLines([{ field: 'x', text: out }]))).toEqual([]);
  });

  it('redacts every string of a JSON value and names the field paths when scanning', () => {
    const value = { summary: 'ok', findings: [{ title: 't', description: `uses ${GH}` }], count: 2 };
    const { value: out, count } = redactSecretsDeep(value);
    expect(count).toBe(1);
    expect(out.count).toBe(2);
    expect(out.findings[0]!.description).not.toContain(GH.slice(4, 12));
    expect(scanSecrets(agentValueLines(value)).map((f) => f.path)).toEqual(['agent:findings.0.description']);
  });
});
