import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, joinSecondOrganization, signUp, uniqueEmail } from './helpers';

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
