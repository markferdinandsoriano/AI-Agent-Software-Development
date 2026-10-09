import { expect, test } from '@playwright/test';
import { expectAccessible, PASSWORD, signUp, uniqueEmail } from './helpers';

test('owner invites a viewer who joins through the shared link', async ({ page, browser }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Invite Test Co' });
  await page.goto('/settings/invitations');
  await expect(page.getByText('Email delivery is not configured')).toBeVisible();

  const email = uniqueEmail('viewer');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Role').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  expect(link).toMatch(/^http:\/\/localhost:3100\/invite\/[A-Za-z0-9_-]{43}$/);
  await expect(page.getByRole('cell', { name: email })).toBeVisible();
  await expectAccessible(page);

  const guest = await browser.newContext();
  const guestPage = await guest.newPage();
  await guestPage.goto(link);
  await expect(guestPage.getByRole('heading', { name: 'Join Invite Test Co' })).toBeVisible();
  await expectAccessible(guestPage);
  await guestPage.getByLabel('Your name').fill('Vera Viewer');
  await guestPage.getByLabel('Password').fill(PASSWORD);
  await guestPage.getByRole('button', { name: 'Create account and join' }).click();
  await expect(guestPage.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  await guestPage.goto('/organization');
  await expect(guestPage.getByRole('tree', { name: 'Departments' })).toBeVisible();
  await expect(guestPage.getByRole('button', { name: 'New department' })).toHaveCount(0);

  await guestPage.goto(link);
  await expect(guestPage.getByRole('heading', { name: 'This invitation can’t be used' })).toBeVisible();
  await guest.close();

  await page.goto('/settings/members');
  await expect(page.getByText(email)).toBeVisible();
});
