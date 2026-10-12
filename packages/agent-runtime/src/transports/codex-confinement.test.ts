import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PROVIDER_WORKSPACE_MODES } from '@aico/shared';
import { buildCodexArgs, codexEnvironment, sanitizeCodexCatalog } from './codex-cli.ts';

/**
 * Analysis §8.4 against the real `codex` binary, with no model call: every command here is local (`--version`,
 * `debug models`, `debug prompt-input`). It runs with a throwaway HOME and CODEX_HOME full of canaries and never touches
 * the real `~/.codex` (no session or auth file is read). Skips with a message where Codex is not installed.
 */
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-codex-p3-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const home = path.join(scratch, 'home');
const codexHome = path.join(scratch, 'codex-home');
const workspace = path.join(scratch, 'ws');
for (const dir of [home, codexHome, workspace, path.join(codexHome, 'skills', 'canary-skill'), path.join(home, '.agents', 'skills', 'home-skill'), path.join(codexHome, 'rules')]) {
  mkdirSync(dir, { recursive: true });
}
writeFileSync(path.join(codexHome, 'skills', 'canary-skill', 'SKILL.md'), '---\nname: canary-skill\ndescription: CANARY_CODEX_HOME_SKILL\n---\nCANARY_SKILL_BODY\n');
writeFileSync(path.join(home, '.agents', 'skills', 'home-skill', 'SKILL.md'), '---\nname: home-skill\ndescription: CANARY_HOME_SKILL\n---\nbody\n');
writeFileSync(path.join(codexHome, 'rules', 'default.rules'), '# CANARY_RULES\n');
writeFileSync(path.join(workspace, 'AGENTS.md'), 'CANARY_REPOSITORY_AGENTS_MD\n');

const env = codexEnvironment({ PATH: process.env.PATH, HOME: home, USER: 'aico', LANG: 'C.UTF-8', CODEX_HOME: codexHome }, path.join(scratch, 'tmp'));
mkdirSync(env.TMPDIR as string, { recursive: true });

const codexAvailable = (() => {
  try {
    execFileSync('codex', ['--version'], { env, stdio: 'pipe', timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
})();
if (!codexAvailable) console.warn('codex CLI not found: the Codex prompt-context checks (P3) are skipped.');

describe('P2: Codex sandbox confinement gate (REQ-24, A-1)', () => {
  it('keeps every workspace mode closed for Codex until the sandbox probes pass', () => {
    // Codex's built-in sandboxes read outside the workspace on this host (analysis §2.4): no read or edit mode.
    expect(PROVIDER_WORKSPACE_MODES.openai).toEqual([]);
  });
});

describe.skipIf(!codexAvailable)('P3: no host context in Codex prompts (REQ-25, AC-19)', () => {
  it('renders only the system prompt and the task prompt with the transport configuration', () => {
    const catalog = sanitizeCodexCatalog(JSON.parse(execFileSync('codex', ['debug', 'models'], { env, encoding: 'utf8', timeout: 30_000 })));
    const catalogPath = path.join(scratch, 'catalog.json');
    writeFileSync(catalogPath, JSON.stringify(catalog));
    const argv = buildCodexArgs({ model: 'gpt-5.6-terra', system: 'SYSTEM_PROMPT_MARKER', cwd: workspace, schemaPath: '/unused', outputPath: '/unused', catalogPath });
    // `debug prompt-input` accepts the configuration flags (`-c`, `--disable`), which are what shapes the prompt;
    // the exec-only flags (--ignore-user-config, --ignore-rules, --ephemeral, the sandbox) are covered by the argv test.
    const config: string[] = [];
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === '-c' || argv[i] === '--disable') config.push(argv[i] as string, argv[i + 1] as string);
    }
    config.push('-c', 'model="gpt-5.6-terra"');
    const rendered = execFileSync('codex', ['debug', 'prompt-input', ...config, 'TASK_PROMPT_MARKER'], { cwd: workspace, env, encoding: 'utf8', timeout: 30_000 });
    const items = JSON.parse(rendered) as { role?: string; content?: { text?: string }[] }[];
    const texts = items.flatMap((item) => (item.content ?? []).map((c) => c.text ?? ''));
    expect(texts).toEqual(['SYSTEM_PROMPT_MARKER', 'TASK_PROMPT_MARKER']);
    for (const canary of ['CANARY_CODEX_HOME_SKILL', 'CANARY_SKILL_BODY', 'CANARY_HOME_SKILL', 'CANARY_RULES', 'CANARY_REPOSITORY_AGENTS_MD']) {
      expect(rendered).not.toContain(canary);
    }
    for (const block of ['<skills_instructions>', '<apps_instructions>', '<recommended_plugins>', '<multi_agent_mode>', '<multi_agent_role>', '<environment_context>', '<permissions instructions>', '<collaboration_mode>']) {
      expect(rendered).not.toContain(block);
    }
  }, 60_000);
});
