import { expect, test } from '@playwright/test';
import { expectAccessible, mainNav, PASSWORD, signUp, uniqueEmail } from './helpers';

test('unauthenticated visitors are sent to sign in', async ({ page }) => {
  await page.goto('/organization');
  await expect(page).toHaveURL(/\/login\?next=%2Forganization$/);
  await expectAccessible(page);
});

test('every section is live (no phase labels left), an unknown section is not found, and the theme switches to dark', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Shell Co' });
  await expect(mainNav(page).getByRole('link', { name: 'Projects', exact: true })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Artifacts', exact: true })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Agent Conversations', exact: true })).toBeVisible();
  await mainNav(page).getByRole('link', { name: 'Repositories', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Repositories' })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Repositories', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(mainNav(page).getByText(/^Phase \d/)).toHaveCount(0);
  await expectAccessible(page);
  await page.goto('/some-section-that-does-not-exist');
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  await expect(mainNav(page)).toBeVisible();
  await page.goto('/repositories');

  await page.getByRole('button', { name: 'Change theme' }).click();
  await expectAccessible(page);
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.goto('/');
  await expectAccessible(page);
});

test('the owner can sign out and sign back in', async ({ page }) => {
  const email = uniqueEmail('owner');
  await signUp(page, { name: 'Olive Owner', email, company: 'Sign In Co' });
  // The user area has no dropdown; it is a role badge and a Sign out button.
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/organization');
  await expect(page).toHaveURL(/\/login\?next=%2Forganization$/);

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Organization' })).toBeVisible();
  await mainNav(page).getByRole('link', { name: 'Company Overview' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('members and audit log pages are accessible once loaded', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Lists Co' });
  await page.goto('/settings/members');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.getByText('Olive Owner').first()).toBeVisible();
  await expectAccessible(page);

  await page.goto('/settings/audit-log');
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page.getByRole('table').first()).toBeVisible();
  await expectAccessible(page);
});
