import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  CHAIN_COST,
  countRefreshes,
  expectAccessible,
  liveRegion,
  mainNav,
  registerPlanningTeam,
  setReleasesEnabled,
  setPlanApproval,
  signUp,
  submitProject,
  uniqueEmail,
  waitForProjectToFinish,
} from './helpers';

// Every flow here runs on the deterministic fake transport (2.5 s per call, 500 ms heartbeat); never claude-cli.

async function switchTheme(page: Page, theme: 'Light' | 'Dark') {
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitemradio', { name: theme }).click();
  await expect(page.locator('html')).toHaveClass(theme === 'Dark' ? /dark/ : /^(?!.*dark)/);
}

async function ownerWithAgents(page: Page, company: string, approval: boolean) {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company });
  await setPlanApproval(page, approval);
  await registerPlanningTeam(page);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(page, false);
}

async function inviteViewer(page: Page, browser: Browser) {
  await page.goto('/settings/invitations');
  await page.getByLabel('Email').fill(uniqueEmail('viewer'));
  await page.getByLabel('Role').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  const context = await browser.newContext();
  const viewer = await context.newPage();
  await viewer.goto(link);
  await viewer.getByLabel('Your name').fill('Vera Viewer');
  await viewer.getByLabel('Password').fill('correct horse battery staple');
  await viewer.getByRole('button', { name: 'Create account and join' }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  return { viewer, close: () => context.close() };
}

test('rejecting the CEO’s plan cancels its delegations and completes the project', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await ownerWithAgents(page, 'Reject Co', true);
  await submitProject(page, { name: 'Autumn sale', brief: 'Plan an autumn sale.' });
  await expect(page.getByRole('note').filter({ hasText: 'Plan waiting for approval' })).toBeVisible({ timeout: 30_000 });

  // The cancel dialog's keyboard and axe checks run here, where nothing is running, so they never race a run (the
  // cancel test below confirms straight away to land while its run is still in flight).
  const cancelTrigger = page.getByRole('button', { name: 'Cancel project…' });
  await cancelTrigger.click();
  const cancelDialog = page.getByRole('dialog', { name: 'Cancel “Autumn sale”?' });
  await expect(cancelDialog.getByRole('button', { name: 'Keep project' })).toBeFocused();
  await expect(cancelDialog).toContainText('The plan waiting for approval is withdrawn.');
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(cancelDialog).toBeHidden();
  await expect(cancelTrigger).toBeFocused();

  const { viewer, close } = await inviteViewer(page, browser);
  await viewer.goto('/approvals');
  const viewerCard = viewer.getByRole('article', { name: 'Plan for “Autumn sale”' });
  await expect(viewerCard).toContainText('An owner or admin can approve or reject this plan.');
  await expect(viewerCard.getByRole('button')).toHaveCount(0);
  await expectAccessible(viewer);
  await close();

  await page.goto('/approvals');
  const card = page.getByRole('article', { name: 'Plan for “Autumn sale”' });
  const reject = card.getByRole('button', { name: 'Reject plan for “Autumn sale”…' });
  await reject.click();
  const dialog = page.getByRole('dialog', { name: 'Reject the plan for “Autumn sale”?' });
  const reason = dialog.getByLabel(/^Reason/);
  await expect(reason).toBeFocused();
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Reject plan' }).click();
  await expect(reason).toBeFocused();
  await expect(reason).toHaveAccessibleDescription(/Required/);
  await reason.fill('Too broad for this quarter.');
  await expect(dialog.getByText('27 / 1,000 characters')).toBeVisible();
  await dialog.getByRole('button', { name: 'Reject plan' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();
  const decided = page.getByRole('article', { name: /Autumn sale/ });
  await expect(decided).toContainText('Rejected by Olive Owner');
  await expect(decided).toContainText('Reason: Too broad for this quarter.');

  await decided.getByRole('link', { name: 'Autumn sale' }).click();
  await expect(page.getByRole('note').filter({ hasText: 'Completed. The CEO’s plan was rejected, so its 3 delegated tasks didn’t run.' })).toBeVisible({
    timeout: 15_000,
  });
  const ba = page.getByRole('article', { name: 'Specify requirements' });
  await expect(ba).toContainText('Not run: the CEO’s plan was rejected.');
  await expect(ba.getByRole('link', { name: 'See the decision' })).toHaveAttribute('href', '/approvals');
  await expectAccessible(page);
});

test('pause stops new runs and keeps the in-flight result; resume continues', async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithAgents(page, 'Pause Co', false);
  await submitProject(page, { name: 'Pause me', brief: 'A brief to pause.' });
  const ceo = page.getByRole('article', { name: 'Pause me' });
  await expect(ceo).toContainText('Running', { timeout: 20_000 });

  const pause = page.getByRole('button', { name: 'Pause' });
  await pause.click();
  const banner = page.getByRole('note').filter({ hasText: 'No new runs start.' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Paused');
  await expect(banner).toContainText('by Olive Owner');
  await expect(page.getByRole('button', { name: 'Resume' })).toBeFocused();
  await expect(liveRegion(page)).toContainText('Project paused.');
  await expectAccessible(page);

  // The CEO's run in flight finishes and is kept; its delegation is queued but does not start while paused.
  await expect(ceo).toContainText('Succeeded', { timeout: 20_000 });
  const ba = page.getByRole('article', { name: 'Specify requirements' });
  await expect(ba).toContainText('Queued');
  await page.waitForTimeout(3_000);
  await expect(ba).toContainText('Queued');
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();

  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeFocused();
  await expect(banner).toBeHidden();
  await waitForProjectToFinish(page);
  await expect(ba).toContainText('Succeeded');
});

test('cancelling during a slow run stops it within seconds and nothing else runs', async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithAgents(page, 'Cancel Co', false);
  const trigger = page.getByRole('button', { name: 'Cancel project…' });
  const banner = page.locator('#project-status-banner');

  // The dialog's focus, copy and axe checks take longer than a 2.5 s fake run, so they use a project of their own.
  await submitProject(page, { name: 'Dialog check', brief: 'A brief to open the cancel dialog on.' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Cancel “Dialog check”?' });
  await expect(dialog.getByRole('button', { name: 'Keep project' })).toBeFocused();
  await expect(dialog).toContainText('If a call is stopped mid-way, its cost isn’t reported by the model provider');
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel project' }).click();
  await expect(banner).toContainText('Cancelled', { timeout: 5_000 });

  // Only the two clicks happen inside the run, so the cancel lands while the CEO's call is in flight.
  await submitProject(page, { name: 'Cancel me', brief: 'A brief to cancel mid-run.' });
  const ceo = page.getByRole('article', { name: 'Cancel me' });
  await expect(ceo).toContainText('Running', { timeout: 20_000 });
  await trigger.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel project' }).click();

  await expect(banner).toBeFocused();
  await expect(banner).toContainText('Cancelled', { timeout: 5_000 });
  await expect(banner).toContainText('No task in this project will run again.');
  await expect(page.getByRole('button', { name: /Pause|Resume|Cancel project/ })).toHaveCount(0);
  await expect(ceo).toContainText('Cancelled');
  await ceo.getByText(/^Runs \(/).click();
  await expect(ceo).toContainText('Why it stopped: the project was cancelled, so the run was stopped and its output wasn’t used.');
  await expectAccessible(page);
  await page.waitForTimeout(3_000);
  await expect(page.getByRole('article')).toHaveCount(1);
});

test('the Task Board, Activity and Usage pages update live without polling', async ({ page, context }) => {
  test.setTimeout(150_000);
  await ownerWithAgents(page, 'Live Co', false);

  // A live page refreshes once when the stream first opens (events before the open were missed); wait for that one.
  const isBoardRefresh = (request: { url(): string; headers(): Record<string, string> }) =>
    request.headers().rsc === '1' && !request.headers()['next-router-prefetch'] && new URL(request.url()).pathname === '/tasks';
  const firstOpenRefresh = page.waitForRequest(isBoardRefresh, { timeout: 30_000 });
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { level: 1, name: 'Task Board' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No tasks yet' })).toBeVisible();
  await expect(page.getByText('Updates appear here as they happen.')).toBeVisible();
  await firstOpenRefresh;
  // Then idle and healthy: no refresh requests at all.
  const refreshes = countRefreshes(page);
  await page.waitForTimeout(4_000);
  expect(refreshes()).toBe(0);

  const other = await context.newPage();
  await submitProject(other, { name: 'Board live', brief: 'Watch the board.' });
  // The board shows the project's tasks without a reload or navigation.
  const url = page.url();
  await expect(page.getByRole('heading', { level: 2, name: /^Done, 4 tasks$/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('article', { name: 'Specify requirements' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Blocked, 6 tasks$/ })).toBeVisible();
  expect(page.url()).toBe(url);
  await other.close();

  const idle = countRefreshes(page);
  await page.waitForTimeout(4_000);
  expect(idle()).toBe(0);
  for (const theme of ['Light', 'Dark'] as const) {
    await switchTheme(page, theme);
    await expectAccessible(page);
  }
  await switchTheme(page, 'Light');

  await mainNav(page).getByRole('link', { name: 'Agent Activity' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agent Activity' })).toBeVisible();
  await expect(page.getByText('No agent is running right now.')).toBeVisible();
  const recent = page.getByRole('region', { name: 'Recent runs', exact: true });
  await expect(recent.getByRole('row')).toHaveCount(5);
  const expand = recent.getByRole('button', { name: /^Events for the run started/ }).first();
  await expand.click();
  await expect(expand).toHaveAttribute('aria-expanded', 'true');
  const timeline = page.getByRole('group', { name: /^Events for the run started/ });
  await expect(timeline).toContainText('Run started (attempt 1).');
  await expect(timeline).toContainText('Output accepted: it matches the required format.');
  for (const theme of ['Light', 'Dark'] as const) {
    await switchTheme(page, theme);
    await expectAccessible(page);
  }
  await switchTheme(page, 'Light');

  await mainNav(page).getByRole('link', { name: 'Usage' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible();
  const totals = page.getByRole('region', { name: 'Totals' });
  await expect(totals).toContainText(CHAIN_COST);
  await expect(page.getByRole('table', { name: /^Usage by project/ })).toContainText('Board live');
  await expect(page.getByRole('table', { name: /^Usage by project/ }).getByRole('row').last()).toContainText(CHAIN_COST);
  await expect(page.getByRole('table', { name: /^Usage by provider and model/ })).toContainText('Claude, all models');
  await page.getByRole('link', { name: 'Last 30 days' }).click();
  await expect(page.getByRole('link', { name: 'Last 30 days' })).toHaveAttribute('aria-current', 'page');
  await expect(totals).toContainText(CHAIN_COST);
  for (const theme of ['Light', 'Dark'] as const) {
    await switchTheme(page, theme);
    await expectAccessible(page);
  }
  await switchTheme(page, 'Light');

  await page.goto('/approvals');
  await expect(page.getByText('Plan approval is turned off, so new project plans and technical plans run without waiting.')).toBeVisible();
  await expect(page.getByText('Nothing has been decided yet.')).toBeVisible();
  for (const theme of ['Light', 'Dark'] as const) {
    await switchTheme(page, theme);
    await expectAccessible(page);
  }
});

// Phase 7 (ADR 0018, REQ-12, REQ-39): this replaces the Phase 2B flow in which an organization dollar limit stopped
// new runs. Dollar limits are gone: spend never stops a run, /budget is a permanent redirect to /usage, and plan
// approval lives in Settings → Plans.
test('no dollar limit stops a run; /budget redirects to /usage and plan approval lives in Settings', async ({ page }) => {
  test.setTimeout(120_000);
  await ownerWithAgents(page, 'Limit Co', false);
  await submitProject(page, { name: 'First spend', brief: 'Spend a little.' });
  await waitForProjectToFinish(page);

  const response = await page.request.get('/budget?range=30d', { maxRedirects: 0 });
  expect(response.status()).toBe(308);
  expect(response.headers().location).toMatch(/\/usage\?range=30d$/);
  await page.goto('/budget?range=30d');
  await expect(page).toHaveURL(/\/usage\?range=30d$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Usage' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: 'Last 30 days' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/daily cost limit|remaining budget/i)).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: /limit/i })).toHaveCount(0);

  // A second project runs on: nothing compares today's API-equivalent cost with any limit.
  await submitProject(page, { name: 'Second spend', brief: 'Spend a little more.' });
  await waitForProjectToFinish(page);
  await expect(page.getByRole('article', { name: 'Second spend' })).toContainText('Succeeded');
  await expectAccessible(page);

  // Approvals links to the new home of plan approval.
  await page.goto('/approvals');
  await page.getByRole('link', { name: 'Change in Settings' }).click();
  await expect(page).toHaveURL(/\/settings\/plans#plan-approval-heading$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Plan approval' })).toBeFocused();
  await expect(page.getByRole('switch', { name: 'Require approval before delegated tasks run' })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('Delegated tasks will start as soon as they’re planned, and each one uses your AI subscriptions.')).toBeVisible();
  for (const theme of ['Light', 'Dark'] as const) {
    await switchTheme(page, theme);
    await expectAccessible(page);
  }
  await switchTheme(page, 'Light');

  await page.goto('/settings/audit-log');
  await expect(page.getByText('Olive Owner changed the organization’s settings: turned plan approval off', { exact: false }).first()).toBeVisible();
});
