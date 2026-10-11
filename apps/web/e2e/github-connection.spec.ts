import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { FAKE_GITHUB_OWNER, FAKE_GITHUB_TOKEN } from './fake-github';
import { expectAccessible, invitationLink, PASSWORD, registerPlanningTeam, scrollsSideways, signUp, submitProject, switchTheme, uniqueEmail } from './helpers';

// ADR 0018 end to end against the local fake GitHub (e2e/fake-github.ts; playwright.config.ts points the API and the
// worker at it): an owner connects GitHub in Settings → Integrations (a rejected token first, the field emptied), links
// the fake's npm repository to a project waiting for plan approval with the proposed aico/<slug> branch, watches the
// link check finish live, creates feature/x from the target branch and sets it as the agents' base, and sees the target
// move live. A viewer reads the connection and the branches with no action. axe in both themes on Settings →
// Integrations, the link dialog, the repository page and its dialogs, and no sideways scroll at 375 px (AC-48–AC-52,
// AC-57). The technical plan is never approved, so no coding run ever touches the GitHub repository (C-33).

const LIVE_TIMEOUT = 60_000;
const PROJECT = 'Todo App';
const REPOSITORY = `${FAKE_GITHUB_OWNER}/todo-app`;

async function accessibleInBothThemes(page: Page) {
  await expectAccessible(page);
  await switchTheme(page, 'Dark');
  await expectAccessible(page);
  await switchTheme(page, 'Light');
}

/** A modal dialog hides the theme toggle: check it in light, close it, switch to dark, reopen and check again. */
async function dialogAccessibleInBothThemes(page: Page, reopen: () => Promise<void>) {
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await switchTheme(page, 'Dark');
  await reopen();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await switchTheme(page, 'Light');
  await reopen();
}

async function noSidewaysScrollOnPhone(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await scrollsSideways(page), 'no horizontal scroll at 375 px').toBe(false);
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 720 });
}

async function inviteViewer(owner: Page, browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  await owner.goto('/settings/invitations');
  await owner.getByLabel('Email').fill(uniqueEmail('viewer'));
  await owner.getByLabel('Role').selectOption('VIEWER');
  await owner.getByRole('button', { name: 'Create invitation' }).click();
  const link = await invitationLink(owner).inputValue();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel('Your name').fill('Vic Viewer');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account and join' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  return { context, page };
}

/** The GitHub branches table's row for a branch (its row header starts with the name). */
function branchRow(page: Page, name: string) {
  return page.getByRole('region', { name: /^GitHub branches of / }).getByRole('row').filter({ has: page.getByRole('rowheader').filter({ hasText: new RegExp(`^${name.replace('/', '\\/')}`) }) });
}

test('connect GitHub, link a repository, create a branch and move the target branch', async ({ page, browser }) => {
  test.setTimeout(300_000);
  await signUp(page, { name: 'Gia GitHub', email: uniqueEmail('github'), company: 'Linked Co' });
  await registerPlanningTeam(page);
  await submitProject(page, { name: PROJECT, brief: 'Build a todo app in the repository we already have.' });
  const projectUrl = page.url();
  // Plan approval is on: the project stays active and linkable (no coding run) while the plan waits.
  await expect(page.getByRole('note').filter({ hasText: 'Plan waiting for approval' })).toBeVisible({ timeout: LIVE_TIMEOUT });

  await test.step('Settings → Integrations: connect, a rejected token first', async () => {
    await page.goto('/settings/integrations');
    await expect(page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Integrations' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { level: 2, name: 'GitHub' })).toBeVisible();
    await expect(page.getByText('Not connected')).toBeVisible();
    const token = page.getByLabel(/^Token/);
    await expect(token).toHaveAttribute('type', 'password');
    await expect(token).toHaveAttribute('autocomplete', 'off');
    await accessibleInBothThemes(page);
    await noSidewaysScrollOnPhone(page);

    await page.getByLabel(/^GitHub owner/).fill(FAKE_GITHUB_OWNER);
    await token.fill(`github_pat_${'Wrong0'.repeat(6)}`);
    await page.getByRole('button', { name: 'Connect GitHub' }).click();
    await expect(page.getByText('GitHub didn’t accept this token. It may be mistyped, expired or revoked.')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByLabel(/^Token/)).toHaveValue('');
    await expect(page.getByLabel(/^Token/)).toBeFocused();
    await expect(page.getByLabel(/^GitHub owner/)).toHaveValue(FAKE_GITHUB_OWNER);

    await page.getByLabel(/^Token/).fill(FAKE_GITHUB_TOKEN);
    await page.getByRole('button', { name: 'Connect GitHub' }).click();
    await expect(page.getByText('Connected', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 2, name: 'GitHub' })).toBeFocused();
    await expect(page.getByText(`token ending in ${FAKE_GITHUB_TOKEN.slice(-4)}`)).toBeAttached();
    expect(await page.content()).not.toContain(FAKE_GITHUB_TOKEN);
    await expect(page.getByRole('button', { name: 'Verify again' })).toBeVisible();
    await accessibleInBothThemes(page);
  });

  await test.step('the project offers a link before the technical plan', async () => {
    await page.goto(projectUrl);
    const section = page.getByRole('region', { name: 'Repository' });
    await expect(section).toContainText(`No repository yet. AI Company creates one under ${FAKE_GITHUB_OWNER} on GitHub`);
    await expect(section.getByRole('button', { name: 'Link a GitHub repository…' })).toBeVisible();
  });

  let repositoryUrl = '';
  await test.step('Repositories: link the npm repository with the proposed aico/<slug> branch', async () => {
    await page.goto('/repositories');
    await expect(page.getByRole('heading', { level: 2, name: 'No repositories yet' })).toBeVisible();
    await page.getByRole('button', { name: 'Link repository…' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Link a GitHub repository' });
    await dialog.getByLabel(/^Project/).selectOption({ label: PROJECT });
    await expect(dialog.getByText('30 repositories loaded.')).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Load more repositories' }).click();
    await expect(dialog.getByText('33 repositories loaded.')).toBeVisible({ timeout: 30_000 });
    await dialog.getByLabel('Filter loaded repositories').fill('todo');
    await dialog.getByRole('radio', { name: REPOSITORY }).check();
    await expect(dialog.getByLabel(/^New branch name/)).toHaveValue('aico/todo-app');
    await expect(dialog.getByRole('region', { name: 'What happens when you link' })).toContainText('The branch aico/todo-app is created on GitHub from main.');

    // The existing-branch path: a branch protected by other rules can't be chosen; the default branch warns.
    await dialog.getByRole('radio', { name: 'Use an existing branch' }).check();
    const select = dialog.getByLabel(/^Branch \*/);
    await expect(select.getByRole('option', { name: 'release — protected on GitHub by other rules, can’t be used' })).toBeDisabled({ timeout: 30_000 });
    await select.selectOption('main');
    await expect(dialog.getByText('Agents will merge into your default branch')).toBeVisible();
    // Choices and loaded pages are kept while the page stays mounted (ux §4.7), so the reopened dialog is the same.
    await dialogAccessibleInBothThemes(page, async () => {
      await page.getByRole('button', { name: 'Link repository…' }).first().click();
      await expect(dialog.getByText('Agents will merge into your default branch')).toBeVisible();
    });
    await dialog.getByRole('radio', { name: 'Create a new branch (recommended)' }).check();

    await dialog.getByRole('button', { name: 'Link repository' }).click();
    await expect(page).toHaveURL(/\/repositories\/[0-9a-f-]{36}$/, { timeout: 30_000 });
    repositoryUrl = page.url();
    await expect(page.getByRole('heading', { level: 1, name: 'todo-app' })).toBeVisible();
    await expect(page.getByText('Linked', { exact: true })).toBeVisible();
  });

  await test.step('the link check finishes live and the GitHub branches show the target', async () => {
    // Checking → Ready arrives through the live repository scope (the worker's link job against the fake).
    await expect(page.getByText('Ready', { exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
    const about = page.getByRole('region', { name: 'About this repository' });
    await expect(about).toContainText('aico/todo-app');
    await expect(about).toContainText('GitHub’s default branch. Agents don’t use it.');
    await expect(page.getByRole('heading', { level: 2, name: /^Agent branches/ })).toBeVisible();
    await expect(branchRow(page, 'aico/todo-app').getByText('Target', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(branchRow(page, 'main').getByText('Default', { exact: true })).toBeVisible();
    await expect(branchRow(page, 'release').getByText('Protected on GitHub', { exact: true })).toBeVisible();
  });

  await test.step('New branch feature/x from the target branch', async () => {
    await page.getByRole('button', { name: 'New branch…' }).click();
    const dialog = page.getByRole('dialog', { name: 'New branch in todo-app' });
    await expect(dialog.getByLabel(/^Branch name/)).toBeFocused();
    await dialog.getByLabel(/^Branch name/).fill('task/x');
    await dialog.getByRole('button', { name: 'Create branch' }).click();
    await expect(dialog.getByText('task/ is reserved for agents’ branches. Choose another name.')).toBeVisible();
    await dialog.getByLabel(/^Branch name/).fill('feature/x');
    await expect(dialog.getByLabel(/^Branch \*/)).toHaveValue('aico/todo-app');
    await dialogAccessibleInBothThemes(page, async () => {
      await page.getByRole('button', { name: 'New branch…' }).click();
      await expect(dialog.getByLabel(/^Branch name/)).toHaveValue('feature/x');
    });
    await dialog.getByRole('button', { name: 'Create branch' }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 2, name: 'GitHub branches' })).toBeFocused();
    await expect(branchRow(page, 'feature/x')).toBeVisible();
  });

  await test.step('Set feature/x as the agents’ base: the target moves live', async () => {
    await branchRow(page, 'feature/x').getByRole('button', { name: /^Set as agent base\s*:\s*feature\/x/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Make feature/x the agents’ target branch?' });
    await expect(dialog.getByRole('button', { name: 'Keep aico/todo-app' })).toBeFocused();
    await dialogAccessibleInBothThemes(page, async () => {
      await branchRow(page, 'feature/x').getByRole('button', { name: /^Set as agent base\s*:\s*feature\/x/ }).first().click();
      await expect(dialog).toBeVisible();
    });
    await dialog.getByRole('button', { name: 'Set as agent base' }).click();
    await expect(dialog).toBeHidden({ timeout: 30_000 });
    // The worker's retarget job protects feature/x; the page follows live and the Target word moves.
    await expect(branchRow(page, 'feature/x').getByText('Target', { exact: true })).toBeVisible({ timeout: LIVE_TIMEOUT });
    await expect(branchRow(page, 'aico/todo-app').getByText('Target', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'About this repository' })).toContainText('feature/x');
    await accessibleInBothThemes(page);
    await noSidewaysScrollOnPhone(page);
  });

  await test.step('a viewer reads the connection and the branches, with no action', async () => {
    const viewer = await inviteViewer(page, browser);
    await viewer.page.goto('/settings/integrations');
    await expect(viewer.page.getByText('Connected', { exact: true })).toBeVisible();
    await expect(viewer.page.getByText('Owners and admins manage the GitHub connection.')).toBeVisible();
    await expect(viewer.page.getByRole('button', { name: 'Verify again' })).toHaveCount(0);
    await expect(viewer.page.getByText(/token ending in/)).toHaveCount(0);
    await accessibleInBothThemes(viewer.page);
    await viewer.page.goto(repositoryUrl);
    await expect(branchRow(viewer.page, 'feature/x').getByText('Target', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(viewer.page.getByRole('button', { name: 'New branch…' })).toHaveCount(0);
    await expect(viewer.page.getByRole('button', { name: /Set as agent base/ })).toHaveCount(0);
    await viewer.context.close();
  });
});
