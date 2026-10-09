import { expect, test } from '@playwright/test';
import { expectAccessible, joinSecondOrganization, mainNav } from './helpers';

test('a member of two organizations switches between them and sees each one’s data', async ({ page, browser }) => {
  await joinSecondOrganization(page, browser, {
    firstCompany: 'First Co',
    secondCompany: 'Second Co',
    secondDepartment: 'Second Co Lab',
  });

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
  // Non-modal menu: Home and End must still move focus between the organization items.
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio').last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(page.getByRole('menuitemradio').first()).toBeFocused();
  await page.getByRole('menuitemradio', { name: second }).click();
  await expectOrganizationData(second);

  await page.getByRole('button', { name: `Organization: ${second}. Switch organization` }).click();
  await page.getByRole('menuitemradio', { name: first }).click();
  await expectOrganizationData(first);
});
