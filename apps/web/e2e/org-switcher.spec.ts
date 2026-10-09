import { expect, test } from '@playwright/test';
import { expectAccessible, mainNav, signUp, uniqueEmail } from './helpers';

test('a member of two organizations switches between them and sees each one’s data', async ({ page, browser }) => {
  const sharedEmail = uniqueEmail('both');
  await signUp(page, { name: 'Bea Both', email: sharedEmail, company: 'First Co' });

  // A second owner creates another organization with its own department and invites the first user as a viewer.
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await signUp(other, { name: 'Otto Other', email: uniqueEmail('other'), company: 'Second Co' });
  await other.goto('/organization');
  await other.getByRole('button', { name: 'New department' }).click();
  const dialog = other.getByRole('dialog', { name: 'New department' });
  await dialog.getByLabel('Name').fill('Second Co Lab');
  await dialog.getByRole('button', { name: 'Create department' }).click();
  await expect(dialog).toBeHidden();
  await expect(other.getByRole('treeitem', { name: /Second Co Lab/ })).toBeVisible();

  await other.goto('/settings/invitations');
  await other.getByLabel('Email').fill(sharedEmail);
  await other.getByLabel('Role').selectOption('VIEWER');
  await other.getByRole('button', { name: 'Create invitation' }).click();
  const link = await other.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  expect(link).toMatch(/^http:\/\/localhost:3100\/invite\/[A-Za-z0-9_-]{43}$/);
  await otherContext.close();

  // The existing user accepts while signed in.
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Join Second Co' })).toBeVisible();
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();

  // Now in two organizations, so the header shows a switcher. Each switch lands on the overview.
  const switcher = page.getByRole('button', { name: /^Organization: .+\. Switch organization$/ });
  await expect(switcher).toBeVisible();
  const startedIn = (await switcher.getAttribute('aria-label')) ?? '';
  const first = startedIn.includes('Second Co') ? 'Second Co' : 'First Co';
  const second = first === 'Second Co' ? 'First Co' : 'Second Co';

  const departmentsCount = () => page.getByText('Departments', { exact: true }).locator('xpath=following-sibling::p[1]');
  async function expectOrganizationData(name: 'First Co' | 'Second Co'): Promise<void> {
    await expect(page.getByRole('button', { name: `Organization: ${name}. Switch organization` })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
    // Every new organization starts with 9 default departments; Second Co added one more.
    await expect(departmentsCount()).toHaveText(name === 'Second Co' ? '10' : '9');
    await mainNav(page).getByRole('link', { name: 'Organization' }).click();
    await expect(page.getByRole('tree', { name: 'Departments' })).toBeVisible();
    await expect(page.getByRole('treeitem', { name: /Second Co Lab/ })).toHaveCount(name === 'Second Co' ? 1 : 0);
    await mainNav(page).getByRole('link', { name: 'Company Overview' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  }

  await expectOrganizationData(first);

  await page.getByRole('button', { name: `Organization: ${first}. Switch organization` }).click();
  await expectAccessible(page);
  await page.getByRole('menuitemradio', { name: second }).click();
  await expectOrganizationData(second);

  await page.getByRole('button', { name: `Organization: ${second}. Switch organization` }).click();
  await page.getByRole('menuitemradio', { name: first }).click();
  await expectOrganizationData(first);
});
