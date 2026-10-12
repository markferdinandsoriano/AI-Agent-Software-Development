import { expect, type Page, test } from '@playwright/test';
import {
  approveTechnicalPlan,
  ENGINEERING_CHAIN_COST,
  expectAccessible,
  invitationLink,
  liveRegion,
  mainNav,
  PASSWORD,
  registerAgent,
  registerEngineeringTeam,
  registerPlanningTeam,
  setReleasesEnabled,
  REVIEWS_OFF,
  setQualityPolicy,
  signUp,
  submitProject,
  uniqueEmail,
  waitForProjectToFinish,
} from './helpers';

async function useDarkTheme(page: Page) {
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
}

test('owner submits a brief, approves the CEO’s plan and watches the planning team complete it (fake transport)', async ({ page }) => {
  test.setTimeout(240_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Projects Co' });

  await mainNav(page).getByRole('link', { name: 'Projects', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
  await expectAccessible(page);

  // Without a CEO the page warns up front, and submitting explains how to fix it.
  await page.getByRole('link', { name: 'New project' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'New project' })).toBeVisible();
  await expect(page.getByText('No CEO agent can take this brief')).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel(/^Name/).fill('Too early');
  await page.getByLabel(/^Brief/).fill('A brief with nobody to take it.');
  await page.getByRole('button', { name: 'Submit brief' }).click();
  const alert = page.getByRole('alert').filter({ hasText: 'No CEO agent can take this brief. Register a CEO agent' });
  await expect(alert).toBeFocused();
  await expect(alert.getByRole('link', { name: 'Register agent' })).toHaveAttribute('href', '/organization/agents/new');
  await expect(page.getByLabel(/^Brief/)).toHaveValue('A brief with nobody to take it.');

  await registerPlanningTeam(page);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(page, false);
  await registerEngineeringTeam(page);
  // This flow is about projects, not the quality gate (phase5-quality.spec.ts): reviews off.
  await setQualityPolicy(page, REVIEWS_OFF);

  await page.goto('/projects/new');
  await expect(page.getByText('Chief Executive (CEO) will receive this brief.', { exact: true })).toBeVisible();
  await expect(page.getByText('Submitting starts real model runs on your AI subscriptions. Each run’s tokens are recorded on the Usage page.')).toBeVisible();
  await expectAccessible(page);
  await submitProject(page, { name: 'Spring launch', brief: 'Plan a spring launch for our booking app.\nKeep it small.' });

  await expect(page.getByText('Project created. The CEO agent will pick it up shortly.')).toBeVisible();
  await expect(page.getByText('Updates appear here as they happen.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Project brief' })).toHaveText('Plan a spring launch for our booking app.\nKeep it small.');
  await expectAccessible(page);

  // Plan approval is on by default: the CEO's delegations wait for a decision (REQ-10).
  const banner = page.getByRole('note').filter({ hasText: 'Plan waiting for approval' });
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await expect(banner).toContainText('The CEO’s plan delegates 3 tasks. They don’t run until an owner or admin approves the plan.');
  await expect(page.getByRole('article', { name: 'Specify requirements' })).toContainText('Waiting for the plan to be approved.');
  await expect(mainNav(page).getByRole('link', { name: 'Approvals, 1 pending' })).toBeVisible();
  await expectAccessible(page);
  await banner.getByRole('link', { name: 'Review the plan' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible();
  const card = page.getByRole('article', { name: 'Plan for “Spring launch”' });
  await expect(card.getByRole('region', { name: 'CEO’s summary for Spring launch' })).toBeVisible();
  await expect(card).toContainText('3 tasks will run when the plan is approved.');
  await expectAccessible(page);
  await card.getByRole('button', { name: 'Approve plan for “Spring launch”' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();
  await expect(page.getByText('Nothing is waiting for a decision.', { exact: false })).toBeVisible();
  await expect(page.getByRole('article', { name: /Spring launch/ })).toContainText('Approved by Olive Owner');
  await expect(mainNav(page).getByRole('link', { name: 'Approvals', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Spring launch' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Spring launch' })).toBeVisible();
  await approveTechnicalPlan(page, 'Spring launch');
  await waitForProjectToFinish(page);
  const live = liveRegion(page);
  await expect(live).toContainText('Project completed.');
  // Phase 5: the API, web and QA tasks merge; the Security task answers that no change was needed (fake scenario).
  const outcome = page.getByRole('note').filter({ hasText: 'Completed. 3 pull requests merged into main.' });
  await expect(outcome.getByRole('link', { name: 'Open the repository' })).toBeVisible();
  await expect(outcome).toBeVisible();
  await expect(outcome.getByRole('link', { name: 'View this project’s artifacts' })).toBeVisible();

  // Phase 7 ux §8.26: usage first; the cost is the secondary API-equivalent figure.
  const totals = page.getByRole('region', { name: 'Usage' });
  await expect(totals.getByRole('term').filter({ hasText: /^API-equivalent cost$/ })).toBeVisible();
  await expect(totals).toContainText(ENGINEERING_CHAIN_COST);
  await expect(totals).toContainText('Test transport');

  const ceoTask = page.getByRole('article', { name: 'Spring launch' });
  await expect(ceoTask).toContainText('Succeeded');
  // Outputs load on demand (REQ-21).
  await ceoTask.getByRole('button', { name: 'Output' }).click();
  await expect(ceoTask.getByRole('heading', { level: 4, name: 'Plan' })).toBeVisible();
  await expect(ceoTask).toContainText('API-equivalent $0.004200');
  await ceoTask.getByText('Runs (1)').click();
  await expect(ceoTask.getByRole('table')).toContainText('1,200 in / 350 out');

  const baTask = page.getByRole('article', { name: 'Specify requirements' });
  await expect(baTask).toContainText('Succeeded');
  await expect(baTask).toContainText('API-equivalent $0.009000');
  await baTask.getByRole('button', { name: 'Output' }).click();
  await expect(baTask.getByRole('heading', { level: 4, name: 'Summary' })).toBeVisible();
  await baTask.getByText('Functional requirements (2)').click();
  await expect(baTask).toContainText('The system stores each submitted brief.');

  // The CEO no longer delegates security work; the Security task comes from the technical plan and runs.
  await expect(page.getByRole('article', { name: 'Audit the release' })).toHaveCount(0);
  const securityTask = page.getByRole('article', { name: 'Review the API' });
  await expect(securityTask).toContainText('Succeeded');
  await expect(securityTask).toContainText('Finished without a change: the agent explained why none was needed.');
  const testPlanTask = page.getByRole('article', { name: 'Plan the tests' });
  await expect(testPlanTask).toContainText('Estimate: —');
  await expect(testPlanTask.getByRole('link', { name: 'Test plan, version 1, for “Plan the tests”' })).toBeVisible();

  // The dependency link moves focus to the task it names.
  const pmTask = page.getByRole('article', { name: 'Plan the backlog' });
  await expect(pmTask).toContainText('Succeeded');
  await pmTask.getByRole('link', { name: '“Specify requirements”' }).click();
  await expect(baTask).toBeFocused();

  // Live updates, not polling: an idle project page makes no refresh requests while the stream is healthy.
  let refreshes = 0;
  page.on('request', (request) => {
    if (request.headers().rsc === '1' && new URL(request.url()).pathname.startsWith('/projects/')) refreshes += 1;
  });
  await page.waitForTimeout(4_000);
  expect(refreshes).toBe(0);
  await expectAccessible(page);

  await useDarkTheme(page);
  await expectAccessible(page);

  await page.goto('/projects');
  const row = page.getByRole('row', { name: /Spring launch/ });
  await expect(row).toContainText('Completed');
  await expect(row).toContainText(ENGINEERING_CHAIN_COST);
  await expectAccessible(page);
  await page.goto('/projects/new');
  await expectAccessible(page);
});

test('a viewer reads projects but cannot create them', async ({ page, browser }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Viewer Projects Co' });
  await page.goto('/settings/invitations');
  await page.getByLabel('Email').fill(uniqueEmail('viewer'));
  await page.getByLabel('Role').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await invitationLink(page).inputValue();

  const guest = await browser.newContext();
  const viewer = await guest.newPage();
  await viewer.goto(link);
  await viewer.getByLabel('Your name').fill('Vera Viewer');
  await viewer.getByLabel('Password').fill(PASSWORD);
  await viewer.getByRole('button', { name: 'Create account and join' }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();

  await viewer.goto('/projects');
  await expect(viewer.getByRole('heading', { name: 'No projects yet' })).toBeVisible();
  await expect(viewer.getByText('When an owner or admin submits a brief, the project and its results appear here.')).toBeVisible();
  await expect(viewer.getByRole('link', { name: 'New project' })).toHaveCount(0);
  await expectAccessible(viewer);

  await viewer.goto('/projects/new');
  await expect(viewer.getByText('Only owners and admins can create projects.')).toBeVisible();
  await expect(viewer.getByLabel(/^Brief/)).toHaveCount(0);
  await expectAccessible(viewer);
  await guest.close();
});

test('an archived agent keeps its page but loses every control', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Archive Co' });
  const agentUrl = await registerAgent(page, { name: 'Quinn Tester', role: 'QA', department: 'Product Management' });
  await page.getByRole('button', { name: 'Archive' }).click();
  const dialog = page.getByRole('dialog', { name: 'Archive Quinn Tester?' });
  await expect(dialog).toContainText('Its configuration history and past runs are kept.');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Archive agent' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Organization' })).toBeVisible();
  await expect(page.getByText('Agent archived.')).toBeVisible();

  await page.goto(agentUrl);
  await expect(page.getByRole('heading', { level: 1, name: 'Quinn Tester' })).toBeVisible();
  await expect(page.getByText('Archived', { exact: true })).toBeVisible();
  await expect(page.getByText('This agent is archived')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Archive|Disable|Enable/ })).toHaveCount(0);
  await expectAccessible(page);

  await page.goto(`${agentUrl}/edit`);
  await expect(page.getByText('Archived agents can’t be edited.')).toBeVisible();
});
