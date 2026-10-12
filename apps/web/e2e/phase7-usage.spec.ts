import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  expectAccessible,
  mainNav,
  registerAgent,
  scrollsSideways,
  setPlanApproval,
  setQualityPolicy,
  setReleasesEnabled,
  REVIEWS_OFF,
  signUp,
  submitProject,
  switchTheme,
  uniqueEmail,
} from './helpers';

// Phase 7 (ADR 0018): subscription windows instead of dollar budgets, and Codex as a second provider. Everything here
// runs on the fake transport, which fakes both providers (playwright.config.ts WORKER_FAKE_USAGE): Claude reports normal
// windows, and the first Codex call is stopped by the provider's rate-limit signal, so the Codex agent's run is
// deferred, its task waits for the reset and the Codex window shows as exhausted.

const WAITING = /Waiting for the Codex (5-hour|weekly) window to reset at (\w{3} )?\d\d:\d\d UTC/;

/** axe in both themes at the given widths (Phase 7 REQ-55, AC-43), and nothing scrolls sideways. */
async function accessibleEverywhere(page: Page, widths: readonly number[] = [1280, 375]): Promise<void> {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ['Light', 'Dark'] as const) {
      await switchTheme(page, theme);
      await expectAccessible(page);
    }
    expect(await scrollsSideways(page), `scrolls sideways at ${width} px`).toBe(false);
  }
  await switchTheme(page, 'Light');
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function inviteViewer(page: Page, browser: Browser) {
  await page.goto('/settings/invitations');
  await page.getByLabel('Email').fill(uniqueEmail('viewer'));
  await page.getByLabel('Role').selectOption('VIEWER');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = await page.getByRole('textbox', { name: 'Invitation link' }).inputValue();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const viewer = await context.newPage();
  await viewer.goto(link);
  await viewer.getByLabel('Your name').fill('Vera Viewer');
  await viewer.getByLabel('Password').fill('correct horse battery staple');
  await viewer.getByRole('button', { name: 'Create account and join' }).click();
  await expect(viewer.getByRole('heading', { level: 1, name: 'Company Overview' })).toBeVisible();
  return { viewer, close: () => context.close() };
}

test('subscriptions on Usage, Codex registration, an exhausted Codex window and a deferred run', async ({ page, browser }) => {
  test.setTimeout(300_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Usage Co' });
  await setPlanApproval(page, false);
  await setReleasesEnabled(page, false);
  await setQualityPolicy(page, REVIEWS_OFF);

  // Registering on Codex: the model picker groups providers, and an engineering role is refused before saving (Q-1).
  await page.goto('/organization/agents/new');
  const model = page.getByLabel('Model');
  await expect(model.locator('optgroup')).toHaveCount(2);
  await expect(model.locator('optgroup').nth(1)).toHaveAttribute('label', 'OpenAI Codex');
  await page.getByLabel('Name').fill('Bo Backend');
  await page.getByLabel('Role').selectOption('BACKEND');
  await page.getByLabel('Department').selectOption({ label: '— Backend Development' });
  await page.getByLabel('System instructions').fill('Build the API.');
  // selectOption doesn't focus the select: focus it as a user would, so the check below proves the note never moves focus.
  await model.focus();
  await model.selectOption('gpt-5.6-terra');
  await expect(model).toHaveAccessibleDescription(/Runs through the Codex CLI on this computer and uses its Codex subscription\./);
  const note = page.getByRole('note').filter({ hasText: 'Backend Developer agents can’t work on Codex yet' });
  await expect(note).toContainText('Until Codex is confined to the project, code work stays on Claude.');
  // The note is described by the select and arrives inside a polite status container, so it is announced (SC 1.3.1, 4.1.3).
  await expect(model).toHaveAccessibleDescription(/Backend Developer agents can’t work on Codex yet/);
  await expect(page.getByRole('status').filter({ has: note })).toHaveCount(1);
  await expect(model).toBeFocused();
  await accessibleEverywhere(page);
  await page.getByRole('button', { name: 'Register agent' }).click();
  await expect(page.getByText('Backend Developer agents can’t work on Codex yet. Choose a Claude model.')).toBeVisible();
  await expect(page.getByLabel('Model')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Name')).toHaveValue('Bo Backend');
  await page.getByLabel('Model').selectOption('claude-haiku-5-5');
  await expect(page.getByRole('note').filter({ hasText: 'can’t work on Codex yet' })).toHaveCount(0);

  // The planning team, with the Business Analyst on Codex (planning is allowed there).
  await registerAgent(page, { name: 'Chief Executive', role: 'CEO', department: 'Executive Office' });
  const bea = await registerAgent(page, { name: 'Bea Analyst', role: 'BUSINESS_ANALYST', department: 'Business Analysis', model: 'gpt-5.6-terra' });
  await registerAgent(page, { name: 'Pat Manager', role: 'PRODUCT_MANAGER', department: 'Product Management' });
  await registerAgent(page, { name: 'Eli Lead', role: 'ENGINEERING_LEAD', department: 'Engineering' });
  await page.goto(bea);
  await expect(page.getByRole('definition').filter({ hasText: /^OpenAI Codex$/ })).toBeVisible();
  await expect(page.getByRole('note').filter({ hasText: 'Codex' })).toHaveCount(0);

  // Before any Codex call the Codex card is empty: nothing simulated, never "0%".
  await mainNav(page).getByRole('link', { name: 'Usage' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible();
  const subscriptions = page.getByRole('region', { name: 'Subscriptions' });
  await expect(subscriptions.getByRole('heading', { level: 3 })).toHaveText(['Claude', 'OpenAI Codex']);
  const codex = subscriptions.getByRole('region', { name: 'OpenAI Codex' });
  await expect(codex).toContainText('No data yet: shown after the first run on this provider.');
  await expect(codex).not.toContainText('%');
  await accessibleEverywhere(page, [1280, 768, 375]);

  // The Codex analyst's first call hits the usage limit: the run is deferred, never failed, and the task waits.
  await submitProject(page, { name: 'Window test', brief: 'Plan a small booking app.' });
  const analysis = page.getByRole('article', { name: 'Specify requirements' });
  await expect(analysis).toContainText(WAITING, { timeout: 90_000 });
  await expect(analysis).toContainText('It starts on its own after that.');
  await expect(analysis).toContainText('Queued');
  await expect(analysis).not.toContainText('Failed');
  await analysis.getByText(/^Runs \(\d+\)$/).click();
  await expect(analysis.getByText('Waiting for usage window')).toBeVisible();
  await expect(analysis).toContainText(/Why it stopped: (Codex’s (5-hour|weekly) window reached its limit|an AI subscription’s usage limit was reached)\. Nothing failed and the attempt isn’t counted\./);
  await accessibleEverywhere(page);

  // "See usage" lands on the Subscriptions heading, which takes focus; the Codex card has reached its limit.
  await analysis.getByRole('link', { name: 'See usage' }).first().click();
  await expect(page).toHaveURL(/\/usage#subscriptions-heading$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Subscriptions' })).toBeFocused();
  await expect(codex.getByText('Limit reached', { exact: true })).toBeVisible();
  const limitNote = codex.getByRole('note');
  await expect(limitNote).toContainText(/New runs on Codex wait until (\w{3} )?\d\d:\d\d UTC/);
  await expect(limitNote).toContainText('Queued tasks start on their own after the reset: nothing fails and no attempts are used.');
  await expect(limitNote).toContainText('The platform doesn’t use paid extra usage, such as Claude overage or Codex credits. Runs on Claude continue.');
  await expect(codex).toContainText(/Last observed .* UTC/);
  await expect(subscriptions.getByRole('region', { name: 'Claude' }).getByText('Limit reached', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('table', { name: /^Usage by provider and model/ })).toContainText('Claude, all models');
  await expect(page.getByText(/daily cost limit|remaining budget/i)).toHaveCount(0);
  await accessibleEverywhere(page, [1280, 768, 375]);

  // The Task Board keeps the waiting task in Queued, with what it waits for.
  await page.goto('/tasks');
  const card = page.getByRole('article', { name: 'Specify requirements' });
  await expect(card).toContainText(WAITING);
  await accessibleEverywhere(page);

  // Agent Activity shows the deferred run as waiting.
  await page.goto('/activity');
  const recent = page.getByRole('region', { name: 'Recent runs', exact: true });
  // The run's status cell, not the Status filter's option of the same name (which comes first in the DOM).
  await expect(recent.getByRole('cell', { name: 'Waiting for usage window' }).first()).toBeVisible();
  await expect(recent).toContainText('Why it stopped:');
  await expect(recent.getByRole('link', { name: 'See usage' }).first()).toHaveAttribute('href', '/usage#subscriptions-heading');
  await accessibleEverywhere(page);

  // The overview's glance: runs today and one line per subscription.
  await page.goto('/');
  const panel = page.getByRole('region', { name: 'Agent execution' });
  await expect(panel).toContainText(/\d+ started \(UTC\)/);
  await expect(panel).toContainText(/Codex: limit reached, runs wait until/);
  await expect(panel).not.toContainText('$');

  // A Viewer sees usage by model and what the task waits for, never the windows (and never a 403).
  const { viewer, close } = await inviteViewer(page, browser);
  await viewer.goto('/usage');
  await expect(viewer.getByRole('heading', { level: 1, name: 'Usage' })).toBeVisible();
  await expect(viewer.getByText('Subscription windows are shown to owners and admins. Usage by model, agent and project is below.')).toBeVisible();
  await expect(viewer.getByRole('heading', { name: 'Subscriptions' })).toHaveCount(0);
  await expect(viewer.getByRole('table', { name: /^Usage by agent/ })).toContainText('Bea Analyst');
  await accessibleEverywhere(viewer);
  await viewer.goto('/projects');
  await viewer.getByRole('link', { name: 'Window test' }).click();
  const viewerTask = viewer.getByRole('article', { name: 'Specify requirements' });
  await expect(viewerTask).toContainText(WAITING);
  await expect(viewerTask.getByRole('link', { name: 'See usage' })).toHaveCount(0);
  await viewer.goto('/settings/plans');
  await expect(viewer.getByText('Only the owner can change plan approval.')).toBeVisible();
  await expect(viewer.getByRole('switch')).toHaveCount(0);
  await accessibleEverywhere(viewer);
  await close();
});
