import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  approveTechnicalPlan,
  expectAccessible,
  invitationLink,
  mainNav,
  PASSWORD,
  registerEngineeringTeam,
  registerPlanningTeam,
  REVIEWS_OFF,
  scrollsSideways,
  setQualityPolicy,
  signUp,
  submitProject,
  switchTheme,
  uniqueEmail,
} from './helpers';

// Phase 6 end to end on the fake transport, sandbox and deployment driver (playwright.config.ts: a quota of 3 running
// environments per organization). Release and Scheduling settings (owner edits, admin reads). Beacon: the release
// pipeline through staging verification, a release fix round cutting a second candidate, and a production approval
// because the fix was only reported by a release reviewer (S6-11, askedBecause accepted_risk); a viewer can't decide;
// the owner approves while production deploys are frozen, and the deploy goes out once the freeze is lifted. Then
// environment links, roll back, stop and start with reasons hidden from a viewer, and no 127.0.0.1 warning with
// per-environment host names. Lumen: the security release review off, so its clean release is promoted by the
// risk_accepted default on its own, after waiting for a free environment slot. Report downloads, the overview figures,
// axe in both themes and at phone width (AC-37, AC-46, AC-48, AC-50).

const RELEASE_TIMEOUT = 420_000;

/** Capacity copy (ux §6.1, V-27), from the one formatter in lib/environments/format.ts; the quota is 3 (playwright.config.ts). */
const capacityLine = (running: number) => `${running} of 3 environment slots for this organization are in use.`;
const CAPACITY_FULL = 'No free environment slot (3 of 3 for this organization in use)';
const startShare = (running: number) => `(${running} of 3 for this organization in use)`;

/** Environment URLs are the API's `url`: the environment's own `<project hex>-<name>.localhost` host name (ux §0.11, V-26). */
const environmentUrl = (name: 'staging' | 'production') => new RegExp(`^http://[0-9a-f]{32}-${name}\\.localhost:\\d{4,5}$`);

async function accessibleInBothThemes(page: Page) {
  await expectAccessible(page);
  await switchTheme(page, 'Dark');
  await expectAccessible(page);
  await switchTheme(page, 'Light');
}

/** At phone width: no sideways scroll and no axe violation; back to desktop. */
async function accessibleOnPhone(page: Page) {
  await page.setViewportSize({ width: 375, height: 800 });
  expect(await scrollsSideways(page), 'no horizontal scroll at 375 px').toBe(false);
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** Invites a member with the role and signs them up in their own browser context. */
async function invite(owner: Page, browser: Browser, role: 'ADMIN' | 'VIEWER', name: string): Promise<{ context: BrowserContext; page: Page }> {
  await owner.goto('/settings/invitations');
  await owner.getByLabel('Email').fill(uniqueEmail(role.toLowerCase()));
  await owner.getByLabel('Role').selectOption(role);
  await owner.getByRole('button', { name: 'Create invitation' }).click();
  const link = await invitationLink(owner).inputValue();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account and join' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  return { context, page };
}

/** Submits a brief and takes it through both plan approvals, leaving the page on the project. */
async function startProject(page: Page, name: string): Promise<string> {
  await submitProject(page, { name, brief: `Build ${name}: submit a brief, follow task status.` });
  const projectUrl = page.url();
  await expect(page.getByRole('note').filter({ hasText: 'Plan waiting for approval' })).toBeVisible({ timeout: 60_000 });
  await page.goto('/approvals');
  await page.getByRole('article', { name: `Plan for “${name}”` }).getByRole('button', { name: `Approve plan for “${name}”` }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();
  await expect(page.getByRole('article', { name: `Technical plan for “${name}”` })).toBeVisible({ timeout: 60_000 });
  await page.goto(projectUrl);
  await approveTechnicalPlan(page, name);
  return projectUrl;
}

/**
 * Waits for text on a page loaded just as the worker moves on. Live updates connect after the server render, so an
 * event in that gap isn't seen until the next one (the stream doesn't resync on its first open); reloading closes it.
 */
async function expectAfterReloads(page: Page, locator: ReturnType<Page['locator']>, text: string, timeout: number) {
  await expect(async () => {
    await page.reload();
    await expect(locator).toContainText(text, { timeout: 10_000 });
  }).toPass({ timeout });
}

/** A project's card on /environments: the h2 names the project (plus its status badge once it isn't active). */
function environmentCard(page: Page, project: string, environment: 'Staging' | 'Production') {
  return page.getByRole('region', { name: new RegExp(`^${project}\\b`) }).getByRole('article', { name: environment });
}

test('a release goes through staging verification to production; environments roll back, stop and start; a clean release promotes itself once a slot frees up', async ({
  page,
  context,
  browser,
}) => {
  test.setTimeout(1_800_000);
  const guests: BrowserContext[] = [];
  let admin: Page;
  let viewer: Page;

  await test.step('settings: Release and Scheduling, edited by the owner and read by an admin', async () => {
    await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Delivery Co' });
    await mainNav(page).getByRole('link', { name: 'Releases', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Releases' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'No releases yet' })).toBeVisible();
    await mainNav(page).getByRole('link', { name: 'Environments', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Nothing deployed yet' })).toBeVisible();
    await expect(page.getByText(capacityLine(0))).toBeVisible();

    await page.goto('/settings/release');
    await expect(page.getByRole('link', { name: 'Release', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('radio', { name: 'When a risk was accepted (recommended)' })).toBeChecked();
    await expect(page.getByLabel('Fix rounds per release')).toHaveValue('1');
    await accessibleInBothThemes(page);
    // Windows: add one (focus to its Monday box), remove it, save "any time".
    await page.getByRole('button', { name: 'Add a window' }).click();
    await expect(page.getByRole('group', { name: 'Window 1' }).getByRole('checkbox', { name: 'Monday' })).toBeFocused();
    await page.getByRole('button', { name: 'Remove window 1' }).click();
    await expect(page.getByText('No windows: production deploys may start at any time.')).toBeVisible();
    await page.getByRole('button', { name: 'Save deploy windows' }).click();
    await expect(page.getByText('Deploy windows saved.')).toBeVisible();

    await page.goto('/settings/scheduling');
    await expect(page.getByRole('heading', { level: 2, name: 'Scheduling' })).toBeVisible();
    await page.getByLabel('Agent runs at a time per project').selectOption('3');
    await page.getByRole('button', { name: 'Save scheduling' }).click();
    await expect(page.getByText('Scheduling saved.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Agent runs at a time per project')).toHaveValue('3');
    await accessibleInBothThemes(page);

    const adminMember = await invite(page, browser, 'ADMIN', 'Ada Admin');
    const viewerMember = await invite(page, browser, 'VIEWER', 'Vera Viewer');
    guests.push(adminMember.context, viewerMember.context);
    admin = adminMember.page;
    viewer = viewerMember.page;

    // The admin reads both sections (AC-50: Release read-only for an Admin).
    await admin.goto('/settings/release');
    await expect(admin.getByText('Only the owner can change the release policy.')).toBeVisible();
    await expect(admin.getByRole('button', { name: 'Save release policy' })).toHaveCount(0);
    await expect(admin.getByText('Only the owner can change deploy windows.')).toBeVisible();
    await accessibleInBothThemes(admin);
    await admin.goto('/settings/scheduling');
    await expect(admin.getByText('Only the owner can change scheduling.')).toBeVisible();
    await expect(admin.getByRole('combobox')).toHaveCount(0);
  });

  let beaconUrl = '';
  await test.step('Beacon: a fix round, then production asks because the fix was only reported by a reviewer', async () => {
    await registerPlanningTeam(page);
    await registerEngineeringTeam(page);
    await setQualityPolicy(page, REVIEWS_OFF);
    beaconUrl = await startProject(page, 'Beacon');
    await expect(page.getByRole('article', { name: 'Release the project' })).toBeVisible({ timeout: 60_000 });

    await page.goto('/approvals');
    const card = page.getByRole('article', { name: 'Production release 0.1.0 (candidate 2) of “Beacon”' });
    await expect(card).toBeVisible({ timeout: RELEASE_TIMEOUT });
    await expect(card).toContainText('Approval is needed because 1 high-severity release defect was reported fixed only by a release reviewer, not confirmed by a check.');
    await expect(card).toContainText('Reported fixed by a release reviewer (1)');
    await expect(card).toContainText('Decided by the system from the checks and the review findings, not by the agents.');
    await accessibleInBothThemes(page);
    await accessibleOnPhone(page);

    // The viewer reads the card with the explanation instead of the buttons (AC-50).
    await viewer.goto('/approvals');
    const viewerCard = viewer.getByRole('article', { name: 'Production release 0.1.0 (candidate 2) of “Beacon”' });
    await expect(viewerCard).toContainText('Owners and admins decide production releases.');
    await expect(viewerCard.getByRole('button')).toHaveCount(0);
    await accessibleInBothThemes(viewer);
  });

  await test.step('release page while it waits: where it is, verification, reviews and the report downloads', async () => {
    await page.getByRole('article', { name: 'Production release 0.1.0 (candidate 2) of “Beacon”' }).getByRole('link', { name: /^Open v0\.1\.0-rc\.2/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'v0.1.0-rc.2' })).toBeVisible();
    const pipeline = page.getByRole('list', { name: 'Release pipeline' });
    await expect(pipeline).toContainText('Fix round — Used 1 of 1');
    await expect(pipeline).toContainText('Production decision — Waiting for a decision');
    await expect(page.locator('#decision-heading')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Security release review' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'QA release verification' })).toBeVisible();
    await expect(page.getByRole('region', { name: /^Release checks of v0\.1\.0-rc\.2$/ })).toContainText('Smoke tests');
    const markdown = page.waitForEvent('download');
    await page.getByRole('link', { name: /^Download Markdown ?: report version \d+ of v0\.1\.0-rc\.2$/ }).first().click();
    expect((await markdown).suggestedFilename()).toMatch(/^beacon-v0\.1\.0-rc2-report-\d+\.md$/);
    const json = page.waitForEvent('download');
    await page.getByRole('link', { name: /^Download JSON ?: report version \d+ of v0\.1\.0-rc\.2$/ }).first().click();
    expect((await json).suggestedFilename()).toMatch(/^beacon-v0\.1\.0-rc2-report-\d+\.json$/);
    await accessibleInBothThemes(page);
    await accessibleOnPhone(page);
  });

  await test.step('freeze production deploys; the approved deploy waits, then goes out when the freeze is lifted', async () => {
    await page.goto('/settings/release');
    await page.getByLabel(/^Reason/).fill('Launch week');
    await page.getByRole('button', { name: 'Freeze production deploys' }).click();
    await expect(page.getByText('Production deploys are frozen: “Launch week”.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Freeze production deploys' })).toBeFocused();
    await page.goto('/environments');
    await expect(page.getByRole('note').filter({ hasText: 'Production deploys are frozen' })).toContainText('“Launch week”');

    await page.goto('/approvals');
    const card = page.getByRole('article', { name: 'Production release 0.1.0 (candidate 2) of “Beacon”' });
    await expect(card).toContainText('If you approve, the deploy waits until the freeze is lifted.');
    await card.getByRole('button', { name: 'Approve and deploy v0.1.0-rc.2 of “Beacon” to production…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Deploy v0.1.0-rc.2 to production?' });
    await expect(dialog.getByLabel(/^Reason \(optional\)/)).toBeFocused();
    await dialog.getByLabel(/^Reason \(optional\)/).fill('Reviewed the reported fix.');
    await dialog.getByRole('button', { name: 'Approve and deploy' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();
    const decided = page.getByRole('region', { name: 'Decided' });
    await expect(decided).toContainText('Production release');
    await expect(decided).toContainText('Approved by Olive Owner');

    await page.goto(beaconUrl);
    await expectAfterReloads(page, page.getByRole('article', { name: 'Release the project' }), 'production deploys are frozen', 120_000);
    await page.goto('/settings/release');
    await page.getByRole('button', { name: 'Lift the freeze…' }).click();
    await page.getByRole('dialog', { name: 'Lift the freeze?' }).getByRole('button', { name: 'Lift the freeze' }).click();
    await expect(page.getByRole('button', { name: 'Freeze production deploys' })).toBeVisible();

    await page.goto(beaconUrl);
    const done = page.getByRole('note').filter({ hasText: 'Completed: v0.1.0 is in production.' });
    await expectAfterReloads(page, page.getByRole('main'), 'Completed: v0.1.0 is in production.', RELEASE_TIMEOUT);
    const releaseBlock = page.getByRole('article', { name: 'Release the project' });
    await expect(releaseBlock).toContainText('Released: v0.1.0 is in production.');
    await expect(releaseBlock.getByRole('heading', { name: /^Fix round 1/ })).toBeVisible();
    await expectAccessible(page);
    await done.getByRole('link', { name: 'Open v0.1.0' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'v0.1.0' })).toBeVisible();
    await expect(page.getByText(/Released: in production as v0\.1\.0 since/)).toBeVisible();
    const pipeline = page.getByRole('list', { name: 'Release pipeline' });
    await expect(pipeline).toContainText('Production decision — Approved by Olive Owner');
    await expect(pipeline).toContainText(/Production — In production since/);

    await page.goto('/releases');
    const table = page.getByRole('region', { name: 'Releases' });
    await expect(table.getByRole('link', { name: 'v0.1.0', exact: true })).toBeVisible();
    await expect(table.getByRole('link', { name: 'v0.1.0-rc.1' })).toBeVisible();
    await expect(table).toContainText('Superseded');
    await accessibleInBothThemes(page);
    await accessibleOnPhone(page);
  });

  await test.step('environments: links, the staging stop after the release, roll back, stop and start', async () => {
    await page.goto('/environments');
    const staging = environmentCard(page, 'Beacon', 'Staging');
    const production = environmentCard(page, 'Beacon', 'Production');
    await expect(staging).toContainText('Stopped automatically when v0.1.0 went to production');
    await expect(production).toContainText('Running');
    await expect(page.getByText(capacityLine(1))).toBeVisible();
    // The API's url, as a new-tab link that names what it opens (AC-50, ux §0.11).
    const link = production.getByRole('link', { name: /^Open Beacon production at .* \(opens in a new tab, runs AI-written code\)$/ });
    const href = await link.getAttribute('href');
    expect(href).toMatch(environmentUrl('production'));
    await expect(link).toHaveText(href ?? '');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await accessibleInBothThemes(page);
    await accessibleOnPhone(page);

    // Roll staging back to the first candidate (no approval, no freeze).
    await staging.getByRole('button', { name: /^Roll back to v0\.1\.0-rc\.1/ }).click();
    const rollback = page.getByRole('dialog', { name: 'Roll back Beacon staging to v0.1.0-rc.1?' });
    await expect(rollback.getByRole('button', { name: 'Keep v0.1.0-rc.2' })).toBeFocused();
    await rollback.getByRole('button', { name: 'Roll back to v0.1.0-rc.1' }).click();
    await expect(rollback).toBeHidden();
    await expect(staging.getByRole('heading', { name: 'Staging' })).toBeFocused();
    await expect(staging).toContainText('Serving v0.1.0-rc.1', { timeout: 60_000 });

    await staging.getByRole('button', { name: /^Stop/ }).click();
    const stop = page.getByRole('dialog', { name: 'Stop Beacon staging?' });
    await expect(stop.getByRole('button', { name: 'Keep it running' })).toBeFocused();
    await stop.getByLabel(/^Reason/).fill('Checking the stop.');
    await stop.getByRole('button', { name: 'Stop staging' }).click();
    await expect(staging).toContainText(/Stopped by/, { timeout: 60_000 });

    await staging.getByRole('button', { name: /^Start/ }).click();
    const start = page.getByRole('dialog', { name: 'Start Beacon staging again?' });
    await expect(start).toContainText(startShare(1));
    await start.getByRole('button', { name: 'Start staging' }).click();
    await expect(staging).toContainText('Serving v0.1.0-rc.1', { timeout: 60_000 });

    await staging.getByRole('link', { name: /^Details and history ?: Beacon staging$/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Beacon — Staging' })).toBeVisible();
    const history = page.getByRole('region', { name: 'Deployment history of Beacon staging' });
    await expect(history).toContainText('Roll back');
    await expect(history).toContainText('Olive Owner');
    await expect(history).toContainText('Checking the stop.');
    await accessibleInBothThemes(page);
    await accessibleOnPhone(page);

    // The viewer reads the same history with reasons hidden and no actions (AC-48, ux §9.6).
    await viewer.goto(page.url());
    const viewerHistory = viewer.getByRole('region', { name: 'Deployment history of Beacon staging' });
    await expect(viewerHistory).toContainText('hidden from viewers');
    await expect(viewerHistory).not.toContainText('Checking the stop.');
    await expect(viewer.getByText('Owners and admins can deploy, roll back, stop and start environments.')).toBeVisible();
    await expect(viewer.getByRole('button', { name: /^(Deploy a release|Roll back|Stop|Start)/ })).toHaveCount(0);
    await accessibleInBothThemes(viewer);
  });

  await test.step('no 127.0.0.1 warning: environments have their own host names (ux §3, V-26)', async () => {
    const state = await context.storageState();
    const loopback = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await loopback.addCookies(state.cookies.map((cookie) => ({ ...cookie, domain: '127.0.0.1' })));
    const other = await loopback.newPage();
    await other.goto('http://127.0.0.1:3100/environments');
    await expect(other.getByRole('heading', { level: 1, name: 'Environments' })).toBeVisible();
    await expect(environmentCard(other, 'Beacon', 'Production').getByRole('link', { name: /^Open Beacon production at / })).toBeVisible();
    await expect(other.getByText('Open this dashboard at localhost, not 127.0.0.1')).toHaveCount(0);
    await loopback.close();
  });

  await test.step('no 127.0.0.1 warning: environments have their own host names (ux §3, V-26)', async () => {
    const state = await context.storageState();
    const loopback = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await loopback.addCookies(state.cookies.map((cookie) => ({ ...cookie, domain: '127.0.0.1' })));
    const other = await loopback.newPage();
    await other.goto('http://127.0.0.1:3100/environments');
    await expect(other.getByRole('heading', { level: 1, name: 'Environments' })).toBeVisible();
    await expect(environmentCard(other, 'Beacon', 'Production').getByRole('link', { name: /^Open Beacon production at / })).toBeVisible();
    await expect(other.getByText('Open this dashboard at localhost, not 127.0.0.1')).toHaveCount(0);
    await loopback.close();
  });

  await test.step('Lumen: a clean release waits for a free slot, then promotes itself under risk_accepted', async () => {
    // The security release review off: no blocking finding, no fix round, nothing in scope (ux §14.4).
    await page.goto('/settings/release');
    const review = page.getByRole('switch', { name: 'Security release review' });
    if ((await review.getAttribute('aria-checked')) === 'true') await review.click();
    await page.getByRole('button', { name: 'Save release policy' }).click();
    await expect(page.getByText('Release policy saved.')).toBeVisible();

    const lumenUrl = await startProject(page, 'Lumen');
    // Beacon's production and staging plus Lumen's staging fill the organization's 3 slots, so production waits.
    await expect(page.getByRole('article', { name: 'Release the project' })).toContainText('Waiting for a free environment slot', { timeout: RELEASE_TIMEOUT });
    await page.goto('/environments');
    await expect(page.getByText(CAPACITY_FULL)).toBeVisible();
    await expectAccessible(page);
    const beaconStaging = environmentCard(page, 'Beacon', 'Staging');
    await beaconStaging.getByRole('button', { name: /^Stop/ }).click();
    await page.getByRole('dialog', { name: 'Stop Beacon staging?' }).getByRole('button', { name: 'Stop staging' }).click();
    await expect(beaconStaging).toContainText(/Stopped by/, { timeout: 60_000 });
    await expect(page.getByText(capacityLine(2))).toBeVisible();

    // The release checks again for a slot within 5 minutes; no decision is needed.
    await page.goto(lumenUrl);
    const done = page.getByRole('note').filter({ hasText: 'Completed: v0.1.0 is in production.' });
    await expectAfterReloads(page, page.getByRole('main'), 'Completed: v0.1.0 is in production.', RELEASE_TIMEOUT);
    await done.getByRole('link', { name: 'Open v0.1.0' }).click();
    const pipeline = page.getByRole('list', { name: 'Release pipeline' });
    await expect(pipeline).toContainText('Fix round — Not needed');
    await expect(pipeline).toContainText('Production decision — Not needed (policy)');
    await expect(pipeline).toContainText(/Production — In production since/);
  });

  await test.step('overview delivery figures', async () => {
    await page.goto('/');
    const delivery = page.getByRole('region', { name: 'Delivery' });
    await expect(delivery).toContainText('Releases in production');
    await expect(delivery.getByRole('definition').first()).toContainText('2');
    await expectAccessible(page);
  });

  for (const guest of guests) await guest.close();
});
