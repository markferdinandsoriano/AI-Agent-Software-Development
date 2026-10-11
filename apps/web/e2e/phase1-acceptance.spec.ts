import { expect, test } from '@playwright/test';
import { expectAccessible, mainNav, signUp, uniqueEmail } from './helpers';

test('owner signs up, creates a department, registers an agent, edits it, and everything persists', async ({ page }) => {
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Acceptance Co' });
  await expect(page.getByRole('main')).toContainText('Departments');
  await expect(page.getByRole('heading', { name: 'Agent execution' })).toBeVisible();
  await expectAccessible(page);

  await mainNav(page).getByRole('link', { name: 'Organization' }).click();
  await expect(page.getByRole('tree', { name: 'Departments' })).toBeVisible();
  await expect(page.getByRole('treeitem')).toHaveCount(9);
  await expectAccessible(page);

  await page.getByRole('button', { name: 'New department' }).click();
  const dialog = page.getByRole('dialog', { name: 'New department' });
  await dialog.getByLabel('Name').fill('Research');
  await dialog.getByLabel('Description').fill('Explores new product ideas.');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Create department' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('treeitem', { name: /Research/ })).toBeVisible();

  await page.getByRole('link', { name: 'Register agent' }).first().click();
  await page.getByLabel('Name').fill('Chief Executive');
  await page.getByLabel('Role').selectOption('CEO');
  await page.getByLabel('Department').selectOption({ label: 'Executive Office' });
  await page.getByLabel('Model').selectOption('claude-opus-5-5');
  await page.getByLabel('System instructions').fill('Interpret owner requests and delegate discovery.');
  await page.getByLabel('Capabilities').fill('planning\ndelegation');
  await page.getByLabel('Skills').fill('https://github.com/anthropics/skills/tree/main/skills/pdf');
  // Phase 7: no dollar limit; the token limit is a plain field and the provider follows from the model.
  await expect(page.getByLabel(/Daily cost limit/)).toHaveCount(0);
  await expect(page.getByLabel('Max tokens per run')).toBeVisible();
  await expect(page.getByLabel('Model')).toHaveAccessibleDescription('Runs through the Claude CLI on this computer and uses its Claude subscription.');
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Register agent' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Chief Executive' })).toBeVisible();
  await expect(page.getByText('Current configuration · version 1')).toBeVisible();
  await expect(page.getByRole('definition').filter({ hasText: /^Claude$/ })).toBeVisible();
  await expect(page.getByText('The token limit is checked after every model call.')).toBeVisible();
  const skillLink = page.getByRole('link', { name: 'https://github.com/anthropics/skills/tree/main/skills/pdf' });
  await expect(skillLink).toHaveAttribute('target', '_blank');
  await expect(skillLink).toHaveAttribute('rel', 'noopener noreferrer nofollow');
  await expectAccessible(page);

  await page.getByRole('link', { name: 'Edit' }).click();
  await page.getByLabel('Model').selectOption('claude-sonnet-5-5');
  await page.getByRole('button', { name: 'Save as version 2' }).click();
  await expect(page.getByText('Current configuration · version 2')).toBeVisible();
  await expect(skillLink).toBeVisible();
  await expect(page.getByText('Version 1', { exact: true })).toBeVisible();
  await expectAccessible(page);

  await page.reload();
  await expect(page.getByText('Current configuration · version 2')).toBeVisible();
  await expect(skillLink).toBeVisible();
  await page.goto('/organization');
  await page.getByRole('treeitem', { name: /Executive Office/ }).locator('> div').first().click();
  await expect(page.getByRole('link', { name: 'Chief Executive' })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /Research/ })).toBeVisible();
});
