import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  expectAccessible,
  invitationLink,
  liveRegion,
  mainNav,
  PASSWORD,
  registerEngineeringTeam,
  registerPlanningTeam,
  setReleasesEnabled,
  scrollsSideways,
  setPlanApproval,
  setQualityPolicy,
  signUp,
  submitProject,
  switchTheme,
  uniqueEmail,
  waitForProjectToFinish,
} from './helpers';

// Phase 5 end to end on the fake transport, sandbox and local git provider (playwright.config.ts): the API's security
// finding is fixed after one fix round, the web task's never is (its gate goes to an owner or admin), and the security
// task needs no change. One organization with an owner, an admin and a viewer runs three projects: accept, reject, and
// a non-blocking defect resolved by the admin.

test.describe.configure({ mode: 'serial' });

let owner: Page;
let ownerContext: BrowserContext;
let admin: Page;
let viewer: Page;
const guests: BrowserContext[] = [];

async function invite(browser: Browser, role: 'ADMIN' | 'VIEWER', name: string): Promise<Page> {
  await owner.goto('/settings/invitations');
  await owner.getByLabel('Email').fill(uniqueEmail(role.toLowerCase()));
  await owner.getByLabel('Role').selectOption(role);
  await owner.getByRole('button', { name: 'Create invitation' }).click();
  const link = await invitationLink(owner).inputValue();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  guests.push(context);
  const page = await context.newPage();
  await page.goto(link);
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account and join' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  return page;
}

/** axe in both themes at the current viewport, back to light. */
async function accessibleInBothThemes(page: Page) {
  await expectAccessible(page);
  await switchTheme(page, 'Dark');
  await expectAccessible(page);
  await switchTheme(page, 'Light');
}

/** 320 px, 375 px and tablet: no sideways scroll and no axe violation; back to desktop. */
async function reflows(page: Page, heading: string) {
  for (const width of [320, 375, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    expect(await scrollsSideways(page), `no horizontal scroll at ${width}px`).toBe(false);
    await expectAccessible(page);
  }
  await switchTheme(page, 'Dark');
  await page.setViewportSize({ width: 375, height: 900 });
  await expectAccessible(page);
  await switchTheme(page, 'Light');
  await page.setViewportSize({ width: 1280, height: 800 });
}

/** Waits on Approvals for a project's quality-gate card (live), and returns it. */
async function qualityGateCard(page: Page) {
  await page.goto('/approvals');
  const card = page.getByRole('article', { name: 'Quality gate for “Build the web pages”' });
  await expect(card).toBeVisible({ timeout: 240_000 });
  return card;
}

test.beforeAll(async ({ browser }) => {
  ownerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  owner = await ownerContext.newPage();
});

test.afterAll(async () => {
  for (const context of guests) await context.close();
  await ownerContext.close();
});

test('the quality policy: the owner edits it, an admin and a viewer read it; Defects starts empty', async ({ browser }) => {
  test.setTimeout(180_000);
  await signUp(owner, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Quality Co' });
  admin = await invite(browser, 'ADMIN', 'Ada Admin');
  viewer = await invite(browser, 'VIEWER', 'Vera Viewer');
  await setPlanApproval(owner, false);
  await registerPlanningTeam(owner);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(owner, false);
  await registerEngineeringTeam(owner);

  // Owner: the form, with the recommended defaults (ux §11.3).
  await owner.goto('/settings/quality');
  const tabs = owner.getByRole('navigation', { name: 'Settings' });
  await expect(tabs.getByRole('link', { name: 'Quality' })).toHaveAttribute('aria-current', 'page');
  await expect(owner.getByRole('heading', { level: 2, name: 'Quality policy' })).toBeVisible();
  await expect(owner.getByRole('switch', { name: 'Security review' })).toHaveAttribute('aria-checked', 'true');
  await expect(owner.getByLabel('Block merging at')).toHaveValue('high');
  await expect(owner.getByLabel('Fix rounds')).toHaveValue('2');
  await expect(owner.getByRole('note').filter({ hasText: /No (Security|QA) agent is available/ })).toHaveCount(0);
  await owner.getByRole('switch', { name: 'Lint' }).click();
  await expect(owner.getByText('Pull requests merge without lint.')).toBeVisible();
  await owner.getByRole('switch', { name: 'Lint' }).click();
  await accessibleInBothThemes(owner);
  await setQualityPolicy(owner, { lint: true, audit: true, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 });

  // Admin and viewer: the policy as text, never disabled inputs (ux §11.4).
  for (const page of [admin, viewer]) {
    await page.goto('/settings/quality');
    await expect(page.getByText('Only the owner can change the quality policy.')).toBeVisible();
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByText('Block merging at').locator('xpath=following-sibling::dd[1]')).toHaveText('High and above');
    await expectAccessible(page);
  }

  // Defects: listed in the navigation after Repositories, empty before any review (ux §2, §6.3).
  await mainNav(owner).getByRole('link', { name: 'Defects', exact: true }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Defects' })).toBeVisible();
  await expect(mainNav(owner).getByRole('link', { name: 'Defects', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(owner.getByRole('heading', { name: 'No defects yet' })).toBeVisible();
  await accessibleInBothThemes(owner);
});

test('a blocking finding fixed in a fix round merges; one that stays goes to a decision the owner accepts', async () => {
  test.setTimeout(420_000);
  await submitProject(owner, { name: 'Quality A', brief: 'Build a booking app: submit a brief, follow task status.' });
  const projectUrl = owner.url();

  // The web task's finding stays through both fix rounds: the quality gate waits on Approvals (ux §7).
  const card = await qualityGateCard(owner);
  await expect(card).toContainText('Quality gate');
  await expect(card).toContainText('The fix rounds ran out. The Frontend Developer agent used 2 of 2 fix rounds, and 1 blocking defect is still open.');
  const gates = card.getByRole('list', { name: 'Gate results' });
  await expect(gates).toContainText('Security review: changes requested');
  await expect(gates).toContainText('QA review: passed');
  const defects = card.getByRole('list', { name: 'Blocking defects' });
  await expect(defects.getByRole('listitem')).toHaveCount(1);
  await expect(defects).toContainText('High');
  await expect(defects).toContainText('Unvalidated input reaches a query');
  await expect(card.getByRole('heading', { name: 'What each choice does' })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Accept and merge pull request #\d+ for “Build the web pages”…$/ })).toHaveText('Accept and merge…');
  await expect(mainNav(owner).getByRole('link', { name: 'Approvals, 1 pending' })).toBeVisible();
  await accessibleInBothThemes(owner);

  // The viewer reads the same card without the decisions.
  await viewer.goto('/approvals');
  const viewerCard = viewer.getByRole('article', { name: 'Quality gate for “Build the web pages”' });
  await expect(viewerCard).toContainText('An owner or admin can accept or reject this quality gate.');
  await expect(viewerCard.getByRole('button')).toHaveCount(0);

  // The pull request page: the decision first, then merge state, the eight gates, reviews by round and defects (ux §3–5).
  await card.getByRole('link', { name: /^Pull request #\d+ for “Build the web pages”$/ }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Build the web pages' })).toBeVisible();
  const pullRequestUrl = owner.url();
  const decision = owner.getByRole('article', { name: 'Quality gate for “Build the web pages”' });
  await expect(decision.getByRole('heading', { level: 2 })).toBeVisible();
  await expect(decision.getByText('Show the 1 blocking defect')).toBeVisible();
  await expect(owner.getByRole('region', { name: 'Merge state' })).toContainText('1 blocking defect is still open after 2 of 2 fix rounds.');
  await expect(owner.getByRole('list', { name: 'Steps to merge' })).toContainText('Quality gate passes — Waiting for a decision');
  const gate = owner.getByRole('region', { name: 'Quality gate results' });
  await expect(gate.getByRole('row')).toHaveCount(9);
  await expect(owner.getByText('Blocked', { exact: true })).toBeVisible();
  await expect(owner.getByText('Fix rounds used: 2 of 2.')).toBeVisible();
  const reviews = owner.getByRole('region', { name: 'Reviews' });
  await expect(reviews.getByRole('heading', { level: 3, name: 'After fix round 2 (current)' })).toBeVisible();
  await expect(reviews.getByText('Earlier rounds (2)')).toBeVisible();
  await expect(reviews).toContainText('Decided by the system from the severities, not by the agent.');
  await expect(reviews).toContainText('Written by an AI agent.');
  await expect(reviews).toContainText('still present');
  await expect(owner.getByRole('heading', { level: 2, name: 'Defects (1)' })).toBeVisible();
  await expect(owner.getByText('1 open (1 blocking)')).toBeVisible();
  await expect(owner.getByRole('heading', { level: 2, name: 'Check history' })).toBeVisible();

  // "Read the review" moves focus to that review; an earlier round opens first.
  await gate.getByRole('link', { name: 'Read the review: Security, round 2' }).click();
  await expect(owner.locator('article[id^="review-"]:focus')).toContainText('Security review');
  await accessibleInBothThemes(owner);
  await reflows(owner, 'Build the web pages');

  // Accept: a reason is required; afterwards focus moves to Merge state and the change merges (ux §7.3–7.4).
  await owner.goto(pullRequestUrl);
  await decision.getByRole('button', { name: /^Accept and merge pull request/ }).click();
  const dialog = owner.getByRole('dialog', { name: /^Accept 1 blocking defect and merge pull request #\d+\?$/ });
  await expect(dialog.getByLabel(/^Reason/)).toBeFocused();
  await expectAccessible(owner);
  await dialog.getByRole('button', { name: 'Accept and merge' }).click();
  await expect(dialog.getByLabel(/^Reason/)).toBeFocused();
  await expect(dialog).toContainText('Required');
  await dialog.getByLabel(/^Reason/).fill('Input is validated by the API gateway in front of this page.');
  await dialog.getByRole('button', { name: 'Accept and merge' }).click();
  await expect(owner.getByRole('heading', { level: 2, name: 'Merge state' })).toBeFocused();
  await expect(decision).toHaveCount(0);
  await expect(owner.getByRole('region', { name: 'Merge state' })).toContainText('Status: Merged.', { timeout: 120_000 });
  await expect(owner.getByRole('region', { name: 'Merge state' })).toContainText('The quality gate was accepted by Olive Owner');
  await expect(owner.getByRole('list', { name: 'Steps to merge' })).toContainText('Quality gate passes — Done — accepted by an owner or admin');

  // The API's finding was fixed in fix round 1 and merged without a decision.
  await owner.goto(projectUrl);
  await waitForProjectToFinish(owner);
  const outcome = owner.getByRole('note').filter({ hasText: 'Completed. 3 pull requests merged into main.' });
  await expect(outcome).toContainText('1 defect was accepted by an owner or admin.');
  await expect(outcome.getByRole('link', { name: 'View accepted defects' })).toBeVisible();
  const engineering = owner.getByRole('list', { name: 'Engineering tasks from Eli Lead' });
  const api = engineering.getByRole('article', { name: 'Build the briefs API' });
  await expect(api).toContainText('Quality gate: passed');
  await expect(api).toContainText('No open defects');
  await api.getByRole('link', { name: /^Pull request #\d+ for “Build the briefs API”$/ }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Build the briefs API' })).toBeVisible();
  await expect(owner.getByRole('region', { name: 'Reviews' }).getByRole('heading', { level: 3, name: 'After fix round 1' })).toBeVisible();
  await expect(owner.getByText('1 fixed', { exact: true })).toBeVisible();
  await expect(owner.getByText('Fix rounds used: 1 of 2.')).toBeVisible();
  await accessibleInBothThemes(owner);
});

test('Defects lists what the reviews found, filters it and explains each defect', async () => {
  test.setTimeout(120_000);
  await owner.goto('/defects');
  const table = owner.getByRole('region', { name: 'Defects' });
  await expect(table.getByRole('row')).toHaveCount(3);
  const counts = owner.getByRole('region', { name: 'Defect counts' });
  await expect(counts).toContainText('Fixed1');
  await expect(counts).toContainText('Accepted1');
  await expect(counts).toContainText('High2');
  await owner.getByLabel('Status', { exact: true }).focus();
  await owner.getByLabel('Status', { exact: true }).selectOption('accepted');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(owner.getByLabel('Status', { exact: true })).toBeFocused();
  await expect(liveRegion(owner)).toContainText('1 defect.');
  // The filter navigates on the client: let it settle (URL and document title) before axe reads the page.
  await expect(owner).toHaveURL(/\/defects\?status=accepted$/);
  await expect(owner).toHaveTitle(/Defects/);
  await accessibleInBothThemes(owner);
  await reflows(owner, 'Defects');

  await table.getByRole('link', { name: 'Unvalidated input reaches a query' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Unvalidated input reaches a query' })).toBeVisible();
  await expect(owner.getByText('Accepted by Olive Owner on', { exact: false })).toBeVisible();
  await expect(owner.getByRole('link', { name: /^The Security review, round 0|^The Security review, first review/ })).toBeVisible();
  await expect(owner.getByText('Written by the Security review agent. It can be wrong; check the code before deciding.')).toBeVisible();
  const resolution = owner.getByRole('region', { name: 'Resolution' });
  await expect(resolution).toContainText('Input is validated by the API gateway in front of this page.');
  await expect(resolution.getByRole('radio')).toHaveCount(0);
  await accessibleInBothThemes(owner);
  await reflows(owner, 'Unvalidated input reaches a query');
  await owner.getByRole('link', { name: 'Back to defects' }).click();
  await expect(owner).toHaveURL(/\/defects\?status=accepted$/);

  // Viewers don't see decision reasons (S5-9), and an unknown defect is "not found".
  await viewer.goto('/defects?status=accepted');
  await viewer.getByRole('region', { name: 'Defects' }).getByRole('link').first().click();
  await expect(viewer.getByRole('region', { name: 'Resolution' })).not.toContainText('API gateway');
  await viewer.goto('/defects/0190a000-0000-7000-8000-000000000000');
  await expect(viewer.getByRole('heading', { level: 1, name: 'Defect not found' })).toBeVisible();
});

test('the test plan reads grouped by task, and a security task can finish without a change', async () => {
  test.setTimeout(120_000);
  await owner.goto('/artifacts');
  await owner.getByLabel('Kind').selectOption('test_plan');
  await owner.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Plan the tests' }).first().click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Plan the tests' })).toBeVisible();
  await expect(owner.getByText('Written by the QA agent and checked only for format', { exact: false })).toBeVisible();
  await expect(owner.getByRole('heading', { level: 2, name: 'Test cases (4)' })).toBeVisible();
  await expect(owner.getByRole('heading', { level: 3 })).toHaveText([
    'Build the briefs API · api',
    'Build the web pages · web',
    'Review the API · security-review',
    'Test the release · qa',
  ]);
  await owner.getByRole('navigation', { name: 'Test cases by task' }).getByRole('link', { name: 'Build the web pages (1)' }).click();
  await expect(owner.locator('[id="tasks-web"]')).toBeFocused();
  await expect(owner.locator('[id="TC-2"]')).toContainText('TypeUnit');
  await accessibleInBothThemes(owner);

  await owner.goto('/artifacts?kind=code_change');
  await owner.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Review the API' }).first().click();
  await expect(owner.getByRole('heading', { level: 2, name: 'Why no change was needed' })).toBeVisible();
  await expect(owner.getByText('No change needed', { exact: true })).toBeVisible();
  await expect(owner.getByText('No files were changed.')).toBeVisible();
  await expectAccessible(owner);
});

test('rejecting a quality gate closes its pull request and fails the task', async () => {
  test.setTimeout(420_000);
  // One fix round this time: the web task's gate comes to a decision sooner (snapshotted when its run starts).
  await setQualityPolicy(owner, { maxRemediationRounds: 1 });
  await submitProject(owner, { name: 'Quality B', brief: 'A second booking app whose web change is rejected.' });
  const projectUrl = owner.url();
  const card = await qualityGateCard(owner);
  await expect(card).toContainText('The Frontend Developer agent used 1 of 1 fix rounds');
  await card.getByRole('button', { name: /^Reject pull request #\d+ for “Build the web pages”…$/ }).click();
  const dialog = owner.getByRole('dialog', { name: /^Reject pull request #\d+ for “Build the web pages”\?$/ });
  await expect(dialog.getByLabel(/^Reason/)).toBeFocused();
  await expect(dialog).toContainText('The pull request closes without merging, its open defects are marked obsolete, and the task fails.');
  await dialog.getByLabel(/^Reason/).fill('The finding is real; redo the page with validation.');
  await dialog.getByRole('button', { name: 'Reject pull request' }).click();
  await expect(owner.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();
  const decided = owner.getByRole('article', { name: /Build the web pages/ }).filter({ hasText: 'Rejected by Olive Owner' }).first();
  await expect(decided).toContainText('Reason: The finding is real; redo the page with validation.');
  await expect(decided).toContainText('Quality gate');
  await accessibleInBothThemes(owner);

  await owner.goto(projectUrl);
  await waitForProjectToFinish(owner);
  await expect(owner.getByRole('note').filter({ hasText: /^Error:Failed\./ })).toBeVisible();
  const web = owner.getByRole('list', { name: 'Engineering tasks from Eli Lead' }).getByRole('article', { name: 'Build the web pages' });
  await expect(web).toContainText('An owner or admin rejected the quality gate.');
  await expect(web).toContainText('Merge: Closed: quality gate rejected');
  await web.getByRole('link', { name: /^Pull request #\d+ for “Build the web pages”$/ }).click();
  const mergeState = owner.getByRole('region', { name: 'Merge state' });
  await expect(mergeState).toContainText('Closed without merging: Olive Owner rejected the quality gate');
  await expect(mergeState).toContainText('Its open defects were marked obsolete.');
  await expect(owner.getByRole('list', { name: 'Steps to merge' })).toContainText('Quality gate passes — Rejected');
  await expect(owner.getByText('1 obsolete', { exact: true })).toBeVisible();
  await accessibleInBothThemes(owner);
});

test('an admin resolves a non-blocking defect; a viewer only reads it', async () => {
  test.setTimeout(420_000);
  // Findings below "critical" don't block: both pull requests merge with open, non-blocking defects.
  await setQualityPolicy(owner, { blockSeverity: 'critical', maxRemediationRounds: 2 });
  await submitProject(owner, { name: 'Quality C', brief: 'A third booking app with known, non-blocking findings.' });
  await waitForProjectToFinish(owner);
  const outcome = owner.getByRole('note').filter({ hasText: 'Completed. 3 pull requests merged into main.' });
  await expect(outcome).toContainText('2 lower-severity defects remain open.');
  await outcome.getByRole('link', { name: 'View open defects' }).click();
  await expect(owner.getByRole('heading', { level: 1, name: 'Defects' })).toBeVisible();
  const ownerTable = owner.getByRole('region', { name: 'Defects' });
  await expect(ownerTable.getByRole('row')).toHaveCount(3);
  await expect(ownerTable).toContainText('Not blocking');

  // The viewer reads an open defect: no form, one sentence about who can act.
  const defectHref = (await ownerTable.getByRole('link').first().getAttribute('href')) ?? '';
  const defectPath = defectHref.split('?')[0] ?? '';
  await viewer.goto(defectPath);
  await expect(viewer.getByText('Open, not blocking: it was below the blocking severity when it was found', { exact: false })).toBeVisible();
  await expect(viewer.getByText('An owner or admin can accept this defect or mark it won’t fix.')).toBeVisible();
  await expect(viewer.getByRole('radio')).toHaveCount(0);
  await expectAccessible(viewer);

  // The admin records a decision: the choice and reason are required; focus lands on Resolution after saving.
  await admin.goto(defectPath);
  const title = (await admin.getByRole('heading', { level: 1 }).textContent()) ?? '';
  const record = admin.getByRole('button', { name: `Record decision for “${title}”` });
  // A click before hydration posts the form natively and skips the client focus step; an empty submit only
  // re-validates, so click again until the hydrated form moves focus to the first choice.
  await expect(async () => {
    await record.click();
    await expect(admin.getByRole('radio', { name: 'Accept the risk' })).toBeFocused({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(admin.getByText('Choose accept the risk or won’t fix.')).toBeVisible();
  await accessibleInBothThemes(admin);
  await admin.getByRole('radio', { name: 'Won’t fix' }).check();
  await admin.getByLabel(/^Reason/).fill('The finding is about a demo page that never ships.');
  await admin.getByRole('button', { name: /^Record decision/ }).click();
  await expect(admin.getByRole('heading', { level: 2, name: 'Resolution' })).toBeFocused();
  const resolution = admin.getByRole('region', { name: 'Resolution' });
  await expect(resolution).toContainText('Won’t fix');
  await expect(resolution).toContainText('Ada Admin');
  await expect(liveRegion(admin)).toContainText('Defect marked won’t fix.');
  await expect(admin.getByRole('radio')).toHaveCount(0);
  await expectAccessible(admin);

  // The viewer's open page follows live.
  await expect(viewer.getByRole('region', { name: 'Resolution' })).toContainText('Won’t fix', { timeout: 30_000 });
});
