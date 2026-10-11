import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page } from '@playwright/test';

export const PASSWORD = 'correct horse battery staple';

export function uniqueEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** Next streams metadata after the body, so a page can render before its <title> arrives; axe then reads no title. */
async function waitForTitle(page: Page): Promise<void> {
  await page.waitForFunction(() => document.title.trim() !== '', undefined, { timeout: 5_000 });
}

/** Fails on any serious or critical WCAG 2.x A/AA violation on the current page. */
export async function expectAccessible(page: Page): Promise<void> {
  await waitForTitle(page);
  // Axe samples computed colours, so a toast or dialog that is still fading in reads as low contrast. Infinite
  // animations (spinners) never finish, so they are skipped on purpose.
  await page.waitForFunction(
    () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity),
    undefined,
    { timeout: 5_000 },
  );
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    blocking,
    JSON.stringify(blocking.map((v) => ({ id: v.id, help: v.help, targets: v.nodes.map((n) => n.target) })), null, 2),
  ).toEqual([]);
}

/** Same check with axe's default rule set (no tag filter), failing on any violation of the listed rules too. */
export async function expectNoAxeViolations(page: Page): Promise<void> {
  await waitForTitle(page);
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical' || v.id === 'target-size',
  );
  expect(
    blocking,
    JSON.stringify(blocking.map((v) => ({ id: v.id, help: v.help, targets: v.nodes.map((n) => n.target) })), null, 2),
  ).toEqual([]);
}

/** Pulls the single invitation link out of the page after an invitation was created. */
export function invitationLink(page: Page) {
  return page.getByRole('textbox', { name: 'Invitation link' });
}

/**
 * Signs `page` up as a new owner of `firstCompany`, then has a second owner create `secondCompany` (optionally with
 * a department) and invite that user as a viewer. Returns once the user belongs to both organizations.
 */
export async function joinSecondOrganization(
  page: Page,
  browser: Browser,
  input: { firstCompany: string; secondCompany: string; secondDepartment?: string },
): Promise<void> {
  const email = uniqueEmail('both');
  await signUp(page, { name: 'Bea Both', email, company: input.firstCompany });

  const otherContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const other = await otherContext.newPage();
  await signUp(other, { name: 'Otto Other', email: uniqueEmail('other'), company: input.secondCompany });
  if (input.secondDepartment) {
    await other.goto('/organization');
    await other.getByRole('button', { name: 'New department' }).click();
    const dialog = other.getByRole('dialog', { name: 'New department' });
    await dialog.getByLabel('Name').fill(input.secondDepartment);
    await dialog.getByRole('button', { name: 'Create department' }).click();
    await expect(dialog).toBeHidden();
    await expect(other.getByRole('treeitem', { name: new RegExp(input.secondDepartment) })).toBeVisible();
  }
  await other.goto('/settings/invitations');
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Role').selectOption('VIEWER');
  await other.getByRole('button', { name: 'Create invitation' }).click();
  const link = await invitationLink(other).inputValue();
  expect(link).toMatch(/^http:\/\/localhost:3100\/invite\/[A-Za-z0-9_-]{43}$/);
  await otherContext.close();

  await page.goto(link);
  await expect(page.getByRole('heading', { name: `Join ${input.secondCompany}` })).toBeVisible();
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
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

/** Registers an agent through the UI (the e2e organization is fresh; agents are not seeded). Returns its page URL. */
export async function registerAgent(
  page: Page,
  input: {
    name: string;
    role: 'CEO' | 'BUSINESS_ANALYST' | 'PRODUCT_MANAGER' | 'ENGINEERING_LEAD' | 'UI_UX' | 'FRONTEND' | 'BACKEND' | 'SECURITY' | 'QA';
    department: string;
    /** A catalog model id; the provider follows from it (Phase 7). Defaults to Claude Haiku. */
    model?: string;
  },
): Promise<string> {
  await page.goto('/organization/agents/new');
  await page.getByLabel('Name').fill(input.name);
  await page.getByLabel('Role').selectOption(input.role);
  await page.getByLabel('Department').selectOption({ label: input.department });
  await page.getByLabel('Model').selectOption(input.model ?? 'claude-haiku-5-5');
  await page.getByLabel('System instructions').fill(`Act as the ${input.role} of this company.`);
  await page.getByRole('button', { name: 'Register agent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: input.name })).toBeVisible();
  return page.url();
}

/**
 * The Phase 3 planning team: CEO, Business Analyst, Product Manager and Engineering Team Lead. Without the PM and the
 * Eng Lead, a fake-transport plan now fails the project (A-18), so every chain flow registers all four.
 */
export async function registerPlanningTeam(page: Page): Promise<void> {
  await registerAgent(page, { name: 'Chief Executive', role: 'CEO', department: 'Executive Office' });
  await registerAgent(page, { name: 'Bea Analyst', role: 'BUSINESS_ANALYST', department: 'Business Analysis' });
  await registerAgent(page, { name: 'Pat Manager', role: 'PRODUCT_MANAGER', department: 'Product Management' });
  await registerAgent(page, { name: 'Eli Lead', role: 'ENGINEERING_LEAD', department: 'Engineering' });
}

/**
 * The engineering team: UI/UX, Frontend, Backend, Security and QA. Without them the Eng Lead's engineering tasks are
 * blocked `no_eligible_agent` and the project fails (A-2); from Phase 5 the QA agent also writes the test plan every
 * coding task waits for (S-14), and the Security and QA agents review each pull request.
 */
export async function registerEngineeringTeam(page: Page): Promise<void> {
  await registerAgent(page, { name: 'Uma Designer', role: 'UI_UX', department: 'UI/UX' });
  await registerAgent(page, { name: 'Fern Frontend', role: 'FRONTEND', department: '— Frontend Development' });
  await registerAgent(page, { name: 'Bo Backend', role: 'BACKEND', department: '— Backend Development' });
  await registerAgent(page, { name: 'Sam Security', role: 'SECURITY', department: '— Security Engineering' });
  await registerAgent(page, { name: 'Quinn Tester', role: 'QA', department: '— Quality Assurance' });
}

export interface QualityPolicyInput {
  lint?: boolean;
  audit?: boolean;
  securityReview?: boolean;
  qaReview?: boolean;
  blockSeverity?: 'critical' | 'high' | 'medium' | 'low';
  maxRemediationRounds?: 0 | 1 | 2 | 3;
}

/**
 * Sets the organization's quality policy on Settings → Quality (owner only; Phase 5 ux §11.3). Flows that aren't about
 * the quality gate turn the reviews off, so the worker's fake review scenarios (playwright.config.ts) don't touch them.
 */
export async function setQualityPolicy(page: Page, policy: QualityPolicyInput): Promise<void> {
  await page.goto('/settings/quality');
  await expect(page.getByRole('heading', { level: 2, name: 'Quality policy' })).toBeVisible();
  const switches: [keyof QualityPolicyInput, string][] = [
    ['lint', 'Lint'],
    ['audit', 'Dependency audit'],
    ['securityReview', 'Security review'],
    ['qaReview', 'QA review'],
  ];
  for (const [key, label] of switches) {
    const wanted = policy[key];
    if (wanted === undefined) continue;
    const toggle = page.getByRole('switch', { name: label });
    if ((await toggle.getAttribute('aria-checked')) !== String(wanted)) await toggle.click();
  }
  if (policy.blockSeverity) await page.getByLabel('Block merging at').selectOption(policy.blockSeverity);
  if (policy.maxRemediationRounds !== undefined) await page.getByLabel('Fix rounds').selectOption(String(policy.maxRemediationRounds));
  await page.getByRole('button', { name: 'Save quality policy' }).click();
  await expect(page.getByText('Quality policy saved.')).toBeVisible();
}

/** Reviews off: the quality gate is install, build, lint, test, audit and the secret scan. */
export const REVIEWS_OFF: QualityPolicyInput = { securityReview: false, qaReview: false };

/**
 * Approves the technical plan from the card on the project page (Phase 4 ux §6.1) once the Eng Lead has run; focus
 * then lands on the Tasks heading. The page must be the project page.
 */
export async function approveTechnicalPlan(page: Page, projectName: string): Promise<void> {
  const card = page.getByRole('article', { name: `Technical plan for “${projectName}”` });
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.getByRole('button', { name: `Approve technical plan for “${projectName}”` }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Tasks' })).toBeFocused();
  await expect(card).toHaveCount(0);
}

/** Submits a brief from /projects/new and waits for the project page. */
export async function submitProject(page: Page, input: { name: string; brief: string }): Promise<void> {
  await page.goto('/projects/new');
  await page.getByLabel(/^Name/).fill(input.name);
  await page.getByLabel(/^Brief/).fill(input.brief);
  await page.getByRole('button', { name: 'Submit brief' }).click();
  await expect(page.getByRole('heading', { level: 1, name: input.name })).toBeVisible();
}

/**
 * The fake transport takes a few seconds per run (the planning chain is four sequential runs, then the engineering
 * runs with their checks and merges); live updates must carry the page to the finished state on its own.
 */
export async function waitForProjectToFinish(page: Page): Promise<void> {
  await expect(page.getByRole('note').filter({ hasText: /^Information:(Completed|Failed)\. / }).or(
    page.getByRole('note').filter({ hasText: /^Error:Failed\. / }),
  )).toBeVisible({ timeout: 120_000 });
}

/** The chain's fake API-equivalent costs (Phase 7: a secondary figure, never a limit): CEO $0.004200 + BA $0.009000 + PM $0.011000 + Eng Lead $0.014000. */
export const CHAIN_COST = '$0.038200';
/**
 * Plus the engineering runs with reviews off: UI/UX $0.012000, the QA test plan $0.013000, and Backend, Frontend,
 * Security (no change, playwright.config.ts) and QA $0.020000 each (one call each when checks pass).
 */
export const ENGINEERING_CHAIN_COST = '$0.143200';

/** The page's polite live region (not the app-wide announcer for messages whose control went away, Phase 6). */
export function liveRegion(page: Page) {
  return page.locator('[role="status"][aria-live="polite"][aria-atomic="true"]:not([data-testid="polite-announcer"])');
}

/**
 * Sets the organization's plan-approval setting on Settings → Plans (owner only; Phase 7 moved it off the retired
 * Budget page). e2e organizations start with it on (the safe default); 2A flows that expect the CEO's delegations to
 * run unattended turn it off (A-21).
 */
export async function setPlanApproval(page: Page, on: boolean): Promise<void> {
  await page.goto('/settings/plans');
  await expect(page.getByRole('heading', { level: 2, name: 'Plan approval' })).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Require approval before delegated tasks run' });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Plan approval saved.')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
}

/** Counts RSC refreshes of the current page (router.refresh) from now on; link prefetches are not refreshes. */
export function countRefreshes(page: Page): () => number {
  let count = 0;
  const pathname = new URL(page.url()).pathname;
  page.on('request', (request) => {
    const headers = request.headers();
    if (headers.rsc === '1' && !headers['next-router-prefetch'] && new URL(request.url()).pathname === pathname) count += 1;
  });
  return () => count;
}

export async function switchTheme(page: Page, theme: 'Light' | 'Dark'): Promise<void> {
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitemradio', { name: theme }).click();
  await expect(page.locator('html')).toHaveClass(theme === 'Dark' ? /dark/ : /^(?!.*dark)/);
}

/** True when the page scrolls sideways at the current viewport (it must never, ux §13). */
export async function scrollsSideways(page: Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
}

/**
 * Turns releases on or off on Settings → Release (owner only; Phase 6 ux §14.4). Specs written before Phase 6 turn
 * them off, so their projects finish when the pull requests merge (no release task, no environments).
 */
export async function setReleasesEnabled(page: Page, on: boolean): Promise<void> {
  await page.goto('/settings/release');
  await expect(page.getByRole('heading', { level: 2, name: 'Release policy' })).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Release projects when their work is done' });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await page.getByRole('button', { name: 'Save release policy' }).click();
  await expect(page.getByText('Release policy saved.')).toBeVisible();
}
