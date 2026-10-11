import { type Browser, expect, type Locator, type Page, test } from '@playwright/test';
import { expectAccessible, INVITATION_LINK, invitationLink, mainNav, PASSWORD, registerPlanningTeam, signUp, uniqueEmail } from './helpers';
import { FAKE_MCP_TOKEN, FAKE_MCP_URL } from './ports';

// MCP connections and task board import (ADR 0019) against the fake ClickUp MCP + OAuth server behind its https front
// (playwright.config.ts): three lists, "Sprint backlog" holds five tasks.

// The fake's https front has a self-signed certificate; only the OAuth test's browser visits it (the /authorize page).
test.use({ ignoreHTTPSErrors: true });

/** Three of Sprint backlog's tasks, with the ClickUp task ids the select step shows as their keys. */
const IMPORTED_TASKS = [
  { title: 'Add a sign-up form', key: 'e2e0001' },
  { title: 'Send a welcome email', key: 'e2e0002' },
  { title: 'Password reset', key: 'e2e0004' },
];
const IMPORTED = IMPORTED_TASKS.map((task) => task.title);

function addServerDialog(page: Page) {
  return page.getByRole('dialog', { name: 'Add an MCP server' });
}

/** Opens Add server on /mcp, chooses Another server and fills name and URL; the caller picks the sign-in method. */
async function startAddServer(page: Page, name: string) {
  await page.goto('/mcp');
  await expect(page.getByRole('heading', { level: 1, name: 'MCP Servers' })).toBeVisible();
  await page.getByRole('button', { name: 'Add server' }).click();
  const dialog = addServerDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('radio', { name: 'Another server' }).check();
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await dialog.getByRole('textbox', { name: 'Server URL' }).fill(FAKE_MCP_URL);
  return dialog;
}

/** Adds the fake as a bearer-token server and waits, without a reload, for its row to read Connected. */
async function addTokenServer(page: Page, name: string) {
  const dialog = await startAddServer(page, name);
  await expect(dialog.getByRole('radio', { name: 'API token' })).toBeChecked();
  await dialog.getByLabel('API token').and(dialog.locator('input[type="password"]')).fill(FAKE_MCP_TOKEN);
  await dialog.getByRole('button', { name: 'Add server' }).click();
  await expect(dialog).toBeHidden();
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) });
  await expect(row).toContainText('Connected', { timeout: 30_000 });
  return row;
}

/** The owner invites a new Viewer, who creates an account through the link in a fresh context. */
async function inviteViewer(page: Page, browser: Browser) {
  await page.goto('/settings/invitations');
  const email = uniqueEmail('viewer');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Role').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await invitationLink(page).inputValue();
  expect(link).toMatch(INVITATION_LINK);

  const context = await browser.newContext();
  const viewer = await context.newPage();
  await viewer.goto(link);
  await viewer.getByLabel('Your name').fill('Vera Viewer');
  await viewer.getByLabel('Password').fill(PASSWORD);
  await viewer.getByRole('button', { name: 'Create account and join' }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  return { context, viewer };
}

test('an owner connects a ClickUp MCP server with a token and imports three tasks into a new project', async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Board Import Co' });

  await test.step('MCP Servers is in the sidebar, after Task Board', async () => {
    const nav = mainNav(page);
    await nav.getByRole('link', { name: 'MCP Servers', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'MCP Servers' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'MCP Servers', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: 'No MCP servers yet' })).toBeVisible();
    await expectAccessible(page);
  });

  await test.step('Add server: another server with an API token reaches Connected live, detected as ClickUp', async () => {
    const dialog = await startAddServer(page, 'Team ClickUp');
    await expect(dialog.getByRole('radio', { name: 'API token' })).toBeChecked();
    await expectAccessible(page);
    await dialog.getByLabel('API token').and(dialog.locator('input[type="password"]')).fill(FAKE_MCP_TOKEN);
    await dialog.getByRole('button', { name: 'Add server' }).click();
    await expect(dialog).toBeHidden();
    const link = page.getByRole('link', { name: 'Team ClickUp', exact: true });
    // Focus goes to the new row's link (bearer success).
    await expect(link).toBeFocused();
    const row = page.getByRole('row').filter({ has: link });
    await expect(row).toContainText('Connected', { timeout: 30_000 });
    await expect(row).toContainText('ClickUp');
    await expect(row).toContainText('127.0.0.1');
    await expectAccessible(page);
  });

  await test.step('the server page lists its tools and boards; a refresh syncs Sprint backlog’s five tasks', async () => {
    await page.getByRole('link', { name: 'Team ClickUp', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Team ClickUp' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: /^Tools \(\d+\)$/ })).toBeVisible();
    const boards = page.getByRole('region', { name: 'Boards on Team ClickUp' });
    await expect(boards).toBeVisible({ timeout: 30_000 });
    for (const name of ['Sprint backlog', 'Bugs', 'Ideas']) await expect(boards.getByRole('row').filter({ hasText: name })).toHaveCount(1);
    const backlog = boards.getByRole('row').filter({ hasText: 'Sprint backlog' });
    await backlog.getByRole('button', { name: 'Refresh Sprint backlog from ClickUp' }).click();
    await expect(backlog.getByRole('cell').first()).toHaveText('5', { timeout: 30_000 });
    await expectAccessible(page);
  });

  // The imported project runs the normal planning chain, so the planning team must exist.
  await registerPlanningTeam(page);

  await test.step('Task Board → import: Source, Select three tasks, Review with the preview, Create', async () => {
    await mainNav(page).getByRole('link', { name: 'Task Board', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Task Board' })).toBeVisible();
    // No project yet: the empty state offers the import beside New project.
    await page.getByRole('link', { name: 'Import from a task board' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Import tasks' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Choose a board' })).toBeVisible();
    await expect(page.getByText('From Team ClickUp (ClickUp).')).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('radio', { name: 'Sprint backlog' }).check();
    await page.getByRole('button', { name: 'Continue to select tasks' }).click();

    await expect(page.getByRole('heading', { level: 2, name: 'Select tasks' })).toBeFocused();
    // Each checkbox is named by its task's title, then its key.
    for (const { title, key } of IMPORTED_TASKS) await page.getByRole('checkbox', { name: `${title} ${key}`, exact: true }).check();
    await expect(page.getByText('3 selected (max 50).')).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Continue to review (3)' }).click();

    await expect(page.getByRole('heading', { level: 2, name: 'Review and create' })).toBeFocused();
    await expect(page.getByText(/^Loading ticket details… \d of 3$/)).toBeVisible();
    const preview = page.getByRole('region', { name: 'Brief preview' });
    await expect(preview).toBeVisible({ timeout: 30_000 });
    for (const title of IMPORTED) await expect(preview).toContainText(title);
    await expect(preview).not.toContainText('Show a dashboard after login');
    await expect(page.getByRole('textbox', { name: /^Project name/ })).toHaveValue('Sprint backlog');
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Create project from 3 tasks' }).click();
  });

  await test.step('the project page names its source and starts the normal planning chain', async () => {
    await expect(page.getByRole('heading', { level: 1, name: 'Sprint backlog' })).toBeVisible({ timeout: 30_000 });
    const chip = page.getByRole('button', { name: 'Imported from ClickUp · 3 tasks' });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await chip.click();
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
    for (const title of IMPORTED) await expect(page.locator('#import-source')).toContainText(title);
    await expect(page.getByRole('note').filter({ hasText: 'Plan waiting for approval' })).toBeVisible({ timeout: 30_000 });
    await expectAccessible(page);
  });

  await test.step('with tasks on the board, its header offers Import tasks', async () => {
    await mainNav(page).getByRole('link', { name: 'Task Board', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Task Board' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Import tasks', exact: true })).toBeVisible();
  });
});

/** Presses Tab until `target` holds focus (keyboard only; fails when it is not reached within `max` presses). */
async function tabTo(page: Page, target: Locator, max = 60) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement).catch(() => false)) return;
  }
  throw new Error(`Tab did not reach ${target.toString()} within ${max} presses`);
}

test('the import flow works by keyboard alone, and each step change focuses its heading', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Keyboard Import Co' });
  await addTokenServer(page, 'Keys ClickUp');
  // Sync Sprint backlog first, so the select step lists its five tasks.
  await page.getByRole('link', { name: 'Keys ClickUp', exact: true }).click();
  const boards = page.getByRole('region', { name: 'Boards on Keys ClickUp' });
  await expect(boards).toBeVisible({ timeout: 30_000 });
  const backlog = boards.getByRole('row').filter({ hasText: 'Sprint backlog' });
  await backlog.getByRole('button', { name: 'Refresh Sprint backlog from ClickUp' }).click();
  await expect(backlog.getByRole('cell').first()).toHaveText('5', { timeout: 30_000 });

  await page.goto('/tasks/import');
  const heading = (name: string) => page.getByRole('heading', { level: 2, name, exact: true });
  await expect(heading('Choose a board')).toBeVisible();

  // Source: Tab into the board group (no board chosen yet), arrows to Sprint backlog, then Continue with Enter.
  const sprint = page.getByRole('radio', { name: 'Sprint backlog' });
  await tabTo(page, page.getByRole('radio').first());
  for (let i = 0; i < 3 && !(await sprint.isChecked()); i += 1) await page.keyboard.press('ArrowDown');
  await expect(sprint).toBeChecked();
  await expect(sprint).toBeFocused();
  await tabTo(page, page.getByRole('button', { name: 'Continue to select tasks' }));
  await page.keyboard.press('Enter');

  // Select: focus on the step heading; Space checks a task; Continue to review with Enter.
  await expect(heading('Select tasks')).toBeFocused();
  const task = page.getByRole('checkbox', { name: 'Add a sign-up form e2e0001', exact: true });
  await tabTo(page, task);
  await page.keyboard.press('Space');
  await expect(task).toBeChecked();
  await expect(page.getByText('1 selected (max 50).')).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'Continue to review (1)' }));
  await page.keyboard.press('Enter');

  // Review: focus on the step heading; Back with Enter returns to Select with its heading focused and the task kept.
  await expect(heading('Review and create')).toBeFocused();
  await expect(page.getByRole('region', { name: 'Brief preview' })).toBeVisible({ timeout: 30_000 });
  await tabTo(page, page.getByRole('button', { name: 'Back', exact: true }));
  await page.keyboard.press('Enter');
  await expect(heading('Select tasks')).toBeFocused();
  await expect(task).toBeChecked();

  // Select → Back with Space returns to Source with its heading focused.
  await tabTo(page, page.getByRole('button', { name: 'Back', exact: true }));
  await page.keyboard.press('Space');
  await expect(heading('Choose a board')).toBeFocused();
  await expectAccessible(page);
});

test('OAuth sign-in: Continue to sign in goes to the provider and back, and the server reaches Connected', async ({ page }) => {
  test.setTimeout(120_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'OAuth Co' });

  const dialog = await startAddServer(page, 'ClickUp OAuth');
  await dialog.getByRole('radio', { name: 'OAuth sign-in' }).check();
  await expect(dialog.getByLabel('API token').and(dialog.locator('input[type="password"]'))).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add and sign in' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'ClickUp OAuth' })).toBeVisible({ timeout: 30_000 });
  const url = new URL(page.url());
  expect(url.pathname).toMatch(/^\/mcp\/[0-9a-f-]{36}$/);
  const serverPath = url.pathname;
  const proceed = page.getByRole('link', { name: /^Continue to sign in/ });
  await expect(proceed).toBeVisible({ timeout: 30_000 });
  await expect(proceed).toHaveAccessibleName(/^Continue to sign in at 127\.0\.0\.1:\d+$/);
  await expectAccessible(page);

  // The fake approves at once and redirects to /mcp/oauth/callback, which forwards to the API and lands back here.
  await proceed.click();
  await expect(page).toHaveURL((current) => current.pathname === serverPath, { timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'ClickUp OAuth' })).toBeVisible();
  expect(page.url()).not.toMatch(/[?&](code|state)=/);
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('link', { name: /^Continue to sign in/ })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 2, name: /^Tools \(\d+\)$/ })).toBeVisible();
  await expectAccessible(page);

  await page.goto('/mcp');
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'ClickUp OAuth', exact: true }) });
  await expect(row).toContainText('Connected');
  await expect(row).toContainText('ClickUp');
});

test('a Viewer reads MCP Servers but cannot add a server or import tasks', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Viewer MCP Co' });
  await addTokenServer(page, 'Shared ClickUp');
  const { context, viewer } = await inviteViewer(page, browser);

  await mainNav(viewer).getByRole('link', { name: 'MCP Servers', exact: true }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'MCP Servers' })).toBeVisible();
  await expect(viewer.getByText('Owners and admins add and manage servers.')).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Add server' })).toHaveCount(0);
  const row = viewer.getByRole('row').filter({ has: viewer.getByRole('link', { name: 'Shared ClickUp', exact: true }) });
  await expect(row).toContainText('Connected');
  await expectAccessible(viewer);

  await row.getByRole('link', { name: 'Shared ClickUp', exact: true }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'Shared ClickUp' })).toBeVisible();
  await expect(viewer.getByText('Owners and admins import from boards.')).toBeVisible({ timeout: 30_000 });
  await expect(viewer.getByRole('link', { name: /^Import tasks/ })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: /^Refresh/ })).toHaveCount(0);
  await expectAccessible(viewer);

  await mainNav(viewer).getByRole('link', { name: 'Task Board', exact: true }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'Task Board' })).toBeVisible();
  await expect(viewer.getByRole('link', { name: 'Import tasks' })).toHaveCount(0);
  await expect(viewer.getByRole('link', { name: 'Import from a task board' })).toHaveCount(0);
  await context.close();
});

test('the OAuth callback without a session ends on /mcp?oauth=failed after sign-in, never carrying the state or code', async ({ page, browser }) => {
  const email = uniqueEmail('owner');
  await signUp(page, { name: 'Olive Owner', email, company: 'Callback Co' });

  const context = await browser.newContext();
  const guest = await context.newPage();
  const visited: string[] = [];
  guest.on('framenavigated', (frame) => {
    if (frame === guest.mainFrame()) visited.push(frame.url());
  });
  await guest.goto('/mcp/oauth/callback?state=x&code=y');
  await expect(guest).toHaveURL(/\/login\?next=%2Fmcp%3Foauth%3Dfailed$/);
  await guest.getByLabel('Email').fill(email);
  await guest.getByLabel('Password').fill(PASSWORD);
  await guest.getByRole('button', { name: 'Sign in' }).click();
  await expect(guest.getByRole('heading', { level: 1, name: 'MCP Servers' })).toBeVisible();
  const final = new URL(guest.url());
  expect(final.pathname).toBe('/mcp');
  expect(final.searchParams.get('oauth')).toBe('failed');
  expect(final.searchParams.has('state')).toBe(false);
  expect(final.searchParams.has('code')).toBe(false);
  await expect(guest.getByText('Sign-in didn’t finish')).toBeVisible();
  // No page the browser showed carried them (the callback itself only redirects).
  for (const url of visited) expect(url).not.toMatch(/[?&](code|state)=|code%3D|state%3D/);
  await expectAccessible(guest);

  // Signed in, a forged callback fails the same way.
  await guest.goto('/mcp/oauth/callback?state=forged-state-value&code=forged-code');
  await expect(guest).toHaveURL((current) => current.pathname === '/mcp' && current.search === '?oauth=failed');
  await expect(guest.getByText('Sign-in didn’t finish')).toBeVisible();
  await context.close();
});
