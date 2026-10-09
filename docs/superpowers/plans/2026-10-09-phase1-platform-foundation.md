# Phase 1 — Platform Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working TypeScript monorepo where a company owner can sign up, sign in, view a real company dashboard, create departments, register versioned AI agent configurations, invite members with roles, and have everything persisted in PostgreSQL with an append-only audit log.

**Architecture:** pnpm + Turborepo monorepo. `apps/api` (Fastify 5 + Zod type provider) owns all business logic, authentication (argon2id + hashed DB sessions), and organization-scoped authorization; it talks to PostgreSQL through `packages/database` (Prisma 7 with the `PrismaPg` driver adapter). `apps/web` (Next.js 16 App Router) renders the dashboard: Server Components fetch from the API forwarding the session cookie, and Server Actions proxy mutations. `packages/shared` holds the Zod contract used by both sides; `packages/ui` holds design tokens and accessible primitives.

**Tech Stack:** Node 24, pnpm 12, Turborepo 2.11, TypeScript 6.0.3, Fastify 5.12, fastify-type-provider-zod 7, Zod 4.6, Prisma 7.10 + @prisma/adapter-pg, embedded-postgres 17.10.0-beta.17, @node-rs/argon2 2.2, Next.js 16.4, React 19.3, Tailwind CSS 4.3, radix-ui 1.7, next-themes 0.4, sonner 2, Vitest 5, Testing Library, Playwright 1.64 + @axe-core/playwright, ESLint 9.39 + typescript-eslint 8.71 + eslint-plugin-jsx-a11y.

**Spec:** `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md`

## Global Constraints

- Package scope is `@aico/*`; all packages are ESM (`"type": "module"`).
- TypeScript **6.0.3** (not 7 — typescript-eslint 8.71 requires `<6.1.0`). ESLint **9.39.5** (not 10 — eslint-plugin-jsx-a11y supports `^9` max).
- `strict: true`, `noUncheckedIndexedAccess: true`, no `any` (`@typescript-eslint/no-explicit-any: error`), no non-null assertions in source (`@typescript-eslint/no-non-null-assertion: error`, allowed in tests).
- `tsc` is used for type checking only (`noEmit: true`, `allowImportingTsExtensions: true` — the Prisma 7 generated client imports `.ts` files). Builds use `tsup` (api) and `next build` (web).
- Ports: web `3000`, api `4000`, embedded Postgres `54329`. E2E: web `3100`, api `4100`.
- Databases: `ai_company` (dev), `ai_company_test` (Vitest integration), `ai_company_e2e` (Playwright). User/password `postgres`/`postgres`, local only.
- API prefix `/api/v1`. Error body is always `{ "error": { "code", "message", "details"? } }`.
- Mutating API requests (`POST|PUT|PATCH|DELETE`) require header `x-requested-with: ai-company-web`; if an `Origin` header is present it must equal `WEB_ORIGIN`.
- Session cookie name `aico_session`; httpOnly, `SameSite=Lax`, `Secure` when `NODE_ENV=production`, path `/`, `Max-Age` 30 days. DB session `expiresAt` is authoritative: 7-day sliding window, extended at most once per hour.
- Passwords 12–128 characters, hashed with argon2id. Invitations expire after 72 hours. Session/invitation tokens: 32 random bytes, base64url; only SHA-256 hex hashes are stored.
- Cross-organization resource access returns **404**; insufficient role returns **403**.
- Model catalog (exact IDs): `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1`; provider `anthropic`.
- No mock services or fabricated data in production code paths. Features not yet built render an explicit "Available in Phase N" / "Not yet active" state.
- WCAG 2.2 AA: every input has a visible label, focus is visible, errors are announced via `aria-live`, dialogs trap and restore focus.
- Never report a test or check as passing unless the command was run and its output shows it passing.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (preceded by a blank line).
- Run `pnpm db:start` in a separate terminal before any step that runs integration tests, migrations, or the app. It stays in the foreground; stop it with Ctrl+C.

## Review Focus

1. **Concurrent agent config edits** — two simultaneous `POST /agents/:id/config-versions` must not produce a 500 or duplicate version numbers; each request either gets a distinct version (201) or a 409 `CONFLICT`. (Test added in Task 7.)
2. **Email case and whitespace** — `"  Owner@Example.COM "` at signup, login, invitation, and invitation acceptance must resolve to the same account as `owner@example.com`. (Tests added in Tasks 2, 5, 8.)
3. **Member removed from their active organization** — the next request with that session must not return the old organization's data; it falls back to another membership or returns 403 `NO_ORGANIZATION`. (Test added in Task 8.)
4. **Whitespace-only and very long names** — department/agent/organization names consisting only of spaces are rejected after trimming; names at the maximum length are accepted and render truncated without breaking layout. (Tests added in Tasks 2 and 6.)
5. **API down while web is up** — every dashboard page and the login form show an "API unreachable" state with a retry control instead of crashing. (Test added in Task 11.)

---

## File Map

```text
package.json, pnpm-workspace.yaml, turbo.json, .gitignore, .env.example, .npmrc
eslint.config.js                      root flat config (imports @aico/config/eslint)
README.md
.github/workflows/ci.yml
packages/config/
  package.json, tsconfig.base.json, tsconfig.react.json, eslint.js, vitest.node.ts
packages/shared/src/
  index.ts                            barrel
  roles.ts                            member roles + rank helpers
  agents.ts                           agent roles, labels, model catalog
  departments.ts                      default department tree
  diff.ts                             agent config diff
  schemas/common.ts                   uuid, pagination, error schema, error codes
  schemas/auth.ts                     email/password/signup/login/me
  schemas/departments.ts
  schemas/agents.ts
  schemas/members.ts
  schemas/invitations.ts
  schemas/audit.ts                    audit entry + action constants
  schemas/overview.ts
packages/database/
  prisma/schema.prisma, prisma/migrations/**, prisma.config.ts, prisma/seed.ts
  scripts/db-start.ts                 embedded Postgres runner
  src/index.ts                        createPrismaClient + re-exports
  src/integrity.test.ts               trigger / partial index / check constraint tests
packages/ui/src/
  styles.css                          Tailwind 4 theme tokens (light + dark)
  lib/cn.ts
  components/{button,input,label,textarea,select,card,badge,alert,skeleton,dialog,dropdown-menu,switch,table,separator,visually-hidden}.tsx
  index.ts
apps/api/src/
  env.ts, app.ts, server.ts
  lib/{errors.ts,error-handler.ts,pagination.ts,audit.ts,prisma-errors.ts}
  plugins/{csrf.ts,auth.ts}
  modules/auth/{password.ts,tokens.ts,session-service.ts,signup-service.ts,routes.ts}
  modules/departments/{tree.ts,service.ts,routes.ts}
  modules/agents/{mappers.ts,service.ts,routes.ts}
  modules/members/{service.ts,routes.ts}
  modules/invitations/{service.ts,routes.ts}
  modules/overview/routes.ts
  modules/audit/routes.ts
  test/{global-setup.ts,helpers.ts}
  **/*.test.ts                        colocated tests
apps/web/
  next.config.ts, postcss.config.mjs, vitest.config.ts, playwright.config.ts
  src/proxy.ts
  src/app/layout.tsx, globals.css
  src/app/(auth)/{login,signup}/page.tsx, (auth)/invite/[token]/page.tsx
  src/app/(app)/layout.tsx, page.tsx (overview), loading.tsx, error.tsx
  src/app/(app)/organization/**       chart, departments, agents
  src/app/(app)/settings/**           members, invitations, audit-log
  src/app/(app)/[section]/page.tsx    upcoming-phase sections
  src/lib/api/{client.ts,result.ts}   server-only API client
  src/lib/session.ts                  getMe / requireMe
  src/lib/navigation.ts               11 nav items + phase metadata
  src/lib/actions/*.ts                server actions
  src/components/shell/**, states/**, org/**, agents/**, settings/**, forms/**
  e2e/*.spec.ts
docs/architecture/{overview.md,agent-execution-contract.md}
docs/decisions/0001..0004-*.md
docs/backlog.md
```

**Dependency rules (enforced by review):** `apps/web` may import `@aico/shared` and `@aico/ui` only. `apps/api` may import `@aico/shared` and `@aico/database`. No package imports from `apps/*`.

---
### Task 1: Monorepo scaffold and shared domain constants

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `.npmrc`, `turbo.json`, `.gitignore`, `.env.example`, `eslint.config.js`
- Create: `packages/config/package.json`, `packages/config/tsconfig.base.json`, `packages/config/tsconfig.react.json`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`, `packages/shared/src/index.ts`, `packages/shared/src/roles.ts`, `packages/shared/src/agents.ts`, `packages/shared/src/departments.ts`
- Test: `packages/shared/src/roles.test.ts`, `packages/shared/src/agents.test.ts`, `packages/shared/src/departments.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `MEMBER_ROLES: readonly ['OWNER','ADMIN','VIEWER']`, `type MemberRole`, `MEMBER_ROLE_LABELS: Record<MemberRole,string>`, `hasAtLeastRole(actual: MemberRole, required: MemberRole): boolean`
  - `AGENT_ROLES` (9 values), `type AgentRole`, `AGENT_ROLE_LABELS: Record<AgentRole,string>`, `MODEL_PROVIDERS: readonly ['anthropic']`, `type ModelProvider`, `interface ModelCatalogEntry { provider; id; label }`, `MODEL_CATALOG: readonly ModelCatalogEntry[]`, `isKnownModel(provider: string, model: string): boolean`
  - `interface DepartmentTemplate { name: string; description: string; children?: readonly DepartmentTemplate[] }`, `DEFAULT_DEPARTMENT_TREE: readonly DepartmentTemplate[]`, `flattenDepartmentTemplates(tree): DepartmentTemplate[]`
  - Root scripts: `pnpm typecheck | lint | test | build | dev | e2e | db:start | db:migrate | db:seed | db:generate`

- [ ] **Step 1: Create root workspace files**

`package.json`:
```json
{
  "name": "ai-company",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@12.10.1",
  "engines": { "node": ">=24" },
  "scripts": {
    "dev": "turbo run dev --filter=@aico/api --filter=@aico/web",
    "build": "turbo run build",
    "typecheck": "turbo run typecheck",
    "lint": "turbo run lint",
    "test": "turbo run test --concurrency=1",
    "e2e": "pnpm --filter @aico/web e2e",
    "db:start": "pnpm --filter @aico/database db:start",
    "db:migrate": "pnpm --filter @aico/database db:migrate",
    "db:generate": "pnpm --filter @aico/database generate",
    "db:seed": "pnpm --filter @aico/api db:seed"
  },
  "devDependencies": {
    "@eslint/js": "9.39.5",
    "eslint": "9.39.5",
    "eslint-plugin-jsx-a11y": "6.10.2",
    "eslint-plugin-react-hooks": "7.1.1",
    "globals": "17.13.0",
    "turbo": "2.11.7",
    "typescript": "6.0.3",
    "typescript-eslint": "8.71.1"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - apps/*
  - packages/*
allowBuilds:
  esbuild: true
  prisma: true
  '@prisma/engines': true
  '@embedded-postgres/linux-x64': true
  '@embedded-postgres/linux-arm64': true
  '@embedded-postgres/darwin-arm64': true
  '@embedded-postgres/darwin-x64': true
  '@tailwindcss/oxide': true
  sharp: true
  unrs-resolver: true
```

`.npmrc`:
```ini
engine-strict=true
```

`turbo.json`:
```json
{
  "$schema": "https://turborepo.com/schema.json",
  "envMode": "loose",
  "tasks": {
    "generate": { "outputs": ["src/generated/**"], "cache": false },
    "build": { "dependsOn": ["^generate", "generate", "^build"], "outputs": ["dist/**", ".next/**", "!.next/cache/**"] },
    "typecheck": { "dependsOn": ["^generate", "generate"] },
    "lint": { "dependsOn": ["^generate", "generate"] },
    "test": { "dependsOn": ["^generate", "generate"], "cache": false },
    "dev": { "dependsOn": ["^generate"], "persistent": true, "cache": false }
  }
}
```

`.gitignore`:
```gitignore
node_modules/
dist/
.next/
.turbo/
coverage/
.data/
.env
.env.local
**/src/generated/
apps/web/playwright-report/
apps/web/test-results/
apps/web/next-env.d.ts
*.tsbuildinfo
```

`.env.example`:
```dotenv
# Copy to .env (api reads it in dev). All values below are local development defaults.
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54329/ai_company
WEB_ORIGIN=http://localhost:3000
API_PORT=4000
SESSION_COOKIE_NAME=aico_session
TRUST_PROXY=true
AUTH_RATE_LIMIT_MAX=10
# Web
API_URL=http://127.0.0.1:4000
```

- [ ] **Step 2: Create shared TypeScript and ESLint configuration**

`packages/config/package.json`:
```json
{
  "name": "@aico/config",
  "private": true,
  "type": "module",
  "exports": {
    "./tsconfig.base.json": "./tsconfig.base.json",
    "./tsconfig.react.json": "./tsconfig.react.json"
  }
}
```

`packages/config/tsconfig.base.json`:
```json
{
  "$schema": "https://json.schemastore.org/tsconfig",
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "allowImportingTsExtensions": true,
    "noEmit": true,
    "types": ["node"]
  }
}
```

`packages/config/tsconfig.react.json`:
```json
{
  "$schema": "https://json.schemastore.org/tsconfig",
  "extends": "./tsconfig.base.json",
  "compilerOptions": {
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx"
  }
}
```

`eslint.config.js` (root; ESLint 9 finds it by searching upward from each package):
```js
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import jsxA11y from 'eslint-plugin-jsx-a11y';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/src/generated/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strict,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/test/**', '**/e2e/**'],
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  {
    files: ['apps/web/**/*.tsx', 'packages/ui/**/*.tsx'],
    ...jsxA11y.flatConfigs.recommended,
    languageOptions: {
      ...jsxA11y.flatConfigs.recommended.languageOptions,
      globals: { ...globals.browser },
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}', 'packages/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
);
```

- [ ] **Step 3: Create the `@aico/shared` package shell**

`packages/shared/package.json`:
```json
{
  "name": "@aico/shared",
  "private": true,
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "scripts": {
    "typecheck": "tsc -p tsconfig.json",
    "lint": "eslint .",
    "test": "vitest run"
  },
  "dependencies": { "zod": "4.6.5" },
  "devDependencies": {
    "@aico/config": "workspace:*",
    "@types/node": "24.19.1",
    "vitest": "5.0.3"
  }
}
```

`packages/shared/tsconfig.json`:
```json
{ "extends": "@aico/config/tsconfig.base.json", "include": ["src"] }
```

Run: `pnpm install`
Expected: completes without `ERR_PNPM_IGNORED_BUILDS`. If pnpm reports an ignored build for a package not listed in `allowBuilds`, confirm it is a toolchain dependency pulled in by this plan, add it to `allowBuilds` with `true`, and re-run.

- [ ] **Step 4: Write failing tests for the domain constants**

`packages/shared/src/roles.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { hasAtLeastRole, MEMBER_ROLES } from './roles.ts';

describe('hasAtLeastRole', () => {
  it.each([
    ['OWNER', 'OWNER', true],
    ['OWNER', 'ADMIN', true],
    ['OWNER', 'VIEWER', true],
    ['ADMIN', 'OWNER', false],
    ['ADMIN', 'ADMIN', true],
    ['ADMIN', 'VIEWER', true],
    ['VIEWER', 'OWNER', false],
    ['VIEWER', 'ADMIN', false],
    ['VIEWER', 'VIEWER', true],
  ] as const)('%s satisfies %s → %s', (actual, required, expected) => {
    expect(hasAtLeastRole(actual, required)).toBe(expected);
  });

  it('lists roles from most to least privileged', () => {
    expect(MEMBER_ROLES).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
  });
});
```

`packages/shared/src/agents.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { AGENT_ROLE_LABELS, AGENT_ROLES, isKnownModel, MODEL_CATALOG } from './agents.ts';

describe('agent constants', () => {
  it('has a label for every role', () => {
    for (const role of AGENT_ROLES) expect(AGENT_ROLE_LABELS[role]).toMatch(/\S/);
  });

  it('catalogs the four Claude models', () => {
    expect(MODEL_CATALOG.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-1',
    ]);
  });

  it('recognises catalogued models only for their provider', () => {
    expect(isKnownModel('anthropic', 'claude-sonnet-5-5')).toBe(true);
    expect(isKnownModel('anthropic', 'gpt-5')).toBe(false);
    expect(isKnownModel('openai', 'claude-sonnet-5-5')).toBe(false);
  });
});
```

`packages/shared/src/departments.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { DEFAULT_DEPARTMENT_TREE, flattenDepartmentTemplates } from './departments.ts';

describe('DEFAULT_DEPARTMENT_TREE', () => {
  it('contains the nine departments from the brief with unique names', () => {
    const names = flattenDepartmentTemplates(DEFAULT_DEPARTMENT_TREE).map((d) => d.name);
    expect(names).toHaveLength(9);
    expect(new Set(names).size).toBe(9);
  });

  it('nests the four engineering teams under Engineering', () => {
    const engineering = DEFAULT_DEPARTMENT_TREE.find((d) => d.name === 'Engineering');
    expect(engineering?.children?.map((c) => c.name)).toEqual([
      'Frontend Development',
      'Backend Development',
      'Security Engineering',
      'Quality Assurance',
    ]);
  });
});
```

- [ ] **Step 5: Run tests to verify they fail**

Run: `pnpm --filter @aico/shared test`
Expected: FAIL — `Failed to load url ./roles.ts` (modules do not exist).

- [ ] **Step 6: Implement the constants**

`packages/shared/src/roles.ts`:
```ts
export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'VIEWER'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MEMBER_ROLE_LABELS: Record<MemberRole, string> = {
  OWNER: 'Owner',
  ADMIN: 'Admin',
  VIEWER: 'Viewer',
};

const ROLE_RANK: Record<MemberRole, number> = { VIEWER: 0, ADMIN: 1, OWNER: 2 };

export function hasAtLeastRole(actual: MemberRole, required: MemberRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}
```

`packages/shared/src/agents.ts`:
```ts
export const AGENT_ROLES = [
  'CEO',
  'BUSINESS_ANALYST',
  'PRODUCT_MANAGER',
  'UI_UX',
  'ENGINEERING_LEAD',
  'FRONTEND',
  'BACKEND',
  'SECURITY',
  'QA',
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const AGENT_ROLE_LABELS: Record<AgentRole, string> = {
  CEO: 'CEO',
  BUSINESS_ANALYST: 'Business Analyst',
  PRODUCT_MANAGER: 'Product Manager',
  UI_UX: 'UI/UX Designer',
  ENGINEERING_LEAD: 'Engineering Team Lead',
  FRONTEND: 'Frontend Developer',
  BACKEND: 'Backend Developer',
  SECURITY: 'Security Engineer',
  QA: 'QA Engineer',
};

export const MODEL_PROVIDERS = ['anthropic'] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export interface ModelCatalogEntry {
  provider: ModelProvider;
  id: string;
  label: string;
}

export const MODEL_CATALOG: readonly ModelCatalogEntry[] = [
  { provider: 'anthropic', id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { provider: 'anthropic', id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { provider: 'anthropic', id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { provider: 'anthropic', id: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
];

export function isKnownModel(provider: string, model: string): boolean {
  return MODEL_CATALOG.some((entry) => entry.provider === provider && entry.id === model);
}
```

`packages/shared/src/departments.ts`:
```ts
export interface DepartmentTemplate {
  name: string;
  description: string;
  children?: readonly DepartmentTemplate[];
}

export const DEFAULT_DEPARTMENT_TREE: readonly DepartmentTemplate[] = [
  { name: 'Executive Office', description: 'CEO agent and company-level coordination.' },
  {
    name: 'Business Analysis',
    description: 'Requirements discovery, business rules, user stories and acceptance criteria.',
  },
  { name: 'Product Management', description: 'Backlog, prioritization, milestones and delivery sequencing.' },
  { name: 'UI/UX', description: 'User flows, layouts, design tokens and accessibility.' },
  {
    name: 'Engineering',
    description: 'Architecture, implementation standards and release readiness.',
    children: [
      { name: 'Frontend Development', description: 'Accessible user interfaces and API integration.' },
      { name: 'Backend Development', description: 'APIs, domain services, schemas and background processing.' },
      { name: 'Security Engineering', description: 'Authorization review, vulnerability analysis and remediation.' },
      { name: 'Quality Assurance', description: 'Test plans, automated testing and defect verification.' },
    ],
  },
];

export function flattenDepartmentTemplates(tree: readonly DepartmentTemplate[]): DepartmentTemplate[] {
  return tree.flatMap((node) => [node, ...flattenDepartmentTemplates(node.children ?? [])]);
}
```

`packages/shared/src/index.ts`:
```ts
export * from './agents.ts';
export * from './departments.ts';
export * from './roles.ts';
```

- [ ] **Step 7: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/shared test && pnpm typecheck && pnpm lint`
Expected: Vitest reports 3 files / 15 tests passed; typecheck and lint exit 0.

- [ ] **Step 8: Commit**

```bash
git add package.json pnpm-workspace.yaml pnpm-lock.yaml .npmrc turbo.json .gitignore .env.example eslint.config.js packages/config packages/shared
git commit -m "chore: scaffold monorepo and shared domain constants

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Shared API contract (Zod schemas) and config diff

**Files:**
- Create: `packages/shared/src/schemas/common.ts`, `auth.ts`, `departments.ts`, `agents.ts`, `members.ts`, `invitations.ts`, `audit.ts`, `overview.ts`, `index.ts`
- Create: `packages/shared/src/diff.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/src/schemas/schemas.test.ts`, `packages/shared/src/diff.test.ts`

**Interfaces:**
- Consumes: Task 1 constants.
- Produces (all exported from `@aico/shared`; each `xSchema` has a matching `type X = z.infer<typeof xSchema>` export named in PascalCase without the `Schema` suffix, e.g. `SignupBody`, `Me`, `Department`, `Agent`, `AgentConfigInput`, `AgentConfigVersion`, `Member`, `Invitation`, `AuditLogEntry`, `Overview`, `ErrorResponse`, `PaginationQuery`):
  - common: `ERROR_CODES`, `type ErrorCode`, `errorResponseSchema`, `uuidSchema`, `isoDateTimeSchema`, `nameSchema(max)`, `idParamsSchema`, `paginationQuerySchema`, `paginatedSchema(item)`
  - auth: `emailSchema`, `passwordSchema`, `signupBodySchema`, `loginBodySchema`, `switchOrganizationBodySchema`, `sessionUserSchema`, `membershipSummarySchema`, `meResponseSchema` (type `Me`)
  - departments: `departmentSchema`, `departmentListResponseSchema`, `createDepartmentBodySchema`, `updateDepartmentBodySchema`
  - agents: `agentConfigInputSchema`, `agentConfigVersionSchema`, `agentSchema`, `agentListQuerySchema`, `agentListResponseSchema`, `createAgentBodySchema`, `updateAgentBodySchema`, `configVersionListResponseSchema`
  - members: `memberSchema`, `memberListResponseSchema`, `updateMemberBodySchema`
  - invitations: `INVITATION_STATUSES`, `type InvitationStatus`, `invitationSchema`, `invitationListResponseSchema`, `createInvitationBodySchema`, `createInvitationResponseSchema`, `tokenParamsSchema`, `invitationLookupResponseSchema`, `acceptInvitationBodySchema`, `acceptInvitationResponseSchema`
  - audit: `AUDIT_ACTIONS`, `type AuditAction`, `AUDIT_TARGET_TYPES`, `type AuditTargetType`, `auditLogEntrySchema`, `auditLogListResponseSchema`
  - overview: `overviewResponseSchema` (type `Overview`)
  - diff: `DIFFABLE_CONFIG_FIELDS`, `type DiffableConfig`, `interface ConfigFieldChange { field: DiffableConfigField; label: string; before: string; after: string }`, `diffAgentConfig(before: DiffableConfig, after: DiffableConfig): ConfigFieldChange[]`

- [ ] **Step 1: Write failing schema tests**

`packages/shared/src/schemas/schemas.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import {
  agentConfigInputSchema,
  createDepartmentBodySchema,
  emailSchema,
  loginBodySchema,
  paginationQuerySchema,
  passwordSchema,
  signupBodySchema,
  updateDepartmentBodySchema,
} from './index.ts';

const validConfig = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'You are the CEO.',
  capabilities: ['planning'],
  maxTokensPerRun: 100_000,
  dailyCostLimitUsd: '25.50',
};

describe('emailSchema', () => {
  it('trims and lowercases', () => {
    expect(emailSchema.parse('  Owner@Example.COM ')).toBe('owner@example.com');
  });
  it('rejects malformed addresses', () => {
    expect(emailSchema.safeParse('not-an-email').success).toBe(false);
  });
  it('normalises login and signup bodies identically', () => {
    const login = loginBodySchema.parse({ email: ' A@B.co ', password: 'x' });
    const signup = signupBodySchema.parse({
      name: 'A',
      email: 'a@b.CO',
      password: 'correct horse battery',
      organizationName: 'Org',
    });
    expect(login.email).toBe(signup.email);
  });
});

describe('passwordSchema', () => {
  it('requires 12 to 128 characters', () => {
    expect(passwordSchema.safeParse('a'.repeat(11)).success).toBe(false);
    expect(passwordSchema.safeParse('a'.repeat(12)).success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(128)).success).toBe(true);
    expect(passwordSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });
});

describe('names', () => {
  it('rejects whitespace-only names after trimming', () => {
    expect(createDepartmentBodySchema.safeParse({ name: '    ' }).success).toBe(false);
  });
  it('accepts a name at the maximum length and rejects one over it', () => {
    expect(createDepartmentBodySchema.safeParse({ name: 'x'.repeat(80) }).success).toBe(true);
    expect(createDepartmentBodySchema.safeParse({ name: 'x'.repeat(81) }).success).toBe(false);
  });
  it('turns an empty description into null', () => {
    expect(createDepartmentBodySchema.parse({ name: 'Ops', description: '   ' }).description).toBeNull();
  });
  it('requires at least one field on update', () => {
    expect(updateDepartmentBodySchema.safeParse({}).success).toBe(false);
  });
});

describe('agentConfigInputSchema', () => {
  it('accepts a valid config', () => {
    expect(agentConfigInputSchema.safeParse(validConfig).success).toBe(true);
  });
  it('rejects models outside the catalog', () => {
    const result = agentConfigInputSchema.safeParse({ ...validConfig, model: 'gpt-5' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['model']);
  });
  it('rejects duplicate capabilities case-insensitively', () => {
    expect(agentConfigInputSchema.safeParse({ ...validConfig, capabilities: ['Planning', 'planning'] }).success).toBe(
      false,
    );
  });
  it('validates the USD amount format', () => {
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: '10' }).success).toBe(true);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: '10.123' }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: '-1' }).success).toBe(false);
    expect(agentConfigInputSchema.safeParse({ ...validConfig, dailyCostLimitUsd: null }).success).toBe(true);
  });
});

describe('paginationQuerySchema', () => {
  it('coerces limit and applies the default', () => {
    expect(paginationQuerySchema.parse({}).limit).toBe(25);
    expect(paginationQuerySchema.parse({ limit: '50' }).limit).toBe(50);
    expect(paginationQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
  });
});
```

`packages/shared/src/diff.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { diffAgentConfig, type DiffableConfig } from './diff.ts';

const base: DiffableConfig = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'A',
  capabilities: ['planning'],
  maxTokensPerRun: null,
  dailyCostLimitUsd: '10.00',
};

describe('diffAgentConfig', () => {
  it('returns no changes for identical configs', () => {
    expect(diffAgentConfig(base, { ...base, capabilities: ['planning'] })).toEqual([]);
  });

  it('treats equal USD amounts with different formatting as unchanged', () => {
    expect(diffAgentConfig(base, { ...base, dailyCostLimitUsd: '10' })).toEqual([]);
  });

  it('reports each changed field with display values', () => {
    const changes = diffAgentConfig(base, {
      ...base,
      model: 'claude-opus-5-5',
      capabilities: ['planning', 'reporting'],
      maxTokensPerRun: 5000,
      dailyCostLimitUsd: null,
    });
    expect(changes).toEqual([
      { field: 'model', label: 'Model', before: 'claude-sonnet-5-5', after: 'claude-opus-5-5' },
      { field: 'capabilities', label: 'Capabilities', before: 'planning', after: 'planning, reporting' },
      { field: 'maxTokensPerRun', label: 'Max tokens per run', before: 'Not set', after: '5000' },
      { field: 'dailyCostLimitUsd', label: 'Daily cost limit (USD)', before: '10.00', after: 'Not set' },
    ]);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @aico/shared test`
Expected: FAIL — `./index.ts` and `./diff.ts` cannot be resolved.

- [ ] **Step 3: Implement the schemas**

`packages/shared/src/schemas/common.ts`:
```ts
import { z } from 'zod';

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'CSRF_REJECTED',
  'NO_ORGANIZATION',
  'LOGIN_REQUIRED',
  'INVITE_EMAIL_MISMATCH',
  'INVITATION_INVALID',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorResponseSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

export const uuidSchema = z.uuid();
export const isoDateTimeSchema = z.iso.datetime();

export function nameSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1, 'Required')
    .max(max, `Must be at most ${max} characters`);
}

export const idParamsSchema = z.object({ id: z.uuid() });

export const paginationQuerySchema = z.object({
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export function paginatedSchema<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.uuid().nullable() });
}
```

`packages/shared/src/schemas/auth.ts`:
```ts
import { z } from 'zod';
import { MEMBER_ROLES } from '../roles.ts';
import { nameSchema } from './common.ts';

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }).max(254));

export const passwordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

export const signupBodySchema = z.object({
  name: nameSchema(100),
  email: emailSchema,
  password: passwordSchema,
  organizationName: nameSchema(100),
});
export type SignupBody = z.infer<typeof signupBodySchema>;

export const loginBodySchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Required').max(128),
});
export type LoginBody = z.infer<typeof loginBodySchema>;

export const switchOrganizationBodySchema = z.object({ organizationId: z.uuid() });

export const sessionUserSchema = z.object({ id: z.uuid(), email: z.string(), name: z.string() });

export const membershipSummarySchema = z.object({
  organizationId: z.uuid(),
  organizationName: z.string(),
  organizationSlug: z.string(),
  role: z.enum(MEMBER_ROLES),
});
export type MembershipSummary = z.infer<typeof membershipSummarySchema>;

export const meResponseSchema = z.object({
  user: sessionUserSchema,
  activeOrganization: membershipSummarySchema.nullable(),
  memberships: z.array(membershipSummarySchema),
});
export type Me = z.infer<typeof meResponseSchema>;
```

`packages/shared/src/schemas/departments.ts`:
```ts
import { z } from 'zod';
import { isoDateTimeSchema, nameSchema } from './common.ts';

export const departmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  description: z.string().nullable(),
  parentDepartmentId: z.uuid().nullable(),
  agentCount: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Department = z.infer<typeof departmentSchema>;

export const departmentListResponseSchema = z.object({ items: z.array(departmentSchema) });

const descriptionSchema = z
  .string()
  .trim()
  .max(500, 'Must be at most 500 characters')
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

export const createDepartmentBodySchema = z.object({
  name: nameSchema(80),
  description: descriptionSchema.optional(),
  parentDepartmentId: z.uuid().nullable().optional(),
});
export type CreateDepartmentBody = z.infer<typeof createDepartmentBodySchema>;

export const updateDepartmentBodySchema = createDepartmentBodySchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field' });
export type UpdateDepartmentBody = z.infer<typeof updateDepartmentBodySchema>;
```

`packages/shared/src/schemas/agents.ts`:
```ts
import { z } from 'zod';
import { AGENT_ROLES, isKnownModel, MODEL_PROVIDERS } from '../agents.ts';
import { isoDateTimeSchema, nameSchema, paginatedSchema, paginationQuerySchema } from './common.ts';

const capabilitySchema = z.string().trim().min(1, 'Required').max(60, 'Must be at most 60 characters');

export const usdAmountSchema = z
  .string()
  .trim()
  .regex(/^\d{1,8}(\.\d{1,2})?$/, 'Enter an amount like 25 or 25.50');

export const agentConfigInputSchema = z
  .object({
    provider: z.enum(MODEL_PROVIDERS),
    model: z.string(),
    systemInstructions: z.string().trim().min(1, 'Required').max(20_000, 'Must be at most 20000 characters'),
    capabilities: z
      .array(capabilitySchema)
      .max(30, 'At most 30 capabilities')
      .refine((items) => new Set(items.map((c) => c.toLowerCase())).size === items.length, {
        message: 'Capabilities must be unique',
      }),
    maxTokensPerRun: z.number().int().min(1).max(2_000_000).nullable(),
    dailyCostLimitUsd: usdAmountSchema.nullable(),
  })
  .refine((config) => isKnownModel(config.provider, config.model), {
    message: 'Unknown model for provider',
    path: ['model'],
  });
export type AgentConfigInput = z.infer<typeof agentConfigInputSchema>;

const actorSchema = z.object({ id: z.uuid(), name: z.string() });

export const agentConfigVersionSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  version: z.number().int().positive(),
  provider: z.enum(MODEL_PROVIDERS),
  model: z.string(),
  systemInstructions: z.string(),
  capabilities: z.array(z.string()),
  maxTokensPerRun: z.number().int().nullable(),
  dailyCostLimitUsd: z.string().nullable(),
  createdAt: isoDateTimeSchema,
  createdBy: actorSchema,
});
export type AgentConfigVersion = z.infer<typeof agentConfigVersionSchema>;

export const agentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(AGENT_ROLES),
  enabled: z.boolean(),
  department: z.object({ id: z.uuid(), name: z.string() }),
  currentConfig: agentConfigVersionSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Agent = z.infer<typeof agentSchema>;

export const agentListQuerySchema = paginationQuerySchema.extend({ departmentId: z.uuid().optional() });
export type AgentListQuery = z.infer<typeof agentListQuerySchema>;
export const agentListResponseSchema = paginatedSchema(agentSchema);

export const createAgentBodySchema = z.object({
  name: nameSchema(80),
  role: z.enum(AGENT_ROLES),
  departmentId: z.uuid(),
  enabled: z.boolean().default(true),
  config: agentConfigInputSchema,
});
export type CreateAgentBody = z.infer<typeof createAgentBodySchema>;

export const updateAgentBodySchema = z
  .object({
    name: nameSchema(80).optional(),
    departmentId: z.uuid().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'Provide at least one field' });
export type UpdateAgentBody = z.infer<typeof updateAgentBodySchema>;

export const configVersionListResponseSchema = z.object({ items: z.array(agentConfigVersionSchema) });
```

`packages/shared/src/schemas/members.ts`:
```ts
import { z } from 'zod';
import { MEMBER_ROLES } from '../roles.ts';
import { isoDateTimeSchema, paginatedSchema } from './common.ts';

export const memberSchema = z.object({
  id: z.uuid(),
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  joinedAt: isoDateTimeSchema,
});
export type Member = z.infer<typeof memberSchema>;

export const memberListResponseSchema = paginatedSchema(memberSchema);
export const updateMemberBodySchema = z.object({ role: z.enum(MEMBER_ROLES) });
export type UpdateMemberBody = z.infer<typeof updateMemberBodySchema>;
```

`packages/shared/src/schemas/invitations.ts`:
```ts
import { z } from 'zod';
import { MEMBER_ROLES } from '../roles.ts';
import { emailSchema, passwordSchema } from './auth.ts';
import { isoDateTimeSchema, nameSchema } from './common.ts';

export const INVITATION_STATUSES = ['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const invitationSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  status: z.enum(INVITATION_STATUSES),
  expiresAt: isoDateTimeSchema,
  createdAt: isoDateTimeSchema,
  invitedBy: z.object({ id: z.uuid(), name: z.string() }),
});
export type Invitation = z.infer<typeof invitationSchema>;

export const invitationListResponseSchema = z.object({ items: z.array(invitationSchema) });

export const createInvitationBodySchema = z.object({ email: emailSchema, role: z.enum(MEMBER_ROLES) });
export type CreateInvitationBody = z.infer<typeof createInvitationBodySchema>;

export const createInvitationResponseSchema = z.object({
  invitation: invitationSchema,
  acceptPath: z.string(),
});

export const invitationTokenSchema = z.string().min(20).max(200);
export const tokenParamsSchema = z.object({ token: invitationTokenSchema });

export const invitationLookupResponseSchema = z.object({
  organizationName: z.string(),
  email: z.string(),
  role: z.enum(MEMBER_ROLES),
  status: z.enum(INVITATION_STATUSES),
  accountExists: z.boolean(),
});
export type InvitationLookup = z.infer<typeof invitationLookupResponseSchema>;

export const acceptInvitationBodySchema = z.object({
  token: invitationTokenSchema,
  name: nameSchema(100).optional(),
  password: passwordSchema.optional(),
});
export type AcceptInvitationBody = z.infer<typeof acceptInvitationBodySchema>;

export const acceptInvitationResponseSchema = z.object({ organizationId: z.uuid() });
```

`packages/shared/src/schemas/audit.ts`:
```ts
import { z } from 'zod';
import { isoDateTimeSchema, paginatedSchema } from './common.ts';

export const AUDIT_ACTIONS = {
  USER_SIGNED_UP: 'user.signed_up',
  USER_LOGGED_IN: 'user.logged_in',
  USER_LOGGED_OUT: 'user.logged_out',
  ORGANIZATION_CREATED: 'organization.created',
  SESSION_ORGANIZATION_SWITCHED: 'session.organization_switched',
  DEPARTMENT_CREATED: 'department.created',
  DEPARTMENT_UPDATED: 'department.updated',
  DEPARTMENT_DELETED: 'department.deleted',
  AGENT_CREATED: 'agent.created',
  AGENT_UPDATED: 'agent.updated',
  AGENT_CONFIG_VERSION_CREATED: 'agent.config_version_created',
  AGENT_DELETED: 'agent.deleted',
  INVITATION_CREATED: 'invitation.created',
  INVITATION_REVOKED: 'invitation.revoked',
  INVITATION_ACCEPTED: 'invitation.accepted',
  MEMBER_ROLE_CHANGED: 'member.role_changed',
  MEMBER_REMOVED: 'member.removed',
} as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export const AUDIT_TARGET_TYPES = [
  'organization',
  'user',
  'session',
  'department',
  'agent',
  'agent_config_version',
  'invitation',
  'membership',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const auditLogEntrySchema = z.object({
  id: z.uuid(),
  action: z.string(),
  targetType: z.string(),
  targetId: z.uuid().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  actor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  ip: z.string().nullable(),
  createdAt: isoDateTimeSchema,
});
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>;

export const auditLogListResponseSchema = paginatedSchema(auditLogEntrySchema);
```

`packages/shared/src/schemas/overview.ts`:
```ts
import { z } from 'zod';
import { auditLogEntrySchema } from './audit.ts';

export const overviewResponseSchema = z.object({
  counts: z.object({
    departments: z.number().int().nonnegative(),
    agents: z.number().int().nonnegative(),
    enabledAgents: z.number().int().nonnegative(),
    members: z.number().int().nonnegative(),
    pendingInvitations: z.number().int().nonnegative(),
  }),
  recentActivity: z.array(auditLogEntrySchema),
});
export type Overview = z.infer<typeof overviewResponseSchema>;
```

`packages/shared/src/schemas/index.ts`:
```ts
export * from './agents.ts';
export * from './audit.ts';
export * from './auth.ts';
export * from './common.ts';
export * from './departments.ts';
export * from './invitations.ts';
export * from './members.ts';
export * from './overview.ts';
```

- [ ] **Step 4: Implement the config diff**

`packages/shared/src/diff.ts`:
```ts
import type { AgentConfigInput } from './schemas/agents.ts';

export const DIFFABLE_CONFIG_FIELDS = [
  'provider',
  'model',
  'systemInstructions',
  'capabilities',
  'maxTokensPerRun',
  'dailyCostLimitUsd',
] as const;
export type DiffableConfigField = (typeof DIFFABLE_CONFIG_FIELDS)[number];
export type DiffableConfig = Pick<AgentConfigInput, DiffableConfigField>;

export interface ConfigFieldChange {
  field: DiffableConfigField;
  label: string;
  before: string;
  after: string;
}

const FIELD_LABELS: Record<DiffableConfigField, string> = {
  provider: 'Provider',
  model: 'Model',
  systemInstructions: 'System instructions',
  capabilities: 'Capabilities',
  maxTokensPerRun: 'Max tokens per run',
  dailyCostLimitUsd: 'Daily cost limit (USD)',
};

function display(field: DiffableConfigField, value: DiffableConfig[DiffableConfigField]): string {
  if (value === null) return 'Not set';
  if (Array.isArray(value)) return value.length === 0 ? 'None' : value.join(', ');
  // "25" and "25.00" are the same limit; the API stores and returns two decimals.
  if (field === 'dailyCostLimitUsd') return Number(value).toFixed(2);
  return String(value);
}

export function diffAgentConfig(before: DiffableConfig, after: DiffableConfig): ConfigFieldChange[] {
  return DIFFABLE_CONFIG_FIELDS.flatMap((field) => {
    const previous = display(field, before[field]);
    const next = display(field, after[field]);
    return previous === next ? [] : [{ field, label: FIELD_LABELS[field], before: previous, after: next }];
  });
}
```

`packages/shared/src/index.ts` (replace):
```ts
export * from './agents.ts';
export * from './departments.ts';
export * from './diff.ts';
export * from './roles.ts';
export * from './schemas/index.ts';
```

- [ ] **Step 5: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/shared test && pnpm --filter @aico/shared typecheck && pnpm --filter @aico/shared lint`
Expected: 5 test files pass (all tests green); typecheck and lint exit 0.

- [ ] **Step 6: Commit**

```bash
git add packages/shared
git commit -m "feat(shared): add Zod API contract and agent config diff

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Database package — embedded Postgres, Prisma schema, integrity migration

**Files:**
- Create: `packages/database/package.json`, `tsconfig.json`, `vitest.config.ts`, `prisma.config.ts`, `prisma/schema.prisma`
- Create: `packages/database/scripts/db-start.ts`
- Create: `packages/database/src/index.ts`, `packages/database/src/testing.ts`
- Create (generated, then edited): `packages/database/prisma/migrations/<ts>_init/migration.sql`, `packages/database/prisma/migrations/<ts>_integrity_constraints/migration.sql`
- Test: `packages/database/test/global-setup.ts`, `packages/database/src/integrity.test.ts`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces:
  - `@aico/database`: `createPrismaClient(connectionString: string): PrismaClient`, re-exports everything from the generated client (`PrismaClient`, `Prisma` namespace incl. `Prisma.TransactionClient`, `Prisma.PrismaClientKnownRequestError`, `Prisma.Decimal`, enums `MemberRole`, `AgentRole`, `ModelProvider`, model types `User`, `Organization`, `Membership`, `Session`, `Invitation`, `Department`, `Agent`, `AgentConfigVersion`, `AuditLog`).
  - `@aico/database/testing`: `TEST_DATABASE_URL: string`, `E2E_DATABASE_URL: string`, `resetDatabase(url: string): Promise<void>` (drops and recreates schema `public`, runs `prisma migrate deploy`).
  - Scripts: `db:start` (foreground embedded Postgres, creates `ai_company`, `ai_company_test`, `ai_company_e2e`), `generate`, `db:migrate`, `db:deploy`.
  - DB guarantees: `AuditLog` rejects UPDATE/DELETE; `User.email` must be lowercase; a department cannot be its own parent; `(agentId, version)` unique; `(organizationId, parentDepartmentId, name)` unique for non-null parents.

- [ ] **Step 1: Create package files**

`packages/database/package.json`:
```json
{
  "name": "@aico/database",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./testing": "./src/testing.ts"
  },
  "scripts": {
    "db:start": "tsx scripts/db-start.ts",
    "generate": "prisma generate",
    "db:migrate": "prisma migrate dev",
    "db:deploy": "prisma migrate deploy",
    "typecheck": "tsc -p tsconfig.json",
    "lint": "eslint .",
    "test": "vitest run"
  },
  "dependencies": {
    "@prisma/adapter-pg": "7.10.0",
    "@prisma/client": "7.10.0",
    "pg": "8.23.1"
  },
  "devDependencies": {
    "@aico/config": "workspace:*",
    "@types/node": "24.19.1",
    "@types/pg": "8.23.1",
    "embedded-postgres": "17.10.0-beta.17",
    "prisma": "7.10.0",
    "tsx": "4.23.15",
    "vitest": "5.0.3"
  },
  "optionalDependencies": {
    "@embedded-postgres/linux-x64": "17.10.0-beta.17"
  }
}
```

`packages/database/tsconfig.json`:
```json
{ "extends": "@aico/config/tsconfig.base.json", "include": ["src", "scripts", "test", "prisma.config.ts"] }
```

`packages/database/prisma.config.ts`:
```ts
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company',
  },
});
```

`packages/database/vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { globalSetup: ['./test/global-setup.ts'], testTimeout: 20_000, hookTimeout: 120_000 },
});
```

- [ ] **Step 2: Write the embedded Postgres runner**

`packages/database/scripts/db-start.ts`:
```ts
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dataDir = path.join(repoRoot, '.data', 'pg');
const port = Number(process.env.PGPORT ?? 54329);
const DATABASES = ['ai_company', 'ai_company_test', 'ai_company_e2e'] as const;
const credentials = { host: '127.0.0.1', port, user: 'postgres', password: 'postgres' };

async function canConnect(): Promise<boolean> {
  const client = new pg.Client({ ...credentials, database: 'postgres' });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

async function ensureDatabases(): Promise<void> {
  const client = new pg.Client({ ...credentials, database: 'postgres' });
  await client.connect();
  for (const name of DATABASES) {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (existing.rowCount === 0) await client.query(`CREATE DATABASE "${name}"`);
  }
  await client.end();
}

if (await canConnect()) {
  await ensureDatabases();
  console.log(`PostgreSQL is already running on port ${port}.`);
  process.exit(0);
}

mkdirSync(path.dirname(dataDir), { recursive: true });
const server = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: credentials.user,
  password: credentials.password,
  port,
  persistent: true,
});

if (!existsSync(path.join(dataDir, 'PG_VERSION'))) await server.initialise();
await server.start();
await ensureDatabases();
console.log(
  `PostgreSQL ready at postgresql://postgres:postgres@127.0.0.1:${port} (databases: ${DATABASES.join(', ')}). Press Ctrl+C to stop.`,
);

let stopping = false;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  await server.stop();
  process.exit(0);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
setInterval(() => undefined, 2 ** 30);
```

Run: `pnpm install` then, in a **separate terminal**, `pnpm db:start`
Expected: the line `PostgreSQL ready at postgresql://postgres:postgres@127.0.0.1:54329 (databases: ai_company, ai_company_test, ai_company_e2e).` Leave it running.

- [ ] **Step 3: Write the Prisma schema**

`packages/database/prisma/schema.prisma`:
```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

enum MemberRole {
  OWNER
  ADMIN
  VIEWER
}

enum AgentRole {
  CEO
  BUSINESS_ANALYST
  PRODUCT_MANAGER
  UI_UX
  ENGINEERING_LEAD
  FRONTEND
  BACKEND
  SECURITY
  QA
}

enum ModelProvider {
  anthropic
}

model Organization {
  id             String               @id @default(uuid(7)) @db.Uuid
  name           String
  slug           String               @unique
  createdAt      DateTime             @default(now()) @db.Timestamptz(3)
  updatedAt      DateTime             @updatedAt @db.Timestamptz(3)
  memberships    Membership[]
  sessions       Session[]
  invitations    Invitation[]
  departments    Department[]
  agents         Agent[]
  configVersions AgentConfigVersion[]
  auditLogs      AuditLog[]
}

model User {
  id                    String               @id @default(uuid(7)) @db.Uuid
  email                 String               @unique
  name                  String
  passwordHash          String
  createdAt             DateTime             @default(now()) @db.Timestamptz(3)
  updatedAt             DateTime             @updatedAt @db.Timestamptz(3)
  memberships           Membership[]
  sessions              Session[]
  invitationsSent       Invitation[]         @relation("InvitationInvitedBy")
  invitationsAccepted   Invitation[]         @relation("InvitationAcceptedBy")
  configVersionsCreated AgentConfigVersion[]
  auditLogs             AuditLog[]
}

model Membership {
  id             String       @id @default(uuid(7)) @db.Uuid
  organizationId String       @db.Uuid
  userId         String       @db.Uuid
  role           MemberRole
  createdAt      DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt      DateTime     @updatedAt @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  user           User         @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, organizationId])
  @@index([organizationId, role])
}

model Session {
  id                   String        @id @default(uuid(7)) @db.Uuid
  tokenHash            String        @unique
  userId               String        @db.Uuid
  activeOrganizationId String?       @db.Uuid
  expiresAt            DateTime      @db.Timestamptz(3)
  revokedAt            DateTime?     @db.Timestamptz(3)
  lastUsedAt           DateTime      @default(now()) @db.Timestamptz(3)
  createdAt            DateTime      @default(now()) @db.Timestamptz(3)
  user                 User          @relation(fields: [userId], references: [id], onDelete: Cascade)
  activeOrganization   Organization? @relation(fields: [activeOrganizationId], references: [id], onDelete: SetNull)

  @@index([userId])
}

model Invitation {
  id             String       @id @default(uuid(7)) @db.Uuid
  organizationId String       @db.Uuid
  email          String
  role           MemberRole
  tokenHash      String       @unique
  invitedById    String       @db.Uuid
  acceptedById   String?      @db.Uuid
  expiresAt      DateTime     @db.Timestamptz(3)
  acceptedAt     DateTime?    @db.Timestamptz(3)
  revokedAt      DateTime?    @db.Timestamptz(3)
  createdAt      DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt      DateTime     @updatedAt @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  invitedBy      User         @relation("InvitationInvitedBy", fields: [invitedById], references: [id], onDelete: Restrict)
  acceptedBy     User?        @relation("InvitationAcceptedBy", fields: [acceptedById], references: [id], onDelete: Restrict)

  @@index([organizationId, createdAt])
  @@index([organizationId, email])
}

model Department {
  id                 String       @id @default(uuid(7)) @db.Uuid
  organizationId     String       @db.Uuid
  name               String
  description        String?
  parentDepartmentId String?      @db.Uuid
  createdAt          DateTime     @default(now()) @db.Timestamptz(3)
  updatedAt          DateTime     @updatedAt @db.Timestamptz(3)
  organization       Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  parent             Department?  @relation("DepartmentTree", fields: [parentDepartmentId], references: [id], onDelete: Restrict)
  children           Department[] @relation("DepartmentTree")
  agents             Agent[]

  @@unique([organizationId, parentDepartmentId, name])
  @@index([organizationId])
}

model Agent {
  id                     String               @id @default(uuid(7)) @db.Uuid
  organizationId         String               @db.Uuid
  departmentId           String               @db.Uuid
  name                   String
  role                   AgentRole
  enabled                Boolean              @default(true)
  currentConfigVersionId String?              @unique @db.Uuid
  createdAt              DateTime             @default(now()) @db.Timestamptz(3)
  updatedAt              DateTime             @updatedAt @db.Timestamptz(3)
  organization           Organization         @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  department             Department           @relation(fields: [departmentId], references: [id], onDelete: Restrict)
  configVersions         AgentConfigVersion[] @relation("AgentConfigVersions")
  currentConfigVersion   AgentConfigVersion?  @relation("AgentCurrentConfig", fields: [currentConfigVersionId], references: [id], onDelete: NoAction, onUpdate: NoAction)

  @@index([organizationId, departmentId])
  @@index([organizationId, role])
}

model AgentConfigVersion {
  id                 String        @id @default(uuid(7)) @db.Uuid
  agentId            String        @db.Uuid
  organizationId     String        @db.Uuid
  version            Int
  provider           ModelProvider
  model              String
  systemInstructions String
  capabilities       String[]
  maxTokensPerRun    Int?
  dailyCostLimitUsd  Decimal?      @db.Decimal(10, 2)
  createdById        String        @db.Uuid
  createdAt          DateTime      @default(now()) @db.Timestamptz(3)
  agent              Agent         @relation("AgentConfigVersions", fields: [agentId], references: [id], onDelete: Cascade)
  currentFor         Agent?        @relation("AgentCurrentConfig")
  organization       Organization  @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  createdBy          User          @relation(fields: [createdById], references: [id], onDelete: Restrict)

  @@unique([agentId, version])
  @@index([organizationId])
}

model AuditLog {
  id             String       @id @default(uuid(7)) @db.Uuid
  organizationId String       @db.Uuid
  actorUserId    String?      @db.Uuid
  action         String
  targetType     String
  targetId       String?      @db.Uuid
  metadata       Json         @default("{}")
  ip             String?
  createdAt      DateTime     @default(now()) @db.Timestamptz(3)
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Restrict)
  actor          User?        @relation(fields: [actorUserId], references: [id], onDelete: Restrict)

  @@index([organizationId, id])
}
```

Note: UUIDv7 IDs are time-ordered, so `ORDER BY id DESC` gives newest-first for cursor pagination.

- [ ] **Step 4: Generate the initial migration and client**

Run: `pnpm --filter @aico/database exec prisma migrate dev --name init && pnpm db:generate`
Expected: `Your database is now in sync with your schema.` and `✔ Generated Prisma Client (7.10.0) to ./src/generated/prisma`.

- [ ] **Step 5: Create the integrity migration**

Run: `pnpm --filter @aico/database exec prisma migrate dev --create-only --name integrity_constraints`
Expected: a new empty `prisma/migrations/<timestamp>_integrity_constraints/migration.sql`.

Replace that file's contents with:
```sql
-- Audit log is append-only: reject row-level UPDATE and DELETE.
CREATE FUNCTION audit_log_reject_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only (% rejected)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER audit_log_append_only
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION audit_log_reject_mutation();

-- Emails are stored normalised (the API lowercases them before writing).
ALTER TABLE "User" ADD CONSTRAINT "User_email_lowercase" CHECK ("email" = lower("email"));
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_email_lowercase" CHECK ("email" = lower("email"));

-- A department cannot be its own parent (deeper cycles are rejected by the API).
ALTER TABLE "Department" ADD CONSTRAINT "Department_not_own_parent" CHECK ("parentDepartmentId" IS NULL OR "parentDepartmentId" <> "id");
```

Run: `pnpm --filter @aico/database exec prisma migrate dev && pnpm --filter @aico/database exec prisma migrate dev`
Expected: first run applies `integrity_constraints`; second run prints `Already in sync, no schema change or pending migration was found.` (confirms Prisma does not try to drop the trigger or CHECK constraints). If the second run instead proposes a new migration, stop and report — do not accept a migration that drops these objects.

- [ ] **Step 6: Write the client factory and test helpers**

`packages/database/src/index.ts`:
```ts
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export * from './generated/prisma/client.ts';

export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
```

`packages/database/src/testing.ts`:
```ts
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company_test';
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company_e2e';

export async function resetDatabase(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Cannot connect to the test database (${new URL(url).pathname.slice(1)}). Start PostgreSQL with "pnpm db:start" in another terminal.`,
      { cause: error },
    );
  }
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: packageDir,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
```

`packages/database/test/global-setup.ts`:
```ts
import { resetDatabase, TEST_DATABASE_URL } from '../src/testing.ts';

export default async function setup(): Promise<void> {
  await resetDatabase(TEST_DATABASE_URL);
}
```

- [ ] **Step 7: Write the integrity tests**

`packages/database/src/integrity.test.ts`:
```ts
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());

async function createOrgAndUser() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({
    data: { email: `user-${suffix}@example.com`, name: 'User', passwordHash: 'x' },
  });
  return { organization, user };
}

describe('database integrity', () => {
  it('rejects updates and deletes on AuditLog', async () => {
    const { organization } = await createOrgAndUser();
    const entry = await prisma.auditLog.create({
      data: { organizationId: organization.id, action: 'test', targetType: 'organization' },
    });
    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'x' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
  });

  it('rejects non-lowercase user emails', async () => {
    await expect(
      prisma.user.create({ data: { email: `Upper-${randomUUID()}@Example.com`, name: 'U', passwordHash: 'x' } }),
    ).rejects.toThrow(/User_email_lowercase/);
  });

  it('rejects a department that is its own parent', async () => {
    const { organization } = await createOrgAndUser();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'A' } });
    await expect(
      prisma.department.update({ where: { id: department.id }, data: { parentDepartmentId: department.id } }),
    ).rejects.toThrow(/Department_not_own_parent/);
  });

  it('enforces unique version numbers per agent', async () => {
    const { organization, user } = await createOrgAndUser();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
    const agent = await prisma.agent.create({
      data: { organizationId: organization.id, departmentId: department.id, name: 'CEO', role: 'CEO' },
    });
    const version = {
      agentId: agent.id,
      organizationId: organization.id,
      version: 1,
      provider: 'anthropic' as const,
      model: 'claude-sonnet-5-5',
      systemInstructions: 'x',
      capabilities: [],
      createdById: user.id,
    };
    await prisma.agentConfigVersion.create({ data: version });
    await expect(prisma.agentConfigVersion.create({ data: version })).rejects.toMatchObject({ code: 'P2002' });
  });
});
```

- [ ] **Step 8: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/database test && pnpm --filter @aico/database typecheck && pnpm --filter @aico/database lint`
Expected: 4 tests pass; typecheck and lint exit 0. If the P2002 assertion fails because the driver adapter reports the error differently, print the caught error, adjust the assertion to the actual shape (it must still assert a unique-constraint failure), and record the shape in the commit message — Task 4's error mapping depends on it.

- [ ] **Step 9: Commit**

```bash
git add packages/database pnpm-lock.yaml
git commit -m "feat(database): add Prisma schema, integrity constraints and embedded Postgres runner

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 4: API foundation — env, app factory, errors, CSRF, audit writer, health

**Files:**
- Create: `apps/api/package.json`, `tsconfig.json`, `tsup.config.ts`, `vitest.config.ts`
- Create: `apps/api/src/env.ts`, `src/app.ts`, `src/server.ts`
- Create: `apps/api/src/lib/errors.ts`, `lib/prisma-errors.ts`, `lib/error-handler.ts`, `lib/pagination.ts`, `lib/audit.ts`
- Create: `apps/api/src/plugins/csrf.ts`
- Create: `apps/api/src/modules/health/routes.ts`
- Create: `apps/api/test/global-setup.ts`, `apps/api/test/helpers.ts`
- Test: `apps/api/src/app.test.ts`, `apps/api/src/env.test.ts`, `apps/api/src/lib/pagination.test.ts`

**Interfaces:**
- Consumes: `@aico/shared` (`ErrorCode`, `ErrorResponse`, `CLIENT_HEADER_NAME`, `CLIENT_HEADER_VALUE`, `AuditAction`, `AuditTargetType`, `AuditLogEntry`), `@aico/database` (`PrismaClient`, `Prisma`, `createPrismaClient`), `@aico/database/testing` (`TEST_DATABASE_URL`, `resetDatabase`).
- Produces:
  - `loadEnv(source?: NodeJS.ProcessEnv | Record<string, string | undefined>): Env`; `type Env` with `NODE_ENV, DATABASE_URL, WEB_ORIGIN, API_PORT, API_HOST, SESSION_COOKIE_NAME, TRUST_PROXY, AUTH_RATE_LIMIT_MAX, LOG_LEVEL`
  - `buildApp(deps: AppDependencies): Promise<FastifyInstance>`; `interface AppDependencies { prisma: PrismaClient; env: Env }`; `app.deps` decoration
  - `class AppError(statusCode, code, message, details?)`; helpers `unauthenticated(msg?)`, `forbidden(msg?)`, `notFound(resource?)`, `conflict(msg, details?)`, `badRequest(msg, details?)`
  - `isUniqueConstraintError(error: unknown): boolean`
  - `toPage<T extends { id: string }>(rows: T[], limit: number): { items: T[]; nextCursor: string | null }` (caller fetches `limit + 1` rows)
  - `recordAudit(db: Prisma.TransactionClient, entry: AuditEntryInput): Promise<void>`, `auditActorInclude`, `toAuditLogEntry(row: AuditRowWithActor): AuditLogEntry`
  - Test helpers: `testPrisma`, `testEnv(overrides?)`, `createTestApp(overrides?)`, `CLIENT_HEADERS`, `uniqueEmail(label?)`, `TEST_PASSWORD`
  - Route registration hook inside `buildApp`: the `/api/v1` scope registers `healthRoutes`; later tasks add their route plugins to the same `routes` array in `app.ts`.

- [ ] **Step 1: Add the client header constants to `@aico/shared`**

Append to `packages/shared/src/schemas/common.ts`:
```ts
/** Every mutating request from the web app carries this header; the API rejects mutations without it. */
export const CLIENT_HEADER_NAME = 'x-requested-with';
export const CLIENT_HEADER_VALUE = 'ai-company-web';
```

- [ ] **Step 2: Create the API package**

`apps/api/package.json`:
```json
{
  "name": "@aico/api",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "build": "tsup",
    "start": "node dist/server.js",
    "db:seed": "tsx scripts/seed.ts",
    "typecheck": "tsc -p tsconfig.json",
    "lint": "eslint .",
    "test": "vitest run"
  },
  "dependencies": {
    "@aico/database": "workspace:*",
    "@aico/shared": "workspace:*",
    "@fastify/cookie": "11.1.3",
    "@fastify/cors": "11.3.1",
    "@fastify/helmet": "13.1.2",
    "@fastify/rate-limit": "11.2.1",
    "@node-rs/argon2": "2.2.2",
    "@prisma/adapter-pg": "7.10.0",
    "@prisma/client": "7.10.0",
    "fastify": "5.12.5",
    "fastify-type-provider-zod": "7.0.0",
    "pg": "8.23.1",
    "zod": "4.6.5"
  },
  "devDependencies": {
    "@aico/config": "workspace:*",
    "@types/node": "24.19.1",
    "tsup": "8.5.1",
    "tsx": "4.23.15",
    "vitest": "5.0.3"
  }
}
```
(`@prisma/client`, `@prisma/adapter-pg` and `pg` are listed here because tsup bundles `@aico/database` source into `dist/server.js`, which then imports those packages at runtime from `apps/api/node_modules`.)

`apps/api/tsconfig.json`:
```json
{ "extends": "@aico/config/tsconfig.base.json", "include": ["src", "test", "scripts", "tsup.config.ts", "vitest.config.ts"] }
```

`apps/api/tsup.config.ts`:
```ts
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  noExternal: [/^@aico\//],
});
```

`apps/api/vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { globalSetup: ['./test/global-setup.ts'], testTimeout: 30_000, hookTimeout: 120_000 },
});
```

Run: `pnpm install`
Expected: completes without ignored-build errors.

- [ ] **Step 3: Write failing tests for env, pagination and the app shell**

`apps/api/src/env.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.ts';

const minimal = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', WEB_ORIGIN: 'http://localhost:3000' };

describe('loadEnv', () => {
  it('applies defaults', () => {
    const env = loadEnv(minimal);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      API_PORT: 4000,
      SESSION_COOKIE_NAME: 'aico_session',
      TRUST_PROXY: false,
      AUTH_RATE_LIMIT_MAX: 10,
    });
  });

  it('parses booleans and numbers from strings', () => {
    const env = loadEnv({ ...minimal, TRUST_PROXY: 'true', API_PORT: '4100' });
    expect(env.TRUST_PROXY).toBe(true);
    expect(env.API_PORT).toBe(4100);
  });

  it('fails with a readable message when required values are missing', () => {
    expect(() => loadEnv({})).toThrow(/Invalid environment configuration[\s\S]*DATABASE_URL/);
  });
});
```

`apps/api/src/lib/pagination.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { toPage } from './pagination.ts';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `id-${i}` }));

describe('toPage', () => {
  it('returns all rows and no cursor when there is no extra row', () => {
    expect(toPage(rows(2), 2)).toEqual({ items: rows(2), nextCursor: null });
  });

  it('drops the extra row and points the cursor at the last returned item', () => {
    expect(toPage(rows(3), 2)).toEqual({ items: rows(2), nextCursor: 'id-1' });
  });
});
```

`apps/api/src/app.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema } from '@aico/shared';
import { CLIENT_HEADERS, createTestApp, WEB_ORIGIN } from '../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

describe('app shell', () => {
  it('reports healthy when the database is reachable', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', database: 'ok' });
  });

  it('returns the standard error body for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    expect(res.statusCode).toBe(404);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('NOT_FOUND');
  });

  it('rejects mutations without the client header', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/v1/does-not-exist' });
    expect(res.statusCode).toBe(403);
    expect(errorResponseSchema.parse(res.json()).error.code).toBe('CSRF_REJECTED');
  });

  it('rejects mutations from a foreign Origin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/does-not-exist',
      headers: { ...CLIENT_HEADERS, origin: 'https://evil.example' },
    });
    expect(res.statusCode).toBe(403);
  });

  it('allows mutations from the web origin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/does-not-exist',
      headers: { ...CLIENT_HEADERS, origin: WEB_ORIGIN },
    });
    expect(res.statusCode).toBe(404);
  });

  it('sets security headers', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});
```

- [ ] **Step 4: Run tests to verify they fail**

Run: `pnpm --filter @aico/api test`
Expected: FAIL — modules `./env.ts`, `./pagination.ts`, `../test/helpers.ts` not found.

- [ ] **Step 5: Implement env, errors and pagination**

`apps/api/src/env.ts`:
```ts
import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((value) => value === 'true');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1),
  WEB_ORIGIN: z.url(),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  API_HOST: z.string().min(1).default('127.0.0.1'),
  SESSION_COOKIE_NAME: z
    .string()
    .regex(/^[a-z_]+$/)
    .default('aico_session'),
  TRUST_PROXY: booleanString.default(false),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});
export type Env = z.output<typeof envSchema>;

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
```

`apps/api/src/lib/errors.ts`:
```ts
import type { ErrorCode } from '@aico/shared';

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(statusCode: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const unauthenticated = (message = 'Sign in to continue.') => new AppError(401, 'UNAUTHENTICATED', message);
export const forbidden = (message = 'You do not have permission to perform this action.') =>
  new AppError(403, 'FORBIDDEN', message);
export const notFound = (resource = 'Resource') => new AppError(404, 'NOT_FOUND', `${resource} not found.`);
export const conflict = (message: string, details?: unknown) => new AppError(409, 'CONFLICT', message, details);
export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'VALIDATION_FAILED', message, details);
```

`apps/api/src/lib/prisma-errors.ts`:
```ts
import { Prisma } from '@aico/database';

export function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}
```

`apps/api/src/lib/pagination.ts`:
```ts
/** Callers query `limit + 1` rows; the extra row only signals that another page exists. */
export function toPage<T extends { id: string }>(rows: T[], limit: number): { items: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { items: rows, nextCursor: null };
  const items = rows.slice(0, limit);
  return { items, nextCursor: items.at(-1)?.id ?? null };
}
```

`apps/api/src/lib/audit.ts`:
```ts
import type { AuditLog, Prisma } from '@aico/database';
import type { AuditAction, AuditLogEntry, AuditTargetType } from '@aico/shared';

export interface AuditEntryInput {
  organizationId: string;
  actorUserId: string | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string | null;
  metadata?: Prisma.InputJsonObject;
  ip?: string | null;
}

export async function recordAudit(db: Prisma.TransactionClient, entry: AuditEntryInput): Promise<void> {
  await db.auditLog.create({
    data: {
      organizationId: entry.organizationId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
    },
  });
}

export const auditActorInclude = { actor: { select: { id: true, name: true } } } as const;
export type AuditRowWithActor = AuditLog & { actor: { id: string; name: string } | null };

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toAuditLogEntry(row: AuditRowWithActor): AuditLogEntry {
  return {
    id: row.id,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: isJsonObject(row.metadata) ? row.metadata : {},
    actor: row.actor,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
  };
}
```

- [ ] **Step 6: Implement error handling, CSRF and health**

`apps/api/src/lib/error-handler.ts`:
```ts
import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import type { ErrorCode, ErrorResponse } from '@aico/shared';
import { AppError } from './errors.ts';
import { isUniqueConstraintError } from './prisma-errors.ts';

function errorBody(code: ErrorCode, message: string, details?: unknown): ErrorResponse {
  return { error: { code, message, ...(details === undefined ? {} : { details }) } };
}

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(errorBody('NOT_FOUND', `Route ${request.method} ${request.url} not found.`)),
  );

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      const issues = error.validation.map((issue) => ({ path: issue.instancePath, message: issue.message }));
      return reply.status(400).send(errorBody('VALIDATION_FAILED', 'Request validation failed.', issues));
    }
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(errorBody(error.code, error.message, error.details));
    }
    if (isUniqueConstraintError(error)) {
      return reply.status(409).send(errorBody('CONFLICT', 'A record with these values already exists.'));
    }
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.status(error.statusCode).send(errorBody('VALIDATION_FAILED', error.message));
    }
    request.log.error({ err: error }, 'Unhandled error');
    return reply.status(500).send(errorBody('INTERNAL', 'Something went wrong. Try again later.'));
  });
}
```

`apps/api/src/plugins/csrf.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { AppError } from '../lib/errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function registerCsrfProtection(app: FastifyInstance, webOrigin: string): void {
  const allowedOrigin = new URL(webOrigin).origin;
  app.addHook('onRequest', async (request) => {
    if (SAFE_METHODS.has(request.method)) return;
    if (request.headers[CLIENT_HEADER_NAME] !== CLIENT_HEADER_VALUE) {
      throw new AppError(403, 'CSRF_REJECTED', 'Missing client header.');
    }
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== allowedOrigin) {
      throw new AppError(403, 'CSRF_REJECTED', 'Request origin is not allowed.');
    }
  });
}
```

`apps/api/src/modules/health/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

const healthSchema = z.object({ status: z.enum(['ok', 'degraded']), database: z.enum(['ok', 'unreachable']) });

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/health', { schema: { response: { 200: healthSchema, 503: healthSchema } } }, async (request, reply) => {
    try {
      await app.deps.prisma.$queryRaw`SELECT 1`;
      return { status: 'ok' as const, database: 'ok' as const };
    } catch (error) {
      request.log.warn({ err: error }, 'Database health check failed');
      return reply.status(503).send({ status: 'degraded', database: 'unreachable' });
    }
  });
};
```

- [ ] **Step 7: Implement the app factory and server entry**

`apps/api/src/app.ts`:
```ts
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler, type FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { PrismaClient } from '@aico/database';
import type { Env } from './env.ts';
import { registerErrorHandling } from './lib/error-handler.ts';
import { AppError } from './lib/errors.ts';
import { healthRoutes } from './modules/health/routes.ts';
import { registerCsrfProtection } from './plugins/csrf.ts';

export interface AppDependencies {
  prisma: PrismaClient;
  env: Env;
}

declare module 'fastify' {
  interface FastifyInstance {
    deps: AppDependencies;
  }
}

const routes: { plugin: FastifyPluginAsyncZod; prefix: string }[] = [{ plugin: healthRoutes, prefix: '' }];

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.env.LOG_LEVEL,
      redact: {
        paths: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
        censor: '[redacted]',
      },
    },
    trustProxy: deps.env.TRUST_PROXY,
    bodyLimit: 256 * 1024,
  });

  app.decorate('deps', deps);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  await app.register(helmet);
  await app.register(cors, { origin: [new URL(deps.env.WEB_ORIGIN).origin], credentials: true });
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_request, context) =>
      new AppError(429, 'RATE_LIMITED', `Too many attempts. Try again in ${context.after}.`),
  });
  registerCsrfProtection(app, deps.env.WEB_ORIGIN);

  await app.register(
    async (api) => {
      for (const route of routes) await api.register(route.plugin, { prefix: route.prefix });
    },
    { prefix: '/api/v1' },
  );

  return app;
}
```

`apps/api/src/server.ts`:
```ts
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { buildApp } from './app.ts';
import { loadEnv } from './env.ts';

// Local development convenience: load the repo-root .env without overriding variables already set.
const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const env = loadEnv();
const prisma = createPrismaClient(env.DATABASE_URL);
const app = await buildApp({ prisma, env });

async function shutdown(signal: string): Promise<void> {
  app.log.info({ signal }, 'Shutting down');
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: env.API_PORT, host: env.API_HOST });
```

- [ ] **Step 8: Implement the test harness**

`apps/api/test/global-setup.ts`:
```ts
import { resetDatabase, TEST_DATABASE_URL } from '@aico/database/testing';

export default async function setup(): Promise<void> {
  await resetDatabase(TEST_DATABASE_URL);
}
```

`apps/api/test/helpers.ts`:
```ts
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { buildApp } from '../src/app.ts';
import { type Env, loadEnv } from '../src/env.ts';

export const testPrisma = createPrismaClient(TEST_DATABASE_URL);
export const WEB_ORIGIN = 'http://localhost:3000';
export const TEST_PASSWORD = 'correct horse battery staple';
export const CLIENT_HEADERS = { [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE };

export function testEnv(overrides: Record<string, string> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    WEB_ORIGIN,
    LOG_LEVEL: 'silent',
    AUTH_RATE_LIMIT_MAX: '1000',
    ...overrides,
  });
}

export async function createTestApp(overrides: Record<string, string> = {}): Promise<FastifyInstance> {
  const app = await buildApp({ prisma: testPrisma, env: testEnv(overrides) });
  await app.ready();
  return app;
}

export function uniqueEmail(label = 'user'): string {
  return `${label}-${randomUUID()}@example.com`;
}
```

- [ ] **Step 9: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/api test && pnpm --filter @aico/api typecheck && pnpm --filter @aico/api lint`
Expected: 3 test files pass (11 tests); typecheck and lint exit 0.

- [ ] **Step 10: Commit**

```bash
git add apps/api packages/shared pnpm-lock.yaml
git commit -m "feat(api): add Fastify app factory with error handling, CSRF guard and health check

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Authentication — passwords, sessions, signup, login, logout, me, organization switch

**Files:**
- Create: `apps/api/src/modules/auth/password.ts`, `tokens.ts`, `session-service.ts`, `signup-service.ts`, `login-service.ts`, `cookies.ts`, `routes.ts`
- Create: `apps/api/src/plugins/auth.ts`
- Modify: `apps/api/src/app.ts` (register auth hook + routes)
- Modify: `apps/api/test/helpers.ts` (add `signUp`, `sessionCookie`, `authed`, `createMemberSession`)
- Test: `apps/api/src/modules/auth/tokens.test.ts`, `password.test.ts`, `auth.test.ts`

**Interfaces:**
- Consumes: Task 4 (`AppError`, `unauthenticated`, `forbidden`, `notFound`, `conflict`, `recordAudit`, `isUniqueConstraintError`, `app.deps`), `@aico/shared` (`signupBodySchema`, `loginBodySchema`, `switchOrganizationBodySchema`, `meResponseSchema`, `Me`, `MembershipSummary`, `MemberRole`, `hasAtLeastRole`, `DEFAULT_DEPARTMENT_TREE`, `DepartmentTemplate`, `AUDIT_ACTIONS`).
- Produces:
  - `hashPassword(password): Promise<string>`, `verifyPassword(hash, password): Promise<boolean>`, `burnPasswordCheck(password): Promise<void>`
  - `generateToken(): string`, `hashToken(token): string`
  - `SESSION_TTL_MS`, `SESSION_REFRESH_INTERVAL_MS`, `SESSION_COOKIE_MAX_AGE_SECONDS`; `createSession(db: Prisma.TransactionClient, userId, activeOrganizationId: string | null, now?): Promise<{ token: string; sessionId: string }>`; `interface ResolvedSession { sessionId; user: { id; email; name }; activeMembership: MembershipSummary | null; memberships: MembershipSummary[] }`; `resolveSession(db: PrismaClient, token, now?): Promise<ResolvedSession | null>`; `revokeSession(db, sessionId): Promise<void>`; `toMe(session: ResolvedSession): Me`
  - `provisionOrganization(tx, { name, ownerUserId, ip }): Promise<{ id: string }>` (org + OWNER membership + default departments + `organization.created` audit); `slugify(name): string`
  - `signUp(prisma, body: SignupBody, ip): Promise<{ token: string }>`; `logIn(prisma, body: LoginBody, ip): Promise<{ token: string } | null>`
  - `setSessionCookie(reply, env, token)`, `clearSessionCookie(reply, env)`
  - `registerAuth(app)` — `request.auth: ResolvedSession | null`; `requireUser(request): ResolvedSession`; `interface OrgContext { userId; organizationId; role: MemberRole; sessionId }`; `requireOrg(request, minimumRole?: MemberRole): OrgContext`
  - Routes: `POST /auth/signup` (201 `Me`), `POST /auth/login` (200 `Me`), `POST /auth/logout` (204), `GET /auth/me` (200 `Me`), `POST /auth/switch-organization` (200 `Me`)
  - Test helpers: `interface TestSession { cookie: string; userId: string; organizationId: string; email: string }`, `signUp(app, input?)`, `sessionCookie(response)`, `authed(cookie)`, `createMemberSession(app, organizationId, role)`

- [ ] **Step 1: Write failing unit tests for tokens and passwords**

`apps/api/src/modules/auth/tokens.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { generateToken, hashToken } from './tokens.ts';

describe('tokens', () => {
  it('generates distinct 43-character base64url tokens', () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  it('hashes deterministically to 64 hex characters', () => {
    expect(hashToken('abc')).toBe(hashToken('abc'));
    expect(hashToken('abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken('abc')).not.toBe(hashToken('abd'));
  });
});
```

`apps/api/src/modules/auth/password.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password.ts';

describe('password hashing', () => {
  it('produces an argon2id hash that verifies only the original password', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'correct horse battery staple')).toBe(true);
    expect(await verifyPassword(hash, 'wrong password!!')).toBe(false);
  });

  it('returns false for a malformed hash instead of throwing', async () => {
    expect(await verifyPassword('not-a-hash', 'anything')).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `pnpm --filter @aico/api exec vitest run src/modules/auth`
Expected: FAIL — `./tokens.ts` and `./password.ts` not found.

- [ ] **Step 3: Implement tokens and passwords**

`apps/api/src/modules/auth/tokens.ts`:
```ts
import { createHash, randomBytes } from 'node:crypto';

export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
```

`apps/api/src/modules/auth/password.ts`:
```ts
import { hash, verify } from '@node-rs/argon2';

// @node-rs/argon2 defaults to argon2id. Parameters follow the OWASP minimum (19 MiB, t=2, p=1).
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

let timingHash: Promise<string> | undefined;

/** Spend the same time as a real verification so unknown emails are not distinguishable by latency. */
export async function burnPasswordCheck(password: string): Promise<void> {
  timingHash ??= hashPassword('timing-equaliser-not-a-real-password');
  await verifyPassword(await timingHash, password);
}
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/auth`
Expected: PASS (4 tests).

- [ ] **Step 4: Implement sessions, provisioning, signup and login services**

`apps/api/src/modules/auth/session-service.ts`:
```ts
import type { Prisma, PrismaClient } from '@aico/database';
import type { Me, MembershipSummary } from '@aico/shared';
import { generateToken, hashToken } from './tokens.ts';

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SESSION_REFRESH_INTERVAL_MS = 60 * 60 * 1000;
export const SESSION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export interface ResolvedSession {
  sessionId: string;
  user: { id: string; email: string; name: string };
  activeMembership: MembershipSummary | null;
  memberships: MembershipSummary[];
}

export async function createSession(
  db: Prisma.TransactionClient,
  userId: string,
  activeOrganizationId: string | null,
  now = new Date(),
): Promise<{ token: string; sessionId: string }> {
  const token = generateToken();
  const session = await db.session.create({
    data: {
      tokenHash: hashToken(token),
      userId,
      activeOrganizationId,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      lastUsedAt: now,
    },
  });
  return { token, sessionId: session.id };
}

export async function resolveSession(db: PrismaClient, token: string, now = new Date()): Promise<ResolvedSession | null> {
  const session = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: {
      user: {
        include: { memberships: { include: { organization: true }, orderBy: { createdAt: 'asc' } } },
      },
    },
  });
  if (!session || session.revokedAt !== null || session.expiresAt <= now) return null;

  const memberships: MembershipSummary[] = session.user.memberships.map((membership) => ({
    organizationId: membership.organizationId,
    organizationName: membership.organization.name,
    organizationSlug: membership.organization.slug,
    role: membership.role,
  }));
  // If the user lost access to the active organization, fall back to their oldest remaining membership.
  const activeMembership =
    memberships.find((m) => m.organizationId === session.activeOrganizationId) ?? memberships[0] ?? null;

  const updates: Prisma.SessionUncheckedUpdateInput = {};
  if ((activeMembership?.organizationId ?? null) !== session.activeOrganizationId) {
    updates.activeOrganizationId = activeMembership?.organizationId ?? null;
  }
  if (now.getTime() - session.lastUsedAt.getTime() >= SESSION_REFRESH_INTERVAL_MS) {
    updates.lastUsedAt = now;
    updates.expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  }
  if (Object.keys(updates).length > 0) await db.session.update({ where: { id: session.id }, data: updates });

  return {
    sessionId: session.id,
    user: { id: session.user.id, email: session.user.email, name: session.user.name },
    activeMembership,
    memberships,
  };
}

export async function revokeSession(db: Prisma.TransactionClient, sessionId: string): Promise<void> {
  await db.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
}

export function toMe(session: ResolvedSession): Me {
  return { user: session.user, activeOrganization: session.activeMembership, memberships: session.memberships };
}
```

`apps/api/src/modules/auth/signup-service.ts`:
```ts
import { randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, DEFAULT_DEPARTMENT_TREE, type DepartmentTemplate, type SignupBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict } from '../../lib/errors.ts';
import { isUniqueConstraintError } from '../../lib/prisma-errors.ts';
import { hashPassword } from './password.ts';
import { createSession } from './session-service.ts';

export function slugify(name: string): string {
  const base =
    name
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'org';
  return `${base}-${randomBytes(3).toString('hex')}`;
}

async function createDepartmentTree(
  tx: Prisma.TransactionClient,
  organizationId: string,
  nodes: readonly DepartmentTemplate[],
  parentDepartmentId: string | null,
): Promise<void> {
  for (const node of nodes) {
    const department = await tx.department.create({
      data: { organizationId, name: node.name, description: node.description, parentDepartmentId },
    });
    await createDepartmentTree(tx, organizationId, node.children ?? [], department.id);
  }
}

export async function provisionOrganization(
  tx: Prisma.TransactionClient,
  input: { name: string; ownerUserId: string; ip: string | null },
): Promise<{ id: string }> {
  const organization = await tx.organization.create({ data: { name: input.name, slug: slugify(input.name) } });
  await tx.membership.create({ data: { organizationId: organization.id, userId: input.ownerUserId, role: 'OWNER' } });
  await createDepartmentTree(tx, organization.id, DEFAULT_DEPARTMENT_TREE, null);
  await recordAudit(tx, {
    organizationId: organization.id,
    actorUserId: input.ownerUserId,
    action: AUDIT_ACTIONS.ORGANIZATION_CREATED,
    targetType: 'organization',
    targetId: organization.id,
    metadata: { name: organization.name },
    ip: input.ip,
  });
  return { id: organization.id };
}

const EMAIL_TAKEN = 'An account with this email already exists. Sign in instead.';

export async function signUp(prisma: PrismaClient, body: SignupBody, ip: string | null): Promise<{ token: string }> {
  if (await prisma.user.findUnique({ where: { email: body.email }, select: { id: true } })) throw conflict(EMAIL_TAKEN);
  const passwordHash = await hashPassword(body.password);
  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash } });
      const organization = await provisionOrganization(tx, { name: body.organizationName, ownerUserId: user.id, ip });
      const session = await createSession(tx, user.id, organization.id);
      await recordAudit(tx, {
        organizationId: organization.id,
        actorUserId: user.id,
        action: AUDIT_ACTIONS.USER_SIGNED_UP,
        targetType: 'user',
        targetId: user.id,
        ip,
      });
      return { token: session.token };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw conflict(EMAIL_TAKEN);
    throw error;
  }
}
```

`apps/api/src/modules/auth/login-service.ts`:
```ts
import type { PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type LoginBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { burnPasswordCheck, verifyPassword } from './password.ts';
import { createSession } from './session-service.ts';

export async function logIn(prisma: PrismaClient, body: LoginBody, ip: string | null): Promise<{ token: string } | null> {
  const user = await prisma.user.findUnique({
    where: { email: body.email },
    include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
  });
  if (!user) {
    await burnPasswordCheck(body.password);
    return null;
  }
  if (!(await verifyPassword(user.passwordHash, body.password))) return null;

  const organizationId = user.memberships[0]?.organizationId ?? null;
  return prisma.$transaction(async (tx) => {
    const session = await createSession(tx, user.id, organizationId);
    if (organizationId !== null) {
      await recordAudit(tx, {
        organizationId,
        actorUserId: user.id,
        action: AUDIT_ACTIONS.USER_LOGGED_IN,
        targetType: 'session',
        targetId: session.sessionId,
        ip,
      });
    }
    return { token: session.token };
  });
}
```

`apps/api/src/modules/auth/cookies.ts`:
```ts
import type { FastifyReply } from 'fastify';
import type { Env } from '../../env.ts';
import { SESSION_COOKIE_MAX_AGE_SECONDS } from './session-service.ts';

export function setSessionCookie(reply: FastifyReply, env: Env, token: string): void {
  reply.setCookie(env.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(reply: FastifyReply, env: Env): void {
  reply.clearCookie(env.SESSION_COOKIE_NAME, { path: '/' });
}
```

- [ ] **Step 5: Implement the auth hook and guards**

`apps/api/src/plugins/auth.ts`:
```ts
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hasAtLeastRole, type MemberRole } from '@aico/shared';
import { AppError, forbidden, unauthenticated } from '../lib/errors.ts';
import { type ResolvedSession, resolveSession } from '../modules/auth/session-service.ts';

declare module 'fastify' {
  interface FastifyRequest {
    auth: ResolvedSession | null;
  }
}

export interface OrgContext {
  userId: string;
  organizationId: string;
  role: MemberRole;
  sessionId: string;
}

export function registerAuth(app: FastifyInstance): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => {
    const token = request.cookies[app.deps.env.SESSION_COOKIE_NAME];
    request.auth = token ? await resolveSession(app.deps.prisma, token) : null;
  });
}

export function requireUser(request: FastifyRequest): ResolvedSession {
  if (!request.auth) throw unauthenticated();
  return request.auth;
}

/** The single authorization entry point for organization-scoped routes. */
export function requireOrg(request: FastifyRequest, minimumRole: MemberRole = 'VIEWER'): OrgContext {
  const session = requireUser(request);
  const active = session.activeMembership;
  if (!active) throw new AppError(403, 'NO_ORGANIZATION', 'You are not a member of any organization.');
  if (!hasAtLeastRole(active.role, minimumRole)) throw forbidden();
  return {
    userId: session.user.id,
    organizationId: active.organizationId,
    role: active.role,
    sessionId: session.sessionId,
  };
}
```

- [ ] **Step 6: Implement the auth routes and register them**

`apps/api/src/modules/auth/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  AUDIT_ACTIONS,
  loginBodySchema,
  meResponseSchema,
  signupBodySchema,
  switchOrganizationBodySchema,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { notFound, unauthenticated } from '../../lib/errors.ts';
import { requireUser } from '../../plugins/auth.ts';
import { clearSessionCookie, setSessionCookie } from './cookies.ts';
import { logIn } from './login-service.ts';
import { resolveSession, revokeSession, toMe } from './session-service.ts';
import { signUp } from './signup-service.ts';

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const rateLimit = { max: env.AUTH_RATE_LIMIT_MAX, timeWindow: '1 minute' };

  async function meFor(token: string) {
    const session = await resolveSession(prisma, token);
    if (!session) throw unauthenticated();
    return toMe(session);
  }

  app.post(
    '/signup',
    { config: { rateLimit }, schema: { body: signupBodySchema, response: { 201: meResponseSchema } } },
    async (request, reply) => {
      const { token } = await signUp(prisma, request.body, request.ip);
      setSessionCookie(reply, env, token);
      return reply.status(201).send(await meFor(token));
    },
  );

  app.post(
    '/login',
    { config: { rateLimit }, schema: { body: loginBodySchema, response: { 200: meResponseSchema } } },
    async (request, reply) => {
      const result = await logIn(prisma, request.body, request.ip);
      if (!result) throw unauthenticated('Incorrect email or password.');
      setSessionCookie(reply, env, result.token);
      return meFor(result.token);
    },
  );

  app.post('/logout', async (request, reply) => {
    const session = requireUser(request);
    await prisma.$transaction(async (tx) => {
      await revokeSession(tx, session.sessionId);
      if (session.activeMembership) {
        await recordAudit(tx, {
          organizationId: session.activeMembership.organizationId,
          actorUserId: session.user.id,
          action: AUDIT_ACTIONS.USER_LOGGED_OUT,
          targetType: 'session',
          targetId: session.sessionId,
          ip: request.ip,
        });
      }
    });
    clearSessionCookie(reply, env);
    return reply.status(204).send();
  });

  app.get('/me', { schema: { response: { 200: meResponseSchema } } }, async (request) => toMe(requireUser(request)));

  app.post(
    '/switch-organization',
    { schema: { body: switchOrganizationBodySchema, response: { 200: meResponseSchema } } },
    async (request) => {
      const session = requireUser(request);
      const target = session.memberships.find((m) => m.organizationId === request.body.organizationId);
      if (!target) throw notFound('Organization');
      await prisma.$transaction(async (tx) => {
        await tx.session.update({ where: { id: session.sessionId }, data: { activeOrganizationId: target.organizationId } });
        await recordAudit(tx, {
          organizationId: target.organizationId,
          actorUserId: session.user.id,
          action: AUDIT_ACTIONS.SESSION_ORGANIZATION_SWITCHED,
          targetType: 'session',
          targetId: session.sessionId,
          ip: request.ip,
        });
      });
      return toMe({ ...session, activeMembership: target });
    },
  );
};
```

In `apps/api/src/app.ts`:
- add imports `import { authRoutes } from './modules/auth/routes.ts';` and `import { registerAuth } from './plugins/auth.ts';`
- change the routes array to:
```ts
const routes: { plugin: FastifyPluginAsyncZod; prefix: string }[] = [
  { plugin: healthRoutes, prefix: '' },
  { plugin: authRoutes, prefix: '/auth' },
];
```
- add `registerAuth(app);` on the line after `registerCsrfProtection(app, deps.env.WEB_ORIGIN);`

- [ ] **Step 7: Extend the test helpers**

Append to `apps/api/test/helpers.ts`:
```ts
import type { LightMyRequestResponse } from 'fastify';
import { meResponseSchema, type MemberRole } from '@aico/shared';
import { hashPassword } from '../src/modules/auth/password.ts';

export interface TestSession {
  cookie: string;
  userId: string;
  organizationId: string;
  email: string;
}

export function sessionCookie(response: LightMyRequestResponse): string {
  const cookie = response.cookies.find((c) => c.name === 'aico_session');
  if (!cookie) throw new Error(`No session cookie in response (${response.statusCode}): ${response.body}`);
  return `aico_session=${cookie.value}`;
}

export function authed(cookie: string): Record<string, string> {
  return { ...CLIENT_HEADERS, cookie };
}

export async function signUp(
  app: FastifyInstance,
  input: { name?: string; email?: string; organizationName?: string } = {},
): Promise<TestSession> {
  const email = input.email ?? uniqueEmail('owner');
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/signup',
    headers: CLIENT_HEADERS,
    payload: {
      name: input.name ?? 'Test Owner',
      email,
      password: TEST_PASSWORD,
      organizationName: input.organizationName ?? 'Test Org',
    },
  });
  if (response.statusCode !== 201) throw new Error(`Signup failed (${response.statusCode}): ${response.body}`);
  const me = meResponseSchema.parse(response.json());
  return {
    cookie: sessionCookie(response),
    userId: me.user.id,
    organizationId: me.activeOrganization!.organizationId,
    email: me.user.email,
  };
}

/** Creates a user directly in the database with a membership, then signs them in through the API. */
export async function createMemberSession(
  app: FastifyInstance,
  organizationId: string,
  role: MemberRole,
): Promise<TestSession> {
  const email = uniqueEmail(role.toLowerCase());
  const user = await testPrisma.user.create({
    data: { email, name: `Test ${role}`, passwordHash: await hashPassword(TEST_PASSWORD) },
  });
  await testPrisma.membership.create({ data: { organizationId, userId: user.id, role } });
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: CLIENT_HEADERS,
    payload: { email, password: TEST_PASSWORD },
  });
  if (response.statusCode !== 200) throw new Error(`Login failed (${response.statusCode}): ${response.body}`);
  return { cookie: sessionCookie(response), userId: user.id, organizationId, email };
}
```
Move the new `import` lines to the top of the file with the existing imports (merge the `fastify` and `@aico/shared` imports).

- [ ] **Step 8: Write the auth integration tests**

`apps/api/src/modules/auth/auth.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema, meResponseSchema } from '@aico/shared';
import {
  authed,
  CLIENT_HEADERS,
  createTestApp,
  sessionCookie,
  signUp,
  TEST_PASSWORD,
  testPrisma,
  uniqueEmail,
} from '../../../test/helpers.ts';
import { hashToken } from './tokens.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const tokenOf = (cookie: string) => cookie.split('=')[1]!;

function login(email: string, password = TEST_PASSWORD) {
  return app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: CLIENT_HEADERS, payload: { email, password } });
}

describe('POST /auth/signup', () => {
  it('creates the user, organization, owner membership, default departments and audit trail', async () => {
    const email = uniqueEmail('founder');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: CLIENT_HEADERS,
      payload: { name: 'Founder', email, password: TEST_PASSWORD, organizationName: 'Acme AI' },
    });
    expect(response.statusCode).toBe(201);
    const me = meResponseSchema.parse(response.json());
    expect(me.activeOrganization).toMatchObject({ organizationName: 'Acme AI', role: 'OWNER' });

    const cookie = response.cookies.find((c) => c.name === 'aico_session');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

    const organizationId = me.activeOrganization!.organizationId;
    expect(await testPrisma.department.count({ where: { organizationId } })).toBe(9);
    const actions = (await testPrisma.auditLog.findMany({ where: { organizationId } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['organization.created', 'user.signed_up']));

    const user = await testPrisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
    const session = await testPrisma.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.tokenHash).toBe(hashToken(cookie!.value));
  });

  it('rejects a duplicate email regardless of case and whitespace', async () => {
    const owner = await signUp(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: CLIENT_HEADERS,
      payload: { name: 'Again', email: `  ${owner.email.toUpperCase()} `, password: TEST_PASSWORD, organizationName: 'X' },
    });
    expect(response.statusCode).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('CONFLICT');
  });

  it('returns field-level validation details', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: CLIENT_HEADERS,
      payload: { name: '   ', email: 'bad', password: 'short', organizationName: 'X' },
    });
    expect(response.statusCode).toBe(400);
    const body = errorResponseSchema.parse(response.json());
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body.error.details)).toMatch(/password/);
  });
});

describe('POST /auth/login', () => {
  it('signs in with a differently-cased, padded email', async () => {
    const owner = await signUp(app);
    const response = await login(`  ${owner.email.toUpperCase()}  `);
    expect(response.statusCode).toBe(200);
    expect(meResponseSchema.parse(response.json()).user.id).toBe(owner.userId);
  });

  it('returns the same error for a wrong password and an unknown email', async () => {
    const owner = await signUp(app);
    const wrongPassword = await login(owner.email, 'definitely wrong password');
    const unknownEmail = await login(uniqueEmail('ghost'));
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknownEmail.json());
  });

  it('rate limits repeated attempts', async () => {
    const limited = await createTestApp({ AUTH_RATE_LIMIT_MAX: '3' });
    try {
      const attempt = () =>
        limited.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: CLIENT_HEADERS,
          payload: { email: uniqueEmail(), password: 'whatever password' },
        });
      for (let i = 0; i < 3; i += 1) expect((await attempt()).statusCode).toBe(401);
      const blocked = await attempt();
      expect(blocked.statusCode).toBe(429);
      expect(errorResponseSchema.parse(blocked.json()).error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});

describe('sessions', () => {
  it('requires a valid session for /auth/me', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me' })).statusCode).toBe(401);
    const garbage = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: 'aico_session=nope' } });
    expect(garbage.statusCode).toBe(401);
  });

  it('logout revokes the session', async () => {
    const owner = await signUp(app);
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: authed(owner.cookie) });
    expect(logout.statusCode).toBe(204);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('rejects expired sessions', async () => {
    const owner = await signUp(app);
    await testPrisma.session.update({
      where: { tokenHash: hashToken(tokenOf(owner.cookie)) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('extends expiry when the session was last used over an hour ago', async () => {
    const owner = await signUp(app);
    const where = { tokenHash: hashToken(tokenOf(owner.cookie)) };
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const soon = new Date(Date.now() + 60 * 1000);
    await testPrisma.session.update({ where, data: { lastUsedAt: twoHoursAgo, expiresAt: soon } });
    await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } });
    const session = await testPrisma.session.findUniqueOrThrow({ where });
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
  });
});

describe('POST /auth/switch-organization', () => {
  it('switches to another organization the user belongs to', async () => {
    const owner = await signUp(app, { organizationName: 'First' });
    const other = await signUp(app, { organizationName: 'Second' });
    await testPrisma.membership.create({
      data: { organizationId: other.organizationId, userId: owner.userId, role: 'VIEWER' },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(owner.cookie),
      payload: { organizationId: other.organizationId },
    });
    expect(response.statusCode).toBe(200);
    expect(meResponseSchema.parse(response.json()).activeOrganization).toMatchObject({
      organizationName: 'Second',
      role: 'VIEWER',
    });
  });

  it('returns 404 for an organization the user does not belong to', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(owner.cookie),
      payload: { organizationId: stranger.organizationId },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('cookie helper', () => {
  it('extracts the session cookie from a login response', async () => {
    const owner = await signUp(app);
    expect(sessionCookie(await login(owner.email))).toMatch(/^aico_session=/);
  });
});
```

- [ ] **Step 9: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/api test && pnpm --filter @aico/api typecheck && pnpm --filter @aico/api lint`
Expected: all API test files pass (auth: 13 tests); typecheck and lint exit 0.

- [ ] **Step 10: Commit**

```bash
git add apps/api
git commit -m "feat(api): add session authentication, signup with org provisioning, login and org switching

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 6: Departments API

**Files:**
- Create: `apps/api/src/lib/locks.ts`
- Create: `apps/api/src/modules/departments/tree.ts`, `service.ts`, `routes.ts`
- Modify: `apps/api/src/app.ts` (register `departmentRoutes` at `/departments`)
- Test: `apps/api/src/modules/departments/tree.test.ts`, `departments.test.ts`

**Interfaces:**
- Consumes: Task 5 (`requireOrg`, `OrgContext`, test helpers `signUp`, `authed`, `createMemberSession`), Task 4 (`recordAudit`, `notFound`, `conflict`), `@aico/shared` (`departmentSchema`, `departmentListResponseSchema`, `createDepartmentBodySchema`, `updateDepartmentBodySchema`, `idParamsSchema`, `Department`, `CreateDepartmentBody`, `UpdateDepartmentBody`, `AUDIT_ACTIONS`).
- Produces:
  - `lockOrganization(tx: Prisma.TransactionClient, organizationId: string): Promise<void>` (row lock, serializes org-wide uniqueness checks)
  - `wouldCreateCycle(departments: readonly { id: string; parentDepartmentId: string | null }[], departmentId: string, newParentId: string | null): boolean`
  - `listDepartments(prisma, ctx): Promise<Department[]>`, `getDepartment(prisma, ctx, id)`, `createDepartment(prisma, ctx, body, ip)`, `updateDepartment(prisma, ctx, id, body, ip)`, `deleteDepartment(prisma, ctx, id, ip): Promise<void>`
  - Routes: `GET /departments`, `POST /departments` (ADMIN, 201), `GET /departments/:id`, `PATCH /departments/:id` (ADMIN), `DELETE /departments/:id` (ADMIN, 204)

- [ ] **Step 1: Write the failing cycle-detection unit test**

`apps/api/src/modules/departments/tree.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { wouldCreateCycle } from './tree.ts';

// root → eng → frontend
const departments = [
  { id: 'root', parentDepartmentId: null },
  { id: 'eng', parentDepartmentId: 'root' },
  { id: 'frontend', parentDepartmentId: 'eng' },
  { id: 'sales', parentDepartmentId: null },
];

describe('wouldCreateCycle', () => {
  it('allows moving to the top level', () => {
    expect(wouldCreateCycle(departments, 'eng', null)).toBe(false);
  });
  it('allows moving under an unrelated branch', () => {
    expect(wouldCreateCycle(departments, 'eng', 'sales')).toBe(false);
  });
  it('rejects making a department its own parent', () => {
    expect(wouldCreateCycle(departments, 'eng', 'eng')).toBe(true);
  });
  it('rejects moving a department under its descendant', () => {
    expect(wouldCreateCycle(departments, 'root', 'frontend')).toBe(true);
  });
  it('terminates on pre-existing corrupt cycles', () => {
    const corrupt = [
      { id: 'a', parentDepartmentId: 'b' },
      { id: 'b', parentDepartmentId: 'a' },
    ];
    expect(wouldCreateCycle(corrupt, 'x', 'a')).toBe(true);
  });
});
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/departments/tree.test.ts`
Expected: FAIL — `./tree.ts` not found.

- [ ] **Step 2: Implement cycle detection and the org lock**

`apps/api/src/modules/departments/tree.ts`:
```ts
export function wouldCreateCycle(
  departments: readonly { id: string; parentDepartmentId: string | null }[],
  departmentId: string,
  newParentId: string | null,
): boolean {
  const parentOf = new Map(departments.map((d) => [d.id, d.parentDepartmentId]));
  const visited = new Set<string>();
  let current = newParentId;
  while (current !== null) {
    if (current === departmentId || visited.has(current)) return true;
    visited.add(current);
    current = parentOf.get(current) ?? null;
  }
  return false;
}
```

`apps/api/src/lib/locks.ts`:
```ts
import type { Prisma } from '@aico/database';

/** Serializes check-then-write sequences (unique names, single CEO, last owner) within one organization. */
export async function lockOrganization(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR UPDATE`;
}
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/departments/tree.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 3: Write the failing departments integration tests**

`apps/api/src/modules/departments/departments.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { departmentListResponseSchema, departmentSchema, errorResponseSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const url = (id?: string) => (id ? `/api/v1/departments/${id}` : '/api/v1/departments');

async function create(session: TestSession, payload: Record<string, unknown>) {
  return app.inject({ method: 'POST', url: url(), headers: authed(session.cookie), payload });
}
async function list(session: TestSession) {
  const response = await app.inject({ method: 'GET', url: url(), headers: authed(session.cookie) });
  return departmentListResponseSchema.parse(response.json()).items;
}
const codeOf = (body: unknown) => errorResponseSchema.parse(body).error.code;

describe('departments', () => {
  it('lists the seeded hierarchy with agent counts', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    expect(items).toHaveLength(9);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    expect(items.filter((d) => d.parentDepartmentId === engineering.id)).toHaveLength(4);
    expect(items.every((d) => d.agentCount === 0)).toBe(true);
  });

  it('creates top-level and nested departments and audits them', async () => {
    const owner = await signUp(app);
    const top = departmentSchema.parse((await create(owner, { name: 'Operations' })).json());
    const nested = await create(owner, { name: 'Support', description: 'Tier 1', parentDepartmentId: top.id });
    expect(nested.statusCode).toBe(201);
    expect(departmentSchema.parse(nested.json())).toMatchObject({ parentDepartmentId: top.id, description: 'Tier 1' });
    const audits = await testPrisma.auditLog.count({
      where: { organizationId: owner.organizationId, action: 'department.created' },
    });
    expect(audits).toBe(2);
  });

  it('rejects duplicate names under the same parent case-insensitively', async () => {
    const owner = await signUp(app);
    const duplicate = await create(owner, { name: 'engineering' });
    expect(duplicate.statusCode).toBe(409);
    const engineering = (await list(owner)).find((d) => d.name === 'Engineering')!;
    expect((await create(owner, { name: 'Engineering', parentDepartmentId: engineering.id })).statusCode).toBe(201);
  });

  it('rejects whitespace-only names and accepts the maximum length', async () => {
    const owner = await signUp(app);
    expect((await create(owner, { name: '     ' })).statusCode).toBe(400);
    expect((await create(owner, { name: 'n'.repeat(80) })).statusCode).toBe(201);
  });

  it('renames and moves departments but rejects cycles', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    const frontend = items.find((d) => d.name === 'Frontend Development')!;

    const cycle = await app.inject({
      method: 'PATCH',
      url: url(engineering.id),
      headers: authed(owner.cookie),
      payload: { parentDepartmentId: frontend.id },
    });
    expect(cycle.statusCode).toBe(409);

    const moved = await app.inject({
      method: 'PATCH',
      url: url(frontend.id),
      headers: authed(owner.cookie),
      payload: { name: 'Web Platform', parentDepartmentId: null },
    });
    expect(moved.statusCode).toBe(200);
    expect(departmentSchema.parse(moved.json())).toMatchObject({ name: 'Web Platform', parentDepartmentId: null });
  });

  it('refuses to delete a department that has sub-departments, and deletes a leaf', async () => {
    const owner = await signUp(app);
    const items = await list(owner);
    const engineering = items.find((d) => d.name === 'Engineering')!;
    const qa = items.find((d) => d.name === 'Quality Assurance')!;
    const blocked = await app.inject({ method: 'DELETE', url: url(engineering.id), headers: authed(owner.cookie) });
    expect(blocked.statusCode).toBe(409);
    const deleted = await app.inject({ method: 'DELETE', url: url(qa.id), headers: authed(owner.cookie) });
    expect(deleted.statusCode).toBe(204);
    expect((await list(owner)).some((d) => d.id === qa.id)).toBe(false);
  });

  it('lets viewers read but not write', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const [first] = await list(viewer);
    expect(first).toBeDefined();
    const created = await create(viewer, { name: 'Nope' });
    expect(created.statusCode).toBe(403);
    expect(codeOf(created.json())).toBe('FORBIDDEN');
    const patched = await app.inject({
      method: 'PATCH',
      url: url(first!.id),
      headers: authed(viewer.cookie),
      payload: { name: 'Nope' },
    });
    expect(patched.statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: url(first!.id), headers: authed(viewer.cookie) })).statusCode).toBe(
      403,
    );
  });

  it('lets admins write', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await create(admin, { name: 'Admin Dept' })).statusCode).toBe(201);
  });

  it('hides other organizations’ departments behind 404', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const [target] = await list(owner);
    const headers = authed(stranger.cookie);
    expect((await app.inject({ method: 'GET', url: url(target!.id), headers })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'PATCH', url: url(target!.id), headers, payload: { name: 'Hijack' } })).statusCode,
    ).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: url(target!.id), headers })).statusCode).toBe(404);
    expect((await create(stranger, { name: 'Child', parentDepartmentId: target!.id })).statusCode).toBe(404);
  });

  it('requires authentication', async () => {
    expect((await app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
  });
});
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/departments/departments.test.ts`
Expected: FAIL — every request returns 404 (routes not registered).

- [ ] **Step 4: Implement the departments service**

`apps/api/src/modules/departments/service.ts`:
```ts
import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type CreateDepartmentBody, type Department, type UpdateDepartmentBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict, notFound } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { wouldCreateCycle } from './tree.ts';

const withAgentCount = { _count: { select: { agents: true } } } as const;
type DepartmentRow = Prisma.DepartmentGetPayload<{ include: typeof withAgentCount }>;

function toDepartment(row: DepartmentRow): Department {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    parentDepartmentId: row.parentDepartmentId,
    agentCount: row._count.agents,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function findInOrg(db: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<DepartmentRow> {
  const row = await db.department.findFirst({ where: { id, organizationId: ctx.organizationId }, include: withAgentCount });
  if (!row) throw notFound('Department');
  return row;
}

async function assertParentExists(tx: Prisma.TransactionClient, ctx: OrgContext, parentId: string | null): Promise<void> {
  if (parentId === null) return;
  const parent = await tx.department.findFirst({
    where: { id: parentId, organizationId: ctx.organizationId },
    select: { id: true },
  });
  if (!parent) throw notFound('Parent department');
}

async function assertNameAvailable(
  tx: Prisma.TransactionClient,
  ctx: OrgContext,
  parentDepartmentId: string | null,
  name: string,
  excludeId?: string,
): Promise<void> {
  const clash = await tx.department.findFirst({
    where: {
      organizationId: ctx.organizationId,
      parentDepartmentId,
      name: { equals: name, mode: 'insensitive' },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  });
  if (clash) throw conflict('A department with this name already exists at this level.');
}

export async function listDepartments(prisma: PrismaClient, ctx: OrgContext): Promise<Department[]> {
  const rows = await prisma.department.findMany({
    where: { organizationId: ctx.organizationId },
    include: withAgentCount,
    orderBy: { id: 'asc' },
  });
  return rows.map(toDepartment);
}

export async function getDepartment(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<Department> {
  return toDepartment(await findInOrg(prisma, ctx, id));
}

export async function createDepartment(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateDepartmentBody,
  ip: string | null,
): Promise<Department> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const parentDepartmentId = body.parentDepartmentId ?? null;
    await assertParentExists(tx, ctx, parentDepartmentId);
    await assertNameAvailable(tx, ctx, parentDepartmentId, body.name);
    const row = await tx.department.create({
      data: {
        organizationId: ctx.organizationId,
        name: body.name,
        description: body.description ?? null,
        parentDepartmentId,
      },
      include: withAgentCount,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPARTMENT_CREATED,
      targetType: 'department',
      targetId: row.id,
      metadata: { name: row.name, parentDepartmentId },
      ip,
    });
    return toDepartment(row);
  });
}

export async function updateDepartment(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  body: UpdateDepartmentBody,
  ip: string | null,
): Promise<Department> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const current = await findInOrg(tx, ctx, id);
    const name = body.name ?? current.name;
    const parentDepartmentId = body.parentDepartmentId === undefined ? current.parentDepartmentId : body.parentDepartmentId;

    if (parentDepartmentId !== current.parentDepartmentId) {
      await assertParentExists(tx, ctx, parentDepartmentId);
      const all = await tx.department.findMany({
        where: { organizationId: ctx.organizationId },
        select: { id: true, parentDepartmentId: true },
      });
      if (wouldCreateCycle(all, id, parentDepartmentId)) {
        throw conflict('A department cannot be moved under itself or one of its sub-departments.');
      }
    }
    await assertNameAvailable(tx, ctx, parentDepartmentId, name, id);

    const row = await tx.department.update({
      where: { id },
      data: {
        name,
        parentDepartmentId,
        ...(body.description === undefined ? {} : { description: body.description }),
      },
      include: withAgentCount,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPARTMENT_UPDATED,
      targetType: 'department',
      targetId: id,
      metadata: { changedFields: Object.keys(body) },
      ip,
    });
    return toDepartment(row);
  });
}

export async function deleteDepartment(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const current = await findInOrg(tx, ctx, id);
    const childCount = await tx.department.count({ where: { parentDepartmentId: id } });
    if (current._count.agents > 0 || childCount > 0) {
      throw conflict('Move or delete this department’s agents and sub-departments first.', {
        agentCount: current._count.agents,
        childCount,
      });
    }
    await tx.department.delete({ where: { id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPARTMENT_DELETED,
      targetType: 'department',
      targetId: id,
      metadata: { name: current.name },
      ip,
    });
  });
}
```

- [ ] **Step 5: Implement and register the routes**

`apps/api/src/modules/departments/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createDepartmentBodySchema,
  departmentListResponseSchema,
  departmentSchema,
  idParamsSchema,
  updateDepartmentBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { createDepartment, deleteDepartment, getDepartment, listDepartments, updateDepartment } from './service.ts';

export const departmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { response: { 200: departmentListResponseSchema } } }, async (request) => ({
    items: await listDepartments(prisma, requireOrg(request)),
  }));

  app.post(
    '/',
    { schema: { body: createDepartmentBodySchema, response: { 201: departmentSchema } } },
    async (request, reply) =>
      reply.status(201).send(await createDepartment(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: departmentSchema } } }, async (request) =>
    getDepartment(prisma, requireOrg(request), request.params.id),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateDepartmentBodySchema, response: { 200: departmentSchema } } },
    async (request) => updateDepartment(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await deleteDepartment(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });
};
```

In `apps/api/src/app.ts` add `import { departmentRoutes } from './modules/departments/routes.ts';` and append `{ plugin: departmentRoutes, prefix: '/departments' }` to `routes`.

- [ ] **Step 6: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/api test && pnpm --filter @aico/api typecheck && pnpm --filter @aico/api lint`
Expected: all pass (departments: 10 tests).

- [ ] **Step 7: Commit**

```bash
git add apps/api
git commit -m "feat(api): add organization-scoped departments with hierarchy and cycle protection

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Agents API with immutable configuration versions

**Files:**
- Create: `apps/api/src/modules/agents/mappers.ts`, `service.ts`, `routes.ts`
- Modify: `apps/api/src/lib/locks.ts` (add `lockAgent`)
- Modify: `apps/api/src/app.ts` (register `agentRoutes` at `/agents`)
- Test: `apps/api/src/modules/agents/agents.test.ts`

**Interfaces:**
- Consumes: Task 6 (`lockOrganization`), Task 5 (`requireOrg`, `OrgContext`, helpers), `@aico/shared` (`agentSchema`, `agentListQuerySchema`, `agentListResponseSchema`, `createAgentBodySchema`, `updateAgentBodySchema`, `agentConfigInputSchema`, `agentConfigVersionSchema`, `configVersionListResponseSchema`, `idParamsSchema`, types `Agent`, `AgentConfigVersion`, `AgentConfigInput`, `AgentListQuery`, `CreateAgentBody`, `UpdateAgentBody`, `AUDIT_ACTIONS`).
- Produces:
  - `lockAgent(tx, organizationId, agentId): Promise<boolean>` (true if the agent exists in the org)
  - `agentInclude`, `toAgent(row): Agent`, `toConfigVersion(row): AgentConfigVersion`
  - `listAgents(prisma, ctx, query)`, `getAgent(prisma, ctx, id)`, `createAgent(prisma, ctx, body, ip)`, `updateAgent(prisma, ctx, id, body, ip)`, `deleteAgent(prisma, ctx, id, ip)`, `listConfigVersions(prisma, ctx, agentId)`, `createConfigVersion(prisma, ctx, agentId, config, ip): Promise<AgentConfigVersion>`
  - Routes: `GET /agents`, `POST /agents` (ADMIN, 201), `GET /agents/:id`, `PATCH /agents/:id` (ADMIN), `DELETE /agents/:id` (ADMIN, 204), `GET /agents/:id/config-versions`, `POST /agents/:id/config-versions` (ADMIN, 201)

- [ ] **Step 1: Write the failing agents integration tests**

`apps/api/src/modules/agents/agents.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentConfigVersionSchema,
  agentListResponseSchema,
  agentSchema,
  configVersionListResponseSchema,
  departmentListResponseSchema,
  errorResponseSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const config = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'Lead the company.',
  capabilities: ['planning', 'reporting'],
  maxTokensPerRun: 200_000,
  dailyCostLimitUsd: '10',
};

async function departmentId(session: TestSession, name: string): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(session.cookie) });
  return departmentListResponseSchema.parse(response.json()).items.find((d) => d.name === name)!.id;
}

async function createAgent(session: TestSession, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/agents',
    headers: authed(session.cookie),
    payload: {
      name: 'Ada',
      role: 'BUSINESS_ANALYST',
      departmentId: await departmentId(session, 'Business Analysis'),
      config,
      ...overrides,
    },
  });
}

function newVersion(session: TestSession, agentId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/agents/${agentId}/config-versions`,
    headers: authed(session.cookie),
    payload,
  });
}

describe('agents', () => {
  it('registers an agent with configuration version 1', async () => {
    const owner = await signUp(app);
    const response = await createAgent(owner);
    expect(response.statusCode).toBe(201);
    const agent = agentSchema.parse(response.json());
    expect(agent).toMatchObject({ name: 'Ada', role: 'BUSINESS_ANALYST', enabled: true });
    expect(agent.department.name).toBe('Business Analysis');
    expect(agent.currentConfig).toMatchObject({ version: 1, model: 'claude-sonnet-5-5', dailyCostLimitUsd: '10.00' });
    expect(
      await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.created' } }),
    ).toBe(1);
  });

  it('allows only one CEO per organization', async () => {
    const owner = await signUp(app);
    const executive = await departmentId(owner, 'Executive Office');
    expect((await createAgent(owner, { role: 'CEO', name: 'Chief', departmentId: executive })).statusCode).toBe(201);
    const second = await createAgent(owner, { role: 'CEO', name: 'Chief 2', departmentId: executive });
    expect(second.statusCode).toBe(409);
    expect((await createAgent(owner, { name: 'Analyst 2' })).statusCode).toBe(201);
  });

  it('rejects unknown models', async () => {
    const owner = await signUp(app);
    expect((await createAgent(owner, { config: { ...config, model: 'gpt-5' } })).statusCode).toBe(400);
  });

  it('rejects a department from another organization with 404', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const foreign = await departmentId(stranger, 'Business Analysis');
    expect((await createAgent(owner, { departmentId: foreign })).statusCode).toBe(404);
  });

  it('creates a new version on edit and leaves earlier versions unchanged', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const v1Before = await testPrisma.agentConfigVersion.findUniqueOrThrow({ where: { id: agent.currentConfig.id } });

    const response = await newVersion(owner, agent.id, { ...config, model: 'claude-opus-5-5' });
    expect(response.statusCode).toBe(201);
    expect(agentConfigVersionSchema.parse(response.json())).toMatchObject({ version: 2, model: 'claude-opus-5-5' });

    const reloaded = agentSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) })).json(),
    );
    expect(reloaded.currentConfig.version).toBe(2);
    const v1After = await testPrisma.agentConfigVersion.findUniqueOrThrow({ where: { id: agent.currentConfig.id } });
    expect(v1After).toEqual(v1Before);

    const versions = configVersionListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents/${agent.id}/config-versions`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(versions.items.map((v) => v.version)).toEqual([2, 1]);
  });

  it('assigns distinct version numbers to concurrent edits', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, i) => newVersion(owner, agent.id, { ...config, systemInstructions: `Edit ${i}` })),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    const numbers = responses.map((r) => agentConfigVersionSchema.parse(r.json()).version).sort();
    expect(numbers).toEqual([2, 3, 4, 5, 6]);
  });

  it('updates name, department and enabled flag', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const product = await departmentId(owner, 'Product Management');
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/agents/${agent.id}`,
      headers: authed(owner.cookie),
      payload: { name: 'Ada L.', departmentId: product, enabled: false },
    });
    expect(response.statusCode).toBe(200);
    expect(agentSchema.parse(response.json())).toMatchObject({
      name: 'Ada L.',
      enabled: false,
      department: { id: product, name: 'Product Management' },
    });
  });

  it('lists agents with department filter and cursor pagination', async () => {
    const owner = await signUp(app);
    for (const name of ['A1', 'A2', 'A3']) await createAgent(owner, { name });
    const firstPage = agentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/agents?limit=2', headers: authed(owner.cookie) })).json(),
    );
    expect(firstPage.items.map((a) => a.name)).toEqual(['A1', 'A2']);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = agentListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents?limit=2&cursor=${firstPage.nextCursor}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(secondPage).toMatchObject({ nextCursor: null });
    expect(secondPage.items.map((a) => a.name)).toEqual(['A3']);

    const executive = await departmentId(owner, 'Executive Office');
    const filtered = agentListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents?departmentId=${executive}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(filtered.items).toEqual([]);
  });

  it('deletes an agent and its versions', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const deleted = await app.inject({ method: 'DELETE', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) });
    expect(deleted.statusCode).toBe(204);
    expect(
      (await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) })).statusCode,
    ).toBe(404);
    expect(await testPrisma.agentConfigVersion.count({ where: { agentId: agent.id } })).toBe(0);
  });

  it('lets viewers read but not write', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const headers = authed(viewer.cookie);
    expect((await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers })).statusCode).toBe(200);
    expect((await createAgent(viewer)).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'PATCH', url: `/api/v1/agents/${agent.id}`, headers, payload: { enabled: false } }))
        .statusCode,
    ).toBe(403);
    expect((await newVersion(viewer, agent.id, config)).statusCode).toBe(403);
    const deleted = await app.inject({ method: 'DELETE', url: `/api/v1/agents/${agent.id}`, headers });
    expect(errorResponseSchema.parse(deleted.json()).error.code).toBe('FORBIDDEN');
  });

  it('hides other organizations’ agents behind 404', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const headers = authed(stranger.cookie);
    for (const request of [
      { method: 'GET' as const, url: `/api/v1/agents/${agent.id}` },
      { method: 'GET' as const, url: `/api/v1/agents/${agent.id}/config-versions` },
      { method: 'PATCH' as const, url: `/api/v1/agents/${agent.id}`, payload: { enabled: false } },
      { method: 'POST' as const, url: `/api/v1/agents/${agent.id}/config-versions`, payload: config },
      { method: 'DELETE' as const, url: `/api/v1/agents/${agent.id}` },
    ]) {
      expect((await app.inject({ ...request, headers })).statusCode, `${request.method} ${request.url}`).toBe(404);
    }
  });
});
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/agents`
Expected: FAIL — routes return 404.

- [ ] **Step 2: Add the agent row lock**

Append to `apps/api/src/lib/locks.ts`:
```ts
/** Locks one agent row so concurrent config edits get sequential version numbers. Returns false if not found. */
export async function lockAgent(tx: Prisma.TransactionClient, organizationId: string, agentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Agent" WHERE id = ${agentId}::uuid AND "organizationId" = ${organizationId}::uuid FOR UPDATE`;
  return rows.length === 1;
}
```

- [ ] **Step 3: Implement mappers and service**

`apps/api/src/modules/agents/mappers.ts`:
```ts
import type { Prisma } from '@aico/database';
import type { Agent, AgentConfigVersion } from '@aico/shared';

const createdBy = { createdBy: { select: { id: true, name: true } } } as const;
export const configVersionInclude = createdBy;
export const agentInclude = {
  department: { select: { id: true, name: true } },
  currentConfigVersion: { include: createdBy },
} as const;

type ConfigVersionRow = Prisma.AgentConfigVersionGetPayload<{ include: typeof configVersionInclude }>;
type AgentRow = Prisma.AgentGetPayload<{ include: typeof agentInclude }>;

export function toConfigVersion(row: ConfigVersionRow): AgentConfigVersion {
  return {
    id: row.id,
    agentId: row.agentId,
    version: row.version,
    provider: row.provider,
    model: row.model,
    systemInstructions: row.systemInstructions,
    capabilities: row.capabilities,
    maxTokensPerRun: row.maxTokensPerRun,
    dailyCostLimitUsd: row.dailyCostLimitUsd === null ? null : row.dailyCostLimitUsd.toFixed(2),
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}

export function toAgent(row: AgentRow): Agent {
  if (!row.currentConfigVersion) throw new Error(`Agent ${row.id} has no current configuration version`);
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    enabled: row.enabled,
    department: row.department,
    currentConfig: toConfigVersion(row.currentConfigVersion),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
```

`apps/api/src/modules/agents/service.ts`:
```ts
import type { Prisma, PrismaClient } from '@aico/database';
import {
  type Agent,
  type AgentConfigInput,
  type AgentConfigVersion,
  type AgentListQuery,
  AUDIT_ACTIONS,
  type CreateAgentBody,
  type UpdateAgentBody,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict, notFound } from '../../lib/errors.ts';
import { lockAgent, lockOrganization } from '../../lib/locks.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentInclude, configVersionInclude, toAgent, toConfigVersion } from './mappers.ts';

function configData(config: AgentConfigInput) {
  return {
    provider: config.provider,
    model: config.model,
    systemInstructions: config.systemInstructions,
    capabilities: config.capabilities,
    maxTokensPerRun: config.maxTokensPerRun,
    dailyCostLimitUsd: config.dailyCostLimitUsd,
  };
}

async function assertDepartmentInOrg(tx: Prisma.TransactionClient, ctx: OrgContext, departmentId: string): Promise<void> {
  const department = await tx.department.findFirst({
    where: { id: departmentId, organizationId: ctx.organizationId },
    select: { id: true },
  });
  if (!department) throw notFound('Department');
}

async function loadAgent(db: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<Agent> {
  const row = await db.agent.findFirst({ where: { id, organizationId: ctx.organizationId }, include: agentInclude });
  if (!row) throw notFound('Agent');
  return toAgent(row);
}

export async function listAgents(prisma: PrismaClient, ctx: OrgContext, query: AgentListQuery) {
  const rows = await prisma.agent.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
      ...(query.cursor ? { id: { gt: query.cursor } } : {}),
    },
    include: agentInclude,
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toAgent), nextCursor: page.nextCursor };
}

export function getAgent(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<Agent> {
  return loadAgent(prisma, ctx, id);
}

export async function createAgent(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateAgentBody,
  ip: string | null,
): Promise<Agent> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    await assertDepartmentInOrg(tx, ctx, body.departmentId);
    if (body.role === 'CEO') {
      const existingCeo = await tx.agent.findFirst({
        where: { organizationId: ctx.organizationId, role: 'CEO' },
        select: { id: true },
      });
      if (existingCeo) throw conflict('This organization already has a CEO agent.');
    }
    const agent = await tx.agent.create({
      data: {
        organizationId: ctx.organizationId,
        departmentId: body.departmentId,
        name: body.name,
        role: body.role,
        enabled: body.enabled,
      },
    });
    const version = await tx.agentConfigVersion.create({
      data: {
        agentId: agent.id,
        organizationId: ctx.organizationId,
        version: 1,
        createdById: ctx.userId,
        ...configData(body.config),
      },
    });
    await tx.agent.update({ where: { id: agent.id }, data: { currentConfigVersionId: version.id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_CREATED,
      targetType: 'agent',
      targetId: agent.id,
      metadata: { name: agent.name, role: agent.role, version: 1 },
      ip,
    });
    return loadAgent(tx, ctx, agent.id);
  });
}

export async function updateAgent(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  body: UpdateAgentBody,
  ip: string | null,
): Promise<Agent> {
  return prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, ctx.organizationId, id))) throw notFound('Agent');
    if (body.departmentId) await assertDepartmentInOrg(tx, ctx, body.departmentId);
    await tx.agent.update({ where: { id }, data: body });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_UPDATED,
      targetType: 'agent',
      targetId: id,
      metadata: { ...body },
      ip,
    });
    return loadAgent(tx, ctx, id);
  });
}

export async function deleteAgent(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const agent = await loadAgent(tx, ctx, id);
    await tx.agent.delete({ where: { id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_DELETED,
      targetType: 'agent',
      targetId: id,
      metadata: { name: agent.name, role: agent.role },
      ip,
    });
  });
}

export async function listConfigVersions(
  prisma: PrismaClient,
  ctx: OrgContext,
  agentId: string,
): Promise<AgentConfigVersion[]> {
  await loadAgent(prisma, ctx, agentId);
  const rows = await prisma.agentConfigVersion.findMany({
    where: { agentId, organizationId: ctx.organizationId },
    include: configVersionInclude,
    orderBy: { version: 'desc' },
  });
  return rows.map(toConfigVersion);
}

export async function createConfigVersion(
  prisma: PrismaClient,
  ctx: OrgContext,
  agentId: string,
  config: AgentConfigInput,
  ip: string | null,
): Promise<AgentConfigVersion> {
  return prisma.$transaction(async (tx) => {
    if (!(await lockAgent(tx, ctx.organizationId, agentId))) throw notFound('Agent');
    const latest = await tx.agentConfigVersion.aggregate({ where: { agentId }, _max: { version: true } });
    const version = (latest._max.version ?? 0) + 1;
    const row = await tx.agentConfigVersion.create({
      data: { agentId, organizationId: ctx.organizationId, version, createdById: ctx.userId, ...configData(config) },
      include: configVersionInclude,
    });
    await tx.agent.update({ where: { id: agentId }, data: { currentConfigVersionId: row.id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.AGENT_CONFIG_VERSION_CREATED,
      targetType: 'agent_config_version',
      targetId: row.id,
      metadata: { agentId, version },
      ip,
    });
    return toConfigVersion(row);
  });
}
```

- [ ] **Step 4: Implement and register the routes**

`apps/api/src/modules/agents/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  agentConfigInputSchema,
  agentConfigVersionSchema,
  agentListQuerySchema,
  agentListResponseSchema,
  agentSchema,
  configVersionListResponseSchema,
  createAgentBodySchema,
  idParamsSchema,
  updateAgentBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import {
  createAgent,
  createConfigVersion,
  deleteAgent,
  getAgent,
  listAgents,
  listConfigVersions,
  updateAgent,
} from './service.ts';

export const agentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { querystring: agentListQuerySchema, response: { 200: agentListResponseSchema } } }, async (request) =>
    listAgents(prisma, requireOrg(request), request.query),
  );

  app.post('/', { schema: { body: createAgentBodySchema, response: { 201: agentSchema } } }, async (request, reply) =>
    reply.status(201).send(await createAgent(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.get('/:id', { schema: { params: idParamsSchema, response: { 200: agentSchema } } }, async (request) =>
    getAgent(prisma, requireOrg(request), request.params.id),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateAgentBodySchema, response: { 200: agentSchema } } },
    async (request) => updateAgent(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await deleteAgent(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });

  app.get(
    '/:id/config-versions',
    { schema: { params: idParamsSchema, response: { 200: configVersionListResponseSchema } } },
    async (request) => ({ items: await listConfigVersions(prisma, requireOrg(request), request.params.id) }),
  );

  app.post(
    '/:id/config-versions',
    { schema: { params: idParamsSchema, body: agentConfigInputSchema, response: { 201: agentConfigVersionSchema } } },
    async (request, reply) =>
      reply
        .status(201)
        .send(await createConfigVersion(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body, request.ip)),
  );
};
```

In `apps/api/src/app.ts` add `import { agentRoutes } from './modules/agents/routes.ts';` and append `{ plugin: agentRoutes, prefix: '/agents' }` to `routes`.

- [ ] **Step 5: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/api test && pnpm --filter @aico/api typecheck && pnpm --filter @aico/api lint`
Expected: all pass (agents: 11 tests). If the concurrency test fails with a 500 or a transaction timeout, check the error first: the `FOR UPDATE` lock should make the edits run one after another. Raise the interactive transaction timeout (`prisma.$transaction(fn, { timeout: 10_000 })`) only if logs show `Transaction already closed`.

- [ ] **Step 6: Commit**

```bash
git add apps/api
git commit -m "feat(api): add agent registry with immutable, versioned configurations

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Members and invitations API

**Files:**
- Create: `apps/api/src/modules/members/service.ts`, `routes.ts`
- Create: `apps/api/src/modules/invitations/service.ts`, `routes.ts`
- Modify: `apps/api/src/app.ts` (register `memberRoutes` at `/members`, `invitationRoutes` at `/invitations`)
- Test: `apps/api/src/modules/members/members.test.ts`, `apps/api/src/modules/invitations/invitations.test.ts`

**Interfaces:**
- Consumes: Task 5 (`ResolvedSession`, `createSession`, `setSessionCookie`, `hashPassword`, `generateToken`, `hashToken`, `requireOrg`), Task 6 (`lockOrganization`), `@aico/shared` (`memberSchema`, `memberListResponseSchema`, `updateMemberBodySchema`, `paginationQuerySchema`, `invitationSchema`, `invitationListResponseSchema`, `createInvitationBodySchema`, `createInvitationResponseSchema`, `tokenParamsSchema`, `invitationLookupResponseSchema`, `acceptInvitationBodySchema`, `acceptInvitationResponseSchema`, `InvitationStatus`, `MemberRole`, `AUDIT_ACTIONS`).
- Produces:
  - `listMembers(prisma, ctx, query)`, `updateMemberRole(prisma, ctx, membershipId, role, ip): Promise<Member>`, `removeMember(prisma, ctx, membershipId, ip): Promise<void>`
  - `INVITATION_TTL_MS`, `invitationStatus(row, now?): InvitationStatus`, `listInvitations(prisma, ctx)`, `createInvitation(prisma, ctx, body, ip): Promise<{ invitation: Invitation; acceptPath: string }>`, `revokeInvitation(prisma, ctx, id, ip)`, `lookupInvitation(prisma, token): Promise<InvitationLookup>`, `acceptInvitation(prisma, session: ResolvedSession | null, body, ip): Promise<{ organizationId: string; token: string | null }>`
  - Routes: `GET /members`, `PATCH /members/:id` (ADMIN), `DELETE /members/:id` (ADMIN, 204); `GET /invitations` (ADMIN), `POST /invitations` (ADMIN, 201), `DELETE /invitations/:id` (ADMIN, 204), `GET /invitations/lookup/:token` (public), `POST /invitations/accept` (public or signed in)
  - Error statuses: invalid/expired/revoked/used invitation → **410** `INVITATION_INVALID`; existing account not signed in → **401** `LOGIN_REQUIRED`; signed-in email differs → **403** `INVITE_EMAIL_MISMATCH`.

- [ ] **Step 1: Write the failing members tests**

`apps/api/src/modules/members/members.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  departmentListResponseSchema,
  errorResponseSchema,
  meResponseSchema,
  memberListResponseSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function membershipId(organizationId: string, userId: string): Promise<string> {
  return (await testPrisma.membership.findUniqueOrThrow({ where: { userId_organizationId: { userId, organizationId } } })).id;
}
function setRole(actor: TestSession, id: string, role: string) {
  return app.inject({ method: 'PATCH', url: `/api/v1/members/${id}`, headers: authed(actor.cookie), payload: { role } });
}
function remove(actor: TestSession, id: string) {
  return app.inject({ method: 'DELETE', url: `/api/v1/members/${id}`, headers: authed(actor.cookie) });
}

describe('members', () => {
  it('lists members with their roles', async () => {
    const owner = await signUp(app);
    await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await app.inject({ method: 'GET', url: '/api/v1/members', headers: authed(owner.cookie) });
    const { items } = memberListResponseSchema.parse(response.json());
    expect(items.map((m) => m.role)).toEqual(['OWNER', 'VIEWER']);
  });

  it('lets admins change non-owner roles but not grant or revoke owner', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const viewerMembership = await membershipId(owner.organizationId, viewer.userId);
    expect((await setRole(admin, viewerMembership, 'ADMIN')).statusCode).toBe(200);
    expect((await setRole(admin, viewerMembership, 'OWNER')).statusCode).toBe(403);
    const ownerMembership = await membershipId(owner.organizationId, owner.userId);
    expect((await setRole(admin, ownerMembership, 'VIEWER')).statusCode).toBe(403);
    expect((await remove(admin, ownerMembership)).statusCode).toBe(403);
    expect((await setRole(owner, viewerMembership, 'OWNER')).statusCode).toBe(200);
  });

  it('protects the last owner', async () => {
    const owner = await signUp(app);
    const ownerMembership = await membershipId(owner.organizationId, owner.userId);
    const demote = await setRole(owner, ownerMembership, 'ADMIN');
    expect(demote.statusCode).toBe(409);
    expect(errorResponseSchema.parse(demote.json()).error.message).toMatch(/at least one owner/);
    expect((await remove(owner, ownerMembership)).statusCode).toBe(409);

    const coOwner = await createMemberSession(app, owner.organizationId, 'OWNER');
    expect((await setRole(coOwner, ownerMembership, 'ADMIN')).statusCode).toBe(200);
  });

  it('forbids viewers from changing roles', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await setRole(viewer, await membershipId(owner.organizationId, viewer.userId), 'ADMIN')).statusCode).toBe(403);
  });

  it('returns 404 for memberships in other organizations', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const foreign = await membershipId(stranger.organizationId, stranger.userId);
    expect((await setRole(owner, foreign, 'VIEWER')).statusCode).toBe(404);
    expect((await remove(owner, foreign)).statusCode).toBe(404);
  });

  it('cuts off a removed member who has no other organization', async () => {
    const owner = await signUp(app);
    const member = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await remove(owner, await membershipId(owner.organizationId, member.userId))).statusCode).toBe(204);
    const response = await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(member.cookie) });
    expect(response.statusCode).toBe(403);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('NO_ORGANIZATION');
  });

  it('falls back to the remaining organization for a removed member', async () => {
    const orgA = await signUp(app, { organizationName: 'A' });
    const member = await signUp(app, { organizationName: 'B' });
    await testPrisma.membership.create({ data: { organizationId: orgA.organizationId, userId: member.userId, role: 'ADMIN' } });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(member.cookie),
      payload: { organizationId: orgA.organizationId },
    });
    await remove(orgA, await membershipId(orgA.organizationId, member.userId));

    const me = meResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: authed(member.cookie) })).json(),
    );
    expect(me.activeOrganization?.organizationId).toBe(member.organizationId);
    const departments = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(member.cookie) })).json(),
    );
    const orgADepartmentIds = (
      await testPrisma.department.findMany({ where: { organizationId: orgA.organizationId }, select: { id: true } })
    ).map((d) => d.id);
    expect(departments.items.some((d) => orgADepartmentIds.includes(d.id))).toBe(false);
  });
});
```

- [ ] **Step 2: Write the failing invitations tests**

`apps/api/src/modules/invitations/invitations.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptInvitationResponseSchema,
  createInvitationResponseSchema,
  errorResponseSchema,
  invitationListResponseSchema,
  invitationLookupResponseSchema,
  meResponseSchema,
} from '@aico/shared';
import {
  authed,
  CLIENT_HEADERS,
  createMemberSession,
  createTestApp,
  sessionCookie,
  signUp,
  TEST_PASSWORD,
  testPrisma,
  type TestSession,
  uniqueEmail,
} from '../../../test/helpers.ts';
import { hashToken } from '../auth/tokens.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function invite(actor: TestSession, email: string, role = 'ADMIN') {
  return app.inject({ method: 'POST', url: '/api/v1/invitations', headers: authed(actor.cookie), payload: { email, role } });
}
async function inviteToken(actor: TestSession, email: string, role = 'ADMIN'): Promise<string> {
  const response = await invite(actor, email, role);
  expect(response.statusCode).toBe(201);
  return createInvitationResponseSchema.parse(response.json()).acceptPath.replace('/invite/', '');
}
function accept(payload: Record<string, unknown>, cookie?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/invitations/accept',
    headers: cookie ? authed(cookie) : CLIENT_HEADERS,
    payload,
  });
}
const codeOf = (body: unknown) => errorResponseSchema.parse(body).error.code;

describe('invitations', () => {
  it('creates a pending invitation, normalising the email and storing only a token hash', async () => {
    const owner = await signUp(app);
    const email = uniqueEmail('invitee');
    const token = await inviteToken(owner, `  ${email.toUpperCase()} `);
    const list = invitationListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/invitations', headers: authed(owner.cookie) })).json(),
    );
    expect(list.items[0]).toMatchObject({ email, role: 'ADMIN', status: 'PENDING' });
    const stored = await testPrisma.invitation.findFirstOrThrow({ where: { organizationId: owner.organizationId } });
    expect(stored.tokenHash).toBe(hashToken(token));
  });

  it('only lets owners invite owners', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await invite(admin, uniqueEmail(), 'OWNER')).statusCode).toBe(403);
    expect((await invite(owner, uniqueEmail(), 'OWNER')).statusCode).toBe(201);
  });

  it('rejects inviting an existing member', async () => {
    const owner = await signUp(app);
    expect((await invite(owner, owner.email)).statusCode).toBe(409);
  });

  it('forbids viewers from managing invitations', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await app.inject({ method: 'GET', url: '/api/v1/invitations', headers: authed(viewer.cookie) })).statusCode).toBe(403);
    expect((await invite(viewer, uniqueEmail())).statusCode).toBe(403);
  });

  it('lets a new person look up and accept an invitation by creating an account', async () => {
    const owner = await signUp(app, { organizationName: 'Invite Co' });
    const email = uniqueEmail('new');
    const token = await inviteToken(owner, email, 'VIEWER');

    const lookup = invitationLookupResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${token}` })).json(),
    );
    expect(lookup).toEqual({ organizationName: 'Invite Co', email, role: 'VIEWER', status: 'PENDING', accountExists: false });

    const missingPassword = await accept({ token, name: 'New Person' });
    expect(missingPassword.statusCode).toBe(400);

    const accepted = await accept({ token, name: 'New Person', password: TEST_PASSWORD });
    expect(accepted.statusCode).toBe(200);
    expect(acceptInvitationResponseSchema.parse(accepted.json()).organizationId).toBe(owner.organizationId);
    const me = meResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: sessionCookie(accepted) } })).json(),
    );
    expect(me.activeOrganization).toMatchObject({ organizationId: owner.organizationId, role: 'VIEWER' });

    const reused = await accept({ token, name: 'Again', password: TEST_PASSWORD });
    expect(reused.statusCode).toBe(410);
    expect(codeOf(reused.json())).toBe('INVITATION_INVALID');
  });

  it('requires an existing account holder to sign in, then accepts with their session', async () => {
    const owner = await signUp(app);
    const existing = await signUp(app, { organizationName: 'Their Own Org' });
    const token = await inviteToken(owner, existing.email.toUpperCase());

    const anonymous = await accept({ token, name: 'X', password: TEST_PASSWORD });
    expect(anonymous.statusCode).toBe(401);
    expect(codeOf(anonymous.json())).toBe('LOGIN_REQUIRED');

    const signedIn = await accept({ token }, existing.cookie);
    expect(signedIn.statusCode).toBe(200);
    const me = meResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: existing.cookie } })).json(),
    );
    expect(me.activeOrganization?.organizationId).toBe(owner.organizationId);
    expect(me.memberships).toHaveLength(2);
  });

  it('rejects acceptance by a signed-in user with a different email', async () => {
    const owner = await signUp(app);
    const other = await signUp(app);
    const token = await inviteToken(owner, uniqueEmail('intended'));
    const response = await accept({ token }, other.cookie);
    expect(response.statusCode).toBe(403);
    expect(codeOf(response.json())).toBe('INVITE_EMAIL_MISMATCH');
  });

  it('treats expired and revoked invitations as invalid', async () => {
    const owner = await signUp(app);
    const expiredToken = await inviteToken(owner, uniqueEmail('late'));
    await testPrisma.invitation.update({
      where: { tokenHash: hashToken(expiredToken) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const lookup = invitationLookupResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${expiredToken}` })).json(),
    );
    expect(lookup.status).toBe('EXPIRED');
    expect((await accept({ token: expiredToken, name: 'L', password: TEST_PASSWORD })).statusCode).toBe(410);

    const revokedToken = await inviteToken(owner, uniqueEmail('revoked'));
    const invitation = await testPrisma.invitation.findUniqueOrThrow({ where: { tokenHash: hashToken(revokedToken) } });
    const revoke = () =>
      app.inject({ method: 'DELETE', url: `/api/v1/invitations/${invitation.id}`, headers: authed(owner.cookie) });
    expect((await revoke()).statusCode).toBe(204);
    expect((await revoke()).statusCode).toBe(409);
    expect((await accept({ token: revokedToken, name: 'R', password: TEST_PASSWORD })).statusCode).toBe(410);
  });

  it('returns 404 for an unknown token lookup', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${'x'.repeat(43)}` });
    expect(response.statusCode).toBe(404);
  });
});
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/members src/modules/invitations`
Expected: FAIL — routes not registered.

- [ ] **Step 3: Implement the members service and routes**

`apps/api/src/modules/members/service.ts`:
```ts
import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type Member, type MemberRole, type PaginationQuery } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { conflict, forbidden, notFound } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const withUser = { user: { select: { id: true, name: true, email: true } } } as const;
type MembershipRow = Prisma.MembershipGetPayload<{ include: typeof withUser }>;

function toMember(row: MembershipRow): Member {
  return {
    id: row.id,
    userId: row.user.id,
    name: row.user.name,
    email: row.user.email,
    role: row.role,
    joinedAt: row.createdAt.toISOString(),
  };
}

async function findMembership(tx: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<MembershipRow> {
  const row = await tx.membership.findFirst({ where: { id, organizationId: ctx.organizationId }, include: withUser });
  if (!row) throw notFound('Member');
  return row;
}

async function assertAnotherOwnerRemains(tx: Prisma.TransactionClient, ctx: OrgContext): Promise<void> {
  const owners = await tx.membership.count({ where: { organizationId: ctx.organizationId, role: 'OWNER' } });
  if (owners <= 1) throw conflict('An organization must keep at least one owner.');
}

const OWNER_ONLY = 'Only an owner can grant, revoke or remove the owner role.';

export async function listMembers(prisma: PrismaClient, ctx: OrgContext, query: PaginationQuery) {
  const rows = await prisma.membership.findMany({
    where: { organizationId: ctx.organizationId, ...(query.cursor ? { id: { gt: query.cursor } } : {}) },
    include: withUser,
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toMember), nextCursor: page.nextCursor };
}

export async function updateMemberRole(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  role: MemberRole,
  ip: string | null,
): Promise<Member> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const target = await findMembership(tx, ctx, id);
    if ((target.role === 'OWNER' || role === 'OWNER') && ctx.role !== 'OWNER') throw forbidden(OWNER_ONLY);
    if (target.role === 'OWNER' && role !== 'OWNER') await assertAnotherOwnerRemains(tx, ctx);
    const row = await tx.membership.update({ where: { id }, data: { role }, include: withUser });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MEMBER_ROLE_CHANGED,
      targetType: 'membership',
      targetId: id,
      metadata: { userId: target.userId, from: target.role, to: role },
      ip,
    });
    return toMember(row);
  });
}

export async function removeMember(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const target = await findMembership(tx, ctx, id);
    if (target.role === 'OWNER') {
      if (ctx.role !== 'OWNER') throw forbidden(OWNER_ONLY);
      await assertAnotherOwnerRemains(tx, ctx);
    }
    await tx.membership.delete({ where: { id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MEMBER_REMOVED,
      targetType: 'membership',
      targetId: id,
      metadata: { userId: target.userId, email: target.user.email, role: target.role },
      ip,
    });
  });
}
```

`apps/api/src/modules/members/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  idParamsSchema,
  memberListResponseSchema,
  memberSchema,
  paginationQuerySchema,
  updateMemberBodySchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { listMembers, removeMember, updateMemberRole } from './service.ts';

export const memberRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get(
    '/',
    { schema: { querystring: paginationQuerySchema, response: { 200: memberListResponseSchema } } },
    async (request) => listMembers(prisma, requireOrg(request), request.query),
  );

  app.patch(
    '/:id',
    { schema: { params: idParamsSchema, body: updateMemberBodySchema, response: { 200: memberSchema } } },
    async (request) =>
      updateMemberRole(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.body.role, request.ip),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await removeMember(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });
};
```

- [ ] **Step 4: Implement the invitations service and routes**

`apps/api/src/modules/invitations/service.ts`:
```ts
import type { Invitation as InvitationRow, Prisma, PrismaClient } from '@aico/database';
import {
  type AcceptInvitationBody,
  AUDIT_ACTIONS,
  type CreateInvitationBody,
  type Invitation,
  type InvitationLookup,
  type InvitationStatus,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { hashPassword } from '../auth/password.ts';
import { createSession, type ResolvedSession } from '../auth/session-service.ts';
import { generateToken, hashToken } from '../auth/tokens.ts';

export const INVITATION_TTL_MS = 72 * 60 * 60 * 1000;

const withInviter = { invitedBy: { select: { id: true, name: true } } } as const;
type InvitationWithInviter = Prisma.InvitationGetPayload<{ include: typeof withInviter }>;

export function invitationStatus(
  row: Pick<InvitationRow, 'acceptedAt' | 'revokedAt' | 'expiresAt'>,
  now = new Date(),
): InvitationStatus {
  if (row.acceptedAt) return 'ACCEPTED';
  if (row.revokedAt) return 'REVOKED';
  if (row.expiresAt <= now) return 'EXPIRED';
  return 'PENDING';
}

function toInvitation(row: InvitationWithInviter): Invitation {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: invitationStatus(row),
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    invitedBy: row.invitedBy,
  };
}

const invalidInvitation = () => new AppError(410, 'INVITATION_INVALID', 'This invitation is no longer valid.');

export async function listInvitations(prisma: PrismaClient, ctx: OrgContext): Promise<Invitation[]> {
  const rows = await prisma.invitation.findMany({
    where: { organizationId: ctx.organizationId },
    include: withInviter,
    orderBy: { id: 'desc' },
    take: 200,
  });
  return rows.map(toInvitation);
}

export async function createInvitation(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateInvitationBody,
  ip: string | null,
): Promise<{ invitation: Invitation; acceptPath: string }> {
  if (body.role === 'OWNER' && ctx.role !== 'OWNER') throw forbidden('Only an owner can invite another owner.');
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const existingMember = await tx.membership.findFirst({
      where: { organizationId: ctx.organizationId, user: { email: body.email } },
      select: { id: true },
    });
    if (existingMember) throw conflict('This person is already a member of the organization.');

    const now = new Date();
    // A new invitation supersedes any pending one for the same email.
    await tx.invitation.updateMany({
      where: {
        organizationId: ctx.organizationId,
        email: body.email,
        acceptedAt: null,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: { revokedAt: now },
    });
    const token = generateToken();
    const row = await tx.invitation.create({
      data: {
        organizationId: ctx.organizationId,
        email: body.email,
        role: body.role,
        tokenHash: hashToken(token),
        invitedById: ctx.userId,
        expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
      },
      include: withInviter,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.INVITATION_CREATED,
      targetType: 'invitation',
      targetId: row.id,
      metadata: { email: row.email, role: row.role },
      ip,
    });
    return { invitation: toInvitation(row), acceptPath: `/invite/${token}` };
  });
}

export async function revokeInvitation(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const row = await tx.invitation.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!row) throw notFound('Invitation');
    if (invitationStatus(row) !== 'PENDING') throw conflict('Only pending invitations can be revoked.');
    await tx.invitation.update({ where: { id }, data: { revokedAt: new Date() } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.INVITATION_REVOKED,
      targetType: 'invitation',
      targetId: id,
      metadata: { email: row.email },
      ip,
    });
  });
}

export async function lookupInvitation(prisma: PrismaClient, token: string): Promise<InvitationLookup> {
  const row = await prisma.invitation.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { organization: { select: { name: true } } },
  });
  if (!row) throw notFound('Invitation');
  const account = await prisma.user.findUnique({ where: { email: row.email }, select: { id: true } });
  return {
    organizationName: row.organization.name,
    email: row.email,
    role: row.role,
    status: invitationStatus(row),
    accountExists: account !== null,
  };
}

async function markAccepted(tx: Prisma.TransactionClient, id: string, userId: string): Promise<void> {
  const now = new Date();
  const result = await tx.invitation.updateMany({
    where: { id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { acceptedAt: now, acceptedById: userId },
  });
  if (result.count !== 1) throw invalidInvitation();
}

export async function acceptInvitation(
  prisma: PrismaClient,
  session: ResolvedSession | null,
  body: AcceptInvitationBody,
  ip: string | null,
): Promise<{ organizationId: string; token: string | null }> {
  const invitation = await prisma.invitation.findUnique({ where: { tokenHash: hashToken(body.token) } });
  if (!invitation || invitationStatus(invitation) !== 'PENDING') throw invalidInvitation();
  const { organizationId } = invitation;

  const audit = (tx: Prisma.TransactionClient, userId: string) =>
    recordAudit(tx, {
      organizationId,
      actorUserId: userId,
      action: AUDIT_ACTIONS.INVITATION_ACCEPTED,
      targetType: 'invitation',
      targetId: invitation.id,
      metadata: { email: invitation.email, role: invitation.role },
      ip,
    });

  if (session) {
    if (session.user.email !== invitation.email) {
      throw new AppError(
        403,
        'INVITE_EMAIL_MISMATCH',
        `This invitation was sent to ${invitation.email}. Sign in with that account to accept it.`,
      );
    }
    if (session.memberships.some((m) => m.organizationId === organizationId)) {
      throw conflict('You are already a member of this organization.');
    }
    await prisma.$transaction(async (tx) => {
      await markAccepted(tx, invitation.id, session.user.id);
      await tx.membership.create({ data: { organizationId, userId: session.user.id, role: invitation.role } });
      await tx.session.update({ where: { id: session.sessionId }, data: { activeOrganizationId: organizationId } });
      await audit(tx, session.user.id);
    });
    return { organizationId, token: null };
  }

  if (await prisma.user.findUnique({ where: { email: invitation.email }, select: { id: true } })) {
    throw new AppError(401, 'LOGIN_REQUIRED', 'An account already exists for this email. Sign in to accept the invitation.');
  }
  if (!body.name || !body.password) throw badRequest('Name and password are required to create your account.');
  const passwordHash = await hashPassword(body.password);
  const { name } = body;

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({ data: { email: invitation.email, name, passwordHash } });
    await markAccepted(tx, invitation.id, user.id);
    await tx.membership.create({ data: { organizationId, userId: user.id, role: invitation.role } });
    const created = await createSession(tx, user.id, organizationId);
    await audit(tx, user.id);
    return { organizationId, token: created.token };
  });
}
```

`apps/api/src/modules/invitations/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  acceptInvitationBodySchema,
  acceptInvitationResponseSchema,
  createInvitationBodySchema,
  createInvitationResponseSchema,
  idParamsSchema,
  invitationListResponseSchema,
  invitationLookupResponseSchema,
  tokenParamsSchema,
} from '@aico/shared';
import { requireOrg } from '../../plugins/auth.ts';
import { setSessionCookie } from '../auth/cookies.ts';
import { acceptInvitation, createInvitation, listInvitations, lookupInvitation, revokeInvitation } from './service.ts';

export const invitationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma, env } = app.deps;
  const rateLimit = { max: env.AUTH_RATE_LIMIT_MAX, timeWindow: '1 minute' };

  app.get('/', { schema: { response: { 200: invitationListResponseSchema } } }, async (request) => ({
    items: await listInvitations(prisma, requireOrg(request, 'ADMIN')),
  }));

  app.post(
    '/',
    { schema: { body: createInvitationBodySchema, response: { 201: createInvitationResponseSchema } } },
    async (request, reply) =>
      reply.status(201).send(await createInvitation(prisma, requireOrg(request, 'ADMIN'), request.body, request.ip)),
  );

  app.delete('/:id', { schema: { params: idParamsSchema } }, async (request, reply) => {
    await revokeInvitation(prisma, requireOrg(request, 'ADMIN'), request.params.id, request.ip);
    return reply.status(204).send();
  });

  app.get(
    '/lookup/:token',
    { config: { rateLimit }, schema: { params: tokenParamsSchema, response: { 200: invitationLookupResponseSchema } } },
    async (request) => lookupInvitation(prisma, request.params.token),
  );

  app.post(
    '/accept',
    { config: { rateLimit }, schema: { body: acceptInvitationBodySchema, response: { 200: acceptInvitationResponseSchema } } },
    async (request, reply) => {
      const result = await acceptInvitation(prisma, request.auth, request.body, request.ip);
      if (result.token) setSessionCookie(reply, env, result.token);
      return { organizationId: result.organizationId };
    },
  );
};
```

In `apps/api/src/app.ts` add the two imports and append `{ plugin: memberRoutes, prefix: '/members' }` and `{ plugin: invitationRoutes, prefix: '/invitations' }` to `routes`.

- [ ] **Step 5: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/api test && pnpm --filter @aico/api typecheck && pnpm --filter @aico/api lint`
Expected: all pass (members: 7 tests, invitations: 9 tests).

- [ ] **Step 6: Commit**

```bash
git add apps/api
git commit -m "feat(api): add member role management and single-use invitations

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Overview and audit log API, isolation sweep, development seed

**Files:**
- Create: `apps/api/src/modules/overview/routes.ts`, `apps/api/src/modules/audit/routes.ts`
- Create: `apps/api/scripts/seed.ts`
- Modify: `apps/api/src/app.ts` (register `overviewRoutes` at `/overview`, `auditRoutes` at `/audit-logs`)
- Test: `apps/api/src/modules/overview/overview.test.ts`, `apps/api/src/isolation.test.ts`

**Interfaces:**
- Consumes: everything above; `toAuditLogEntry`, `auditActorInclude` (Task 4); `provisionOrganization`, `hashPassword` (Task 5); `createAgent` (Task 7); `@aico/shared` (`overviewResponseSchema`, `auditLogListResponseSchema`, `paginationQuerySchema`).
- Produces:
  - Routes: `GET /overview` (VIEWER) → `Overview`; `GET /audit-logs?cursor&limit` (VIEWER) → newest first
  - `pnpm db:seed`: idempotently creates `owner@example.com` / `dev-password-change-me` with organization "Acme AI Studio", a CEO agent and a Business Analyst agent.

- [ ] **Step 1: Write the failing overview and audit tests**

`apps/api/src/modules/overview/overview.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogListResponseSchema, overviewResponseSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, uniqueEmail } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

describe('GET /overview', () => {
  it('returns real counts and recent activity for the active organization', async () => {
    const owner = await signUp(app);
    await createMemberSession(app, owner.organizationId, 'VIEWER');
    await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: authed(owner.cookie),
      payload: { email: uniqueEmail(), role: 'ADMIN' },
    });
    const overview = overviewResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/overview', headers: authed(owner.cookie) })).json(),
    );
    expect(overview.counts).toEqual({ departments: 9, agents: 0, enabledAgents: 0, members: 2, pendingInvitations: 1 });
    expect(overview.recentActivity[0]?.action).toBe('invitation.created');
    expect(overview.recentActivity.length).toBeLessThanOrEqual(10);
  });
});

describe('GET /audit-logs', () => {
  it('pages through entries newest first', async () => {
    const owner = await signUp(app);
    const first = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=1', headers: authed(owner.cookie) })).json(),
    );
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = auditLogListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/audit-logs?limit=1&cursor=${first.nextCursor}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    // Both entries are written in the signup transaction; UUIDv7 order within one millisecond is not guaranteed.
    expect([first.items[0]?.action, second.items[0]?.action].sort()).toEqual(['organization.created', 'user.signed_up']);
    expect(second.items[0]?.actor?.id).toBe(owner.userId);
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
  });
});
```

`apps/api/src/isolation.test.ts`:
```ts
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentListResponseSchema,
  agentSchema,
  auditLogListResponseSchema,
  createInvitationResponseSchema,
  departmentListResponseSchema,
  memberListResponseSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, uniqueEmail } from '../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const config = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  systemInstructions: 'x',
  capabilities: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
};

describe('organization isolation', () => {
  it('never exposes or mutates another organization’s resources', async () => {
    const a = await signUp(app, { organizationName: 'A' });
    const b = await signUp(app, { organizationName: 'B' });

    const aDepartments = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items;
    const aDepartment = aDepartments[0]!;
    const aAgent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(a.cookie),
          payload: { name: 'A agent', role: 'QA', departmentId: aDepartment.id, config },
        })
      ).json(),
    );
    const aInvitation = createInvitationResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/invitations',
          headers: authed(a.cookie),
          payload: { email: uniqueEmail(), role: 'VIEWER' },
        })
      ).json(),
    ).invitation;
    const aMembership = await testPrisma.membership.findFirstOrThrow({ where: { organizationId: a.organizationId } });

    const headers = authed(b.cookie);
    const attempts = [
      { method: 'GET', url: `/api/v1/departments/${aDepartment.id}` },
      { method: 'PATCH', url: `/api/v1/departments/${aDepartment.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${aDepartment.id}` },
      { method: 'GET', url: `/api/v1/agents/${aAgent.id}` },
      { method: 'PATCH', url: `/api/v1/agents/${aAgent.id}`, payload: { enabled: false } },
      { method: 'DELETE', url: `/api/v1/agents/${aAgent.id}` },
      { method: 'GET', url: `/api/v1/agents/${aAgent.id}/config-versions` },
      { method: 'POST', url: `/api/v1/agents/${aAgent.id}/config-versions`, payload: config },
      { method: 'PATCH', url: `/api/v1/members/${aMembership.id}`, payload: { role: 'VIEWER' } },
      { method: 'DELETE', url: `/api/v1/members/${aMembership.id}` },
      { method: 'DELETE', url: `/api/v1/invitations/${aInvitation.id}` },
    ] as const;
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    const listings = await Promise.all(
      ['/api/v1/departments', '/api/v1/agents', '/api/v1/members', '/api/v1/audit-logs', '/api/v1/invitations'].map(
        async (url) => (await app.inject({ method: 'GET', url, headers })).body,
      ),
    );
    const aIds = [aDepartment.id, aAgent.id, aMembership.id, aInvitation.id, a.userId, a.organizationId];
    for (const body of listings) for (const id of aIds) expect(body).not.toContain(id);

    // Nothing in A changed.
    expect(departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items).toHaveLength(aDepartments.length);
    expect(agentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/agents', headers: authed(a.cookie) })).json(),
    ).items[0]).toMatchObject({ id: aAgent.id, enabled: true });
    expect(memberListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/members', headers: authed(a.cookie) })).json(),
    ).items[0]?.role).toBe('OWNER');
    const aAudit = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(a.cookie) })).json(),
    );
    expect(aAudit.items.every((entry) => entry.actor === null || entry.actor.id === a.userId)).toBe(true);
  });

  it('forbids every mutation for viewers', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const department = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(owner.cookie) })).json(),
    ).items[0]!;
    const membership = await testPrisma.membership.findFirstOrThrow({ where: { userId: viewer.userId } });
    const headers = authed(viewer.cookie);
    const mutations = [
      { method: 'POST', url: '/api/v1/departments', payload: { name: 'X' } },
      { method: 'PATCH', url: `/api/v1/departments/${department.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${department.id}` },
      { method: 'POST', url: '/api/v1/agents', payload: { name: 'X', role: 'QA', departmentId: department.id, config } },
      { method: 'PATCH', url: `/api/v1/members/${membership.id}`, payload: { role: 'ADMIN' } },
      { method: 'DELETE', url: `/api/v1/members/${membership.id}` },
      { method: 'POST', url: '/api/v1/invitations', payload: { email: uniqueEmail(), role: 'VIEWER' } },
    ] as const;
    for (const mutation of mutations) {
      const response = await app.inject({ ...mutation, headers });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
  });
});
```

Run: `pnpm --filter @aico/api exec vitest run src/modules/overview src/isolation.test.ts`
Expected: FAIL — `/overview` and `/audit-logs` return 404.

- [ ] **Step 2: Implement the overview and audit routes**

`apps/api/src/modules/overview/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { overviewResponseSchema } from '@aico/shared';
import { auditActorInclude, toAuditLogEntry } from '../../lib/audit.ts';
import { requireOrg } from '../../plugins/auth.ts';

export const overviewRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get('/', { schema: { response: { 200: overviewResponseSchema } } }, async (request) => {
    const { organizationId } = requireOrg(request);
    const now = new Date();
    const [departments, agents, enabledAgents, members, pendingInvitations, recent] = await Promise.all([
      prisma.department.count({ where: { organizationId } }),
      prisma.agent.count({ where: { organizationId } }),
      prisma.agent.count({ where: { organizationId, enabled: true } }),
      prisma.membership.count({ where: { organizationId } }),
      prisma.invitation.count({
        where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
      }),
      prisma.auditLog.findMany({
        where: { organizationId },
        include: auditActorInclude,
        orderBy: { id: 'desc' },
        take: 10,
      }),
    ]);
    return {
      counts: { departments, agents, enabledAgents, members, pendingInvitations },
      recentActivity: recent.map(toAuditLogEntry),
    };
  });
};
```

`apps/api/src/modules/audit/routes.ts`:
```ts
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { auditLogListResponseSchema, paginationQuerySchema } from '@aico/shared';
import { auditActorInclude, toAuditLogEntry } from '../../lib/audit.ts';
import { toPage } from '../../lib/pagination.ts';
import { requireOrg } from '../../plugins/auth.ts';

export const auditRoutes: FastifyPluginAsyncZod = async (app) => {
  const { prisma } = app.deps;

  app.get(
    '/',
    { schema: { querystring: paginationQuerySchema, response: { 200: auditLogListResponseSchema } } },
    async (request) => {
      const { organizationId } = requireOrg(request);
      const { cursor, limit } = request.query;
      const rows = await prisma.auditLog.findMany({
        where: { organizationId, ...(cursor ? { id: { lt: cursor } } : {}) },
        include: auditActorInclude,
        orderBy: { id: 'desc' },
        take: limit + 1,
      });
      const page = toPage(rows, limit);
      return { items: page.items.map(toAuditLogEntry), nextCursor: page.nextCursor };
    },
  );
};
```

In `apps/api/src/app.ts` add the imports and append `{ plugin: overviewRoutes, prefix: '/overview' }` and `{ plugin: auditRoutes, prefix: '/audit-logs' }` to `routes`.

- [ ] **Step 3: Run tests**

Run: `pnpm --filter @aico/api test`
Expected: all API test files pass, including `overview.test.ts` (2 tests) and `isolation.test.ts` (2 tests).

- [ ] **Step 4: Write the development seed**

`apps/api/scripts/seed.ts`:
```ts
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@aico/database';
import { hashPassword } from '../src/modules/auth/password.ts';
import { provisionOrganization } from '../src/modules/auth/signup-service.ts';
import { createAgent } from '../src/modules/agents/service.ts';

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const DEV_EMAIL = 'owner@example.com';
const DEV_PASSWORD = 'dev-password-change-me';
const databaseUrl = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company';
const prisma = createPrismaClient(databaseUrl);

try {
  if (await prisma.user.findUnique({ where: { email: DEV_EMAIL } })) {
    console.log(`Seed skipped: ${DEV_EMAIL} already exists.`);
  } else {
    const passwordHash = await hashPassword(DEV_PASSWORD);
    const { userId, organizationId } = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { email: DEV_EMAIL, name: 'Dev Owner', passwordHash } });
      const organization = await provisionOrganization(tx, { name: 'Acme AI Studio', ownerUserId: user.id, ip: null });
      return { userId: user.id, organizationId: organization.id };
    });
    const ctx = { userId, organizationId, role: 'OWNER' as const, sessionId: 'seed' };
    const departments = await prisma.department.findMany({ where: { organizationId } });
    const departmentId = (name: string) => {
      const department = departments.find((d) => d.name === name);
      if (!department) throw new Error(`Seed department missing: ${name}`);
      return department.id;
    };
    const baseConfig = { provider: 'anthropic' as const, capabilities: [], maxTokensPerRun: null, dailyCostLimitUsd: null };
    await createAgent(prisma, ctx, {
      name: 'CEO',
      role: 'CEO',
      departmentId: departmentId('Executive Office'),
      enabled: true,
      config: {
        ...baseConfig,
        model: 'claude-opus-5-5',
        systemInstructions: 'Interpret owner requests, set goals and delegate discovery to the Business Analyst.',
      },
    }, null);
    await createAgent(prisma, ctx, {
      name: 'Business Analyst',
      role: 'BUSINESS_ANALYST',
      departmentId: departmentId('Business Analysis'),
      enabled: true,
      config: {
        ...baseConfig,
        model: 'claude-sonnet-5-5',
        systemInstructions: 'Turn project briefs into requirements, user stories and acceptance criteria.',
      },
    }, null);
    console.log(`Seeded ${DEV_EMAIL} / ${DEV_PASSWORD} (organization "Acme AI Studio", 2 agents).`);
  }
} finally {
  await prisma.$disconnect();
}
```

Run: `cp .env.example .env && pnpm db:migrate && pnpm db:seed && pnpm db:seed`
Expected: migrations already applied; first seed prints `Seeded owner@example.com / dev-password-change-me ...`; second prints `Seed skipped: owner@example.com already exists.`

- [ ] **Step 5: Verify the API builds and boots from the bundle**

Run: `pnpm --filter @aico/api build && (cd apps/api && timeout 8 node dist/server.js & sleep 4; curl -s http://127.0.0.1:4000/api/v1/health; wait)`
Expected: build succeeds; curl prints `{"status":"ok","database":"ok"}`. If the bundled server fails to resolve a Prisma runtime module, add the missing package to `apps/api` dependencies and rebuild (do not mark it external without checking).

- [ ] **Step 6: Typecheck, lint, commit**

Run: `pnpm --filter @aico/api typecheck && pnpm --filter @aico/api lint`
Expected: exit 0.

```bash
git add apps/api
git commit -m "feat(api): add overview and audit log endpoints, isolation tests and dev seed

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 10: UI package — design tokens and accessible primitives

**Files:**
- Create: `packages/ui/package.json`, `tsconfig.json`, `vitest.config.ts`, `test/setup.ts`
- Create: `packages/ui/src/styles.css`, `src/lib/cn.ts`, `src/index.ts`
- Create: `packages/ui/src/components/button.tsx`, `input.tsx`, `textarea.tsx`, `select.tsx`, `label.tsx`, `card.tsx`, `badge.tsx`, `alert.tsx`, `skeleton.tsx`, `dialog.tsx`, `dropdown-menu.tsx`, `switch.tsx`, `table.tsx`
- Test: `packages/ui/src/components/button.test.tsx`, `dialog.test.tsx`

**Interfaces:**
- Consumes: nothing.
- Produces (all from `@aico/ui`): `cn(...inputs)`, `Button` (props `variant: 'primary'|'secondary'|'outline'|'ghost'|'destructive'`, `size: 'sm'|'md'|'icon'`, `asChild`), `buttonVariants`, `Input`, `Textarea`, `Select` (native `<select>`), `Label`, `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`, `Badge` (`variant: 'neutral'|'success'|'warning'|'destructive'|'outline'`), `Alert` (`variant: 'info'|'warning'|'destructive'`, `title?`), `Skeleton`, `Dialog`, `DialogTrigger`, `DialogClose`, `DialogContent` (required `title`, optional `description`), `DrawerContent` (left-side sheet, required `title`), `DialogFooter`, `DropdownMenu`, `DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuRadioGroup`, `DropdownMenuRadioItem`, `Switch`, `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell`. Stylesheet export `@aico/ui/styles.css` defining tokens `background, foreground, card, card-foreground, muted, muted-foreground, border, input, ring, primary, primary-foreground, secondary, secondary-foreground, destructive, destructive-foreground, success, warning` for light (`:root`) and dark (`.dark`).

- [ ] **Step 1: Create the package**

`packages/ui/package.json`:
```json
{
  "name": "@aico/ui",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./styles.css": "./src/styles.css"
  },
  "scripts": {
    "typecheck": "tsc -p tsconfig.json",
    "lint": "eslint .",
    "test": "vitest run"
  },
  "dependencies": {
    "class-variance-authority": "0.7.1",
    "clsx": "2.1.1",
    "lucide-react": "1.53.0",
    "radix-ui": "1.7.0",
    "tailwind-merge": "3.7.0"
  },
  "peerDependencies": { "react": "^19.3.0", "react-dom": "^19.3.0" },
  "devDependencies": {
    "@aico/config": "workspace:*",
    "@testing-library/jest-dom": "7.0.1",
    "@testing-library/react": "16.3.3",
    "@testing-library/user-event": "14.6.7",
    "@types/node": "24.19.1",
    "@types/react": "19.3.0",
    "@types/react-dom": "19.3.0",
    "@vitejs/plugin-react": "6.1.2",
    "jsdom": "30.1.2",
    "react": "19.3.0",
    "react-dom": "19.3.0",
    "vitest": "5.0.3"
  }
}
```

`packages/ui/tsconfig.json`:
```json
{ "extends": "@aico/config/tsconfig.react.json", "include": ["src", "test", "vitest.config.ts"] }
```

`packages/ui/vitest.config.ts`:
```ts
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: { environment: 'jsdom', setupFiles: ['./test/setup.ts'] },
});
```

`packages/ui/test/setup.ts`:
```ts
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);
```
(If `@testing-library/jest-dom@7` no longer ships the `/vitest` entry, use `import * as matchers from '@testing-library/jest-dom/matchers'; expect.extend(matchers);` and keep everything else.)

Run: `pnpm install`

- [ ] **Step 2: Write failing component tests**

`packages/ui/src/components/button.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Button } from './button.tsx';

describe('Button', () => {
  it('defaults to type="button" so it never submits forms by accident', () => {
    render(<Button>Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('renders its child element when asChild is set', () => {
    render(
      <Button asChild variant="outline">
        <a href="/x">Go</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Go' });
    expect(link).toHaveAttribute('href', '/x');
    expect(link.className).toMatch(/border/);
  });
});
```

`packages/ui/src/components/dialog.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Button } from './button.tsx';
import { Dialog, DialogContent, DialogTrigger } from './dialog.tsx';

describe('Dialog', () => {
  it('opens with an accessible name, closes on Escape and restores focus', async () => {
    const user = userEvent.setup();
    render(
      <Dialog>
        <DialogTrigger asChild>
          <Button>Open</Button>
        </DialogTrigger>
        <DialogContent title="Rename department" description="Choose a new name.">
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>,
    );
    const trigger = screen.getByRole('button', { name: 'Open' });
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'Rename department' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
```

Run: `pnpm --filter @aico/ui test`
Expected: FAIL — `./button.tsx` not found.

- [ ] **Step 3: Write tokens and utilities**

`packages/ui/src/styles.css`:
```css
@custom-variant dark (&:where(.dark, .dark *));

:root {
  --background: oklch(0.99 0 0);
  --foreground: oklch(0.21 0.012 260);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.21 0.012 260);
  --muted: oklch(0.965 0.004 260);
  --muted-foreground: oklch(0.47 0.012 260);
  --border: oklch(0.91 0.006 260);
  --input: oklch(0.86 0.008 260);
  --ring: oklch(0.5 0.16 265);
  --primary: oklch(0.45 0.16 265);
  --primary-foreground: oklch(0.99 0 0);
  --secondary: oklch(0.95 0.01 265);
  --secondary-foreground: oklch(0.3 0.06 265);
  --destructive: oklch(0.52 0.2 25);
  --destructive-foreground: oklch(0.99 0 0);
  --success: oklch(0.48 0.12 150);
  --warning: oklch(0.55 0.13 70);
}

.dark {
  --background: oklch(0.17 0.01 260);
  --foreground: oklch(0.96 0.004 260);
  --card: oklch(0.2 0.012 260);
  --card-foreground: oklch(0.96 0.004 260);
  --muted: oklch(0.25 0.012 260);
  --muted-foreground: oklch(0.73 0.012 260);
  --border: oklch(0.31 0.012 260);
  --input: oklch(0.38 0.012 260);
  --ring: oklch(0.74 0.13 265);
  --primary: oklch(0.74 0.13 265);
  --primary-foreground: oklch(0.17 0.01 260);
  --secondary: oklch(0.28 0.03 265);
  --secondary-foreground: oklch(0.92 0.02 265);
  --destructive: oklch(0.68 0.19 25);
  --destructive-foreground: oklch(0.17 0.01 260);
  --success: oklch(0.75 0.14 150);
  --warning: oklch(0.8 0.13 75);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-success: var(--success);
  --color-warning: var(--warning);
  --font-sans: ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
}

@layer base {
  *,
  ::before,
  ::after {
    border-color: var(--color-border);
  }
  html {
    color-scheme: light;
  }
  html.dark {
    color-scheme: dark;
  }
  body {
    background-color: var(--color-background);
    color: var(--color-foreground);
  }
}
```

`packages/ui/src/lib/cn.ts`:
```ts
import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
```

- [ ] **Step 4: Write the primitives**

`packages/ui/src/components/button.tsx`:
```tsx
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        outline: 'border border-input bg-background hover:bg-muted',
        ghost: 'hover:bg-muted',
        destructive: 'bg-destructive text-destructive-foreground hover:bg-destructive/90',
      },
      size: { sm: 'h-8 px-3', md: 'h-9 px-4', icon: 'size-9' },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
);

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

export function Button({ className, variant, size, asChild = false, type, ...props }: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size }), className);
  if (asChild) return <Slot.Root className={classes} {...props} />;
  return <button type={type ?? 'button'} className={classes} {...props} />;
}
```

`packages/ui/src/components/input.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export const fieldClasses =
  'w-full rounded-md border border-input bg-background px-3 text-sm placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring aria-invalid:border-destructive disabled:cursor-not-allowed disabled:opacity-50';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(fieldClasses, 'h-9 py-1', className)} {...props} />;
}
```

`packages/ui/src/components/textarea.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';
import { fieldClasses } from './input.tsx';

export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
  return <textarea className={cn(fieldClasses, 'min-h-24 py-2', className)} {...props} />;
}
```

`packages/ui/src/components/select.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';
import { fieldClasses } from './input.tsx';

/** Native select: fully accessible and keyboard-friendly on every platform. */
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn(fieldClasses, 'h-9', className)} {...props} />;
}
```

`packages/ui/src/components/label.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export function Label({ className, ...props }: ComponentProps<'label'>) {
  // eslint-disable-next-line jsx-a11y/label-has-associated-control -- callers pass htmlFor
  return <label className={cn('text-sm font-medium leading-none', className)} {...props} />;
}
```

`packages/ui/src/components/card.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export function Card({ className, ...props }: ComponentProps<'section'>) {
  return <section className={cn('rounded-lg border border-border bg-card text-card-foreground', className)} {...props} />;
}
export function CardHeader({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('grid gap-1 p-5 pb-3', className)} {...props} />;
}
export function CardTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('text-base font-semibold', className)} {...props} />;
}
export function CardDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p className={cn('text-sm text-muted-foreground', className)} {...props} />;
}
export function CardContent({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('px-5 pb-5', className)} {...props} />;
}
export function CardFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex items-center gap-2 border-t border-border px-5 py-3', className)} {...props} />;
}
```

`packages/ui/src/components/badge.tsx`:
```tsx
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

const badgeVariants = cva('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', {
  variants: {
    variant: {
      neutral: 'bg-muted text-muted-foreground',
      success: 'bg-success/15 text-success',
      warning: 'bg-warning/15 text-warning',
      destructive: 'bg-destructive/15 text-destructive',
      outline: 'border border-border text-foreground',
    },
  },
  defaultVariants: { variant: 'neutral' },
});

export function Badge({ className, variant, ...props }: ComponentProps<'span'> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
```

`packages/ui/src/components/alert.tsx`:
```tsx
import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

const alertVariants = cva('grid gap-1 rounded-md border px-4 py-3 text-sm', {
  variants: {
    variant: {
      info: 'border-border bg-muted text-foreground',
      warning: 'border-warning/40 bg-warning/10 text-foreground',
      destructive: 'border-destructive/40 bg-destructive/10 text-foreground',
    },
  },
  defaultVariants: { variant: 'info' },
});

export function Alert({
  className,
  variant,
  title,
  children,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof alertVariants> & { title?: string }) {
  return (
    <div className={cn(alertVariants({ variant }), className)} {...props}>
      {title ? <p className="font-medium">{title}</p> : null}
      <div className="text-muted-foreground">{children}</div>
    </div>
  );
}
```

`packages/ui/src/components/skeleton.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export function Skeleton({ className, ...props }: ComponentProps<'div'>) {
  return <div aria-hidden="true" className={cn('animate-pulse rounded-md bg-muted', className)} {...props} />;
}
```

`packages/ui/src/components/dialog.tsx`:
```tsx
import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/cn.ts';
import { Button } from './button.tsx';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

type ContentProps = Omit<ComponentProps<typeof DialogPrimitive.Content>, 'title'> & {
  title: string;
  description?: ReactNode;
};

function ContentShell({ className, children, title, description, ...props }: ContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
      <DialogPrimitive.Content
        className={cn('fixed z-50 grid gap-4 border border-border bg-card p-6 text-card-foreground shadow-lg', className)}
        {...(description ? {} : { 'aria-describedby': undefined })}
        {...props}
      >
        <div className="grid gap-1 pr-8">
          <DialogPrimitive.Title className="text-lg font-semibold">{title}</DialogPrimitive.Title>
          {description ? (
            <DialogPrimitive.Description className="text-sm text-muted-foreground">{description}</DialogPrimitive.Description>
          ) : null}
        </div>
        {children}
        <DialogPrimitive.Close asChild>
          <Button variant="ghost" size="icon" className="absolute right-3 top-3" aria-label="Close">
            <X aria-hidden="true" />
          </Button>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogContent({ className, ...props }: ContentProps) {
  return (
    <ContentShell
      className={cn('left-1/2 top-1/2 w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 rounded-lg', className)}
      {...props}
    />
  );
}

/** Left-side sheet used for the mobile navigation drawer. */
export function DrawerContent({ className, ...props }: ContentProps) {
  return <ContentShell className={cn('inset-y-0 left-0 w-72 max-w-[85vw] content-start rounded-none', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props} />;
}
```

`packages/ui/src/components/dropdown-menu.tsx`:
```tsx
import { Check } from 'lucide-react';
import { DropdownMenu as Menu } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuRadioGroup = Menu.RadioGroup;

const itemClasses =
  'relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:size-4';

export function DropdownMenuContent({ className, sideOffset = 4, ...props }: ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content
        sideOffset={sideOffset}
        className={cn('z-50 min-w-48 rounded-md border border-border bg-card p-1 text-card-foreground shadow-md', className)}
        {...props}
      />
    </Menu.Portal>
  );
}

export function DropdownMenuItem({ className, ...props }: ComponentProps<typeof Menu.Item>) {
  return <Menu.Item className={cn(itemClasses, className)} {...props} />;
}

export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof Menu.RadioItem>) {
  return (
    <Menu.RadioItem className={cn(itemClasses, 'pl-8', className)} {...props}>
      <span className="absolute left-2 flex size-4 items-center justify-center">
        <Menu.ItemIndicator>
          <Check aria-hidden="true" />
        </Menu.ItemIndicator>
      </span>
      {children}
    </Menu.RadioItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof Menu.Label>) {
  return <Menu.Label className={cn('px-2 py-1.5 text-xs font-medium text-muted-foreground', className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn('-mx-1 my-1 h-px bg-border', className)} {...props} />;
}
```

`packages/ui/src/components/switch.tsx`:
```tsx
import { Switch as SwitchPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'inline-flex h-5 w-9 shrink-0 items-center rounded-full border-2 border-transparent bg-input transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 data-[state=checked]:bg-primary',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block size-4 rounded-full bg-background shadow-sm transition-transform data-[state=checked]:translate-x-4" />
    </SwitchPrimitive.Root>
  );
}
```

`packages/ui/src/components/table.tsx`:
```tsx
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export function Table({ className, ...props }: ComponentProps<'table'>) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  );
}
export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead className={cn('[&_tr]:border-b', className)} {...props} />;
}
export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody className={cn('[&_tr:last-child]:border-0', className)} {...props} />;
}
export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr className={cn('border-b border-border', className)} {...props} />;
}
export function TableHead({ className, scope = 'col', ...props }: ComponentProps<'th'>) {
  return <th scope={scope} className={cn('h-10 px-3 text-left align-middle text-xs font-medium text-muted-foreground', className)} {...props} />;
}
export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={cn('px-3 py-2.5 align-middle', className)} {...props} />;
}
```

`packages/ui/src/index.ts`:
```ts
export * from './components/alert.tsx';
export * from './components/badge.tsx';
export * from './components/button.tsx';
export * from './components/card.tsx';
export * from './components/dialog.tsx';
export * from './components/dropdown-menu.tsx';
export * from './components/input.tsx';
export * from './components/label.tsx';
export * from './components/select.tsx';
export * from './components/skeleton.tsx';
export * from './components/switch.tsx';
export * from './components/table.tsx';
export * from './components/textarea.tsx';
export * from './lib/cn.ts';
```

- [ ] **Step 5: Run tests, typecheck and lint**

Run: `pnpm --filter @aico/ui test && pnpm --filter @aico/ui typecheck && pnpm --filter @aico/ui lint`
Expected: 3 tests pass; typecheck and lint exit 0.

- [ ] **Step 6: Commit**

```bash
git add packages/ui pnpm-lock.yaml
git commit -m "feat(ui): add design tokens with light/dark themes and accessible primitives

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Web foundation — Next.js app, API client, session, sign-in and sign-up

**Files:**
- Create: `apps/web/package.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `vitest.config.ts`, `test/setup.ts`, `test/server-only-stub.ts`
- Create: `apps/web/src/proxy.ts`, `src/app/layout.tsx`, `src/app/globals.css`
- Create: `apps/web/src/lib/config.ts`, `lib/api/request.ts`, `lib/api/client.ts`, `lib/session.ts`, `lib/session-cookie.ts`, `lib/paths.ts`
- Create: `apps/web/src/lib/actions/state.ts`, `lib/actions/auth.ts`
- Create: `apps/web/src/components/forms/field.tsx`, `forms/form-message.tsx`, `forms/submit-button.tsx`
- Create: `apps/web/src/app/(auth)/layout.tsx`, `(auth)/login/page.tsx`, `(auth)/login/login-form.tsx`, `(auth)/signup/page.tsx`, `(auth)/signup/signup-form.tsx`
- Create (temporary, replaced in Task 12): `apps/web/src/app/(app)/page.tsx`
- Test: `apps/web/src/lib/api/request.test.ts`, `lib/actions/state.test.ts`, `lib/paths.test.ts`, `components/forms/field.test.tsx`

**Interfaces:**
- Consumes: `@aico/shared` (`CLIENT_HEADER_NAME`, `CLIENT_HEADER_VALUE`, `errorResponseSchema`, `ErrorCode`, `loginBodySchema`, `signupBodySchema`, `switchOrganizationBodySchema`, `meResponseSchema`, `Me`), `@aico/ui`.
- Produces:
  - `type ApiErrorCode = ErrorCode | 'API_UNREACHABLE'`, `interface ApiError { status; code: ApiErrorCode; message; details? }`, `type ApiResult<T> = { ok: true; data: T; sessionToken: string | null } | { ok: false; error: ApiError }`, `API_UNREACHABLE_MESSAGE`, `performApiRequest<T>(input): Promise<ApiResult<T>>`
  - Server-only: `apiGet(path, schema)`, `apiSend(method, path, body, schema)`, `apiSendNoContent(method, path, body?)`; `getMe(): Promise<ApiResult<Me>>` (request-memoized); `setSessionCookie(token)`, `clearSessionCookie()`
  - `safeNextPath(value: unknown): string`
  - `type FieldErrors`, `type ActionState`, `idleState`, `formText(formData, name): string`, `formValues(formData): Record<string,string>` (never includes `password`), `zodErrorState(error, values)`, `apiErrorState(error, values)`, `errorsFor(state, ...keys)`, `valueFor(state, key, fallback?)`
  - Server actions: `loginAction`, `signupAction`, `logoutAction`, `switchOrganizationAction`
  - Components: `Field` (render-prop wiring `id`, `aria-invalid`, `aria-describedby`), `TextField`, `TextareaField`, `SelectField`, `FormMessage`, `SubmitButton`

- [ ] **Step 1: Create the Next.js package**

`apps/web/package.json`:
```json
{
  "name": "@aico/web",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "next dev --port 3000",
    "build": "next build",
    "start": "next start --port 3000",
    "typecheck": "next typegen && tsc -p tsconfig.json",
    "lint": "eslint .",
    "test": "vitest run",
    "e2e": "pnpm --filter @aico/api build && next build && tsx e2e/reset-db.ts && playwright test"
  },
  "dependencies": {
    "@aico/shared": "workspace:*",
    "@aico/ui": "workspace:*",
    "lucide-react": "1.53.0",
    "next": "16.4.0",
    "next-themes": "0.4.6",
    "react": "19.3.0",
    "react-dom": "19.3.0",
    "server-only": "0.0.1",
    "sonner": "2.0.8",
    "zod": "4.6.5"
  },
  "devDependencies": {
    "@aico/config": "workspace:*",
    "@aico/database": "workspace:*",
    "@axe-core/playwright": "4.13.0",
    "@playwright/test": "1.64.0",
    "@tailwindcss/postcss": "4.3.3",
    "@testing-library/jest-dom": "7.0.1",
    "@testing-library/react": "16.3.3",
    "@testing-library/user-event": "14.6.7",
    "@types/node": "24.19.1",
    "@types/react": "19.3.0",
    "@types/react-dom": "19.3.0",
    "@vitejs/plugin-react": "6.1.2",
    "jsdom": "30.1.2",
    "tailwindcss": "4.3.3",
    "tsx": "4.23.15",
    "vitest": "5.0.3"
  }
}
```
(`@aico/database` is a **devDependency used only by `e2e/reset-db.ts`** to reset the E2E database; application code under `src/` must never import it.)

`apps/web/tsconfig.json`:
```json
{
  "extends": "@aico/config/tsconfig.react.json",
  "compilerOptions": {
    "plugins": [{ "name": "next" }],
    "paths": { "@/*": ["./src/*"] },
    "incremental": true
  },
  "include": ["next-env.d.ts", "src", "test", "e2e", "*.ts", ".next/types/**/*.ts", ".next/dev/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

`apps/web/next.config.ts`:
```ts
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@aico/shared', '@aico/ui'],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
```

`apps/web/postcss.config.mjs`:
```js
export default { plugins: { '@tailwindcss/postcss': {} } };
```

`apps/web/vitest.config.ts`:
```ts
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      'server-only': fileURLToPath(new URL('./test/server-only-stub.ts', import.meta.url)),
    },
  },
  test: { environment: 'jsdom', setupFiles: ['./test/setup.ts'], include: ['src/**/*.test.{ts,tsx}'] },
});
```

`apps/web/test/setup.ts`:
```ts
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(cleanup);
```

`apps/web/test/server-only-stub.ts`:
```ts
export {};
```

`apps/web/src/app/globals.css`:
```css
@import 'tailwindcss';
@import '@aico/ui/styles.css';
@source '../../../../packages/ui/src';
```

`apps/web/src/app/layout.tsx`:
```tsx
import type { Metadata } from 'next';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'AI Company', template: '%s · AI Company' },
  description: 'Run a software company staffed by AI agents.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh bg-background font-sans text-foreground antialiased">
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {children}
          <Toaster closeButton position="bottom-right" />
        </ThemeProvider>
      </body>
    </html>
  );
}
```

Run: `pnpm install`

- [ ] **Step 2: Write failing tests for the API request layer, action state and paths**

`apps/web/src/lib/api/request.test.ts`:
```ts
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { API_UNREACHABLE_MESSAGE, performApiRequest } from './request';

const base = { baseUrl: 'http://api.test', sessionCookieName: 'aico_session' } as const;
const schema = z.object({ ok: z.literal(true) });

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>().mockResolvedValue(
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
}

describe('performApiRequest', () => {
  it('parses successful responses and extracts the session token', async () => {
    const fetchImpl = respond(200, { ok: true }, { 'set-cookie': 'aico_session=tok123; Path=/; HttpOnly' });
    const result = await performApiRequest({ ...base, path: '/x', method: 'GET', parse: (j) => schema.parse(j), fetchImpl });
    expect(result).toEqual({ ok: true, data: { ok: true }, sessionToken: 'tok123' });
  });

  it('sends the client header, cookie, forwarded IP and JSON body', async () => {
    const fetchImpl = respond(200, { ok: true });
    await performApiRequest({
      ...base,
      path: '/api/v1/things',
      method: 'POST',
      body: { a: 1 },
      cookie: 'aico_session=abc',
      forwardedFor: '203.0.113.9',
      parse: (j) => schema.parse(j),
      fetchImpl,
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://api.test/api/v1/things');
    expect(init?.headers).toMatchObject({
      'x-requested-with': 'ai-company-web',
      cookie: 'aico_session=abc',
      'x-forwarded-for': '203.0.113.9',
      'content-type': 'application/json',
    });
    expect(init?.body).toBe('{"a":1}');
  });

  it('returns null data for 204 responses', async () => {
    const result = await performApiRequest({ ...base, path: '/x', method: 'DELETE', parse: () => null, fetchImpl: respond(204, null) });
    expect(result).toEqual({ ok: true, data: null, sessionToken: null });
  });

  it('surfaces API error bodies', async () => {
    const fetchImpl = respond(409, { error: { code: 'CONFLICT', message: 'Taken.' } });
    const result = await performApiRequest({ ...base, path: '/x', method: 'POST', parse: () => null, fetchImpl });
    expect(result).toEqual({ ok: false, error: { status: 409, code: 'CONFLICT', message: 'Taken.' } });
  });

  it('reports an unreachable API instead of throwing', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const result = await performApiRequest({ ...base, path: '/x', method: 'GET', parse: () => null, fetchImpl });
    expect(result).toEqual({ ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: API_UNREACHABLE_MESSAGE } });
  });

  it('treats malformed error bodies and unexpected success bodies as INTERNAL', async () => {
    const badError = await performApiRequest({
      ...base,
      path: '/x',
      method: 'GET',
      parse: () => null,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>', { status: 502 })),
    });
    expect(badError).toMatchObject({ ok: false, error: { status: 502, code: 'INTERNAL' } });
    const badBody = await performApiRequest({ ...base, path: '/x', method: 'GET', parse: (j) => schema.parse(j), fetchImpl: respond(200, { nope: 1 }) });
    expect(badBody).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });
});
```

`apps/web/src/lib/actions/state.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { loginBodySchema } from '@aico/shared';
import { API_UNREACHABLE_MESSAGE } from '../api/request';
import { apiErrorState, errorsFor, formValues, valueFor, zodErrorState } from './state';

describe('action state helpers', () => {
  it('maps API validation details to field errors', () => {
    const state = apiErrorState(
      {
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'Request validation failed.',
        details: [{ path: '/config/model', message: 'Unknown model for provider' }],
      },
      {},
    );
    expect(errorsFor(state, 'config.model')).toEqual(['Unknown model for provider']);
  });

  it('uses a helpful message when the API is unreachable', () => {
    const state = apiErrorState({ status: 0, code: 'API_UNREACHABLE', message: 'x' }, {});
    expect(state).toMatchObject({ status: 'error', message: API_UNREACHABLE_MESSAGE });
  });

  it('collects Zod issues by dotted path and keeps entered values', () => {
    const parsed = loginBodySchema.safeParse({ email: 'nope', password: '' });
    expect(parsed.success).toBe(false);
    const state = zodErrorState(parsed.error!, { email: 'nope' });
    expect(errorsFor(state, 'email')?.[0]).toMatch(/valid email/);
    expect(valueFor(state, 'email')).toBe('nope');
  });

  it('never echoes passwords back into the form', () => {
    const data = new FormData();
    data.set('email', 'a@b.co');
    data.set('password', 'secret secret');
    expect(formValues(data)).toEqual({ email: 'a@b.co' });
  });
});
```

`apps/web/src/lib/paths.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { safeNextPath } from './paths';

describe('safeNextPath', () => {
  it.each([
    ['/organization?tab=agents', '/organization?tab=agents'],
    ['//evil.example', '/'],
    ['https://evil.example', '/'],
    ['/\\evil.example', '/'],
    [null, '/'],
    ['', '/'],
  ])('%s → %s', (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });
});
```

`apps/web/src/components/forms/field.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TextField } from './field';

describe('TextField', () => {
  it('associates the label, hint and errors with the input', () => {
    render(<TextField name="email" label="Email" hint="We never share it." errors={['Enter a valid email address']} />);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('We never share it. Enter a valid email address');
  });

  it('is not marked invalid without errors', () => {
    render(<TextField name="name" label="Name" />);
    expect(screen.getByLabelText('Name')).not.toHaveAttribute('aria-invalid');
  });
});
```

Run: `pnpm --filter @aico/web test`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement the request layer, config, cookies and session**

`apps/web/src/lib/api/request.ts`:
```ts
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE, type ErrorCode, errorResponseSchema } from '@aico/shared';

export type ApiErrorCode = ErrorCode | 'API_UNREACHABLE';
export interface ApiError {
  status: number;
  code: ApiErrorCode;
  message: string;
  details?: unknown;
}
export type ApiResult<T> = { ok: true; data: T; sessionToken: string | null } | { ok: false; error: ApiError };
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

export const API_UNREACHABLE_MESSAGE = 'The API server could not be reached. Check that it is running, then try again.';

export interface ApiRequestInput<T> {
  baseUrl: string;
  path: string;
  method: HttpMethod;
  body?: unknown;
  parse: (json: unknown) => T;
  sessionCookieName: string;
  cookie?: string | undefined;
  forwardedFor?: string | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function readSessionToken(response: Response, cookieName: string): string | null {
  for (const header of response.headers.getSetCookie()) {
    if (!header.startsWith(`${cookieName}=`)) continue;
    const value = header.slice(cookieName.length + 1).split(';')[0] ?? '';
    return value.length > 0 ? value : null;
  }
  return null;
}

export async function performApiRequest<T>(input: ApiRequestInput<T>): Promise<ApiResult<T>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const headers: Record<string, string> = { [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: 'application/json' };
  if (input.body !== undefined) headers['content-type'] = 'application/json';
  if (input.cookie) headers.cookie = input.cookie;
  if (input.forwardedFor) headers['x-forwarded-for'] = input.forwardedFor;

  let response: Response;
  try {
    response = await fetchImpl(new URL(input.path, input.baseUrl), {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      cache: 'no-store',
      signal: AbortSignal.timeout(input.timeoutMs ?? 10_000),
    });
  } catch {
    return { ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: API_UNREACHABLE_MESSAGE } };
  }

  const json: unknown = response.status === 204 ? null : await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = errorResponseSchema.safeParse(json);
    return {
      ok: false,
      error: parsed.success
        ? { status: response.status, ...parsed.data.error }
        : { status: response.status, code: 'INTERNAL', message: `The API returned an unexpected error (${response.status}).` },
    };
  }
  try {
    return { ok: true, data: input.parse(json), sessionToken: readSessionToken(response, input.sessionCookieName) };
  } catch {
    return {
      ok: false,
      error: { status: response.status, code: 'INTERNAL', message: 'The API returned a response this app does not understand.' },
    };
  }
}
```

`apps/web/src/lib/config.ts`:
```ts
import 'server-only';

export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4000';
export const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME ?? 'aico_session';
export const SESSION_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';
```

`apps/web/src/lib/api/client.ts`:
```ts
import 'server-only';
import { cookies, headers } from 'next/headers';
import type { z } from 'zod';
import { API_URL, SESSION_COOKIE_NAME } from '../config';
import { type ApiResult, type HttpMethod, performApiRequest } from './request';

async function forwardingContext() {
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return {
    baseUrl: API_URL,
    sessionCookieName: SESSION_COOKIE_NAME,
    cookie: token ? `${SESSION_COOKIE_NAME}=${token}` : undefined,
    forwardedFor: headerStore.get('x-forwarded-for')?.split(',')[0]?.trim() || undefined,
  };
}

export async function apiGet<S extends z.ZodType>(path: string, schema: S): Promise<ApiResult<z.output<S>>> {
  return performApiRequest({ ...(await forwardingContext()), path, method: 'GET', parse: (json) => schema.parse(json) });
}

export async function apiSend<S extends z.ZodType>(
  method: Exclude<HttpMethod, 'GET'>,
  path: string,
  body: unknown,
  schema: S,
): Promise<ApiResult<z.output<S>>> {
  return performApiRequest({ ...(await forwardingContext()), path, method, body, parse: (json) => schema.parse(json) });
}

export async function apiSendNoContent(
  method: Exclude<HttpMethod, 'GET'>,
  path: string,
  body?: unknown,
): Promise<ApiResult<null>> {
  return performApiRequest({ ...(await forwardingContext()), path, method, body, parse: () => null });
}
```

`apps/web/src/lib/session-cookie.ts`:
```ts
import 'server-only';
import { cookies } from 'next/headers';
import { IS_PRODUCTION, SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_COOKIE_NAME } from './config';

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PRODUCTION,
    path: '/',
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE_NAME);
}
```

`apps/web/src/lib/session.ts`:
```ts
import 'server-only';
import { cache } from 'react';
import { meResponseSchema } from '@aico/shared';
import { apiGet } from './api/client';

/** Memoized per request: layouts and pages can both call it without extra API round trips. */
export const getMe = cache(() => apiGet('/api/v1/auth/me', meResponseSchema));
```

`apps/web/src/lib/paths.ts`:
```ts
/** Only allow same-origin relative paths as post-login redirect targets. */
export function safeNextPath(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/';
  }
  return value;
}
```

- [ ] **Step 4: Implement action state helpers**

`apps/web/src/lib/actions/state.ts`:
```ts
import type { z } from 'zod';
import { API_UNREACHABLE_MESSAGE, type ApiError } from '../api/request';

export type FieldErrors = Record<string, string[]>;
export type ActionState =
  | { status: 'idle' }
  | { status: 'success'; message: string; data?: Record<string, string> }
  | { status: 'error'; message: string; fieldErrors: FieldErrors; values: Record<string, string> };

export const idleState: ActionState = { status: 'idle' };

const SECRET_FIELDS = new Set(['password']);

export function formText(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

export function formValues(formData: FormData): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string' && !SECRET_FIELDS.has(key) && !key.startsWith('$')) values[key] = value;
  }
  return values;
}

function addError(errors: FieldErrors, key: string, message: string): void {
  (errors[key] ??= []).push(message);
}

export function zodErrorState(error: z.ZodError, values: Record<string, string>): ActionState {
  const fieldErrors: FieldErrors = {};
  for (const issue of error.issues) addError(fieldErrors, issue.path.map(String).join('.') || '_form', issue.message);
  return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors, values };
}

function isIssueList(value: unknown): value is { path: string; message: string }[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        'path' in item &&
        typeof item.path === 'string' &&
        'message' in item &&
        typeof item.message === 'string',
    )
  );
}

export function apiErrorState(error: ApiError, values: Record<string, string>): ActionState {
  const fieldErrors: FieldErrors = {};
  if (error.code === 'VALIDATION_FAILED' && isIssueList(error.details)) {
    for (const issue of error.details) addError(fieldErrors, issue.path.replace(/^\//, '').replaceAll('/', '.'), issue.message);
  }
  const message = error.code === 'API_UNREACHABLE' ? API_UNREACHABLE_MESSAGE : error.message;
  return { status: 'error', message, fieldErrors, values };
}

export function errorsFor(state: ActionState, ...keys: string[]): string[] | undefined {
  if (state.status !== 'error') return undefined;
  const messages = keys.flatMap((key) => state.fieldErrors[key] ?? []);
  return messages.length > 0 ? messages : undefined;
}

export function valueFor(state: ActionState, key: string, fallback = ''): string {
  return state.status === 'error' ? (state.values[key] ?? fallback) : fallback;
}
```

- [ ] **Step 5: Implement form components**

`apps/web/src/components/forms/field.tsx`:
```tsx
import type { ComponentProps, ReactNode } from 'react';
import { Input, Label, Select, Textarea } from '@aico/ui';

interface ControlProps {
  id: string;
  name: string;
  'aria-invalid': true | undefined;
  'aria-describedby': string | undefined;
}

interface FieldProps {
  name: string;
  label: string;
  hint?: ReactNode;
  errors?: string[] | undefined;
  children: (props: ControlProps) => ReactNode;
}

export function Field({ name, label, hint, errors, children }: FieldProps) {
  const id = `field-${name}`;
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = errors && errors.length > 0 ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, name, 'aria-invalid': errorId ? true : undefined, 'aria-describedby': describedBy })}
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {errorId ? (
        <p id={errorId} className="text-xs text-destructive">
          {errors?.join(' ')}
        </p>
      ) : null}
    </div>
  );
}

type Shared = { name: string; label: string; hint?: ReactNode; errors?: string[] | undefined };

export function TextField({ name, label, hint, errors, ...props }: Shared & Omit<ComponentProps<'input'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors}>
      {(control) => <Input {...control} {...props} />}
    </Field>
  );
}

export function TextareaField({
  name,
  label,
  hint,
  errors,
  ...props
}: Shared & Omit<ComponentProps<'textarea'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors}>
      {(control) => <Textarea {...control} {...props} />}
    </Field>
  );
}

export function SelectField({
  name,
  label,
  hint,
  errors,
  children,
  ...props
}: Shared & Omit<ComponentProps<'select'>, 'id' | 'name'>) {
  return (
    <Field name={name} label={label} hint={hint} errors={errors}>
      {(control) => (
        <Select {...control} {...props}>
          {children}
        </Select>
      )}
    </Field>
  );
}
```

`apps/web/src/components/forms/form-message.tsx`:
```tsx
import type { ActionState } from '@/lib/actions/state';

export function FormMessage({ state }: { state: ActionState }) {
  return (
    <>
      <div role="alert" className="empty:hidden rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
        {state.status === 'error' ? state.message : null}
      </div>
      <div role="status" aria-live="polite" className="empty:hidden text-sm text-success">
        {state.status === 'success' ? state.message : null}
      </div>
    </>
  );
}
```

`apps/web/src/components/forms/submit-button.tsx`:
```tsx
import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '@aico/ui';

export function SubmitButton({
  pending,
  pendingLabel,
  children,
  disabled,
  ...props
}: Omit<ButtonProps, 'type'> & { pending: boolean; pendingLabel: string; children: ReactNode }) {
  const isDisabled = pending || Boolean(disabled);
  return (
    <Button type="submit" disabled={isDisabled} aria-disabled={isDisabled} {...props}>
      {pending ? pendingLabel : children}
    </Button>
  );
}
```

Run: `pnpm --filter @aico/web test`
Expected: PASS (4 files).

- [ ] **Step 6: Implement auth server actions**

`apps/web/src/lib/actions/auth.ts`:
```ts
'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { loginBodySchema, meResponseSchema, signupBodySchema, switchOrganizationBodySchema } from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { safeNextPath } from '../paths';
import { clearSessionCookie, setSessionCookie } from '../session-cookie';
import { type ActionState, apiErrorState, formText, formValues, zodErrorState } from './state';

const NO_SESSION = 'The server did not start a session. Try again.';

export async function loginAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const parsed = loginBodySchema.safeParse({ email: formText(formData, 'email'), password: formText(formData, 'password') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/auth/login', parsed.data, meResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  if (!result.sessionToken) return { status: 'error', message: NO_SESSION, fieldErrors: {}, values };
  await setSessionCookie(result.sessionToken);
  redirect(safeNextPath(formText(formData, 'next')));
}

export async function signupAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const parsed = signupBodySchema.safeParse({
    name: formText(formData, 'name'),
    email: formText(formData, 'email'),
    password: formText(formData, 'password'),
    organizationName: formText(formData, 'organizationName'),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/auth/signup', parsed.data, meResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  if (!result.sessionToken) return { status: 'error', message: NO_SESSION, fieldErrors: {}, values };
  await setSessionCookie(result.sessionToken);
  redirect('/');
}

export async function logoutAction(formData: FormData): Promise<void> {
  // Clear the local cookie even if the API is unreachable; the server session expires on its own.
  await apiSendNoContent('POST', '/api/v1/auth/logout');
  await clearSessionCookie();
  const next = safeNextPath(formText(formData, 'next'));
  redirect(next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
}

export async function switchOrganizationAction(formData: FormData): Promise<void> {
  const parsed = switchOrganizationBodySchema.safeParse({ organizationId: formText(formData, 'organizationId') });
  if (!parsed.success) return;
  const result = await apiSend('POST', '/api/v1/auth/switch-organization', parsed.data, meResponseSchema);
  if (result.ok) revalidatePath('/', 'layout');
  redirect('/');
}
```

- [ ] **Step 7: Implement the proxy and auth pages**

`apps/web/src/proxy.ts`:
```ts
import { type NextRequest, NextResponse } from 'next/server';

const PUBLIC_PREFIXES = ['/login', '/signup', '/invite'];
const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME ?? 'aico_session';

/** Fast redirect for visitors without a session cookie. The API remains the authority on session validity. */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isPublic = PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (isPublic || request.cookies.has(SESSION_COOKIE_NAME)) return NextResponse.next();
  const loginUrl = new URL('/login', request.url);
  if (pathname !== '/') loginUrl.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
```

`apps/web/src/app/(auth)/layout.tsx`:
```tsx
import type { ReactNode } from 'react';

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main id="main-content" className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <p className="mb-6 text-center text-sm font-semibold tracking-tight">AI Company</p>
        {children}
      </div>
    </main>
  );
}
```

`apps/web/src/app/(auth)/login/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader } from '@aico/ui';
import { safeNextPath } from '@/lib/paths';
import { LoginForm } from './login-form';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">Sign in</h1>
        <CardDescription>Manage your AI organization.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <LoginForm next={safeNextPath(next)} />
        <p className="text-sm text-muted-foreground">
          New here?{' '}
          <Link className="font-medium text-foreground underline underline-offset-4" href="/signup">
            Create a company
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
```

`apps/web/src/app/(auth)/login/login-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { loginAction } from '@/lib/actions/auth';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(loginAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <input type="hidden" name="next" value={next} />
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        required
        defaultValue={valueFor(state, 'email')}
        errors={errorsFor(state, 'email')}
      />
      <TextField
        name="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        errors={errorsFor(state, 'password')}
      />
      <SubmitButton pending={pending} pendingLabel="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}
```

`apps/web/src/app/(auth)/signup/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, CardContent, CardDescription, CardHeader } from '@aico/ui';
import { SignupForm } from './signup-form';

export const metadata: Metadata = { title: 'Create your company' };

export default function SignupPage() {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">Create your company</h1>
        <CardDescription>You will be its owner. Departments are set up for you; agents are registered by you.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <SignupForm />
        <p className="text-sm text-muted-foreground">
          Already have an account?{' '}
          <Link className="font-medium text-foreground underline underline-offset-4" href="/login">
            Sign in
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
```

`apps/web/src/app/(auth)/signup/signup-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { signupAction } from '@/lib/actions/auth';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signupAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <TextField name="name" label="Your name" autoComplete="name" required defaultValue={valueFor(state, 'name')} errors={errorsFor(state, 'name')} />
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        required
        defaultValue={valueFor(state, 'email')}
        errors={errorsFor(state, 'email')}
      />
      <TextField
        name="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        hint="At least 12 characters."
        required
        errors={errorsFor(state, 'password')}
      />
      <TextField
        name="organizationName"
        label="Company name"
        autoComplete="organization"
        required
        defaultValue={valueFor(state, 'organizationName')}
        errors={errorsFor(state, 'organizationName')}
      />
      <SubmitButton pending={pending} pendingLabel="Creating…">
        Create company
      </SubmitButton>
    </form>
  );
}
```

Temporary `apps/web/src/app/(app)/page.tsx` (replaced in Task 12):
```tsx
import { redirect } from 'next/navigation';
import { getMe } from '@/lib/session';

export default async function HomePage() {
  const me = await getMe();
  if (!me.ok) redirect('/login');
  return (
    <main id="main-content" className="p-8">
      <h1 className="text-xl font-semibold">Signed in as {me.data.user.name}</h1>
    </main>
  );
}
```

- [ ] **Step 8: Verify tests, types, lint, build and a manual sign-up**

Run: `pnpm --filter @aico/web test && pnpm --filter @aico/web typecheck && pnpm --filter @aico/web lint && pnpm --filter @aico/web build`
Expected: tests pass; typecheck/lint exit 0; `next build` completes and lists `/login`, `/signup`, `/`.

Then with `pnpm db:start` running in one terminal and `pnpm dev` in another, open `http://localhost:3000`: you are redirected to `/login`; sign up a new company; you land on `/` showing "Signed in as <name>". Use the `run` skill or Playwright MCP to drive this check and capture a screenshot if a browser tool is available; otherwise report that the manual check was not performed.

- [ ] **Step 9: Commit**

```bash
git add apps/web pnpm-lock.yaml
git commit -m "feat(web): add Next.js app with API client, session cookie handling, sign-in and sign-up

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: App shell, navigation, state components and Company Overview

**Files:**
- Create: `apps/web/src/lib/navigation.ts`, `src/lib/format.ts`, `src/lib/permissions.ts`
- Create: `apps/web/src/components/shell/app-shell.tsx`, `sidebar-nav.tsx`, `mobile-nav.tsx`, `org-switcher.tsx`, `user-menu.tsx`, `theme-toggle.tsx`
- Create: `apps/web/src/components/states/api-error-state.tsx`, `empty-state.tsx`, `not-yet-active.tsx`, `page-header.tsx`, `no-organization.tsx`
- Create: `apps/web/src/app/(app)/layout.tsx`, `(app)/loading.tsx`, `(app)/error.tsx`, `(app)/[section]/page.tsx`
- Replace: `apps/web/src/app/(app)/page.tsx` (Company Overview)
- Test: `apps/web/src/lib/navigation.test.ts`, `src/lib/format.test.ts`, `src/lib/permissions.test.ts`, `src/components/states/api-error-state.test.tsx`, `src/components/shell/sidebar-nav.test.tsx`

**Interfaces:**
- Consumes: Task 11 (`getMe`, `apiGet`, `ApiError`, `logoutAction`, `switchOrganizationAction`), `@aico/shared` (`overviewResponseSchema`, `Me`, `AuditLogEntry`, `AUDIT_ACTIONS`, `MemberRole`, `hasAtLeastRole`, `MEMBER_ROLE_LABELS`).
- Produces:
  - `interface NavItem { href: string; slug: string; label: string; icon: LucideIcon; availableInPhase: number | null; summary: string }`, `NAV_ITEMS: readonly NavItem[]` (11 items, brief order), `UPCOMING_SECTIONS: readonly NavItem[]`, `findUpcomingSection(slug): NavItem | undefined`, `isActivePath(pathname, href): boolean`
  - `describeAuditEntry(entry: AuditLogEntry): string`, `formatDateTime(iso: string): string`
  - `canManage(role: MemberRole): boolean` (ADMIN+), `isOwner(role): boolean`
  - Components: `AppShell({ me, children })`, `PageHeader({ title, description?, actions? })`, `ApiErrorState({ error, title? })` (client, retry via `router.refresh()`), `EmptyState({ title, description, action? })`, `NotYetActive({ title, phase, items? })`, `NoOrganization({ name })`

- [ ] **Step 1: Write failing tests**

`apps/web/src/lib/navigation.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { findUpcomingSection, isActivePath, NAV_ITEMS, UPCOMING_SECTIONS } from './navigation';

describe('navigation', () => {
  it('lists the eleven sections from the brief in order', () => {
    expect(NAV_ITEMS.map((item) => item.label)).toEqual([
      'Company Overview',
      'Organization',
      'Projects',
      'Task Board',
      'Agent Activity',
      'Agent Conversations',
      'Repositories',
      'Artifacts',
      'Approvals',
      'Budget and Usage',
      'Settings',
    ]);
  });

  it('marks only Overview, Organization and Settings as available in Phase 1', () => {
    expect(NAV_ITEMS.filter((i) => i.availableInPhase === null).map((i) => i.slug)).toEqual(['', 'organization', 'settings']);
    expect(UPCOMING_SECTIONS.every((i) => (i.availableInPhase ?? 0) >= 2)).toBe(true);
  });

  it('finds upcoming sections by slug', () => {
    expect(findUpcomingSection('projects')?.label).toBe('Projects');
    expect(findUpcomingSection('organization')).toBeUndefined();
  });

  it('matches active paths without treating / as a prefix of everything', () => {
    expect(isActivePath('/', '/')).toBe(true);
    expect(isActivePath('/organization', '/')).toBe(false);
    expect(isActivePath('/organization/agents/1', '/organization')).toBe(true);
    expect(isActivePath('/organizations', '/organization')).toBe(false);
  });
});
```

`apps/web/src/lib/format.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, type AuditLogEntry } from '@aico/shared';
import { describeAuditEntry } from './format';

const entry = (action: string, metadata: Record<string, unknown> = {}): AuditLogEntry => ({
  id: '0190a000-0000-7000-8000-000000000000',
  action,
  targetType: 'agent',
  targetId: null,
  metadata,
  actor: { id: '0190a000-0000-7000-8000-000000000001', name: 'Ada' },
  ip: null,
  createdAt: '2026-10-09T12:00:00.000Z',
});

describe('describeAuditEntry', () => {
  it('describes every known action', () => {
    for (const action of Object.values(AUDIT_ACTIONS)) {
      expect(describeAuditEntry(entry(action)), action).not.toMatch(/^Unknown/);
    }
  });

  it('includes useful metadata', () => {
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.AGENT_CREATED, { name: 'CEO' }))).toBe('Ada registered agent “CEO”');
    expect(describeAuditEntry(entry(AUDIT_ACTIONS.MEMBER_ROLE_CHANGED, { from: 'VIEWER', to: 'ADMIN' }))).toBe(
      'Ada changed a member’s role from Viewer to Admin',
    );
  });

  it('falls back for unknown actions', () => {
    expect(describeAuditEntry(entry('something.new'))).toBe('Unknown action: something.new');
  });
});
```

`apps/web/src/lib/permissions.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { canManage, isOwner } from './permissions';

describe('permissions', () => {
  it('lets admins and owners manage', () => {
    expect([canManage('OWNER'), canManage('ADMIN'), canManage('VIEWER')]).toEqual([true, true, false]);
    expect([isOwner('OWNER'), isOwner('ADMIN')]).toEqual([true, false]);
  });
});
```

`apps/web/src/components/states/api-error-state.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const { ApiErrorState } = await import('./api-error-state');

describe('ApiErrorState', () => {
  it('explains an unreachable API and retries by refreshing', async () => {
    render(<ApiErrorState error={{ status: 0, code: 'API_UNREACHABLE', message: 'x' }} />);
    expect(screen.getByRole('heading', { name: 'Can’t reach the API' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('shows the API message for other errors', () => {
    render(<ApiErrorState error={{ status: 404, code: 'NOT_FOUND', message: 'Agent not found.' }} />);
    expect(screen.getByText('Agent not found.')).toBeInTheDocument();
  });
});
```

`apps/web/src/components/shell/sidebar-nav.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/organization/agents/123' }));

const { SidebarNav } = await import('./sidebar-nav');

describe('SidebarNav', () => {
  it('marks the current section and labels upcoming phases', () => {
    render(<SidebarNav />);
    expect(screen.getByRole('link', { name: /Organization/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /Company Overview/ })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: /Projects.*Phase 2/ })).toBeInTheDocument();
  });
});
```

Run: `pnpm --filter @aico/web test`
Expected: FAIL — new modules not found.

- [ ] **Step 2: Implement navigation, formatting and permissions**

`apps/web/src/lib/navigation.ts`:
```ts
import {
  Activity,
  FileText,
  FolderKanban,
  GitBranch,
  LayoutDashboard,
  type LucideIcon,
  MessagesSquare,
  Network,
  Settings,
  ShieldCheck,
  SquareKanban,
  Wallet,
} from 'lucide-react';

export interface NavItem {
  href: string;
  slug: string;
  label: string;
  icon: LucideIcon;
  /** null = available now; otherwise the implementation phase that delivers it. */
  availableInPhase: number | null;
  summary: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', slug: '', label: 'Company Overview', icon: LayoutDashboard, availableInPhase: null, summary: 'Company status at a glance.' },
  { href: '/organization', slug: 'organization', label: 'Organization', icon: Network, availableInPhase: null, summary: 'Departments and AI agents.' },
  { href: '/projects', slug: 'projects', label: 'Projects', icon: FolderKanban, availableInPhase: 2, summary: 'Submit project briefs and follow them through the AI organization.' },
  { href: '/tasks', slug: 'tasks', label: 'Task Board', icon: SquareKanban, availableInPhase: 2, summary: 'Tasks created and delegated by agents, with their dependencies and status.' },
  { href: '/activity', slug: 'activity', label: 'Agent Activity', icon: Activity, availableInPhase: 2, summary: 'Live execution: current task, tool calls, tokens, cost, logs and retries.' },
  { href: '/conversations', slug: 'conversations', label: 'Agent Conversations', icon: MessagesSquare, availableInPhase: 2, summary: 'Agent, department, project and task channels with structured handoffs.' },
  { href: '/repositories', slug: 'repositories', label: 'Repositories', icon: GitBranch, availableInPhase: 4, summary: 'Connected GitHub repositories, branches and pull requests.' },
  { href: '/artifacts', slug: 'artifacts', label: 'Artifacts', icon: FileText, availableInPhase: 3, summary: 'Requirements, backlogs, designs and technical plans produced by agents.' },
  { href: '/approvals', slug: 'approvals', label: 'Approvals', icon: ShieldCheck, availableInPhase: 2, summary: 'High-risk operations waiting for your decision.' },
  { href: '/budget', slug: 'budget', label: 'Budget and Usage', icon: Wallet, availableInPhase: 2, summary: 'AI spend by project, department, agent and model, with enforced limits.' },
  { href: '/settings', slug: 'settings', label: 'Settings', icon: Settings, availableInPhase: null, summary: 'Members, invitations and audit log.' },
];

export const UPCOMING_SECTIONS: readonly NavItem[] = NAV_ITEMS.filter((item) => item.availableInPhase !== null);

export function findUpcomingSection(slug: string): NavItem | undefined {
  return UPCOMING_SECTIONS.find((item) => item.slug === slug);
}

export function isActivePath(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}
```
(If an icon name does not exist in `lucide-react@1.53.0`, typecheck fails on the import; replace it with the closest existing icon and note it in the commit.)

`apps/web/src/lib/format.ts`:
```ts
import { AUDIT_ACTIONS, type AuditLogEntry, MEMBER_ROLE_LABELS, MEMBER_ROLES, type MemberRole } from '@aico/shared';

const dateTimeFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

/** Rendered on the server; UTC keeps output deterministic and is labelled as such. */
export function formatDateTime(iso: string): string {
  return `${dateTimeFormat.format(new Date(iso))} UTC`;
}

function text(metadata: Record<string, unknown>, key: string): string | undefined {
  const value = metadata[key];
  return typeof value === 'string' ? value : undefined;
}

function isMemberRole(value: string | undefined): value is MemberRole {
  return value !== undefined && (MEMBER_ROLES as readonly string[]).includes(value);
}

function roleLabel(value: string | undefined): string {
  return isMemberRole(value) ? MEMBER_ROLE_LABELS[value] : (value ?? 'unknown');
}

const quoted = (value: string | undefined) => (value ? ` “${value}”` : '');

export function describeAuditEntry(entry: AuditLogEntry): string {
  const actor = entry.actor?.name ?? 'System';
  const m = entry.metadata;
  switch (entry.action) {
    case AUDIT_ACTIONS.USER_SIGNED_UP:
      return `${actor} created their account`;
    case AUDIT_ACTIONS.USER_LOGGED_IN:
      return `${actor} signed in`;
    case AUDIT_ACTIONS.USER_LOGGED_OUT:
      return `${actor} signed out`;
    case AUDIT_ACTIONS.ORGANIZATION_CREATED:
      return `${actor} created the organization${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.SESSION_ORGANIZATION_SWITCHED:
      return `${actor} switched to this organization`;
    case AUDIT_ACTIONS.DEPARTMENT_CREATED:
      return `${actor} created department${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.DEPARTMENT_UPDATED:
      return `${actor} updated a department`;
    case AUDIT_ACTIONS.DEPARTMENT_DELETED:
      return `${actor} deleted department${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.AGENT_CREATED:
      return `${actor} registered agent${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.AGENT_UPDATED:
      return `${actor} updated an agent`;
    case AUDIT_ACTIONS.AGENT_CONFIG_VERSION_CREATED:
      return `${actor} saved agent configuration version ${String(m.version ?? '')}`.trimEnd();
    case AUDIT_ACTIONS.AGENT_DELETED:
      return `${actor} deleted agent${quoted(text(m, 'name'))}`;
    case AUDIT_ACTIONS.INVITATION_CREATED:
      return `${actor} invited ${text(m, 'email') ?? 'someone'} as ${roleLabel(text(m, 'role'))}`;
    case AUDIT_ACTIONS.INVITATION_REVOKED:
      return `${actor} revoked the invitation for ${text(m, 'email') ?? 'someone'}`;
    case AUDIT_ACTIONS.INVITATION_ACCEPTED:
      return `${actor} joined as ${roleLabel(text(m, 'role'))}`;
    case AUDIT_ACTIONS.MEMBER_ROLE_CHANGED:
      return `${actor} changed a member’s role from ${roleLabel(text(m, 'from'))} to ${roleLabel(text(m, 'to'))}`;
    case AUDIT_ACTIONS.MEMBER_REMOVED:
      return `${actor} removed ${text(m, 'email') ?? 'a member'}`;
    default:
      return `Unknown action: ${entry.action}`;
  }
}
```

`apps/web/src/lib/permissions.ts`:
```ts
import { hasAtLeastRole, type MemberRole } from '@aico/shared';

export const canManage = (role: MemberRole) => hasAtLeastRole(role, 'ADMIN');
export const isOwner = (role: MemberRole) => role === 'OWNER';
```

- [ ] **Step 3: Implement state components**

`apps/web/src/components/states/page-header.tsx`:
```tsx
import type { ReactNode } from 'react';

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="truncate text-2xl font-semibold tracking-tight">{title}</h1>
        {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
```

`apps/web/src/components/states/api-error-state.tsx`:
```tsx
'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@aico/ui';
import type { ApiError } from '@/lib/api/request';

export function ApiErrorState({ error, title }: { error: ApiError; title?: string }) {
  const router = useRouter();
  const unreachable = error.code === 'API_UNREACHABLE';
  return (
    <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-border bg-card p-6">
      <h2 className="text-base font-semibold">{unreachable ? 'Can’t reach the API' : (title ?? 'Something went wrong')}</h2>
      <p className="text-sm text-muted-foreground">
        {unreachable
          ? 'The dashboard is running, but the API server is not responding. Check that it is running, then try again.'
          : error.message}
      </p>
      <Button variant="outline" onClick={() => router.refresh()}>
        Try again
      </Button>
    </div>
  );
}
```

`apps/web/src/components/states/empty-state.tsx`:
```tsx
import type { ReactNode } from 'react';

export function EmptyState({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-2 rounded-lg border border-dashed border-border px-6 py-10 text-center">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="max-w-md text-sm text-muted-foreground">{description}</p>
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
```

`apps/web/src/components/states/not-yet-active.tsx`:
```tsx
import { Badge } from '@aico/ui';

export function NotYetActive({ title, phase, description, items }: { title: string; phase: number; description: string; items?: string[] }) {
  return (
    <section aria-labelledby="not-yet-active-title" className="grid gap-3 rounded-lg border border-dashed border-border p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="not-yet-active-title" className="text-base font-semibold">
          {title}
        </h2>
        <Badge variant="outline">Available in Phase {phase}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">{description}</p>
      {items && items.length > 0 ? (
        <ul className="grid gap-1 text-sm text-muted-foreground sm:grid-cols-2">
          {items.map((item) => (
            <li key={item}>{item}: not yet active</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
```

`apps/web/src/components/states/no-organization.tsx`:
```tsx
import { Button } from '@aico/ui';
import { logoutAction } from '@/lib/actions/auth';

export function NoOrganization({ name }: { name: string }) {
  return (
    <main id="main-content" className="mx-auto grid max-w-md gap-4 px-4 py-24 text-center">
      <h1 className="text-xl font-semibold">You’re not part of an organization</h1>
      <p className="text-sm text-muted-foreground">
        {name}, your account is no longer a member of any organization. Ask an owner for a new invitation link.
      </p>
      <form action={logoutAction}>
        <Button type="submit" variant="outline">
          Sign out
        </Button>
      </form>
    </main>
  );
}
```

- [ ] **Step 4: Implement the shell**

`apps/web/src/components/shell/sidebar-nav.tsx`:
```tsx
'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@aico/ui';
import { isActivePath, NAV_ITEMS } from '@/lib/navigation';

export function SidebarNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main">
      <ul className="grid gap-0.5">
        {NAV_ITEMS.map((item) => {
          const active = isActivePath(pathname, item.href);
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.availableInPhase !== null ? (
                  <span className="text-[11px] text-muted-foreground">Phase {item.availableInPhase}</span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
```

`apps/web/src/components/shell/mobile-nav.tsx`:
```tsx
'use client';

import { Menu } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, DialogTrigger, DrawerContent } from '@aico/ui';
import { SidebarNav } from './sidebar-nav';

export function MobileNav() {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation">
          <Menu aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DrawerContent title="Navigation">
        <SidebarNav onNavigate={() => setOpen(false)} />
      </DrawerContent>
    </Dialog>
  );
}
```

`apps/web/src/components/shell/theme-toggle.tsx`:
```tsx
'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@aico/ui';

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Change theme">
          <Sun aria-hidden="true" className="dark:hidden" />
          <Moon aria-hidden="true" className="hidden dark:block" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? 'system'} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="light">
            <Sun aria-hidden="true" /> Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <Moon aria-hidden="true" /> Dark
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <Monitor aria-hidden="true" /> System
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
```

`apps/web/src/components/shell/org-switcher.tsx`:
```tsx
'use client';

import { ChevronsUpDown } from 'lucide-react';
import { useRef } from 'react';
import type { Me } from '@aico/shared';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@aico/ui';
import { switchOrganizationAction } from '@/lib/actions/auth';

export function OrgSwitcher({ me }: { me: Me }) {
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const active = me.activeOrganization;
  if (!active) return null;
  if (me.memberships.length < 2) return <span className="truncate text-sm font-medium">{active.organizationName}</span>;
  return (
    <form ref={formRef} action={switchOrganizationAction}>
      <input ref={inputRef} type="hidden" name="organizationId" defaultValue={active.organizationId} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="max-w-56" aria-label={`Organization: ${active.organizationName}. Switch organization`}>
            <span className="truncate">{active.organizationName}</span>
            <ChevronsUpDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Organizations</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={active.organizationId}
            onValueChange={(organizationId) => {
              if (!inputRef.current || organizationId === active.organizationId) return;
              inputRef.current.value = organizationId;
              formRef.current?.requestSubmit();
            }}
          >
            {me.memberships.map((m) => (
              <DropdownMenuRadioItem key={m.organizationId} value={m.organizationId}>
                <span className="truncate">{m.organizationName}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </form>
  );
}
```

`apps/web/src/components/shell/user-menu.tsx`:
```tsx
import { LogOut } from 'lucide-react';
import { type Me, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Badge, Button } from '@aico/ui';
import { logoutAction } from '@/lib/actions/auth';

export function UserMenu({ me }: { me: Me }) {
  return (
    <div className="flex items-center gap-2">
      <div className="hidden min-w-0 text-right sm:block">
        <p className="truncate text-sm font-medium">{me.user.name}</p>
        <p className="truncate text-xs text-muted-foreground">{me.user.email}</p>
      </div>
      {me.activeOrganization ? <Badge variant="outline">{MEMBER_ROLE_LABELS[me.activeOrganization.role]}</Badge> : null}
      <form action={logoutAction}>
        <Button type="submit" variant="ghost" size="icon" aria-label="Sign out">
          <LogOut aria-hidden="true" />
        </Button>
      </form>
    </div>
  );
}
```

`apps/web/src/components/shell/app-shell.tsx`:
```tsx
import type { ReactNode } from 'react';
import type { Me } from '@aico/shared';
import { MobileNav } from './mobile-nav';
import { OrgSwitcher } from './org-switcher';
import { SidebarNav } from './sidebar-nav';
import { ThemeToggle } from './theme-toggle';
import { UserMenu } from './user-menu';

export function AppShell({ me, children }: { me: Me; children: ReactNode }) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[15rem_1fr]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-card focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <aside className="hidden border-r border-border px-3 py-4 lg:block">
        <p className="mb-4 px-2.5 text-sm font-semibold tracking-tight">AI Company</p>
        <SidebarNav />
      </aside>
      <div className="flex min-w-0 flex-col">
        <header className="flex h-14 items-center gap-2 border-b border-border px-4">
          <MobileNav />
          <div className="min-w-0 flex-1">
            <OrgSwitcher me={me} />
          </div>
          <ThemeToggle />
          <UserMenu me={me} />
        </header>
        <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
          {children}
        </main>
      </div>
    </div>
  );
}
```

- [ ] **Step 5: Implement the app layout, boundaries, upcoming sections and overview**

`apps/web/src/app/(app)/layout.tsx`:
```tsx
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { AppShell } from '@/components/shell/app-shell';
import { ApiErrorState } from '@/components/states/api-error-state';
import { NoOrganization } from '@/components/states/no-organization';
import { getMe } from '@/lib/session';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await getMe();
  if (!me.ok) {
    if (me.error.code === 'UNAUTHENTICATED') redirect('/login');
    return (
      <main id="main-content" className="mx-auto max-w-lg px-4 py-24">
        <ApiErrorState error={me.error} />
      </main>
    );
  }
  if (!me.data.activeOrganization) return <NoOrganization name={me.data.user.name} />;
  return <AppShell me={me.data}>{children}</AppShell>;
}
```

`apps/web/src/app/(app)/loading.tsx`:
```tsx
import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading…
      </span>
      <Skeleton className="h-8 w-56" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}
```

`apps/web/src/app/(app)/error.tsx`:
```tsx
'use client';

import { Button } from '@aico/ui';

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="grid justify-items-start gap-3 rounded-lg border border-border bg-card p-6">
      <h2 className="text-base font-semibold">This page failed to load</h2>
      <p className="text-sm text-muted-foreground">An unexpected error occurred while rendering. Try again.</p>
      <Button variant="outline" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
```

`apps/web/src/app/(app)/[section]/page.tsx`:
```tsx
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NotYetActive } from '@/components/states/not-yet-active';
import { PageHeader } from '@/components/states/page-header';
import { findUpcomingSection, UPCOMING_SECTIONS } from '@/lib/navigation';

export const dynamicParams = false;

export function generateStaticParams() {
  return UPCOMING_SECTIONS.map((section) => ({ section: section.slug }));
}

type Props = { params: Promise<{ section: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: findUpcomingSection((await params).section)?.label ?? 'Not found' };
}

export default async function UpcomingSectionPage({ params }: Props) {
  const section = findUpcomingSection((await params).section);
  if (!section || section.availableInPhase === null) notFound();
  return (
    <>
      <PageHeader title={section.label} description={section.summary} />
      <NotYetActive
        title={`${section.label} is not built yet`}
        phase={section.availableInPhase}
        description="This section will show real data once the features behind it exist. Nothing here is simulated."
      />
    </>
  );
}
```

Replace `apps/web/src/app/(app)/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { overviewResponseSchema } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { NotYetActive } from '@/components/states/not-yet-active';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { describeAuditEntry, formatDateTime } from '@/lib/format';

export const metadata: Metadata = { title: 'Company Overview' };

function Stat({ label, value, detail, href }: { label: string; value: number; detail?: string; href: string }) {
  return (
    <Card>
      <CardContent className="grid gap-1 pt-5">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-3xl font-semibold tabular-nums">{value}</p>
        <Link href={href} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
          {detail ?? 'View'}
        </Link>
      </CardContent>
    </Card>
  );
}

export default async function OverviewPage() {
  const overview = await apiGet('/api/v1/overview', overviewResponseSchema);
  if (!overview.ok) return <ApiErrorState error={overview.error} />;
  const { counts, recentActivity } = overview.data;

  return (
    <>
      <PageHeader title="Company Overview" description="Live configuration of your AI organization." />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Departments" value={counts.departments} href="/organization" detail="View organization" />
        <Stat label="Agents" value={counts.agents} href="/organization" detail={`${counts.enabledAgents} enabled`} />
        <Stat label="Members" value={counts.members} href="/settings/members" detail="Manage members" />
        <Stat label="Pending invitations" value={counts.pendingInvitations} href="/settings/invitations" detail="Manage invitations" />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_22rem]">
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <CardContent>
            {recentActivity.length === 0 ? (
              <EmptyState title="No activity yet" description="Changes to your organization will appear here." />
            ) : (
              <ol className="grid gap-3">
                {recentActivity.map((entry) => (
                  <li key={entry.id} className="grid gap-0.5 text-sm">
                    <span>{describeAuditEntry(entry)}</span>
                    <time dateTime={entry.createdAt} className="text-xs text-muted-foreground">
                      {formatDateTime(entry.createdAt)}
                    </time>
                  </li>
                ))}
              </ol>
            )}
            <Link href="/settings/audit-log" className="mt-4 inline-block text-sm underline underline-offset-4">
              View full audit log
            </Link>
          </CardContent>
        </Card>
        <NotYetActive
          title="Agent execution"
          phase={2}
          description="Agents are registered but do not run yet. These figures appear once real work is delegated."
          items={['Running agents', 'Tasks in progress', 'Completed tasks', 'Blocked tasks', 'Pending approvals', 'AI spending']}
        />
      </div>
    </>
  );
}
```

- [ ] **Step 6: Verify**

Run: `pnpm --filter @aico/web test && pnpm --filter @aico/web typecheck && pnpm --filter @aico/web lint && pnpm --filter @aico/web build`
Expected: all pass; build lists `/`, `/[section]` with 8 prerendered params, `/login`, `/signup`.

Manual check with `pnpm dev` (API + web) and `pnpm db:start`: sign in as `owner@example.com` / `dev-password-change-me` → overview shows Departments 9, Agents 2 (from seed), activity list; `/projects` shows "Available in Phase 2"; stop the API process and refresh `/` → "Can’t reach the API" with a working "Try again" after restarting the API. Toggle dark theme. Narrow the window below 1024px → menu button opens the navigation drawer.

- [ ] **Step 7: Commit**

```bash
git add apps/web
git commit -m "feat(web): add app shell, navigation, state components and company overview

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 13: Organization — accessible org chart and department management

**Files:**
- Create: `apps/web/src/lib/org-tree.ts`, `src/lib/data/organization.ts`
- Create: `apps/web/src/lib/actions/departments.ts`
- Create: `apps/web/src/components/org/org-chart.tsx`, `organization-view.tsx`, `department-panel.tsx`, `department-dialog.tsx`, `delete-department-dialog.tsx`
- Create: `apps/web/src/app/(app)/organization/page.tsx`
- Test: `apps/web/src/lib/org-tree.test.ts`, `src/components/org/org-chart.test.tsx`

**Interfaces:**
- Consumes: Task 11/12 (`apiGet`, `apiSend`, `apiSendNoContent`, `getMe`, `ActionState`, `formText`, `formValues`, `zodErrorState`, `apiErrorState`, `errorsFor`, `valueFor`, `TextField`, `TextareaField`, `SelectField`, `FormMessage`, `SubmitButton`, `PageHeader`, `EmptyState`, `ApiErrorState`, `canManage`), `@aico/shared` (`departmentListResponseSchema`, `departmentSchema`, `agentListResponseSchema`, `createDepartmentBodySchema`, `Department`, `Agent`, `AGENT_ROLE_LABELS`, `MODEL_CATALOG`).
- Produces:
  - `interface DepartmentNode { department: Department; agents: Agent[]; children: DepartmentNode[]; depth: number }`, `buildDepartmentTree(departments, agents): DepartmentNode[]`, `descendantIds(departments, id): Set<string>`, `departmentOptions(departments, excludeIds?): { id: string; label: string }[]` (indented labels in tree order)
  - `loadOrganization(): Promise<ApiResult<{ departments: Department[]; agents: Agent[] }>>` (fetches all agent pages, max 10 × 100)
  - Server actions: `saveDepartmentAction(prev, formData)` (create when `departmentId` empty, else PATCH), `deleteDepartmentAction(prev, formData)`
  - Components: `OrgChart({ nodes, selectedId, onSelect })` (ARIA tree of departments with roving tabindex and arrow-key navigation), `OrganizationView({ departments, agents, canManage })`, `DepartmentPanel`, `DepartmentDialog({ mode: 'create' | 'edit', departments, department?, defaultParentId?, trigger })`, `DeleteDepartmentDialog({ department, blocked })`

- [ ] **Step 1: Write failing tests**

`apps/web/src/lib/org-tree.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import type { Agent, Department } from '@aico/shared';
import { buildDepartmentTree, departmentOptions, descendantIds } from './org-tree';

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string, parentDepartmentId: string | null = null): Department => ({
  id,
  name,
  parentDepartmentId,
  description: null,
  agentCount: 0,
  createdAt: at,
  updatedAt: at,
});
const agent = (id: string, departmentId: string): Agent => ({
  id,
  name: `Agent ${id}`,
  role: 'QA',
  enabled: true,
  department: { id: departmentId, name: '' },
  currentConfig: {
    id: `${id}-v1`,
    agentId: id,
    version: 1,
    provider: 'anthropic',
    model: 'claude-haiku-5-5',
    systemInstructions: 'x',
    capabilities: [],
    maxTokensPerRun: null,
    dailyCostLimitUsd: null,
    createdAt: at,
    createdBy: { id: 'u', name: 'U' },
  },
  createdAt: at,
  updatedAt: at,
});

const departments = [dept('eng', 'Engineering'), dept('fe', 'Frontend', 'eng'), dept('qa', 'QA', 'eng'), dept('ops', 'Ops'), dept('orphan', 'Orphan', 'missing')];

describe('buildDepartmentTree', () => {
  it('nests departments, attaches agents and promotes orphans to the top level', () => {
    const tree = buildDepartmentTree(departments, [agent('a1', 'fe')]);
    expect(tree.map((n) => n.department.id)).toEqual(['eng', 'ops', 'orphan']);
    const engineering = tree[0]!;
    expect(engineering.children.map((n) => [n.department.id, n.depth])).toEqual([
      ['fe', 1],
      ['qa', 1],
    ]);
    expect(engineering.children[0]!.agents.map((a) => a.id)).toEqual(['a1']);
  });
});

describe('descendantIds', () => {
  it('includes the department itself and everything below it', () => {
    expect([...descendantIds(departments, 'eng')].sort()).toEqual(['eng', 'fe', 'qa']);
  });
});

describe('departmentOptions', () => {
  it('lists departments in tree order with indentation, excluding given ids', () => {
    expect(departmentOptions(departments, new Set(['qa']))).toEqual([
      { id: 'eng', label: 'Engineering' },
      { id: 'fe', label: '— Frontend' },
      { id: 'ops', label: 'Ops' },
      { id: 'orphan', label: 'Orphan' },
    ]);
  });
});
```

`apps/web/src/components/org/org-chart.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Department } from '@aico/shared';
import { buildDepartmentTree } from '@/lib/org-tree';
import { OrgChart } from './org-chart';

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string, parentDepartmentId: string | null = null): Department => ({
  id,
  name,
  parentDepartmentId,
  description: null,
  agentCount: 0,
  createdAt: at,
  updatedAt: at,
});
const nodes = buildDepartmentTree([dept('eng', 'Engineering'), dept('fe', 'Frontend', 'eng'), dept('ops', 'Ops')], []);

describe('OrgChart', () => {
  it('supports arrow-key navigation, collapse and selection', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<OrgChart nodes={nodes} selectedId="eng" onSelect={onSelect} />);

    const engineering = screen.getByRole('treeitem', { name: /Engineering/ });
    expect(screen.getByRole('tree', { name: 'Departments' })).toBeInTheDocument();
    expect(engineering).toHaveAttribute('aria-expanded', 'true');
    expect(engineering).toHaveAttribute('aria-selected', 'true');
    expect(engineering).toHaveAttribute('tabindex', '0');

    engineering.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('treeitem', { name: /Frontend/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(engineering).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(engineering).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: /Frontend/ })).not.toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('treeitem', { name: /Ops/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('ops');
  });
});
```

Run: `pnpm --filter @aico/web test`
Expected: FAIL — modules not found.

- [ ] **Step 2: Implement the tree helpers and data loader**

`apps/web/src/lib/org-tree.ts`:
```ts
import type { Agent, Department } from '@aico/shared';

export interface DepartmentNode {
  department: Department;
  agents: Agent[];
  children: DepartmentNode[];
  depth: number;
}

function childrenByParent(departments: readonly Department[]): Map<string | null, Department[]> {
  const ids = new Set(departments.map((d) => d.id));
  const map = new Map<string | null, Department[]>();
  for (const department of departments) {
    const parent = department.parentDepartmentId && ids.has(department.parentDepartmentId) ? department.parentDepartmentId : null;
    map.set(parent, [...(map.get(parent) ?? []), department]);
  }
  return map;
}

export function buildDepartmentTree(departments: readonly Department[], agents: readonly Agent[]): DepartmentNode[] {
  const children = childrenByParent(departments);
  const agentsByDepartment = new Map<string, Agent[]>();
  for (const agent of agents) {
    agentsByDepartment.set(agent.department.id, [...(agentsByDepartment.get(agent.department.id) ?? []), agent]);
  }
  const visited = new Set<string>();
  const build = (parentId: string | null, depth: number): DepartmentNode[] =>
    (children.get(parentId) ?? [])
      .filter((department) => !visited.has(department.id))
      .map((department) => {
        visited.add(department.id);
        return {
          department,
          agents: agentsByDepartment.get(department.id) ?? [],
          children: build(department.id, depth + 1),
          depth,
        };
      });
  return build(null, 0);
}

export function descendantIds(departments: readonly Department[], id: string): Set<string> {
  const children = childrenByParent(departments);
  const result = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined || result.has(current)) continue;
    result.add(current);
    for (const child of children.get(current) ?? []) stack.push(child.id);
  }
  return result;
}

export function departmentOptions(
  departments: readonly Department[],
  excludeIds: ReadonlySet<string> = new Set(),
): { id: string; label: string }[] {
  const options: { id: string; label: string }[] = [];
  const walk = (nodes: DepartmentNode[]) => {
    for (const node of nodes) {
      if (excludeIds.has(node.department.id)) continue;
      options.push({ id: node.department.id, label: `${'— '.repeat(node.depth)}${node.department.name}` });
      walk(node.children);
    }
  };
  walk(buildDepartmentTree(departments, []));
  return options;
}
```

`apps/web/src/lib/data/organization.ts`:
```ts
import 'server-only';
import { type Agent, agentListResponseSchema, type Department, departmentListResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import type { ApiResult } from '../api/request';

const MAX_AGENT_PAGES = 10;

export async function loadAllAgents(departmentId?: string): Promise<ApiResult<Agent[]>> {
  const agents: Agent[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_AGENT_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (cursor) query.set('cursor', cursor);
    if (departmentId) query.set('departmentId', departmentId);
    const result = await apiGet(`/api/v1/agents?${query.toString()}`, agentListResponseSchema);
    if (!result.ok) return result;
    agents.push(...result.data.items);
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  return { ok: true, data: agents, sessionToken: null };
}

export async function loadOrganization(): Promise<ApiResult<{ departments: Department[]; agents: Agent[] }>> {
  const [departments, agents] = await Promise.all([
    apiGet('/api/v1/departments', departmentListResponseSchema),
    loadAllAgents(),
  ]);
  if (!departments.ok) return departments;
  if (!agents.ok) return agents;
  return { ok: true, data: { departments: departments.data.items, agents: agents.data }, sessionToken: null };
}
```

- [ ] **Step 3: Implement the department actions**

`apps/web/src/lib/actions/departments.ts`:
```ts
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createDepartmentBodySchema, departmentSchema } from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { type ActionState, apiErrorState, formText, formValues, zodErrorState } from './state';

const optionalId = z.union([z.literal(''), z.uuid()]);

export async function saveDepartmentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const id = optionalId.safeParse(formText(formData, 'departmentId'));
  if (!id.success) return { status: 'error', message: 'Invalid department.', fieldErrors: {}, values };
  const parsed = createDepartmentBodySchema.safeParse({
    name: formText(formData, 'name'),
    description: formText(formData, 'description'),
    parentDepartmentId: formText(formData, 'parentDepartmentId') || null,
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);

  const result = id.data
    ? await apiSend('PATCH', `/api/v1/departments/${id.data}`, parsed.data, departmentSchema)
    : await apiSend('POST', '/api/v1/departments', parsed.data, departmentSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/organization');
  return { status: 'success', message: id.data ? 'Department updated.' : 'Department created.', data: { id: result.data.id } };
}

export async function deleteDepartmentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const id = z.uuid().safeParse(formText(formData, 'departmentId'));
  if (!id.success) return { status: 'error', message: 'Invalid department.', fieldErrors: {}, values: {} };
  const result = await apiSendNoContent('DELETE', `/api/v1/departments/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/organization');
  return { status: 'success', message: 'Department deleted.' };
}
```

- [ ] **Step 4: Implement the org chart tree**

`apps/web/src/components/org/org-chart.tsx`:
```tsx
'use client';

import { ChevronRight } from 'lucide-react';
import { type KeyboardEvent, useMemo, useRef, useState } from 'react';
import { Badge, cn } from '@aico/ui';
import type { DepartmentNode } from '@/lib/org-tree';

interface VisibleItem {
  id: string;
  parentId: string | null;
  hasChildren: boolean;
}

function allIds(nodes: DepartmentNode[]): string[] {
  return nodes.flatMap((node) => [node.department.id, ...allIds(node.children)]);
}

function visibleItems(nodes: DepartmentNode[], expanded: ReadonlySet<string>, parentId: string | null = null): VisibleItem[] {
  return nodes.flatMap((node) => {
    const item = { id: node.department.id, parentId, hasChildren: node.children.length > 0 };
    return expanded.has(node.department.id) ? [item, ...visibleItems(node.children, expanded, node.department.id)] : [item];
  });
}

interface OrgChartProps {
  nodes: DepartmentNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function OrgChart({ nodes, selectedId, onSelect }: OrgChartProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allIds(nodes)));
  const [focusedId, setFocusedId] = useState<string | null>(selectedId);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const items = useMemo(() => visibleItems(nodes, expanded), [nodes, expanded]);
  const tabbableId = items.some((i) => i.id === focusedId) ? focusedId : (items[0]?.id ?? null);

  function moveFocus(id: string | undefined) {
    if (!id) return;
    setFocusedId(id);
    itemRefs.current.get(id)?.focus();
  }

  function setOpen(id: string, open: boolean) {
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLLIElement>, item: VisibleItem) {
    if (event.target !== event.currentTarget) return;
    const index = items.findIndex((i) => i.id === item.id);
    const isOpen = expanded.has(item.id);
    const handlers: Record<string, () => void> = {
      ArrowDown: () => moveFocus(items[index + 1]?.id),
      ArrowUp: () => moveFocus(items[index - 1]?.id),
      Home: () => moveFocus(items[0]?.id),
      End: () => moveFocus(items.at(-1)?.id),
      ArrowRight: () => {
        if (!item.hasChildren) return;
        if (isOpen) moveFocus(items[index + 1]?.id);
        else setOpen(item.id, true);
      },
      ArrowLeft: () => {
        if (item.hasChildren && isOpen) setOpen(item.id, false);
        else moveFocus(item.parentId ?? undefined);
      },
      Enter: () => onSelect(item.id),
      ' ': () => onSelect(item.id),
    };
    const handler = handlers[event.key];
    if (!handler) return;
    event.preventDefault();
    handler();
  }

  function renderNodes(level: DepartmentNode[], parentId: string | null) {
    return level.map((node) => {
      const { id, name } = node.department;
      const hasChildren = node.children.length > 0;
      const isOpen = expanded.has(id);
      const item = { id, parentId, hasChildren };
      return (
        <li
          key={id}
          ref={(element) => {
            if (element) itemRefs.current.set(id, element);
            else itemRefs.current.delete(id);
          }}
          role="treeitem"
          aria-level={node.depth + 1}
          aria-expanded={hasChildren ? isOpen : undefined}
          aria-selected={selectedId === id}
          tabIndex={tabbableId === id ? 0 : -1}
          onKeyDown={(event) => handleKeyDown(event, item)}
          onFocus={(event) => {
            if (event.target === event.currentTarget) setFocusedId(id);
          }}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(id);
            moveFocus(id);
          }}
          className="rounded-md outline-none focus-visible:[&>div]:outline-2 focus-visible:[&>div]:outline-ring"
        >
          <div
            className={cn(
              'flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted',
              selectedId === id && 'bg-muted font-medium',
            )}
            style={{ paddingLeft: `${0.5 + node.depth * 1.25}rem` }}
          >
            <span
              aria-hidden="true"
              className={cn('flex size-4 shrink-0 items-center justify-center', !hasChildren && 'invisible')}
              onClick={(event) => {
                event.stopPropagation();
                setOpen(id, !isOpen);
              }}
            >
              <ChevronRight className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')} />
            </span>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <Badge variant="neutral" aria-label={`${node.agents.length} agents`}>
              {node.agents.length}
            </Badge>
          </div>
          {hasChildren && isOpen ? (
            <ul role="group" className="grid gap-0.5">
              {renderNodes(node.children, id)}
            </ul>
          ) : null}
        </li>
      );
    });
  }

  return (
    <ul role="tree" aria-label="Departments" className="grid gap-0.5">
      {renderNodes(nodes, null)}
    </ul>
  );
}
```
(The chevron `span` is decorative and pointer-only; keyboard users expand and collapse with the arrow keys as the tree pattern specifies. If `jsx-a11y` flags `click-events-have-key-events` / `no-static-element-interactions` on the span, add a targeted `eslint-disable-next-line` with that justification. Do not make the span focusable.)

- [ ] **Step 5: Implement the department dialogs and panel**

`apps/web/src/components/org/department-dialog.tsx`:
```tsx
'use client';

import { type ReactNode, useActionState, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Department } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { saveDepartmentAction } from '@/lib/actions/departments';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { departmentOptions, descendantIds } from '@/lib/org-tree';

interface DepartmentDialogProps {
  mode: 'create' | 'edit';
  departments: Department[];
  department?: Department;
  defaultParentId?: string | null;
  trigger: ReactNode;
}

function DepartmentForm({ mode, departments, department, defaultParentId, onDone }: Omit<DepartmentDialogProps, 'trigger'> & { onDone: (message: string) => void }) {
  const [state, formAction, pending] = useActionState(saveDepartmentAction, idleState);
  useEffect(() => {
    if (state.status === 'success') onDone(state.message);
  }, [state, onDone]);
  const excluded = department ? descendantIds(departments, department.id) : new Set<string>();
  const parentDefault = department ? (department.parentDepartmentId ?? '') : (defaultParentId ?? '');

  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <input type="hidden" name="departmentId" value={department?.id ?? ''} />
      <TextField name="name" label="Name" required maxLength={80} defaultValue={valueFor(state, 'name', department?.name ?? '')} errors={errorsFor(state, 'name')} />
      <TextareaField
        name="description"
        label="Description"
        hint="Optional. What this department is responsible for."
        maxLength={500}
        defaultValue={valueFor(state, 'description', department?.description ?? '')}
        errors={errorsFor(state, 'description')}
      />
      <SelectField
        name="parentDepartmentId"
        label="Parent department"
        defaultValue={valueFor(state, 'parentDepartmentId', parentDefault)}
        errors={errorsFor(state, 'parentDepartmentId')}
      >
        <option value="">None (top level)</option>
        {departmentOptions(departments, excluded).map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </SelectField>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          {mode === 'create' ? 'Create department' : 'Save changes'}
        </SubmitButton>
      </DialogFooter>
    </form>
  );
}

export function DepartmentDialog({ trigger, ...props }: DepartmentDialogProps) {
  const [open, setOpen] = useState(false);
  const onDone = useCallback((message: string) => {
    setOpen(false);
    toast.success(message);
  }, []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent title={props.mode === 'create' ? 'New department' : `Edit ${props.department?.name ?? 'department'}`}>
        {open ? <DepartmentForm {...props} onDone={onDone} /> : null}
      </DialogContent>
    </Dialog>
  );
}
```

`apps/web/src/components/org/delete-department-dialog.tsx`:
```tsx
'use client';

import { useActionState, useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Department } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { deleteDepartmentAction } from '@/lib/actions/departments';
import { idleState } from '@/lib/actions/state';

export function DeleteDepartmentDialog({ department, blockedReason }: { department: Department; blockedReason: string | null }) {
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(deleteDepartmentAction, idleState);
  useEffect(() => {
    if (state.status === 'success') toast.success(state.message);
  }, [state]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Delete
        </Button>
      </DialogTrigger>
      <DialogContent title={`Delete ${department.name}?`} description={blockedReason ?? 'This cannot be undone.'}>
        <form action={formAction} className="grid gap-4">
          <FormMessage state={state} />
          <input type="hidden" name="departmentId" value={department.id} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Deleting…" disabled={blockedReason !== null}>
              Delete department
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
```

`apps/web/src/components/org/department-panel.tsx`:
```tsx
'use client';

import Link from 'next/link';
import { AGENT_ROLE_LABELS, type Department, MODEL_CATALOG } from '@aico/shared';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@aico/ui';
import { EmptyState } from '@/components/states/empty-state';
import type { DepartmentNode } from '@/lib/org-tree';
import { DeleteDepartmentDialog } from './delete-department-dialog';
import { DepartmentDialog } from './department-dialog';

const modelLabel = (id: string) => MODEL_CATALOG.find((m) => m.id === id)?.label ?? id;

export function DepartmentPanel({ node, departments, canManage }: { node: DepartmentNode; departments: Department[]; canManage: boolean }) {
  const { department, agents, children } = node;
  const blockedReason =
    agents.length > 0 || children.length > 0
      ? 'Move or delete this department’s agents and sub-departments before deleting it.'
      : null;

  return (
    <Card aria-labelledby="department-panel-title">
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle id="department-panel-title" className="min-w-0 truncate text-lg">
            {department.name}
          </CardTitle>
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <DepartmentDialog mode="edit" departments={departments} department={department} trigger={<Button variant="outline" size="sm">Edit</Button>} />
              <DepartmentDialog mode="create" departments={departments} defaultParentId={department.id} trigger={<Button variant="outline" size="sm">Add sub-department</Button>} />
              <DeleteDepartmentDialog department={department} blockedReason={blockedReason} />
            </div>
          ) : null}
        </div>
        <CardDescription>{department.description ?? 'No description.'}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Agents</h3>
          {canManage ? (
            <Button asChild size="sm">
              <Link href={`/organization/agents/new?departmentId=${department.id}`}>Register agent here</Link>
            </Button>
          ) : null}
        </div>
        {agents.length === 0 ? (
          <EmptyState title="No agents in this department" description="Registered agents appear here with their role and model." />
        ) : (
          <ul className="grid divide-y divide-border rounded-md border border-border">
            {agents.map((agent) => (
              <li key={agent.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
                <Link href={`/organization/agents/${agent.id}`} className="min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline">
                  {agent.name}
                </Link>
                <span className="text-muted-foreground">{AGENT_ROLE_LABELS[agent.role]}</span>
                <span className="text-muted-foreground">{modelLabel(agent.currentConfig.model)}</span>
                <Badge variant={agent.enabled ? 'success' : 'neutral'}>{agent.enabled ? 'Enabled' : 'Disabled'}</Badge>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
```

`apps/web/src/components/org/organization-view.tsx`:
```tsx
'use client';

import { useMemo, useState } from 'react';
import type { Agent, Department } from '@aico/shared';
import { Card, CardContent } from '@aico/ui';
import { buildDepartmentTree, type DepartmentNode } from '@/lib/org-tree';
import { DepartmentPanel } from './department-panel';
import { OrgChart } from './org-chart';

function findNode(nodes: DepartmentNode[], id: string | null): DepartmentNode | undefined {
  for (const node of nodes) {
    if (node.department.id === id) return node;
    const found = findNode(node.children, id);
    if (found) return found;
  }
  return undefined;
}

export function OrganizationView({ departments, agents, canManage }: { departments: Department[]; agents: Agent[]; canManage: boolean }) {
  const nodes = useMemo(() => buildDepartmentTree(departments, agents), [departments, agents]);
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.department.id ?? null);
  const selected = findNode(nodes, selectedId) ?? nodes[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
      <Card>
        <CardContent className="pt-4">
          <OrgChart nodes={nodes} selectedId={selected?.department.id ?? null} onSelect={setSelectedId} />
        </CardContent>
      </Card>
      {selected ? <DepartmentPanel node={selected} departments={departments} canManage={canManage} /> : null}
    </div>
  );
}
```

- [ ] **Step 6: Implement the Organization page**

`apps/web/src/app/(app)/organization/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { Button } from '@aico/ui';
import { DepartmentDialog } from '@/components/org/department-dialog';
import { OrganizationView } from '@/components/org/organization-view';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { loadOrganization } from '@/lib/data/organization';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Organization' };

export default async function OrganizationPage() {
  const [me, organization] = await Promise.all([getMe(), loadOrganization()]);
  if (!organization.ok) return <ApiErrorState error={organization.error} />;
  const manage = me.ok && me.data.activeOrganization !== null && canManage(me.data.activeOrganization.role);
  const { departments, agents } = organization.data;
  const newDepartment = (
    <DepartmentDialog mode="create" departments={departments} trigger={<Button variant="outline">New department</Button>} />
  );

  return (
    <>
      <PageHeader
        title="Organization"
        description={`${departments.length} departments · ${agents.length} agents`}
        actions={
          manage ? (
            <>
              {newDepartment}
              <Button asChild>
                <Link href="/organization/agents/new">Register agent</Link>
              </Button>
            </>
          ) : null
        }
      />
      {departments.length === 0 ? (
        <EmptyState
          title="No departments yet"
          description="Departments group your AI agents, for example Engineering → Frontend Development."
          action={manage ? newDepartment : undefined}
        />
      ) : (
        <OrganizationView departments={departments} agents={agents} canManage={manage} />
      )}
    </>
  );
}
```

- [ ] **Step 7: Verify**

Run: `pnpm --filter @aico/web test && pnpm --filter @aico/web typecheck && pnpm --filter @aico/web lint && pnpm --filter @aico/web build`
Expected: all pass.

Manual check (dev servers running): `/organization` shows the seeded tree; arrow keys move between departments; create "Research" at top level → toast "Department created." and it appears; edit it under Engineering; try to delete Engineering → the delete button is disabled with the explanation; delete an empty department → it disappears. Sign in as a Viewer (create one via an invitation once Task 15 exists, or skip this sub-check until Task 16's E2E) → no management buttons.

- [ ] **Step 8: Commit**

```bash
git add apps/web
git commit -m "feat(web): add accessible organization chart and department management

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Agents — registration, detail, configuration versions and history

**Files:**
- Create: `apps/web/src/lib/forms/agent-config.ts`
- Create: `apps/web/src/lib/actions/agents.ts`
- Create: `apps/web/src/components/agents/agent-config-fields.tsx`, `create-agent-form.tsx`, `agent-details-form.tsx`, `agent-config-form.tsx`, `version-history.tsx`, `config-summary.tsx`, `delete-agent-dialog.tsx`
- Create: `apps/web/src/app/(app)/organization/agents/new/page.tsx`, `agents/[agentId]/page.tsx`, `agents/[agentId]/edit/page.tsx`
- Test: `apps/web/src/lib/forms/agent-config.test.ts`, `src/components/agents/version-history.test.tsx`

**Interfaces:**
- Consumes: Task 13 (`departmentOptions`), Task 11/12 helpers, `@aico/shared` (`agentSchema`, `agentConfigVersionSchema`, `configVersionListResponseSchema`, `createAgentBodySchema`, `updateAgentBodySchema`, `agentConfigInputSchema`, `departmentListResponseSchema`, `diffAgentConfig`, `AGENT_ROLES`, `AGENT_ROLE_LABELS`, `MODEL_CATALOG`, types `Agent`, `AgentConfigVersion`, `Department`).
- Produces:
  - `parseCapabilities(raw): string[]`, `optionalInteger(raw): number | null`, `agentConfigFromForm(formData): Record<string, unknown>` (shape matches `agentConfigInputSchema` input)
  - Server actions: `createAgentAction` (redirects to the agent page), `updateAgentDetailsAction`, `createConfigVersionAction` (redirects to the agent page; returns an error when nothing changed), `toggleAgentEnabledAction(formData)`, `deleteAgentAction` (redirects to `/organization`)
  - Components: `AgentConfigFields({ state, errorPrefix, defaults? })`, `VersionHistory({ versions })`, `ConfigSummary({ config })`

- [ ] **Step 1: Write failing tests**

`apps/web/src/lib/forms/agent-config.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { agentConfigInputSchema } from '@aico/shared';
import { agentConfigFromForm, optionalInteger, parseCapabilities } from './agent-config';

describe('agent config form parsing', () => {
  it('splits capabilities on commas and new lines and drops blanks', () => {
    expect(parseCapabilities('planning, reporting\n\n  delegation ,')).toEqual(['planning', 'reporting', 'delegation']);
  });

  it('parses optional integers', () => {
    expect(optionalInteger('')).toBeNull();
    expect(optionalInteger(' 5000 ')).toBe(5000);
    expect(Number.isNaN(optionalInteger('5k'))).toBe(true);
  });

  it('produces input the shared schema accepts, with empty limits as null', () => {
    const data = new FormData();
    data.set('model', 'claude-sonnet-5-5');
    data.set('systemInstructions', 'Be helpful.');
    data.set('capabilities', 'planning');
    data.set('maxTokensPerRun', '');
    data.set('dailyCostLimitUsd', '');
    const parsed = agentConfigInputSchema.parse(agentConfigFromForm(data));
    expect(parsed).toMatchObject({ provider: 'anthropic', maxTokensPerRun: null, dailyCostLimitUsd: null });
  });
});
```

`apps/web/src/components/agents/version-history.test.tsx`:
```tsx
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentConfigVersion } from '@aico/shared';
import { VersionHistory } from './version-history';

const version = (n: number, model: string): AgentConfigVersion => ({
  id: `0190a000-0000-7000-8000-00000000000${n}`,
  agentId: '0190a000-0000-7000-8000-0000000000aa',
  version: n,
  provider: 'anthropic',
  model,
  systemInstructions: 'Same',
  capabilities: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
});

describe('VersionHistory', () => {
  it('shows each version with its changes relative to the previous one', () => {
    render(<VersionHistory versions={[version(2, 'claude-opus-5-5'), version(1, 'claude-sonnet-5-5')]} />);
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText(/Version 2/)).toBeInTheDocument();
    expect(within(items[0]!).getByText('1 change')).toBeInTheDocument();
    expect(within(items[0]!).getByRole('cell', { name: 'claude-sonnet-5-5' })).toBeInTheDocument();
    expect(within(items[0]!).getByRole('cell', { name: 'claude-opus-5-5' })).toBeInTheDocument();
    expect(within(items[1]!).getByText('Initial configuration')).toBeInTheDocument();
  });
});
```

Run: `pnpm --filter @aico/web test`
Expected: FAIL — modules not found.

- [ ] **Step 2: Implement form parsing**

`apps/web/src/lib/forms/agent-config.ts`:
```ts
import { formText } from '../actions/state';

export function parseCapabilities(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Empty → null (not set); anything else → a number, NaN when invalid so the schema reports it. */
export function optionalInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

export function agentConfigFromForm(formData: FormData): Record<string, unknown> {
  const dailyLimit = formText(formData, 'dailyCostLimitUsd').trim();
  return {
    provider: 'anthropic',
    model: formText(formData, 'model'),
    systemInstructions: formText(formData, 'systemInstructions'),
    capabilities: parseCapabilities(formText(formData, 'capabilities')),
    maxTokensPerRun: optionalInteger(formText(formData, 'maxTokensPerRun')),
    dailyCostLimitUsd: dailyLimit === '' ? null : dailyLimit,
  };
}
```

- [ ] **Step 3: Implement agent actions**

`apps/web/src/lib/actions/agents.ts`:
```ts
'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  agentConfigInputSchema,
  agentConfigVersionSchema,
  agentSchema,
  createAgentBodySchema,
  diffAgentConfig,
  updateAgentBodySchema,
} from '@aico/shared';
import { apiGet, apiSend, apiSendNoContent } from '../api/client';
import { agentConfigFromForm } from '../forms/agent-config';
import { type ActionState, apiErrorState, formText, formValues, zodErrorState } from './state';

const agentIdSchema = z.uuid();
const invalidAgent = (values: Record<string, string>): ActionState => ({
  status: 'error',
  message: 'Invalid agent.',
  fieldErrors: {},
  values,
});

export async function createAgentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const parsed = createAgentBodySchema.safeParse({
    name: formText(formData, 'name'),
    role: formText(formData, 'role'),
    departmentId: formText(formData, 'departmentId'),
    enabled: formData.get('enabled') === 'on',
    config: agentConfigFromForm(formData),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/agents', parsed.data, agentSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/organization');
  redirect(`/organization/agents/${result.data.id}`);
}

export async function updateAgentDetailsAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return invalidAgent(values);
  const parsed = updateAgentBodySchema.safeParse({
    name: formText(formData, 'name'),
    departmentId: formText(formData, 'departmentId'),
    enabled: formData.get('enabled') === 'on',
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('PATCH', `/api/v1/agents/${id.data}`, parsed.data, agentSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/organization');
  revalidatePath(`/organization/agents/${id.data}`);
  return { status: 'success', message: 'Agent details saved.' };
}

export async function createConfigVersionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return invalidAgent(values);
  const parsed = agentConfigInputSchema.safeParse(agentConfigFromForm(formData));
  if (!parsed.success) return zodErrorState(parsed.error, values);

  const current = await apiGet(`/api/v1/agents/${id.data}`, agentSchema);
  if (!current.ok) return apiErrorState(current.error, values);
  if (diffAgentConfig(current.data.currentConfig, parsed.data).length === 0) {
    return {
      status: 'error',
      message: `No changes to save. The configuration matches version ${current.data.currentConfig.version}.`,
      fieldErrors: {},
      values,
    };
  }
  const result = await apiSend('POST', `/api/v1/agents/${id.data}/config-versions`, parsed.data, agentConfigVersionSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath(`/organization/agents/${id.data}`);
  revalidatePath('/organization');
  redirect(`/organization/agents/${id.data}`);
}

export async function toggleAgentEnabledAction(formData: FormData): Promise<void> {
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return;
  await apiSend('PATCH', `/api/v1/agents/${id.data}`, { enabled: formText(formData, 'enabled') === 'true' }, agentSchema);
  revalidatePath(`/organization/agents/${id.data}`);
  revalidatePath('/organization');
}

export async function deleteAgentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return invalidAgent({});
  const result = await apiSendNoContent('DELETE', `/api/v1/agents/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/organization');
  redirect('/organization');
}
```

- [ ] **Step 4: Implement the agent components**

`apps/web/src/components/agents/agent-config-fields.tsx`:
```tsx
import { type AgentConfigVersion, MODEL_CATALOG } from '@aico/shared';
import { SelectField, TextareaField, TextField } from '@/components/forms/field';
import { type ActionState, errorsFor, valueFor } from '@/lib/actions/state';

const BUDGET_HINT = 'Stored with this version. Enforced when agent execution is enabled (Phase 2).';

export function AgentConfigFields({
  state,
  errorPrefix,
  defaults,
}: {
  state: ActionState;
  /** "config." when the config is nested in the request body (agent creation), "" for a new version. */
  errorPrefix: '' | 'config.';
  defaults?: AgentConfigVersion;
}) {
  const errors = (field: string) => errorsFor(state, `${errorPrefix}${field}`);
  return (
    <>
      <SelectField name="model" label="Model" defaultValue={valueFor(state, 'model', defaults?.model ?? 'claude-sonnet-5-5')} errors={errors('model')}>
        {MODEL_CATALOG.map((model) => (
          <option key={model.id} value={model.id}>
            {model.label} ({model.id})
          </option>
        ))}
      </SelectField>
      <TextareaField
        name="systemInstructions"
        label="System instructions"
        rows={8}
        required
        defaultValue={valueFor(state, 'systemInstructions', defaults?.systemInstructions ?? '')}
        errors={errors('systemInstructions')}
      />
      <TextareaField
        name="capabilities"
        label="Capabilities"
        rows={2}
        hint="Separate with commas or new lines, for example: requirements analysis, user stories."
        defaultValue={valueFor(state, 'capabilities', defaults?.capabilities.join(', ') ?? '')}
        errors={errors('capabilities')}
      />
      <fieldset className="grid gap-4 rounded-md border border-border p-4 sm:grid-cols-2">
        <legend className="px-1 text-sm font-medium">Execution limits</legend>
        <p className="text-xs text-muted-foreground sm:col-span-2">{BUDGET_HINT}</p>
        <TextField
          name="maxTokensPerRun"
          label="Max tokens per run"
          inputMode="numeric"
          hint="Leave empty for no limit."
          defaultValue={valueFor(state, 'maxTokensPerRun', defaults?.maxTokensPerRun?.toString() ?? '')}
          errors={errors('maxTokensPerRun')}
        />
        <TextField
          name="dailyCostLimitUsd"
          label="Daily cost limit (USD)"
          inputMode="decimal"
          hint="For example 25 or 25.50. Leave empty for no limit."
          defaultValue={valueFor(state, 'dailyCostLimitUsd', defaults?.dailyCostLimitUsd ?? '')}
          errors={errors('dailyCostLimitUsd')}
        />
      </fieldset>
    </>
  );
}
```

`apps/web/src/components/agents/create-agent-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { AGENT_ROLE_LABELS, AGENT_ROLES, type Department } from '@aico/shared';
import { Label, Switch } from '@aico/ui';
import { SelectField, TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { createAgentAction } from '@/lib/actions/agents';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { departmentOptions } from '@/lib/org-tree';
import { AgentConfigFields } from './agent-config-fields';

export function CreateAgentForm({ departments, defaultDepartmentId }: { departments: Department[]; defaultDepartmentId: string }) {
  const [state, formAction, pending] = useActionState(createAgentAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="name" label="Name" required maxLength={80} defaultValue={valueFor(state, 'name')} errors={errorsFor(state, 'name')} />
        <SelectField name="role" label="Role" defaultValue={valueFor(state, 'role', 'BUSINESS_ANALYST')} errors={errorsFor(state, 'role')}>
          {AGENT_ROLES.map((role) => (
            <option key={role} value={role}>
              {AGENT_ROLE_LABELS[role]}
            </option>
          ))}
        </SelectField>
        <SelectField
          name="departmentId"
          label="Department"
          defaultValue={valueFor(state, 'departmentId', defaultDepartmentId)}
          errors={errorsFor(state, 'departmentId')}
        >
          {departmentOptions(departments).map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </SelectField>
        <div className="flex items-center gap-3 self-end pb-2">
          <Switch id="field-enabled" name="enabled" defaultChecked={state.status === 'error' ? state.values.enabled === 'on' : true} />
          <Label htmlFor="field-enabled">Enabled</Label>
        </div>
      </div>
      <AgentConfigFields state={state} errorPrefix="config." />
      <div>
        <SubmitButton pending={pending} pendingLabel="Registering…">
          Register agent
        </SubmitButton>
      </div>
    </form>
  );
}
```

`apps/web/src/components/agents/agent-details-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import type { Agent, Department } from '@aico/shared';
import { Label, Switch } from '@aico/ui';
import { SelectField, TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { updateAgentDetailsAction } from '@/lib/actions/agents';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { departmentOptions } from '@/lib/org-tree';

export function AgentDetailsForm({ agent, departments }: { agent: Agent; departments: Department[] }) {
  const [state, formAction, pending] = useActionState(updateAgentDetailsAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <input type="hidden" name="agentId" value={agent.id} />
      <TextField name="name" label="Name" required maxLength={80} defaultValue={valueFor(state, 'name', agent.name)} errors={errorsFor(state, 'name')} />
      <SelectField name="departmentId" label="Department" defaultValue={valueFor(state, 'departmentId', agent.department.id)} errors={errorsFor(state, 'departmentId')}>
        {departmentOptions(departments).map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </SelectField>
      <div className="flex items-center gap-3">
        <Switch id="field-enabled" name="enabled" defaultChecked={agent.enabled} />
        <Label htmlFor="field-enabled">Enabled</Label>
      </div>
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save details
        </SubmitButton>
      </div>
    </form>
  );
}
```

`apps/web/src/components/agents/agent-config-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import type { Agent } from '@aico/shared';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { createConfigVersionAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';
import { AgentConfigFields } from './agent-config-fields';

export function AgentConfigForm({ agent }: { agent: Agent }) {
  const [state, formAction, pending] = useActionState(createConfigVersionAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <input type="hidden" name="agentId" value={agent.id} />
      <AgentConfigFields state={state} errorPrefix="" defaults={agent.currentConfig} />
      <div>
        <SubmitButton pending={pending} pendingLabel="Saving…">
          Save as version {agent.currentConfig.version + 1}
        </SubmitButton>
      </div>
    </form>
  );
}
```

`apps/web/src/components/agents/config-summary.tsx`:
```tsx
import { type AgentConfigVersion, MODEL_CATALOG } from '@aico/shared';

export function ConfigSummary({ config }: { config: AgentConfigVersion }) {
  const rows: [string, string][] = [
    ['Model', MODEL_CATALOG.find((m) => m.id === config.model)?.label ?? config.model],
    ['Capabilities', config.capabilities.length > 0 ? config.capabilities.join(', ') : 'None'],
    ['Max tokens per run', config.maxTokensPerRun?.toLocaleString('en-US') ?? 'Not set'],
    ['Daily cost limit', config.dailyCostLimitUsd ? `$${config.dailyCostLimitUsd}` : 'Not set'],
  ];
  return (
    <div className="grid gap-4">
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div key={label} className="grid gap-0.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-1 text-sm">
        <p className="text-muted-foreground">System instructions</p>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-sans">{config.systemInstructions}</pre>
      </div>
      <p className="text-xs text-muted-foreground">Execution limits are stored and will be enforced when agent execution is enabled (Phase 2).</p>
    </div>
  );
}
```

`apps/web/src/components/agents/version-history.tsx`:
```tsx
import { type AgentConfigVersion, diffAgentConfig } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@aico/ui';
import { formatDateTime } from '@/lib/format';

export function VersionHistory({ versions }: { versions: AgentConfigVersion[] }) {
  return (
    <ol className="grid gap-2">
      {versions.map((version, index) => {
        const previous = versions[index + 1];
        const changes = previous ? diffAgentConfig(previous, version) : null;
        const summary = changes === null ? 'Initial configuration' : `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`;
        return (
          <li key={version.id} className="rounded-md border border-border">
            <details open={index === 0}>
              <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="font-medium">Version {version.version}</span>
                <span className="text-muted-foreground">
                  {version.createdBy.name} · <time dateTime={version.createdAt}>{formatDateTime(version.createdAt)}</time>
                </span>
                <span className="ml-auto text-xs text-muted-foreground">{summary}</span>
              </summary>
              <div className="border-t border-border px-3 py-3">
                {changes === null ? (
                  <p className="text-sm text-muted-foreground">First version of this agent’s configuration.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Field</TableHead>
                        <TableHead>Before</TableHead>
                        <TableHead>After</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {changes.map((change) => (
                        <TableRow key={change.field}>
                          <TableCell>{change.label}</TableCell>
                          <TableCell className="max-w-xs whitespace-pre-wrap break-words">{change.before}</TableCell>
                          <TableCell className="max-w-xs whitespace-pre-wrap break-words">{change.after}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </div>
            </details>
          </li>
        );
      })}
    </ol>
  );
}
```
Note: in the test, version 1 renders "Initial configuration" in the summary; `summary` elements are not list items, so `getAllByRole('listitem')` returns the two `<li>`s.

`apps/web/src/components/agents/delete-agent-dialog.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { deleteAgentAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';

export function DeleteAgentDialog({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [state, formAction, pending] = useActionState(deleteAgentAction, idleState);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Delete</Button>
      </DialogTrigger>
      <DialogContent title={`Delete ${agentName}?`} description="The agent and its configuration history will be removed. This cannot be undone.">
        <form action={formAction} className="grid gap-4">
          <FormMessage state={state} />
          <input type="hidden" name="agentId" value={agentId} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Deleting…">
              Delete agent
            </SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
```

- [ ] **Step 5: Implement the agent pages**

`apps/web/src/app/(app)/organization/agents/new/page.tsx`:
```tsx
import type { Metadata } from 'next';
import { departmentListResponseSchema } from '@aico/shared';
import { Alert, Card, CardContent } from '@aico/ui';
import { CreateAgentForm } from '@/components/agents/create-agent-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Register agent' };

export default async function NewAgentPage({ searchParams }: { searchParams: Promise<{ departmentId?: string }> }) {
  const [me, departments, { departmentId }] = await Promise.all([
    getMe(),
    apiGet('/api/v1/departments', departmentListResponseSchema),
    searchParams,
  ]);
  if (!departments.ok) return <ApiErrorState error={departments.error} />;
  const role = me.ok ? me.data.activeOrganization?.role : undefined;
  const items = departments.data.items;

  return (
    <>
      <PageHeader title="Register agent" description="Each saved change creates a new immutable configuration version." />
      {!role || !canManage(role) ? (
        <Alert variant="warning" title="Not allowed">
          Only owners and admins can register agents.
        </Alert>
      ) : items.length === 0 ? (
        <EmptyState title="Create a department first" description="Every agent belongs to a department." />
      ) : (
        <Card>
          <CardContent className="pt-5">
            <CreateAgentForm
              departments={items}
              defaultDepartmentId={items.some((d) => d.id === departmentId) ? (departmentId ?? '') : (items[0]?.id ?? '')}
            />
          </CardContent>
        </Card>
      )}
    </>
  );
}
```

`apps/web/src/app/(app)/organization/agents/[agentId]/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { AGENT_ROLE_LABELS, agentSchema, configVersionListResponseSchema } from '@aico/shared';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ConfigSummary } from '@/components/agents/config-summary';
import { DeleteAgentDialog } from '@/components/agents/delete-agent-dialog';
import { VersionHistory } from '@/components/agents/version-history';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { toggleAgentEnabledAction } from '@/lib/actions/agents';
import { apiGet } from '@/lib/api/client';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Agent' };

export default async function AgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const id = z.uuid().safeParse((await params).agentId);
  if (!id.success) notFound();
  const [me, agent, versions] = await Promise.all([
    getMe(),
    apiGet(`/api/v1/agents/${id.data}`, agentSchema),
    apiGet(`/api/v1/agents/${id.data}/config-versions`, configVersionListResponseSchema),
  ]);
  if (!agent.ok) {
    if (agent.error.code === 'NOT_FOUND') notFound();
    return <ApiErrorState error={agent.error} />;
  }
  const manage = me.ok && me.data.activeOrganization !== null && canManage(me.data.activeOrganization.role);
  const a = agent.data;

  return (
    <>
      <PageHeader
        title={a.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{AGENT_ROLE_LABELS[a.role]}</span>
            <span aria-hidden="true">·</span>
            <Link href="/organization" className="underline underline-offset-4">
              {a.department.name}
            </Link>
            <Badge variant={a.enabled ? 'success' : 'neutral'}>{a.enabled ? 'Enabled' : 'Disabled'}</Badge>
          </span>
        }
        actions={
          manage ? (
            <>
              <form action={toggleAgentEnabledAction}>
                <input type="hidden" name="agentId" value={a.id} />
                <input type="hidden" name="enabled" value={a.enabled ? 'false' : 'true'} />
                <Button type="submit" variant="outline">
                  {a.enabled ? 'Disable' : 'Enable'}
                </Button>
              </form>
              <Button asChild variant="outline">
                <Link href={`/organization/agents/${a.id}/edit`}>Edit</Link>
              </Button>
              <DeleteAgentDialog agentId={a.id} agentName={a.name} />
            </>
          ) : null
        }
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Current configuration · version {a.currentConfig.version}</CardTitle>
          </CardHeader>
          <CardContent>
            <ConfigSummary config={a.currentConfig} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Version history</CardTitle>
          </CardHeader>
          <CardContent>
            {versions.ok ? <VersionHistory versions={versions.data.items} /> : <ApiErrorState error={versions.error} />}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
```

`apps/web/src/app/(app)/organization/agents/[agentId]/edit/page.tsx`:
```tsx
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { agentSchema, departmentListResponseSchema } from '@aico/shared';
import { Alert, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@aico/ui';
import { AgentConfigForm } from '@/components/agents/agent-config-form';
import { AgentDetailsForm } from '@/components/agents/agent-details-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Edit agent' };

export default async function EditAgentPage({ params }: { params: Promise<{ agentId: string }> }) {
  const id = z.uuid().safeParse((await params).agentId);
  if (!id.success) notFound();
  const [me, agent, departments] = await Promise.all([
    getMe(),
    apiGet(`/api/v1/agents/${id.data}`, agentSchema),
    apiGet('/api/v1/departments', departmentListResponseSchema),
  ]);
  if (!agent.ok) {
    if (agent.error.code === 'NOT_FOUND') notFound();
    return <ApiErrorState error={agent.error} />;
  }
  if (!departments.ok) return <ApiErrorState error={departments.error} />;
  const role = me.ok ? me.data.activeOrganization?.role : undefined;

  return (
    <>
      <PageHeader title={`Edit ${agent.data.name}`} />
      {!role || !canManage(role) ? (
        <Alert variant="warning" title="Not allowed">
          Only owners and admins can edit agents.
        </Alert>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[20rem_1fr]">
          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
              <CardDescription>Name, department and availability. These are not versioned.</CardDescription>
            </CardHeader>
            <CardContent>
              <AgentDetailsForm agent={agent.data} departments={departments.data.items} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Configuration</CardTitle>
              <CardDescription>
                Saving creates version {agent.data.currentConfig.version + 1}. Earlier versions are kept unchanged for audit and reproducibility.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AgentConfigForm agent={agent.data} />
            </CardContent>
          </Card>
        </div>
      )}
    </>
  );
}
```

- [ ] **Step 6: Verify**

Run: `pnpm --filter @aico/web test && pnpm --filter @aico/web typecheck && pnpm --filter @aico/web lint && pnpm --filter @aico/web build`
Expected: all pass.

Manual check: register a QA agent with an invalid daily limit `10.123` → field error under "Daily cost limit (USD)" and other values preserved; fix → lands on the agent page showing version 1; Edit → change model → "Save as version 2" → history shows version 2 with a Model row; submit again without changes → "No changes to save…"; Disable → badge flips; Delete → returns to `/organization`.

- [ ] **Step 7: Commit**

```bash
git add apps/web
git commit -m "feat(web): add agent registration, versioned configuration editing and history

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: Settings — members, invitations, audit log, and invitation acceptance

**Files:**
- Create: `apps/web/src/lib/member-roles.ts`
- Create: `apps/web/src/lib/actions/members.ts`, `lib/actions/invitations.ts`
- Create: `apps/web/src/components/settings/settings-tabs.tsx`, `member-row.tsx`, `invite-form.tsx`, `invite-link.tsx`, `revoke-invitation-button.tsx`, `accept-invitation-form.tsx`
- Create: `apps/web/src/app/(app)/settings/layout.tsx`, `settings/page.tsx`, `settings/members/page.tsx`, `settings/invitations/page.tsx`, `settings/audit-log/page.tsx`
- Create: `apps/web/src/app/(auth)/invite/[token]/page.tsx`
- Test: `apps/web/src/lib/member-roles.test.ts`, `src/components/settings/invite-link.test.tsx`

**Interfaces:**
- Consumes: Task 11–14 helpers; `@aico/shared` (`memberListResponseSchema`, `memberSchema`, `updateMemberBodySchema`, `invitationListResponseSchema`, `createInvitationBodySchema`, `createInvitationResponseSchema`, `invitationLookupResponseSchema`, `acceptInvitationBodySchema`, `acceptInvitationResponseSchema`, `auditLogListResponseSchema`, `MEMBER_ROLES`, `MEMBER_ROLE_LABELS`, `MemberRole`, `Member`, `Invitation`, `InvitationStatus`).
- Produces:
  - `assignableRoles(actorRole: MemberRole, targetRole: MemberRole): MemberRole[]`, `invitableRoles(actorRole: MemberRole): MemberRole[]`
  - Server actions: `changeMemberRoleAction(prev, formData)`, `removeMemberAction(prev, formData)`, `createInvitationAction(prev, formData)` (success `data.acceptPath`), `revokeInvitationAction(formData)`, `acceptInvitationAction(prev, formData)` (redirects to `/`)
  - Components: `SettingsTabs`, `MemberRow`, `InviteForm`, `InviteLink({ path })`, `RevokeInvitationButton`, `AcceptInvitationForm({ token, mode: 'accept' | 'register', email })`
  - Routes: `/settings` → redirect `/settings/members`; `/settings/members`; `/settings/invitations`; `/settings/audit-log?cursor=`; `/invite/[token]` (public)

- [ ] **Step 1: Write failing tests**

`apps/web/src/lib/member-roles.test.ts`:
```ts
import { describe, expect, it } from 'vitest';
import { assignableRoles, invitableRoles } from './member-roles';

describe('member role rules (mirror the API)', () => {
  it('lets owners assign any role', () => {
    expect(assignableRoles('OWNER', 'VIEWER')).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
    expect(assignableRoles('OWNER', 'OWNER')).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
  });
  it('lets admins assign admin/viewer to non-owners only', () => {
    expect(assignableRoles('ADMIN', 'VIEWER')).toEqual(['ADMIN', 'VIEWER']);
    expect(assignableRoles('ADMIN', 'OWNER')).toEqual([]);
  });
  it('gives viewers nothing', () => {
    expect(assignableRoles('VIEWER', 'VIEWER')).toEqual([]);
    expect(invitableRoles('VIEWER')).toEqual([]);
  });
  it('limits invitation roles by actor', () => {
    expect(invitableRoles('OWNER')).toEqual(['OWNER', 'ADMIN', 'VIEWER']);
    expect(invitableRoles('ADMIN')).toEqual(['ADMIN', 'VIEWER']);
  });
});
```

`apps/web/src/components/settings/invite-link.test.tsx`:
```tsx
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { InviteLink } from './invite-link';

describe('InviteLink', () => {
  it('shows the absolute link and copies it', async () => {
    const user = userEvent.setup();
    render(<InviteLink path="/invite/abc123" />);
    const input = await screen.findByLabelText('Invitation link');
    expect(input).toHaveValue(`${window.location.origin}/invite/abc123`);
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/invite/abc123`);
    expect(screen.getByRole('status')).toHaveTextContent('Link copied');
  });
});
```
(`userEvent.setup()` installs a clipboard stub in jsdom, so `navigator.clipboard.readText()` works in the test.)

Run: `pnpm --filter @aico/web test`
Expected: FAIL — modules not found.

- [ ] **Step 2: Implement role rules and actions**

`apps/web/src/lib/member-roles.ts`:
```ts
import { MEMBER_ROLES, type MemberRole } from '@aico/shared';

/** Mirrors the API's rules so the UI only offers changes the API will accept. The API remains the authority. */
export function assignableRoles(actorRole: MemberRole, targetRole: MemberRole): MemberRole[] {
  if (actorRole === 'OWNER') return [...MEMBER_ROLES];
  if (actorRole === 'ADMIN' && targetRole !== 'OWNER') return ['ADMIN', 'VIEWER'];
  return [];
}

export function invitableRoles(actorRole: MemberRole): MemberRole[] {
  if (actorRole === 'OWNER') return [...MEMBER_ROLES];
  if (actorRole === 'ADMIN') return ['ADMIN', 'VIEWER'];
  return [];
}
```

`apps/web/src/lib/actions/members.ts`:
```ts
'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { memberSchema, updateMemberBodySchema } from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { type ActionState, apiErrorState, formText, zodErrorState } from './state';

const membershipId = z.uuid();
const invalid: ActionState = { status: 'error', message: 'Invalid member.', fieldErrors: {}, values: {} };

export async function changeMemberRoleAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const id = membershipId.safeParse(formText(formData, 'membershipId'));
  if (!id.success) return invalid;
  const parsed = updateMemberBodySchema.safeParse({ role: formText(formData, 'role') });
  if (!parsed.success) return zodErrorState(parsed.error, {});
  const result = await apiSend('PATCH', `/api/v1/members/${id.data}`, parsed.data, memberSchema);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/settings/members');
  return { status: 'success', message: 'Role updated.' };
}

export async function removeMemberAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const id = membershipId.safeParse(formText(formData, 'membershipId'));
  if (!id.success) return invalid;
  const result = await apiSendNoContent('DELETE', `/api/v1/members/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/settings/members');
  return { status: 'success', message: 'Member removed.' };
}
```

`apps/web/src/lib/actions/invitations.ts`:
```ts
'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  acceptInvitationBodySchema,
  acceptInvitationResponseSchema,
  createInvitationBodySchema,
  createInvitationResponseSchema,
} from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { setSessionCookie } from '../session-cookie';
import { type ActionState, apiErrorState, formText, formValues, zodErrorState } from './state';

export async function createInvitationAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const parsed = createInvitationBodySchema.safeParse({ email: formText(formData, 'email'), role: formText(formData, 'role') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/invitations', parsed.data, createInvitationResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/settings/invitations');
  return {
    status: 'success',
    message: `Invitation created for ${result.data.invitation.email}.`,
    data: { acceptPath: result.data.acceptPath },
  };
}

export async function revokeInvitationAction(formData: FormData): Promise<void> {
  const id = z.uuid().safeParse(formText(formData, 'invitationId'));
  if (!id.success) return;
  await apiSendNoContent('DELETE', `/api/v1/invitations/${id.data}`);
  revalidatePath('/settings/invitations');
}

export async function acceptInvitationAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const name = formText(formData, 'name');
  const password = formText(formData, 'password');
  const parsed = acceptInvitationBodySchema.safeParse({
    token: formText(formData, 'token'),
    ...(name ? { name } : {}),
    ...(password ? { password } : {}),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/invitations/accept', parsed.data, acceptInvitationResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  if (result.sessionToken) await setSessionCookie(result.sessionToken);
  revalidatePath('/', 'layout');
  redirect('/');
}
```

(`logoutAction` from Task 11 already accepts a `next` form field; the invite page uses it to return to the invitation after switching accounts.)

- [ ] **Step 3: Implement the settings components**

`apps/web/src/components/settings/settings-tabs.tsx`:
```tsx
'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@aico/ui';

const TABS = [
  { href: '/settings/members', label: 'Members' },
  { href: '/settings/invitations', label: 'Invitations' },
  { href: '/settings/audit-log', label: 'Audit log' },
];

export function SettingsTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings" className="mb-6 border-b border-border">
      <ul className="-mb-px flex gap-4 overflow-x-auto">
        {TABS.map((tab) => {
          const active = pathname === tab.href;
          return (
            <li key={tab.href}>
              <Link
                href={tab.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-block border-b-2 px-1 py-2 text-sm',
                  active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {tab.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
```

`apps/web/src/components/settings/member-row.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { type Member, MEMBER_ROLE_LABELS, type MemberRole } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger, Select, TableCell, TableRow } from '@aico/ui';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { idleState } from '@/lib/actions/state';
import { changeMemberRoleAction, removeMemberAction } from '@/lib/actions/members';
import { assignableRoles } from '@/lib/member-roles';

export function MemberRow({ member, actorRole, isSelf, joined }: { member: Member; actorRole: MemberRole; isSelf: boolean; joined: string }) {
  const [roleState, roleAction, rolePending] = useActionState(changeMemberRoleAction, idleState);
  const [removeState, removeAction, removePending] = useActionState(removeMemberAction, idleState);
  const roles = assignableRoles(actorRole, member.role);

  return (
    <TableRow>
      <TableCell className="max-w-48">
        <p className="truncate font-medium">
          {member.name}
          {isSelf ? <span className="text-muted-foreground"> (you)</span> : null}
        </p>
        <p className="truncate text-xs text-muted-foreground">{member.email}</p>
      </TableCell>
      <TableCell>
        {roles.length === 0 ? (
          MEMBER_ROLE_LABELS[member.role]
        ) : (
          <form action={roleAction} className="flex items-center gap-2">
            <input type="hidden" name="membershipId" value={member.id} />
            <Select name="role" defaultValue={member.role} aria-label={`Role for ${member.name}`} className="w-32">
              {roles.map((role) => (
                <option key={role} value={role}>
                  {MEMBER_ROLE_LABELS[role]}
                </option>
              ))}
            </Select>
            <SubmitButton size="sm" variant="outline" pending={rolePending} pendingLabel="Saving…">
              Save
            </SubmitButton>
          </form>
        )}
        <FormMessage state={roleState} />
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">{joined}</TableCell>
      <TableCell className="text-right">
        {roles.length > 0 ? (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm">
                Remove
              </Button>
            </DialogTrigger>
            <DialogContent title={`Remove ${member.name}?`} description="They lose access to this organization immediately.">
              <form action={removeAction} className="grid gap-4">
                <FormMessage state={removeState} />
                <input type="hidden" name="membershipId" value={member.id} />
                <DialogFooter>
                  <DialogClose asChild>
                    <Button variant="outline">Cancel</Button>
                  </DialogClose>
                  <SubmitButton variant="destructive" pending={removePending} pendingLabel="Removing…">
                    Remove member
                  </SubmitButton>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        ) : null}
      </TableCell>
    </TableRow>
  );
}
```

`apps/web/src/components/settings/invite-link.tsx`:
```tsx
'use client';

import { useEffect, useState } from 'react';
import { Button, Input, Label } from '@aico/ui';

export function InviteLink({ path }: { path: string }) {
  const [url, setUrl] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setUrl(`${window.location.origin}${path}`);
    setCopied(false);
  }, [path]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="grid gap-1.5">
      <Label htmlFor="invite-link">Invitation link</Label>
      <div className="flex gap-2">
        <Input id="invite-link" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
        <Button variant="outline" onClick={copy} disabled={url === ''}>
          Copy link
        </Button>
      </div>
      <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
        {copied ? 'Link copied' : 'Single use. Expires in 72 hours.'}
      </p>
    </div>
  );
}
```

`apps/web/src/components/settings/invite-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { MEMBER_ROLE_LABELS, type MemberRole } from '@aico/shared';
import { SelectField, TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { createInvitationAction } from '@/lib/actions/invitations';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';
import { InviteLink } from './invite-link';

export function InviteForm({ roles }: { roles: MemberRole[] }) {
  const [state, formAction, pending] = useActionState(createInvitationAction, idleState);
  const acceptPath = state.status === 'success' ? state.data?.acceptPath : undefined;
  return (
    <div className="grid gap-4">
      <form action={formAction} noValidate className="grid gap-4 sm:grid-cols-[1fr_10rem_auto] sm:items-start">
        <TextField name="email" label="Email" type="email" required defaultValue={valueFor(state, 'email')} errors={errorsFor(state, 'email')} />
        <SelectField name="role" label="Role" defaultValue={valueFor(state, 'role', 'VIEWER')} errors={errorsFor(state, 'role')}>
          {roles.map((role) => (
            <option key={role} value={role}>
              {MEMBER_ROLE_LABELS[role]}
            </option>
          ))}
        </SelectField>
        <SubmitButton className="sm:mt-6" pending={pending} pendingLabel="Creating…">
          Create invitation
        </SubmitButton>
      </form>
      <FormMessage state={state} />
      {acceptPath ? <InviteLink path={acceptPath} /> : null}
    </div>
  );
}
```

`apps/web/src/components/settings/revoke-invitation-button.tsx`:
```tsx
import { Button } from '@aico/ui';
import { revokeInvitationAction } from '@/lib/actions/invitations';

export function RevokeInvitationButton({ invitationId, email }: { invitationId: string; email: string }) {
  return (
    <form action={revokeInvitationAction}>
      <input type="hidden" name="invitationId" value={invitationId} />
      <Button type="submit" variant="ghost" size="sm" aria-label={`Revoke invitation for ${email}`}>
        Revoke
      </Button>
    </form>
  );
}
```

`apps/web/src/components/settings/accept-invitation-form.tsx`:
```tsx
'use client';

import { useActionState } from 'react';
import { TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { acceptInvitationAction } from '@/lib/actions/invitations';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';

export function AcceptInvitationForm({ token, mode, email }: { token: string; mode: 'accept' | 'register'; email: string }) {
  const [state, formAction, pending] = useActionState(acceptInvitationAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <input type="hidden" name="token" value={token} />
      {mode === 'register' ? (
        <>
          <TextField name="email-display" label="Email" value={email} readOnly disabled />
          <TextField name="name" label="Your name" autoComplete="name" required defaultValue={valueFor(state, 'name')} errors={errorsFor(state, 'name')} />
          <TextField
            name="password"
            label="Password"
            type="password"
            autoComplete="new-password"
            hint="At least 12 characters."
            required
            errors={errorsFor(state, 'password')}
          />
        </>
      ) : null}
      <SubmitButton pending={pending} pendingLabel="Joining…">
        {mode === 'register' ? 'Create account and join' : 'Accept invitation'}
      </SubmitButton>
    </form>
  );
}
```

- [ ] **Step 4: Implement the settings pages**

`apps/web/src/app/(app)/settings/layout.tsx`:
```tsx
import type { ReactNode } from 'react';
import { SettingsTabs } from '@/components/settings/settings-tabs';
import { PageHeader } from '@/components/states/page-header';

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <PageHeader title="Settings" description="People, access and the record of every change." />
      <SettingsTabs />
      {children}
    </>
  );
}
```

`apps/web/src/app/(app)/settings/page.tsx`:
```tsx
import { redirect } from 'next/navigation';

export default function SettingsIndex() {
  redirect('/settings/members');
}
```

`apps/web/src/app/(app)/settings/members/page.tsx`:
```tsx
import type { Metadata } from 'next';
import { memberListResponseSchema } from '@aico/shared';
import { Card, CardContent, Table, TableBody, TableHead, TableHeader, TableRow } from '@aico/ui';
import { MemberRow } from '@/components/settings/member-row';
import { ApiErrorState } from '@/components/states/api-error-state';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Members' };

export default async function MembersPage() {
  const [me, members] = await Promise.all([getMe(), apiGet('/api/v1/members?limit=100', memberListResponseSchema)]);
  if (!members.ok) return <ApiErrorState error={members.error} />;
  if (!me.ok || !me.data.activeOrganization) return null;
  const actorRole = me.data.activeOrganization.role;

  return (
    <Card>
      <CardContent className="pt-4">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Member</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Joined</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.data.items.map((member) => (
              <MemberRow
                key={member.id}
                member={member}
                actorRole={actorRole}
                isSelf={member.userId === me.data.user.id}
                joined={formatDateTime(member.joinedAt)}
              />
            ))}
          </TableBody>
        </Table>
        {members.data.nextCursor ? (
          <p className="mt-3 text-xs text-muted-foreground">Showing the first 100 members.</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
```

`apps/web/src/app/(app)/settings/invitations/page.tsx`:
```tsx
import type { Metadata } from 'next';
import { invitationListResponseSchema, type InvitationStatus, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Alert, Badge, Card, CardContent, CardHeader, CardTitle, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@aico/ui';
import { InviteForm } from '@/components/settings/invite-form';
import { RevokeInvitationButton } from '@/components/settings/revoke-invitation-button';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { apiGet } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { invitableRoles } from '@/lib/member-roles';
import { canManage } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Invitations' };

const STATUS_VARIANT: Record<InvitationStatus, 'success' | 'neutral' | 'warning' | 'destructive'> = {
  PENDING: 'warning',
  ACCEPTED: 'success',
  REVOKED: 'neutral',
  EXPIRED: 'neutral',
};
const STATUS_LABEL: Record<InvitationStatus, string> = { PENDING: 'Pending', ACCEPTED: 'Accepted', REVOKED: 'Revoked', EXPIRED: 'Expired' };

export default async function InvitationsPage() {
  const me = await getMe();
  const role = me.ok ? me.data.activeOrganization?.role : undefined;
  if (!role || !canManage(role)) {
    return (
      <Alert variant="warning" title="Not allowed">
        Only owners and admins can manage invitations.
      </Alert>
    );
  }
  const invitations = await apiGet('/api/v1/invitations', invitationListResponseSchema);

  return (
    <div className="grid gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Invite someone</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <Alert variant="info" title="Email delivery is not configured">
            Invitations are not emailed. Copy the link after creating an invitation and share it with the person directly.
          </Alert>
          <InviteForm roles={invitableRoles(role)} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Invitations</CardTitle>
        </CardHeader>
        <CardContent>
          {!invitations.ok ? (
            <ApiErrorState error={invitations.error} />
          ) : invitations.data.items.length === 0 ? (
            <EmptyState title="No invitations yet" description="Invitations you create appear here with their status." />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Invited by</TableHead>
                  <TableHead>
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.data.items.map((invitation) => (
                  <TableRow key={invitation.id}>
                    <TableCell className="max-w-56 truncate">{invitation.email}</TableCell>
                    <TableCell>{MEMBER_ROLE_LABELS[invitation.role]}</TableCell>
                    <TableCell>
                      <Badge variant={STATUS_VARIANT[invitation.status]}>{STATUS_LABEL[invitation.status]}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatDateTime(invitation.expiresAt)}</TableCell>
                    <TableCell>{invitation.invitedBy.name}</TableCell>
                    <TableCell className="text-right">
                      {invitation.status === 'PENDING' ? <RevokeInvitationButton invitationId={invitation.id} email={invitation.email} /> : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
```

`apps/web/src/app/(app)/settings/audit-log/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { auditLogListResponseSchema } from '@aico/shared';
import { Button, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@aico/ui';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { apiGet } from '@/lib/api/client';
import { describeAuditEntry, formatDateTime } from '@/lib/format';

export const metadata: Metadata = { title: 'Audit log' };

export default async function AuditLogPage({ searchParams }: { searchParams: Promise<{ cursor?: string }> }) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const query = new URLSearchParams({ limit: '50', ...(cursor.success ? { cursor: cursor.data } : {}) });
  const page = await apiGet(`/api/v1/audit-logs?${query.toString()}`, auditLogListResponseSchema);
  if (!page.ok) return <ApiErrorState error={page.error} />;

  return (
    <Card>
      <CardContent className="grid gap-4 pt-4">
        <p className="text-sm text-muted-foreground">Entries are append-only and cannot be edited or deleted.</p>
        {page.data.items.length === 0 ? (
          <EmptyState title="No entries" description="There are no older entries." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>What happened</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>IP</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.data.items.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt)}</time>
                  </TableCell>
                  <TableCell>{describeAuditEntry(entry)}</TableCell>
                  <TableCell>
                    <code className="text-xs">{entry.action}</code>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{entry.ip ?? '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <div className="flex gap-2">
          {cursor.success ? (
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/audit-log">Newest entries</Link>
            </Button>
          ) : null}
          {page.data.nextCursor ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/settings/audit-log?cursor=${page.data.nextCursor}`}>Older entries</Link>
            </Button>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 5: Implement the public invitation page**

`apps/web/src/app/(auth)/invite/[token]/page.tsx`:
```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { invitationLookupResponseSchema, MEMBER_ROLE_LABELS } from '@aico/shared';
import { Button, Card, CardContent, CardDescription, CardHeader } from '@aico/ui';
import { AcceptInvitationForm } from '@/components/settings/accept-invitation-form';
import { ApiErrorState } from '@/components/states/api-error-state';
import { logoutAction } from '@/lib/actions/auth';
import { apiGet } from '@/lib/api/client';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Invitation' };

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">{title}</h1>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm text-muted-foreground">{children}</CardContent>
    </Card>
  );
}

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const invalid = (
    <Message title="This invitation link isn’t valid">
      <p>Check that you copied the whole link, or ask the person who invited you for a new one.</p>
    </Message>
  );
  if (!TOKEN_PATTERN.test(token)) return invalid;

  const [lookup, me] = await Promise.all([apiGet(`/api/v1/invitations/lookup/${token}`, invitationLookupResponseSchema), getMe()]);
  if (!lookup.ok) return lookup.error.code === 'NOT_FOUND' ? invalid : <ApiErrorState error={lookup.error} />;
  const invitation = lookup.data;

  if (invitation.status !== 'PENDING') {
    const reason = { ACCEPTED: 'has already been used', REVOKED: 'was revoked', EXPIRED: 'has expired' }[invitation.status];
    return (
      <Message title="This invitation can’t be used">
        <p>The invitation to {invitation.organizationName} {reason}. Ask an owner or admin for a new link.</p>
      </Message>
    );
  }

  const intro = (
    <CardDescription>
      You’ve been invited to join <strong className="text-foreground">{invitation.organizationName}</strong> as{' '}
      {MEMBER_ROLE_LABELS[invitation.role]}.
    </CardDescription>
  );
  const invitePath = `/invite/${token}`;

  if (me.ok) {
    if (me.data.user.email !== invitation.email) {
      return (
        <Message title="Signed in with a different account">
          <p>
            This invitation is for {invitation.email}, but you’re signed in as {me.data.user.email}.
          </p>
          <form action={logoutAction}>
            <input type="hidden" name="next" value={invitePath} />
            <Button type="submit" variant="outline">
              Sign out and switch account
            </Button>
          </form>
        </Message>
      );
    }
    return (
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold">Join {invitation.organizationName}</h1>
          {intro}
        </CardHeader>
        <CardContent>
          <AcceptInvitationForm token={token} mode="accept" email={invitation.email} />
        </CardContent>
      </Card>
    );
  }

  if (invitation.accountExists) {
    return (
      <Message title={`Join ${invitation.organizationName}`}>
        {intro}
        <p>An account already exists for {invitation.email}. Sign in to accept.</p>
        <Button asChild>
          <Link href={`/login?next=${encodeURIComponent(invitePath)}`}>Sign in to accept</Link>
        </Button>
      </Message>
    );
  }

  return (
    <Card>
      <CardHeader>
        <h1 className="text-xl font-semibold">Join {invitation.organizationName}</h1>
        {intro}
      </CardHeader>
      <CardContent>
        <AcceptInvitationForm token={token} mode="register" email={invitation.email} />
      </CardContent>
    </Card>
  );
}
```

- [ ] **Step 6: Verify**

Run: `pnpm --filter @aico/web test && pnpm --filter @aico/web typecheck && pnpm --filter @aico/web lint && pnpm --filter @aico/web build`
Expected: all pass.

Manual check: as owner, create an invitation for a new email as Viewer → link appears, "Copy link" announces "Link copied". Open the link in a private window → register → land on the overview of the inviting organization with role badge "Viewer"; the Organization page shows no management buttons; Settings → Invitations shows "Only owners and admins…". As owner, the invitation now shows "Accepted"; members list shows the viewer; change their role to Admin; audit log lists all of the above, newest first.

- [ ] **Step 7: Commit**

```bash
git add apps/web
git commit -m "feat(web): add members, invitations with shareable links, audit log and invitation acceptance

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---
### Task 16: End-to-end acceptance tests, accessibility scans and CI

**Files:**
- Create: `apps/web/playwright.config.ts`, `apps/web/e2e/reset-db.ts`, `e2e/helpers.ts`
- Create: `apps/web/e2e/phase1-acceptance.spec.ts`, `e2e/invitations.spec.ts`, `e2e/shell.spec.ts`, `e2e/responsive.spec.ts`
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: the whole application; `@aico/database/testing` (`E2E_DATABASE_URL`, `resetDatabase`) from the E2E reset script only.
- Produces: `pnpm e2e` (builds api + web, resets `ai_company_e2e`, starts api on 4100 and web on 3100, runs Playwright on desktop Chromium plus a Pixel 7 mobile project for the drawer test); CI workflow mirroring typecheck → lint → test → build → e2e.

- [ ] **Step 1: Configure Playwright**

`apps/web/playwright.config.ts`:
```ts
import { defineConfig, devices } from '@playwright/test';

const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54329/ai_company_e2e';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://localhost:3100', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] }, testIgnore: /responsive\.spec\.ts/ },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /responsive\.spec\.ts/ },
  ],
  webServer: [
    {
      command: 'pnpm --filter @aico/api start',
      url: 'http://127.0.0.1:4100/api/v1/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: E2E_DATABASE_URL,
        WEB_ORIGIN: 'http://localhost:3100',
        API_PORT: '4100',
        TRUST_PROXY: 'true',
        AUTH_RATE_LIMIT_MAX: '500',
        LOG_LEVEL: 'warn',
      },
    },
    {
      command: 'pnpm exec next start --port 3100',
      url: 'http://localhost:3100/login',
      reuseExistingServer: false,
      timeout: 120_000,
      env: { API_URL: 'http://127.0.0.1:4100' },
    },
  ],
});
```

`apps/web/e2e/reset-db.ts`:
```ts
import { E2E_DATABASE_URL, resetDatabase } from '@aico/database/testing';

await resetDatabase(E2E_DATABASE_URL);
console.log('E2E database reset and migrated.');
```

`apps/web/e2e/helpers.ts`:
```ts
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

export const PASSWORD = 'correct horse battery staple';

export function uniqueEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** Fails on any serious or critical WCAG 2.x A/AA violation on the current page. */
export async function expectAccessible(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    blocking,
    JSON.stringify(blocking.map((v) => ({ id: v.id, help: v.help, targets: v.nodes.map((n) => n.target) })), null, 2),
  ).toEqual([]);
}

export async function signUp(page: Page, input: { name: string; email: string; company: string }): Promise<void> {
  await page.goto('/signup');
  await page.getByLabel('Your name').fill(input.name);
  await page.getByLabel('Email').fill(input.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel('Company name').fill(input.company);
  await page.getByRole('button', { name: 'Create company' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
}

export function mainNav(page: Page) {
  return page.getByRole('navigation', { name: 'Main' });
}
```

- [ ] **Step 2: Write the Phase 1 acceptance test**

`apps/web/e2e/phase1-acceptance.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { expectAccessible, mainNav, signUp, uniqueEmail } from './helpers';

test('owner signs up, creates a department, registers an agent, edits it, and everything persists', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Acceptance Co' });
  await expect(page.getByRole('main')).toContainText('Departments');
  await expect(page.getByRole('heading', { name: 'Agent execution' })).toBeVisible();
  await expectAccessible(page);

  await mainNav(page).getByRole('link', { name: 'Organization' }).click();
  await expect(page.getByRole('tree', { name: 'Departments' })).toBeVisible();
  await expect(page.getByRole('treeitem')).toHaveCount(9);
  await expectAccessible(page);

  await page.getByRole('button', { name: 'New department' }).click();
  const dialog = page.getByRole('dialog', { name: 'New department' });
  await dialog.getByLabel('Name').fill('Research');
  await dialog.getByLabel('Description').fill('Explores new product ideas.');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Create department' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('treeitem', { name: /Research/ })).toBeVisible();

  await page.getByRole('link', { name: 'Register agent' }).first().click();
  await page.getByLabel('Name').fill('Chief Executive');
  await page.getByLabel('Role').selectOption('CEO');
  await page.getByLabel('Department').selectOption({ label: 'Executive Office' });
  await page.getByLabel('Model').selectOption('claude-opus-5-5');
  await page.getByLabel('System instructions').fill('Interpret owner requests and delegate discovery.');
  await page.getByLabel('Capabilities').fill('planning, delegation');
  await page.getByLabel('Daily cost limit (USD)').fill('25');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Register agent' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Chief Executive' })).toBeVisible();
  await expect(page.getByText('Current configuration · version 1')).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('link', { name: 'Edit' }).click();
  await page.getByLabel('Model').selectOption('claude-sonnet-5-5');
  await page.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(page.getByText('Current configuration · version 2')).toBeVisible();
  await expect(page.getByText('Version 1', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText('Current configuration · version 2')).toBeVisible();
  await page.goto('/organization');
  await page.getByRole('treeitem', { name: /Executive Office/ }).click();
  await expect(page.getByRole('link', { name: 'Chief Executive' })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /Research/ })).toBeVisible();
});
```

- [ ] **Step 3: Write the invitation, shell and responsive tests**

`apps/web/e2e/invitations.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { expectAccessible, PASSWORD, signUp, uniqueEmail } from './helpers';

test('owner invites a viewer who joins through the shared link', async ({ page, browser }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Invite Test Co' });
  await page.goto('/settings/invitations');
  await expect(page.getByText('Email delivery is not configured')).toBeVisible();

  const email = uniqueEmail('viewer');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Role').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByLabel('Invitation link').inputValue();
  expect(link).toMatch(/^http:\/\/localhost:3100\/invite\/[A-Za-z0-9_-]{43}$/);
  await expect(page.getByRole('cell', { name: email })).toBeVisible();
  await expectAccessible(page);

  const guest = await browser.newContext();
  const guestPage = await guest.newPage();
  await guestPage.goto(link);
  await expect(guestPage.getByRole('heading', { name: 'Join Invite Test Co' })).toBeVisible();
  await expectAccessible(guestPage);
  await guestPage.getByLabel('Your name').fill('Vera Viewer');
  await guestPage.getByLabel('Password').fill(PASSWORD);
  await guestPage.getByRole('button', { name: 'Create account and join' }).click();
  await expect(guestPage.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  await guestPage.goto('/organization');
  await expect(guestPage.getByRole('tree', { name: 'Departments' })).toBeVisible();
  await expect(guestPage.getByRole('button', { name: 'New department' })).toHaveCount(0);

  await guestPage.goto(link);
  await expect(guestPage.getByRole('heading', { name: 'This invitation can’t be used' })).toBeVisible();
  await guest.close();

  await page.goto('/settings/members');
  await expect(page.getByText(email)).toBeVisible();
});
```

`apps/web/e2e/shell.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { expectAccessible, mainNav, signUp, uniqueEmail } from './helpers';

test('unauthenticated visitors are sent to sign in', async ({ page }) => {
  await page.goto('/organization');
  await expect(page).toHaveURL(/\/login\?next=%2Forganization$/);
  await expectAccessible(page);
});

test('upcoming sections are labelled honestly and the theme switches to dark', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Shell Co' });
  await mainNav(page).getByRole('link', { name: /Projects/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  await expect(page.getByText('Available in Phase 2')).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.goto('/');
  await expectAccessible(page);
});
```

`apps/web/e2e/responsive.spec.ts`:
```ts
import { expect, test } from '@playwright/test';
import { signUp, uniqueEmail } from './helpers';

test('mobile navigation drawer opens, navigates and closes', async ({ page }) => {
  await signUp(page, { name: 'Mo Bile', email: uniqueEmail('mobile'), company: 'Mobile Co' });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = page.getByRole('dialog', { name: 'Navigation' });
  await drawer.getByRole('link', { name: 'Organization' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Organization' })).toBeVisible();
  await expect(drawer).toBeHidden();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()?.width ?? width);
});
```

- [ ] **Step 4: Run the E2E suite**

Run: `pnpm --filter @aico/web exec playwright install chromium && pnpm e2e`
Expected: 5 tests pass (4 desktop, 1 mobile). If axe reports violations, fix the component (contrast token, missing label, etc.), never by disabling the rule. If a browser cannot launch because system libraries are missing and they cannot be installed without sudo, stop and report the exact error.

- [ ] **Step 5: Add CI**

`.github/workflows/ci.yml`:
```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

jobs:
  verify:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - name: Start embedded PostgreSQL
        run: |
          pnpm db:start > /tmp/postgres.log 2>&1 &
          for i in $(seq 1 90); do grep -q 'PostgreSQL ready' /tmp/postgres.log && break; sleep 1; done
          cat /tmp/postgres.log
          grep -q 'PostgreSQL ready' /tmp/postgres.log
      - run: pnpm db:generate
      - run: pnpm typecheck
      - run: pnpm lint
      - run: pnpm test
      - run: pnpm build
      - run: pnpm --filter @aico/web exec playwright install --with-deps chromium
      - run: pnpm e2e
      - uses: actions/upload-artifact@v4
        if: failure()
        with:
          name: playwright-report
          path: apps/web/playwright-report
```
This workflow is written but not pushed or run; nothing is sent to GitHub in this plan.

- [ ] **Step 6: Full verification**

Run: `pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm e2e`
Expected: every command exits 0. Record the test counts each command prints for the final report.

- [ ] **Step 7: Commit**

```bash
git add apps/web/playwright.config.ts apps/web/e2e .github/workflows/ci.yml
git commit -m "test: add Playwright acceptance, invitation, shell and mobile tests with axe scans; add CI workflow

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 17: Documentation — README, architecture, agent execution contract, ADRs, backlog

**Files:**
- Create: `README.md`, `docs/architecture/overview.md`, `docs/architecture/agent-execution-contract.md`
- Create: `docs/decisions/0001-embedded-postgres-for-local-development.md`, `0002-claude-as-agent-model-provider.md`, `0003-in-house-session-authentication.md`, `0004-fastify-api-with-shared-zod-contract.md`
- Create: `docs/backlog.md`

**Interfaces:**
- Consumes: the verified results from Task 16 Step 6 (test counts go into the README "Status" section).
- Produces: documentation only.

- [ ] **Step 1: Write the README**

`README.md`:
````markdown
# AI Company

A platform where a human company owner runs a software development company staffed by AI agents organized into departments.

## Status

**Phase 1 of 6: Platform Foundation.** The owner can sign up, sign in, view the company dashboard, manage departments, register AI agents with versioned configurations, invite members with roles, and review an append-only audit log. Agents are **registered but do not run yet**. Agent execution begins in Phase 2. Sections that depend on later phases are visible in the navigation and say which phase delivers them; they show no simulated data.

See [`docs/backlog.md`](docs/backlog.md) for what comes next and [`docs/architecture/overview.md`](docs/architecture/overview.md) for the target architecture.

## Prerequisites

- Node.js 24+
- pnpm 12 (`corepack enable` picks up the version pinned in `package.json`)
- No Docker or system PostgreSQL needed: development uses a real PostgreSQL 17 binary managed by `embedded-postgres`.

## Setup

```bash
pnpm install
cp .env.example .env
pnpm db:start          # terminal 1 — keeps PostgreSQL running in the foreground
pnpm db:migrate        # terminal 2
pnpm db:seed           # optional: owner@example.com / dev-password-change-me
pnpm dev               # API on :4000, web on :3000
```

Open http://localhost:3000.

## Commands

| Command | What it does |
|---|---|
| `pnpm db:start` | Start embedded PostgreSQL on port 54329 (data in `.data/pg`) and create the `ai_company`, `ai_company_test` and `ai_company_e2e` databases |
| `pnpm db:migrate` | Apply/create Prisma migrations on the dev database |
| `pnpm db:seed` | Create a development owner, organization and two agents (idempotent) |
| `pnpm dev` | Run API and web in watch mode |
| `pnpm typecheck` / `pnpm lint` | Strict TypeScript and ESLint (incl. jsx-a11y) across the monorepo |
| `pnpm test` | Unit + integration tests (integration tests use the real `ai_company_test` database; requires `pnpm db:start`) |
| `pnpm build` | Production builds (API bundle via tsup, web via Next.js) |
| `pnpm e2e` | Build, reset `ai_company_e2e`, start API (:4100) and web (:3100), run Playwright with axe accessibility scans |

## Environment variables

| Variable | Used by | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | api | — (required) | PostgreSQL connection string |
| `WEB_ORIGIN` | api | — (required) | Allowed origin for CORS and the CSRF Origin check |
| `API_PORT` / `API_HOST` | api | `4000` / `127.0.0.1` | Listen address |
| `SESSION_COOKIE_NAME` | api, web | `aico_session` | Session cookie name |
| `TRUST_PROXY` | api | `false` | Trust `X-Forwarded-For` (set `true` only behind the web server or a proxy you control) |
| `AUTH_RATE_LIMIT_MAX` | api | `10` | Sign-in/sign-up/invite attempts per IP per minute |
| `LOG_LEVEL` | api | `info` | Pino log level |
| `API_URL` | web | `http://127.0.0.1:4000` | Where the web server reaches the API |

## Repository layout

```text
apps/api        Fastify API: auth, org-scoped authorization, departments, agents, members, invitations, audit
apps/web        Next.js dashboard (App Router, Server Components + Server Actions)
packages/shared Zod schemas and domain constants shared by api and web (the API contract)
packages/database Prisma schema, migrations, embedded PostgreSQL runner, test DB reset
packages/ui     Design tokens (light/dark) and accessible primitives
packages/config Shared TypeScript configuration
docs/           Architecture, decisions (ADRs), backlog, specs and plans
```

## Security model (Phase 1)

- Passwords hashed with argon2id; sessions are random 256-bit tokens stored only as SHA-256 hashes; httpOnly `SameSite=Lax` cookie.
- Every organization-scoped query filters by the session's active organization; other organizations' resources return 404.
- Roles: Owner, Admin, Viewer. Viewers are read-only; only Owners grant or revoke Owner; the last Owner cannot be removed.
- Mutating API calls require the `x-requested-with: ai-company-web` header and an allowed Origin.
- The audit log is append-only, enforced by a database trigger.

## Known limitations

- Invitations are not emailed; the inviter copies a single-use link (shown in the UI).
- No password reset yet (needs email delivery).
- Agent execution limits (max tokens, daily cost) are stored per configuration version but not enforced until Phase 2.
- `embedded-postgres` is for development and CI; production uses a managed or containerized PostgreSQL via `DATABASE_URL`.
- Rate limiting is in-memory per API process.
````

- [ ] **Step 2: Write the architecture overview**

`docs/architecture/overview.md`:
````markdown
# Architecture Overview

This describes the target architecture for all six phases and marks what exists today. Phase-specific decisions are recorded in `docs/decisions/`.

## System context

```text
Owner (browser)
   │  HTTPS (session cookie on the web origin)
   ▼
apps/web  ── Next.js: renders UI, runs Server Actions, forwards the session to the API
   │  HTTP (server-to-server, x-requested-with header)
   ▼
apps/api  ── Fastify: authentication, authorization, domain services, audit       [Phase 1]
   │
   ├── PostgreSQL (Prisma)                                                     [Phase 1]
   ├── apps/worker ── durable workflows + agent runs                           [Phase 2]
   │      ├── agent runtime → Anthropic API (Claude models)                    [Phase 2]
   │      ├── execution sandbox (isolated per task)                            [Phase 4]
   │      └── GitHub App (branches, PRs, CI status)                            [Phase 4]
   ├── object storage for large artifacts                                      [Phase 3]
   └── SSE stream for live execution updates                                   [Phase 2]
```

## Modules and responsibilities

| Module | Responsibility | Status |
|---|---|---|
| `packages/shared` | API contract (Zod schemas, DTO types), domain constants (roles, model catalog, default departments), config diff | Phase 1 |
| `packages/database` | Prisma schema and migrations, integrity constraints (append-only audit, lowercase email), client factory, test DB reset | Phase 1 |
| `packages/ui` | Theme tokens and accessible primitives | Phase 1 |
| `apps/api` | Auth (sessions, signup, login, invitations), org-scoped CRUD for departments/agents/members, overview, audit log | Phase 1 |
| `apps/web` | Dashboard: overview, organization chart, agents, settings, invitation acceptance | Phase 1 |
| `apps/worker` | Executes durable workflows and agent runs; the only process that calls model providers | Phase 2 |
| `packages/orchestration` | Workflow definitions, dependency-aware scheduling, retries, timeouts, approvals, budget enforcement | Phase 2 |
| `packages/agent-runtime` | Runs one agent task: prompt assembly, tool loop, structured output validation, usage accounting | Phase 2 |
| `packages/agents/*` | Role definitions (instructions, tools, output schemas) for CEO, BA, PM, UI/UX, Eng Lead, FE, BE, Security, QA | Phases 2–5 |
| `packages/agent-tools` | Typed tools agents may call, each with permission checks and audit | Phase 2+ |
| `packages/execution-sandbox` | Isolated workspaces for generated code: no privileged containers, restricted network, resource limits | Phase 4 |
| `packages/observability` | OpenTelemetry tracing and structured logging shared by api and worker | Phase 2 |

## Dependency rules

- `apps/web` → `@aico/shared`, `@aico/ui`. Never the database. (`@aico/database` is a devDependency used only by the E2E reset script.)
- `apps/api` → `@aico/shared`, `@aico/database`.
- No package imports from `apps/*`.
- From Phase 2: only `apps/worker` talks to model providers and sandboxes; the API enqueues work and reads state.

## Data and security invariants

- Every domain row carries `organizationId`; every API query filters by the caller's active organization. Cross-organization IDs return 404.
- Authorization is enforced in one place (`requireOrg(request, minimumRole)`), never only in the UI.
- State changes and their audit entries are written in the same transaction. The audit table rejects UPDATE/DELETE at the database level.
- Agent configurations are immutable versions; future agent runs will reference the exact version they executed with.
- Check-then-write invariants (unique department names per level, single CEO agent, last owner, sequential config versions) are serialized with row locks (`SELECT … FOR UPDATE`).
- The orchestrator (Phase 2) is the sole authority for task ownership and workflow transitions; agents propose, the orchestrator decides. Budget limits are enforced by the orchestrator independently of agent output.

## Request flow (Phase 1)

1. The browser submits a form → Next.js Server Action validates with the shared Zod schema.
2. The action calls the API with the session cookie value, `x-requested-with`, and the client IP in `x-forwarded-for`.
3. Fastify hooks: CSRF/Origin check → session resolution (sliding expiry, active-organization fallback) → route Zod validation.
4. The route calls `requireOrg`, then a service that runs a transaction (lock → checks → write → audit).
5. The response is validated against the response schema, and the action revalidates the affected pages.

## Testing strategy

- Unit tests for pure logic (tokens, hashing, cycle detection, diff, parsing, navigation).
- API integration tests against a real PostgreSQL database (`ai_company_test`), including a cross-organization isolation sweep and a viewer write sweep.
- Web component tests (jsdom) for interactive components (org tree keyboard navigation, dialogs, forms).
- Playwright end-to-end tests for the Phase 1 acceptance flow, invitations, navigation/theme, and mobile, with axe WCAG A/AA scans.
````

- [ ] **Step 3: Write the agent execution contract draft**

`docs/architecture/agent-execution-contract.md`:
````markdown
# Agent Execution Contract (Draft for Phase 2)

**Status:** Draft. Design only, with no implementation in Phase 1. To be finalized in the Phase 2 spec.

Agents never coordinate by free-form chat alone. Every unit of delegated work is a **handoff** with typed inputs and outputs, executed as an **agent run** owned by the orchestrator.

## Entities

```ts
/** Created by the orchestrator when work is delegated to an agent. Immutable once issued. */
interface TaskHandoff {
  handoffId: string;              // UUIDv7
  organizationId: string;
  projectId: string;
  taskId: string;
  fromAgentId: string | null;     // null when issued by the owner/orchestrator
  toAgentId: string;
  agentConfigVersionId: string;   // exact configuration the run must use
  objective: string;              // one-paragraph statement of the outcome
  context: {
    summary: string;              // orchestrator-curated context, size-bounded
    artifactRefs: ArtifactRef[];  // requirements, designs, prior outputs
  };
  requiredInputs: Record<string, unknown>;   // validated against the role's input schema
  expectedOutput: { schemaId: string; schemaVersion: number };
  acceptanceCriteria: string[];   // checked by verification, not by the producing agent
  limits: { maxIterations: number; timeoutSeconds: number; maxTokens: number; maxCostUsd: string };
  idempotencyKey: string;         // stable across retries of the same logical step
}

interface ArtifactRef {
  artifactId: string;
  kind: 'requirements' | 'backlog' | 'design_spec' | 'architecture' | 'code_change' | 'test_report' | 'security_report' | 'release_report';
  version: number;
  storageKey: string;             // object storage key; content is not stored in the DB row
  sha256: string;
}

interface AgentRunResult {
  runId: string;
  handoffId: string;
  status: 'succeeded' | 'failed' | 'needs_input' | 'cancelled' | 'timed_out' | 'budget_exceeded';
  output?: unknown;               // validated against expectedOutput before acceptance
  producedArtifacts: ArtifactRef[];
  proposedTasks?: ProposedTask[]; // proposals only; the orchestrator decides whether to create them
  failure?: { category: 'model_error' | 'tool_error' | 'validation_error' | 'policy_violation' | 'timeout'; message: string; retryable: boolean };
  usage: UsageRecord[];
}

interface ProposedTask {
  title: string;
  assigneeRole: string;
  dependsOn: string[];            // task ids or proposed-task keys
  acceptanceCriteria: string[];
}

interface UsageRecord {
  provider: 'anthropic';
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: string;                // computed from a versioned price table, not reported by the agent
  recordedAt: string;
}
```

## Invariants

1. The orchestrator is the only writer of task status and ownership. An agent run can only return a result.
2. A result is accepted only after its `output` validates against the declared schema and required verification passes. A task is never completed because an agent says it is finished.
3. Budgets are checked before each model call (projected) and after it (actual). Exceeding a limit ends the run with `budget_exceeded` and suspends the agent, depending on policy.
4. Retries reuse the same `idempotencyKey`. External side effects (GitHub, deployments) are keyed by it and are safe to repeat.
5. Every model call, tool call and state transition emits an event with `organizationId`, `runId` and a trace id.
6. A run records the `agentConfigVersionId` it used, so historical runs can be reproduced and audited.

## Run lifecycle

```text
queued → running → (succeeded | failed | needs_input | cancelled | timed_out | budget_exceeded)
failed (retryable, attempts < max) → queued
needs_input → waiting_for_approval → queued | cancelled
```

## Open decisions for Phase 2

- **Durable workflow engine:** Temporal (strong durability, extra infrastructure) vs a PostgreSQL-backed job table with an outbox (fewer moving parts). Decide with a spike against the pause/resume, retry and approval requirements.
- **Agent loop implementation:** the Anthropic TypeScript SDK's tool runner vs a thin in-house loop on the Messages API. Either must support structured outputs, per-call usage capture and cancellation. The handoff's suggested LangGraph / OpenAI Agents SDK options are not compatible with the Claude-first decision (ADR 0002) without adapters.
- **Real-time updates:** SSE from the API backed by PostgreSQL `LISTEN/NOTIFY` vs Redis pub/sub.
````

- [ ] **Step 4: Write the ADRs**

`docs/decisions/0001-embedded-postgres-for-local-development.md`:
```markdown
# ADR 0001: Embedded PostgreSQL for local development and tests

- **Status:** Accepted (2026-10-09)

## Context
The brief requires PostgreSQL with Prisma. The development machine has no Docker, no system PostgreSQL, and no administrator access. Tests must run against a real database to verify transactions, constraints, triggers and row locks.

## Decision
Use the `embedded-postgres` npm package (PostgreSQL 17 binaries) started by `pnpm db:start`, storing data in `.data/pg`. It creates `ai_company` (dev), `ai_company_test` (integration tests) and `ai_company_e2e` (Playwright). All code connects through `DATABASE_URL`, so any PostgreSQL works unchanged.

## Consequences
- Real PostgreSQL semantics in development, tests and CI; no mocks.
- The package is published under beta version tags; it is pinned exactly and used only for development and CI.
- Developers keep one terminal running `pnpm db:start`. A crash can leave a stale `postmaster.pid` in `.data/pg`, which must be removed before restarting.
- Production must use a managed or containerized PostgreSQL. Swapping it in only requires changing `DATABASE_URL`.
```

`docs/decisions/0002-claude-as-agent-model-provider.md`:
```markdown
# ADR 0002: Anthropic Claude as the agent model provider

- **Status:** Accepted (2026-10-09)

## Context
The brief suggests LangGraph or the OpenAI Agents SDK for agent execution. The owner chose Anthropic Claude as the provider. Agent configurations must store a model choice from Phase 1 so they can be versioned before execution exists.

## Decision
Agent configuration versions store `provider` (currently only `anthropic`) and `model`, validated against a catalog in `@aico/shared`: `claude-opus-5-5`, `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-1`. Phase 2 implements execution with the official Anthropic TypeScript SDK behind a provider interface, so other providers can be added later without changing stored data.

## Consequences
- No provider-agnostic abstraction is built before it is needed (YAGNI). The `provider` column keeps the option open.
- The model catalog is code, not data. Adding a model is a reviewed change.
- The Phase 2 spec must choose between the SDK's tool runner and a thin in-house loop (see the agent execution contract).
```

`docs/decisions/0003-in-house-session-authentication.md`:
```markdown
# ADR 0003: In-house session authentication

- **Status:** Accepted (2026-10-09)

## Context
Phase 1 needs sign-up, sign-in, sessions, organizations, roles and invitations. Authentication events must appear in the same append-only audit log as other changes, and authorization must sit in one layer that the future worker also respects. Libraries such as Better Auth bring their own organization and member tables, which would become the core domain model.

## Decision
Implement authentication in `apps/api`: argon2id password hashing (`@node-rs/argon2`), 256-bit random session tokens stored only as SHA-256 hashes, an httpOnly `SameSite=Lax` cookie, 7-day sliding expiry, single-use 72-hour invitation tokens, per-IP rate limiting on authentication routes, and identical errors for unknown email and wrong password (with timing equalization).

## Consequences
- Full control over the organization model and the audit trail. Everything is covered by integration tests.
- More code to maintain. Password reset, email verification, MFA and SSO are not included and are in the backlog.
- The web app keeps its own cookie with the same token on its origin and forwards it to the API. The browser never talks to the API directly.
```

`docs/decisions/0004-fastify-api-with-shared-zod-contract.md`:
```markdown
# ADR 0004: Fastify API with a shared Zod contract

- **Status:** Accepted (2026-10-09)

## Context
The brief allows Fastify or NestJS and requires runtime validation and strict types. The web app and API must agree on request and response shapes.

## Decision
Use Fastify 5 with `fastify-type-provider-zod`. All request and response schemas live in `@aico/shared` and are used by both the API (validation and serialization) and the web app (form validation and response parsing). Errors use one shape: `{ error: { code, message, details? } }`.

## Consequences
- One source of truth for the contract; drift between the two sides fails type checking or tests.
- Less framework structure than NestJS. Module boundaries are kept by convention (`modules/<domain>/{service,routes}.ts`) and review.
- Response validation adds a small per-request cost. Payloads in Phase 1 are small.
```

- [ ] **Step 5: Write the backlog**

`docs/backlog.md`:
```markdown
# Implementation Backlog

Ordered by dependency. Each phase gets its own spec → plan → implementation cycle.

## Phase 1 — Platform Foundation (this plan)
Monorepo, shared contract, PostgreSQL + Prisma with integrity constraints, session authentication, organizations, members and invitations, departments, agent registry with versioned configurations, dashboard shell, overview, organization chart, settings, audit log, E2E with accessibility scans.

### Phase 1 follow-ups
- Email delivery (invitations, password reset, email verification): needs a provider decision.
- Password reset flow.
- Session management UI (list and revoke sessions).
- Organization settings (rename organization).
- Content-Security-Policy header for the web app.
- Shared rate-limit store (Redis) when running more than one API instance.
- Manual screen-reader pass (NVDA/VoiceOver) on the org chart and dialogs.
- Archive agents instead of deleting them once agent runs reference configuration versions (required before Phase 2 ships).

## Phase 2 — Functional Agent Orchestration
1. Spike and ADR: durable workflow engine (Temporal vs PostgreSQL job table + outbox).
2. Spike and ADR: agent loop (Anthropic SDK tool runner vs thin in-house loop).
3. `apps/worker`, `packages/orchestration`, `packages/agent-runtime`, `packages/observability`.
4. Data model: projects, workflows, workflow runs, tasks, task dependencies, agent runs, agent events, cost records, budget policies, approvals.
5. Finalize the agent execution contract; structured outputs validated before acceptance.
6. Budget enforcement in the orchestrator (pre-call and post-call checks, automatic suspension).
7. Retries with limits, timeouts, cancellation, pause/resume.
8. SSE live updates; Agent Activity, Projects, Task Board, Approvals, Budget and Usage pages.
9. Acceptance: the owner submits a brief → the CEO agent delegates a real task to the Business Analyst → the result is stored and shown.

## Phase 3 — Autonomous Project Planning
Business Analyst, Product Manager and Engineering Lead workflows; requirements specification, prioritized backlog, epics/tasks with acceptance criteria, technical plan, dependency tracking; artifacts in object storage; Artifacts page.

## Phase 4 — Autonomous Engineering
Isolated execution sandboxes; GitHub App integration (repositories, branches, pushes, PRs, CI status, branch protection); frontend and backend coding agents; build and test execution; Repositories page.

## Phase 5 — Security and Quality Assurance
Security and QA agents; dependency, secret and static scanning; test plan generation and execution; defect creation and remediation loops with retry limits; PR quality gates.

## Phase 6 — Autonomous Delivery
Release orchestration, staging deployment and verification, approval policies, production deployment controls, release reports, multi-project execution.
```

- [ ] **Step 6: Fill in verified status and commit**

Update the README "Status" section with one line listing the verified counts from Task 16 Step 6 (for example "Verified: N unit/integration tests, M end-to-end tests passing on <date>"), using only numbers from the actual command output.

```bash
git add README.md docs
git commit -m "docs: add README, architecture overview, agent execution contract draft, ADRs and backlog

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Self-Review Checklist (completed while writing)

- **Spec coverage:** §2 layout → Tasks 1, 3, 4, 10, 11. §3 data model → Task 3 (all nine tables; trigger; CHECKs; partial-uniqueness via locks, Task 6/7). §4 routes → Tasks 5–9. Authorization single point → Task 5 `requireOrg`. Security controls → Tasks 4–5, 8. §5 dashboard → Tasks 11–15 (all 11 nav items, upcoming-phase pages, states, role-aware UI, themes, responsive). §6 tests → every task plus Task 16. §7 docs → Task 17. §8 limitations → README and backlog.
- **Spec deviations (intentional, flagged):** "at most one CEO" is enforced with an organization row lock instead of a partial unique index, because Prisma Migrate would drop an index it does not model. Department name uniqueness at the top level is enforced the same way (PostgreSQL treats NULL parents as distinct in a unique index). Next.js 16 instead of 15 (current stable). Org chart tree holds departments only; agents are shown in the selected department's panel so tree items contain no interactive children (ARIA tree pattern).
- **Type consistency:** `OrgContext`, `ResolvedSession`, `ActionState`, `ApiResult`, `DepartmentNode` and all shared schema names are used identically across tasks.
