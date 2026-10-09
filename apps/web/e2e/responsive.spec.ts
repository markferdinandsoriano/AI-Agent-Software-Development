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
