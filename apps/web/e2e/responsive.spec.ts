import { expect, test } from '@playwright/test';
import {
  expectNoAxeViolations,
  joinSecondOrganization,
  registerPlanningTeam,
  setReleasesEnabled,
  setPlanApproval,
  signUp,
  submitProject,
  uniqueEmail,
  waitForProjectToFinish,
} from './helpers';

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

test('a long organization name stays inside the header and keeps touch targets large enough', async ({ page, browser }) => {
  await joinSecondOrganization(page, browser, {
    firstCompany: 'Northwind Analytics Holdings International',
    secondCompany: 'Contoso Logistics Partners Worldwide',
  });
  await expect(page.getByRole('button', { name: /^Organization: .+\. Switch organization$/ })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const header = page.getByRole('banner');
  const triggerBox = await page.getByRole('button', { name: /^Organization: / }).boundingBox();
  const themeBox = await header.getByRole('button', { name: 'Change theme' }).boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(themeBox).not.toBeNull();
  expect((triggerBox?.x ?? 0) + (triggerBox?.width ?? 0)).toBeLessThanOrEqual(themeBox?.x ?? 0);
  await expectNoAxeViolations(page);
});

test('the project detail reflows on a phone with no horizontal scroll', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, { name: 'Mo Bile', email: uniqueEmail('mobile'), company: 'Mobile Projects Co' });
  await setPlanApproval(page, false);
  await registerPlanningTeam(page);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(page, false);
  await submitProject(page, {
    name: 'A deliberately long project name that has to wrap on a narrow phone screen without truncation',
    brief: `${'x'.repeat(600)}\nUnbroken text above must wrap inside the brief region.`,
  });
  await waitForProjectToFinish(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const runs = page.getByRole('article', { name: 'Specify requirements' }).getByText('Runs (1)');
  await runs.click();
  const runsBox = await runs.boundingBox();
  expect(runsBox?.height ?? 0).toBeGreaterThanOrEqual(24);
  await expectNoAxeViolations(page);
});

test('the Task Board shows one column at a time on a phone, with no horizontal scroll at 320 px', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, { name: 'Mo Bile', email: uniqueEmail('mobile'), company: 'Mobile Board Co' });
  await setPlanApproval(page, false);
  await registerPlanningTeam(page);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(page, false);
  await submitProject(page, { name: 'Phone board', brief: 'A short brief for the phone board.' });
  await waitForProjectToFinish(page);

  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { level: 1, name: 'Task Board' })).toBeVisible();
  const column = page.getByLabel('Column');
  await expect(column).toBeVisible();
  // Nothing is running or waiting; the Phase 4 and 5 tasks are blocked, so Blocked is first.
  await expect(column).toHaveValue('blocked');
  await expect(page.getByRole('heading', { level: 2, name: /^Blocked, 6 tasks$/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: /^Done, / })).toBeHidden();
  await column.focus();
  await column.selectOption('done');
  await expect(column).toBeFocused();
  await expect(page).toHaveURL(/column=done/);
  const done = page.getByRole('heading', { level: 2, name: 'Done, 4 tasks' });
  await expect(done).toBeVisible();
  await expect(page.getByRole('article', { name: 'Specify requirements' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const linkBox = await page.getByRole('link', { name: 'Specify requirements' }).boundingBox();
  expect(linkBox?.height ?? 0).toBeGreaterThanOrEqual(24);
  await expectNoAxeViolations(page);
});

test('an artifact reads on a phone with no horizontal page scroll, wide tables scrolling in their own region', async ({ page }) => {
  test.setTimeout(150_000);
  await signUp(page, { name: 'Mo Bile', email: uniqueEmail('mobile'), company: 'Mobile Artifacts Co' });
  await setPlanApproval(page, false);
  await registerPlanningTeam(page);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(page, false);
  await submitProject(page, { name: 'Phone plan', brief: 'A brief whose documents are read on a phone.' });
  await waitForProjectToFinish(page);

  for (const title of ['Write the technical plan', 'Specify requirements', 'Plan the backlog']) {
    await page.goto('/artifacts');
    await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: title }).click();
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const download = await page.getByRole('link', { name: /^Download Markdown: / }).boundingBox();
    expect(download?.height ?? 0).toBeGreaterThanOrEqual(24);
    await expectNoAxeViolations(page);
  }
});
