# Agent Skill Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let owners attach Claude Agent Skill links (any `https` site) to an agent's versioned configuration, shown as safe links on the agent page.

**Architecture:** A new `skills: string[]` field travels the same path as `capabilities`: shared Zod schema → Prisma column on `AgentConfigVersion` → API service/mapper → web form parser, form field and config summary. The version diff picks it up by adding it to `DIFFABLE_CONFIG_FIELDS`. Nothing is fetched from the links.

**Tech Stack:** TypeScript, Zod 4, Prisma 7 (PostgreSQL), Fastify, Next.js (React server actions), Vitest, Testing Library, Playwright.

**Spec:** `docs/superpowers/specs/2026-10-10-agent-skill-links-design.md`

## Global Constraints

- Links are stored as text only. No code path may make a network request to a skill link.
- Each link: trimmed, absolute URL, protocol `https:`, no username/password, at most 2,048 characters, no null characters.
- At most 20 skills per config version; duplicates (exact string after trim) rejected by the schema.
- Error messages, verbatim: `Enter an https:// link`, `Links must not contain credentials`, `Must be at most 2048 characters`, `At most 20 skills`, `Skills must be unique`.
- `skills` defaults to `[]` when omitted from API input.
- Form label **Skills**; hint `One link per line, for example https://github.com/anthropics/skills/tree/main/skills/pdf`.
- Diff label **Skills**; compared order-sensitively like capabilities.
- Rendered links: `target="_blank"` and `rel="noopener noreferrer nofollow"`; visible text is the full URL; non-`https:` stored values render as plain text; empty list renders `None`.

## Review Focus

1. Links pasted with trailing spaces or Windows line endings → trimmed and accepted (Task 3 parser test).
2. The same link pasted twice in the form → silently de-duplicated, not an error (Task 3 parser test).
3. GitHub links with query strings or fragments (`?plain=1`, `#readme`) → accepted (Task 1 schema test).
4. Agents created before this change, or API clients that omit `skills` → read back as `[]`, never fail (Task 2 API test).
5. A bad link on line 2 → error reads `Skill 2: …`, not `Capability 2: …` (Task 3 form-field test).

---

## File Map

| File | Change |
|---|---|
| `packages/shared/src/schemas/agents.ts` | `skillLinkSchema`, `skills` on input and version schemas |
| `packages/shared/src/schemas/agents.test.ts` | Create: skill link validation tests |
| `packages/shared/src/diff.ts` / `diff.test.ts` | `skills` diffable field |
| `packages/database/prisma/schema.prisma` | `skills String[] @default([])` |
| `packages/database/prisma/migrations/<ts>_agent_config_skills/migration.sql` | Create |
| `apps/api/src/modules/agents/service.ts`, `mappers.ts` | Write and read `skills` |
| `apps/api/src/modules/agents/agents.test.ts` | API tests |
| `apps/web/src/lib/forms/agent-config.ts` / `.test.ts` | `parseSkills`, wire into `agentConfigFromForm` |
| `apps/web/src/components/agents/agent-config-fields.tsx` / `.test.tsx` | Skills textarea, per-field item labels |
| `apps/web/src/components/agents/config-summary.tsx` | Skills row with safe links |
| `apps/web/src/components/agents/text-rendering.test.tsx` | Summary link tests |
| `apps/web/e2e/phase1-acceptance.spec.ts` | Add a skill link in the acceptance flow |
| Fixtures typed `AgentConfigVersion` / `DiffableConfig` | Add `skills: []` |

---

### Task 1: Shared schema and diff

**Files:**
- Modify: `packages/shared/src/schemas/agents.ts`
- Create: `packages/shared/src/schemas/agents.test.ts`
- Modify: `packages/shared/src/diff.ts`, `packages/shared/src/diff.test.ts`

**Interfaces:**
- Produces: `agentConfigInputSchema` output type has `skills: string[]` (input type `skills?: string[]`); `agentConfigVersionSchema` has `skills: string[]`; `DiffableConfigField` includes `'skills'` with label `'Skills'`.

- [ ] **Step 1: Write the failing schema tests**

Create `packages/shared/src/schemas/agents.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { agentConfigInputSchema } from './agents.ts';

const base = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'Be helpful.',
  capabilities: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
};

function parseSkills(skills: unknown) {
  return agentConfigInputSchema.safeParse({ ...base, skills });
}

function messages(skills: unknown): string[] {
  const result = parseSkills(skills);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('agent config skills', () => {
  it('defaults to an empty list when omitted', () => {
    expect(agentConfigInputSchema.parse(base).skills).toEqual([]);
  });

  it('accepts https links from any host, including query strings and fragments', () => {
    const links = [
      'https://github.com/anthropics/skills/tree/main/skills/pdf',
      'https://github.com/acme/skills/blob/main/SKILL.md?plain=1#readme',
      'https://skills.example.org/writing/SKILL.md',
    ];
    expect(parseSkills(links).data?.skills).toEqual(links);
  });

  it('trims links', () => {
    expect(parseSkills(['  https://example.com/skill  ']).data?.skills).toEqual(['https://example.com/skill']);
  });

  it.each([
    'http://example.com/skill',
    'javascript:alert(1)',
    'data:text/html,hi',
    '/relative/SKILL.md',
    'not a link',
    '',
  ])('rejects %j as not an https link', (link) => {
    expect(messages([link])).toContain('Enter an https:// link');
  });

  it('rejects links with credentials', () => {
    expect(messages(['https://user:secret@example.com/skill'])).toContain('Links must not contain credentials');
    expect(messages(['https://user@example.com/skill'])).toContain('Links must not contain credentials');
  });

  it('rejects over-long links and null characters', () => {
    expect(messages([`https://example.com/${'a'.repeat(2_048)}`])).toContain('Must be at most 2048 characters');
    expect(parseSkills(['https://example.com/a\u0000b']).success).toBe(false);
  });

  it('allows at most 20 skills', () => {
    const links = Array.from({ length: 21 }, (_, i) => `https://example.com/skill-${i}`);
    expect(parseSkills(links.slice(0, 20)).success).toBe(true);
    expect(messages(links)).toContain('At most 20 skills');
  });

  it('rejects duplicates', () => {
    expect(messages(['https://example.com/a', 'https://example.com/a'])).toContain('Skills must be unique');
  });

  it('reports the failing item path', () => {
    const result = parseSkills(['https://example.com/a', 'http://example.com/b']);
    expect(result.error?.issues[0]?.path).toEqual(['skills', 1]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @aico/shared exec vitest run src/schemas/agents.test.ts`
Expected: FAIL — `skills` is stripped/undefined, so the default and acceptance tests fail and no rejection messages appear.

- [ ] **Step 3: Implement the schema**

In `packages/shared/src/schemas/agents.ts`, after `capabilitySchema`:

```ts
const SKILL_LINK_MESSAGE = 'Enter an https:// link';

const skillLinkSchema = z
  .string()
  .trim()
  .max(2_048, 'Must be at most 2048 characters')
  .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE })
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: SKILL_LINK_MESSAGE });
      return;
    }
    if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: SKILL_LINK_MESSAGE });
    else if (url.username !== '' || url.password !== '')
      ctx.addIssue({ code: 'custom', message: 'Links must not contain credentials' });
  });
```

In `agentConfigInputSchema`, directly after `capabilities`:

```ts
    skills: z
      .array(skillLinkSchema)
      .max(20, 'At most 20 skills')
      .refine((items) => new Set(items).size === items.length, { message: 'Skills must be unique' })
      .default([]),
```

In `agentConfigVersionSchema`, after `capabilities: z.array(z.string()),`:

```ts
  skills: z.array(z.string()),
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @aico/shared exec vitest run src/schemas/agents.test.ts`
Expected: PASS

- [ ] **Step 5: Write the failing diff test**

In `packages/shared/src/diff.test.ts`, add `skills: [],` to the `base` object (after `capabilities`), then add inside `describe('diffAgentConfig', …)`:

```ts
  it('reports skill changes with the Skills label, order-sensitively', () => {
    const a = 'https://example.com/a';
    const b = 'https://example.com/b';
    expect(diffAgentConfig({ ...base, skills: [] }, { ...base, skills: [] })).toEqual([]);
    expect(diffAgentConfig({ ...base, skills: [] }, { ...base, skills: [a] })).toEqual([
      { field: 'skills', label: 'Skills', before: 'None', after: a },
    ]);
    expect(diffAgentConfig({ ...base, skills: [a, b] }, { ...base, skills: [b, a] }).map((c) => c.field)).toEqual([
      'skills',
    ]);
  });
```

- [ ] **Step 6: Run to verify it fails**

Run: `pnpm --filter @aico/shared exec vitest run src/diff.test.ts`
Expected: FAIL — the new test gets `[]` because `skills` is not diffable.

- [ ] **Step 7: Implement the diff field**

In `packages/shared/src/diff.ts`, add `'skills',` to `DIFFABLE_CONFIG_FIELDS` directly after `'capabilities',`, and `skills: 'Skills',` to `FIELD_LABELS` directly after `capabilities: 'Capabilities',`. No other change: arrays already compare via `JSON.stringify` and display via the joined list.

- [ ] **Step 8: Run shared tests and typecheck**

Run: `pnpm --filter @aico/shared exec vitest run && pnpm --filter @aico/shared typecheck`
Expected: PASS. (Other packages' typecheck will fail until their fixtures get `skills: []` in Tasks 2–3.)

- [ ] **Step 9: Commit**

```bash
git add packages/shared/src
git commit -m "feat(shared): validate agent skill links and diff them"
```

---

### Task 2: Database column and API

**Files:**
- Modify: `packages/database/prisma/schema.prisma` (model `AgentConfigVersion`)
- Create: `packages/database/prisma/migrations/<timestamp>_agent_config_skills/migration.sql`
- Modify: `apps/api/src/modules/agents/service.ts:20-29`, `apps/api/src/modules/agents/mappers.ts:14-28`
- Test: `apps/api/src/modules/agents/agents.test.ts`

**Interfaces:**
- Consumes: `AgentConfigInput.skills: string[]`, `AgentConfigVersion.skills: string[]` from Task 1.
- Produces: API create/new-version endpoints persist `skills`; responses include `currentConfig.skills` and each version's `skills`.

- [ ] **Step 1: Write the failing API tests**

In `apps/api/src/modules/agents/agents.test.ts`, inside `describe('agents', …)`:

```ts
  it('stores skill links on the config version and versions changes to them', async () => {
    const owner = await signUp(app);
    const skill = 'https://github.com/anthropics/skills/tree/main/skills/pdf';
    const created = agentSchema.parse((await createAgent(owner, { config: { ...config, skills: [skill] } })).json());
    expect(created.currentConfig.skills).toEqual([skill]);

    const response = await newVersion(owner, created.id, { ...config, skills: [skill, 'https://example.com/writing'] });
    expect(response.statusCode).toBe(201);
    const version = agentConfigVersionSchema.parse(response.json());
    expect(version).toMatchObject({ version: 2, skills: [skill, 'https://example.com/writing'] });
  });

  it('defaults skills to an empty list when omitted', async () => {
    const owner = await signUp(app);
    const created = agentSchema.parse((await createAgent(owner)).json());
    expect(created.currentConfig.skills).toEqual([]);
  });

  it('rejects non-https skill links with the item path', async () => {
    const owner = await signUp(app);
    const response = await createAgent(owner, {
      config: { ...config, skills: ['https://example.com/ok', 'http://example.com/no'] },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.stringify(errorResponseSchema.parse(response.json()).error.details)).toContain('skills');
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm db:start` in a separate terminal if PostgreSQL is not already running, then
`pnpm --filter @aico/api exec vitest run src/modules/agents/agents.test.ts`
Expected: FAIL — `currentConfig.skills` is `undefined` (Prisma has no column; mapper does not return it).

- [ ] **Step 3: Add the column and migration**

In `packages/database/prisma/schema.prisma`, model `AgentConfigVersion`, after `capabilities       String[]`:

```prisma
  skills             String[]      @default([])
```

Create the migration file without applying it, so it can be checked first:

Run: `pnpm --filter @aico/database exec prisma migrate dev --name agent_config_skills --create-only`

Confirm the generated `migration.sql` is:

```sql
-- AlterTable
ALTER TABLE "AgentConfigVersion" ADD COLUMN     "skills" TEXT[] DEFAULT ARRAY[]::TEXT[];
```

This matches how `capabilities` was created. PostgreSQL fills the default into existing rows when the column is added, so earlier versions read as `[]`. Do not edit the file. Apply it and regenerate the client:

Run: `pnpm db:migrate && pnpm db:generate`
Expected: migration applied; a second `pnpm db:migrate` reports the schema is in sync.

- [ ] **Step 4: Write and read skills in the API**

`apps/api/src/modules/agents/service.ts`, in `configData`, after `capabilities: config.capabilities,`:

```ts
    skills: config.skills,
```

`apps/api/src/modules/agents/mappers.ts`, in `toConfigVersion`, after `capabilities: row.capabilities,`:

```ts
    skills: row.skills,
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm --filter @aico/api exec vitest run src/modules/agents/agents.test.ts`
Expected: PASS (all agent tests, including existing ones that omit `skills`).

- [ ] **Step 6: Typecheck and full API/database tests**

Run: `pnpm --filter @aico/database typecheck && pnpm --filter @aico/api typecheck && pnpm --filter @aico/database test && pnpm --filter @aico/api test`
Expected: PASS. If a fixture typed as `AgentConfigVersion` fails typecheck, add `skills: [],` directly after its `capabilities` line.

- [ ] **Step 7: Commit**

```bash
git add packages/database/prisma apps/api/src
git commit -m "feat(api): persist agent skill links on config versions"
```

---

### Task 3: Web form and config summary

**Files:**
- Modify: `apps/web/src/lib/forms/agent-config.ts`, `apps/web/src/lib/forms/agent-config.test.ts`
- Modify: `apps/web/src/components/agents/agent-config-fields.tsx`, `apps/web/src/components/agents/agent-config-fields.test.tsx`
- Modify: `apps/web/src/components/agents/config-summary.tsx`
- Test: `apps/web/src/components/agents/text-rendering.test.tsx`
- Fixtures needing `skills: []`: `apps/web/src/components/agents/text-rendering.test.tsx`, `version-history.test.tsx`, `agent-config-fields.test.tsx`, `apps/web/src/lib/actions/agents.test.ts`, `apps/web/src/lib/org-tree.test.ts` (whichever are typed `AgentConfigVersion`/`Agent`; `pnpm --filter @aico/web typecheck` lists them)

**Interfaces:**
- Consumes: `AgentConfigVersion.skills: string[]` and the `skills.N` error paths from Task 1.
- Produces: `parseSkills(raw: string): string[]` exported from `apps/web/src/lib/forms/agent-config.ts`; form field `name="skills"`.

- [ ] **Step 1: Write the failing parser tests**

In `apps/web/src/lib/forms/agent-config.test.ts`, change the import to include `parseSkills`, then add:

```ts
  it('splits skill links on new lines, trims, drops blanks and removes duplicates', () => {
    expect(
      parseSkills('  https://example.com/a  \r\n\r\nhttps://example.com/b\nhttps://example.com/a\n'),
    ).toEqual(['https://example.com/a', 'https://example.com/b']);
  });

  it('includes skills in the parsed config', () => {
    const data = new FormData();
    data.set('model', 'claude-sonnet-5-5');
    data.set('systemInstructions', 'Be helpful.');
    data.set('capabilities', '');
    data.set('skills', 'https://example.com/a');
    data.set('maxTokensPerRun', '');
    data.set('dailyCostLimitUsd', '');
    expect(agentConfigInputSchema.parse(agentConfigFromForm(data)).skills).toEqual(['https://example.com/a']);
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --filter @aico/web exec vitest run src/lib/forms/agent-config.test.ts`
Expected: FAIL — `parseSkills` is not exported.

- [ ] **Step 3: Implement the parser**

In `apps/web/src/lib/forms/agent-config.ts`, after `parseCapabilities`:

```ts
/** One link per line; repeated links are dropped so pasting one twice is not an error. */
export function parseSkills(raw: string): string[] {
  return [...new Set(parseCapabilities(raw))];
}
```

In `agentConfigFromForm`, after the `capabilities` line:

```ts
    skills: parseSkills(formText(formData, 'skills')),
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm --filter @aico/web exec vitest run src/lib/forms/agent-config.test.ts`
Expected: PASS

- [ ] **Step 5: Write the failing form-field test**

Open `apps/web/src/components/agents/agent-config-fields.test.tsx` and follow its existing pattern (it renders `AgentConfigFields` with an error `state` and asserts `toHaveAccessibleDescription`). Add a test that renders with this state and checks the Skills field:

```tsx
  it('shows the Skills field with per-link error labels', () => {
    render(
      <AgentConfigFields
        errorPrefix=""
        state={{
          status: 'error',
          message: 'Check the highlighted fields.',
          fieldErrors: { 'skills.1': ['Enter an https:// link'] },
          values: { skills: 'https://example.com/a\nhttp://example.com/b' },
        }}
      />,
    );
    const field = screen.getByLabelText('Skills');
    expect(field).toHaveValue('https://example.com/a\nhttp://example.com/b');
    expect(field).toHaveAccessibleDescription(/One link per line.*Skill 2: Enter an https:\/\/ link/);
  });
```

If the file's existing state literal uses different keys for `ActionState`, match that shape exactly (check `apps/web/src/lib/actions/state.ts`).

- [ ] **Step 6: Run to verify it fails**

Run: `pnpm --filter @aico/web exec vitest run src/components/agents/agent-config-fields.test.tsx`
Expected: FAIL — no field labelled `Skills`.

- [ ] **Step 7: Implement the field**

In `apps/web/src/components/agents/agent-config-fields.tsx`, add below `BUDGET_HINT`:

```tsx
const ITEM_LABELS: Record<string, string> = { capabilities: 'Capability', skills: 'Skill' };
```

Then replace the `errors` helper so each list field labels its own items:

```tsx
  const errors = (field: string) => {
    const messages = nestedErrorsFor(state, `${errorPrefix}${field}`).map(({ path, message }) => {
      const item = /\.(\d+)$/.exec(path)?.[1];
      return item === undefined ? message : `${ITEM_LABELS[field] ?? 'Item'} ${Number(item) + 1}: ${message}`;
    });
    return messages.length > 0 ? messages : undefined;
  };
```

After the Capabilities `TextareaField`, add:

```tsx
      <TextareaField
        name="skills"
        label="Skills"
        rows={2}
        hint="One link per line, for example https://github.com/anthropics/skills/tree/main/skills/pdf"
        defaultValue={valueFor(state, 'skills', defaults?.skills.join('\n') ?? '')}
        errors={errors('skills')}
      />
```

- [ ] **Step 8: Run to verify it passes**

Run: `pnpm --filter @aico/web exec vitest run src/components/agents/agent-config-fields.test.tsx`
Expected: PASS (including the existing `Capability 2:` test).

- [ ] **Step 9: Write the failing summary tests**

In `apps/web/src/components/agents/text-rendering.test.tsx`, add `skills: [],` to `base` after `capabilities`, then add a new `describe`:

```tsx
describe('ConfigSummary skills', () => {
  it('renders https skills as new-tab links with safe rel', () => {
    const url = 'https://github.com/anthropics/skills/tree/main/skills/pdf';
    render(<ConfigSummary config={{ ...base, skills: [url] }} />);
    const link = screen.getByRole('link', { name: url });
    expect(link).toHaveAttribute('href', url);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  });

  it('renders non-https stored values and script-like text as plain text', () => {
    const bad = 'javascript:alert(1)';
    const { container } = render(<ConfigSummary config={{ ...base, skills: [bad, script] }} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(bad)).toBeInTheDocument();
    expect(screen.getByText(script)).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
  });

  it('shows None when there are no skills', () => {
    render(<ConfigSummary config={base} />);
    const skills = screen.getByText('Skills').nextElementSibling;
    expect(skills).toHaveTextContent('None');
  });
});
```

- [ ] **Step 10: Run to verify it fails**

Run: `pnpm --filter @aico/web exec vitest run src/components/agents/text-rendering.test.tsx`
Expected: FAIL — no link / no `Skills` term.

- [ ] **Step 11: Implement the Skills row**

In `apps/web/src/components/agents/config-summary.tsx`, above `ConfigSummary`:

```tsx
/** Stored links are validated as https on write; this guards legacy or hand-edited rows. */
function isHttpsLink(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}
```

Update the doc comment on `ConfigSummary` to mention skills, then insert after the Capabilities `<div>` block:

```tsx
        <div className="grid min-w-0 gap-1 sm:col-span-2">
          <dt className="text-muted-foreground">Skills</dt>
          <dd>
            {config.skills.length > 0 ? (
              <ul className="grid gap-1">
                {config.skills.map((skill, index) => (
                  <li key={`${index}-${skill}`} className="[overflow-wrap:anywhere]">
                    {isHttpsLink(skill) ? (
                      <a
                        href={skill}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="text-primary underline underline-offset-2"
                      >
                        {skill}
                      </a>
                    ) : (
                      skill
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              'None'
            )}
          </dd>
        </div>
```

- [ ] **Step 12: Run to verify it passes**

Run: `pnpm --filter @aico/web exec vitest run src/components/agents/text-rendering.test.tsx`
Expected: PASS

- [ ] **Step 13: Fix remaining fixtures, typecheck, lint, full web tests**

Run: `pnpm --filter @aico/web typecheck`
For each error about a missing `skills` property, add `skills: [],` right after that fixture's `capabilities` line. Then:

Run: `pnpm --filter @aico/web typecheck && pnpm --filter @aico/web lint && pnpm --filter @aico/web test`
Expected: PASS

- [ ] **Step 14: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): add Skills links to the agent form and summary"
```

---

### Task 4: End-to-end acceptance and full check

**Files:**
- Modify: `apps/web/e2e/phase1-acceptance.spec.ts`

**Interfaces:**
- Consumes: form field labelled `Skills` (Task 3), rendered skill link (Task 3), API persistence (Task 2).

- [ ] **Step 1: Extend the acceptance flow**

In `apps/web/e2e/phase1-acceptance.spec.ts`, after `await page.getByLabel('Capabilities').fill('planning\ndelegation');` add:

```ts
  await page.getByLabel('Skills').fill('https://github.com/anthropics/skills/tree/main/skills/pdf');
```

After `await expect(page.getByText('Current configuration · version 1')).toBeVisible();` add:

```ts
  const skillLink = page.getByRole('link', { name: 'https://github.com/anthropics/skills/tree/main/skills/pdf' });
  await expect(skillLink).toHaveAttribute('target', '_blank');
  await expect(skillLink).toHaveAttribute('rel', 'noopener noreferrer nofollow');
```

- [ ] **Step 2: Run the e2e suite**

Run: `pnpm e2e`
Expected: PASS, including the accessibility checks on the form and agent page.

- [ ] **Step 3: Run the whole repo check**

Run: `pnpm typecheck && pnpm lint && pnpm test`
Expected: PASS. Fix any remaining fixture missing `skills: []` (for example in `packages/orchestration` or `apps/worker`) the same way.

- [ ] **Step 4: Commit**

```bash
git add apps/web/e2e packages apps
git commit -m "test(e2e): cover adding a skill link to an agent"
```
