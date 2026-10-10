import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page } from '@playwright/test';

export const PASSWORD = 'correct horse battery staple';

export function uniqueEmail(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** Fails on any serious or critical WCAG 2.x A/AA violation on the current page. */
export async function expectAccessible(page: Page): Promise<void> {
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
  input: { name: string; role: 'CEO' | 'BUSINESS_ANALYST' | 'QA'; department: string },
): Promise<string> {
  await page.goto('/organization/agents/new');
  await page.getByLabel('Name').fill(input.name);
  await page.getByLabel('Role').selectOption(input.role);
  await page.getByLabel('Department').selectOption({ label: input.department });
  await page.getByLabel('Model').selectOption('claude-haiku-5-5');
  await page.getByLabel('System instructions').fill(`Act as the ${input.role} of this company.`);
  await page.getByLabel('Daily cost limit (USD)').fill('1');
  await page.getByRole('button', { name: 'Register agent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: input.name })).toBeVisible();
  return page.url();
}

export async function registerCeoAndAnalyst(page: Page): Promise<void> {
  await registerAgent(page, { name: 'Chief Executive', role: 'CEO', department: 'Executive Office' });
  await registerAgent(page, { name: 'Bea Analyst', role: 'BUSINESS_ANALYST', department: 'Business Analysis' });
}

/** Submits a brief from /projects/new and waits for the project page. */
export async function submitProject(page: Page, input: { name: string; brief: string }): Promise<void> {
  await page.goto('/projects/new');
  await page.getByLabel(/^Name/).fill(input.name);
  await page.getByLabel(/^Brief/).fill(input.brief);
  await page.getByRole('button', { name: 'Submit brief' }).click();
  await expect(page.getByRole('heading', { level: 1, name: input.name })).toBeVisible();
}

/** The fake transport takes a few seconds per run; polling must carry the page to the finished state on its own. */
export async function waitForProjectToFinish(page: Page): Promise<void> {
  await expect(page.getByText('This project has finished. The page no longer updates.')).toBeVisible({ timeout: 45_000 });
}
