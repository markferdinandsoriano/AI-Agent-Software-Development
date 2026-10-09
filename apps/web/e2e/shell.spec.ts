import { expect, test } from '@playwright/test';
import { expectAccessible, mainNav, signUp, uniqueEmail } from './helpers';

test('unauthenticated visitors are sent to sign in', async ({ page }) => {
  await page.goto('/organization');
  await expect(page).toHaveURL(/\/login\?next=%2Forganization$/);
  await expectAccessible(page);
});

test('upcoming sections are labelled honestly and the theme switches to dark', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Shell Co' });
  await mainNav(page).getByRole('link', { name: /Projects/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible();
  await expect(page.getByText('Available in Phase 2', { exact: true })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.goto('/');
  await expectAccessible(page);
});
