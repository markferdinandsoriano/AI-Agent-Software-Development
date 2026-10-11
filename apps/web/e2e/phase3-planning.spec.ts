import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { E2E_ARTIFACT_STORE_DIR } from './artifact-store';
import {
  approveTechnicalPlan,
  expectAccessible,
  liveRegion,
  mainNav,
  registerEngineeringTeam,
  registerPlanningTeam,
  setReleasesEnabled,
  REVIEWS_OFF,
  setQualityPolicy,
  signUp,
  submitProject,
  uniqueEmail,
  waitForProjectToFinish,
} from './helpers';

// The full planning chain on the deterministic fake transport (2.5 s per call): CEO → BA → PM → Eng Lead.

/** Flips one byte of a stored artifact (same size), as a tampered or corrupted store would. */
function tamper(artifactId: string) {
  const relative = readdirSync(E2E_ARTIFACT_STORE_DIR, { recursive: true, encoding: 'utf8' }).find((entry) => entry.endsWith(`${artifactId}.json`));
  if (!relative) throw new Error(`No stored object for ${artifactId}`);
  const file = path.join(E2E_ARTIFACT_STORE_DIR, relative);
  const bytes = readFileSync(file);
  bytes[1] = bytes[1] === 0x22 ? 0x27 : 0x22;
  writeFileSync(file, bytes);
}

async function switchTheme(page: Page, theme: 'Light' | 'Dark') {
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitemradio', { name: theme }).click();
  await expect(page.locator('html')).toHaveClass(theme === 'Dark' ? /dark/ : /^(?!.*dark)/);
}

test('approving the plan runs the planning team; artifacts appear live, cross-link, download and show on Conversations', async ({ page }) => {
  test.setTimeout(240_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Planning Co' });

  // Empty states before any project.
  await mainNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Artifacts' })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Artifacts', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'No artifacts yet' })).toBeVisible();
  await expectAccessible(page);
  await mainNav(page).getByRole('link', { name: 'Agent Conversations', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Agent Conversations' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No handoffs yet' })).toBeVisible();
  await expectAccessible(page);

  await registerPlanningTeam(page);
  // Phase 6: releases off, so the project finishes when its pull requests merge (phase6-delivery covers releases).
  await setReleasesEnabled(page, false);
  await registerEngineeringTeam(page);
  await setQualityPolicy(page, REVIEWS_OFF);
  await page.goto('/projects/new');
  await expect(page.getByText('Chief Executive (CEO) will receive this brief.', { exact: false })).toBeVisible();
  await submitProject(page, { name: 'Spring plan', brief: 'Plan a booking app for spring.' });

  // The approval card: three planning tasks will run, in the merged order.
  await expect(page.getByRole('note').filter({ hasText: 'Plan waiting for approval' })).toBeVisible({ timeout: 30_000 });
  await page.goto('/approvals');
  const card = page.getByRole('article', { name: 'Plan for “Spring plan”' });
  await expect(card).toContainText('3 tasks will run when the plan is approved.');
  await expect(card).toContainText('After: “Specify requirements”, “Plan the backlog”');
  // Phase 5: the CEO delegates no security work any more (it comes from the technical plan).
  await expect(card).not.toContainText('Audit the release');
  await expect(card).toContainText('Planning tasks always run in this order: Business Analyst, then Product Manager, then Engineering Team Lead.');
  await expectAccessible(page);
  await card.getByRole('button', { name: 'Approve plan for “Spring plan”' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();

  // All three artifacts appear on /artifacts without a reload.
  await mainNav(page).getByRole('link', { name: 'Artifacts', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Artifacts' })).toBeVisible();
  const url = page.url();
  const table = page.getByRole('region', { name: 'Artifacts' });
  await expect(table.getByRole('row')).toHaveCount(4, { timeout: 60_000 });
  expect(page.url()).toBe(url);
  await expect(liveRegion(page)).toContainText('New technical plan: “Write the technical plan”.');
  await expect(table.getByRole('row').nth(1)).toContainText('Technical plan');
  await expect(table.getByRole('row').nth(1)).toContainText('Eli Lead');
  await expectAccessible(page);

  // The kind filter applies on change.
  await page.getByLabel('Kind').focus();
  await page.getByLabel('Kind').selectOption('backlog');
  await expect(table.getByRole('row')).toHaveCount(2);
  await expect(page.getByLabel('Kind')).toBeFocused();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(table.getByRole('row')).toHaveCount(4);

  // Requirements.
  await table.getByRole('link', { name: 'Specify requirements' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Specify requirements' })).toBeVisible();
  const requirementsUrl = page.url();
  await expect(page.getByRole('heading', { level: 2, name: 'User stories (2)' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Functional requirements', exact: true })).toContainText('The system stores each submitted brief.');
  await expect(page.getByText('The project brief and the CEO’s plan.')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Versions' })).toHaveCount(0);
  await expectAccessible(page);

  // Backlog, then a cross-reference into the requirements.
  await page.goto('/artifacts?kind=backlog');
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Plan the backlog' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Plan the backlog' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'EP-1 · Brief to status' })).toBeVisible();
  await expect(page.getByText('1 epic and 2 stories: 1 must, 1 should, 0 could, 0 won’t.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Requirements, version 1' })).toHaveAttribute('href', new URL(requirementsUrl).pathname);
  await expectAccessible(page);
  const story = page.locator('[id="ST-2"]');
  await story.getByRole('link', { name: 'NFR-1' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Specify requirements' })).toBeVisible();
  await expect(page).toHaveURL(/#NFR-1$/);
  await expect(page.locator('[id="NFR-1"]')).toBeFocused();

  // Technical plan: in-page dependency link, then Download Markdown with its header and file name.
  await page.goto('/artifacts?kind=technical_plan');
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Write the technical plan' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Write the technical plan' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Engineering tasks (5)' })).toBeVisible();
  const web = page.locator('[id="eng-web"]');
  await expect(web).not.toContainText('Phase 4');
  await web.getByRole('link', { name: '“Build the briefs API”' }).click();
  await expect(page.locator('[id="eng-api"]')).toBeFocused();
  await expectAccessible(page);

  const download = page.getByRole('link', { name: 'Download Markdown: Technical plan, version 1' });
  await expect(page.getByText('File: technical_plan-v1.md')).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(file.suggestedFilename()).toBe('technical_plan-v1.md');
  const response = await page.request.get((await download.getAttribute('href')) ?? '');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('text/markdown; charset=utf-8');
  expect(response.headers()['content-disposition']).toBe('attachment; filename="technical_plan-v1.md"');
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  expect(await response.text()).toContain('Build the briefs API');

  // Dark theme on each kind.
  await switchTheme(page, 'Dark');
  await expectAccessible(page);
  await page.goto(requirementsUrl);
  await expect(page.getByRole('heading', { level: 1, name: 'Specify requirements' })).toBeVisible();
  await expectAccessible(page);
  await page.goto('/artifacts');
  await expectAccessible(page);
  await switchTheme(page, 'Light');

  // Conversations: the ordered timeline with the engineering tasks in one group.
  await mainNav(page).getByRole('link', { name: 'Agent Conversations', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Spring plan' })).toBeVisible();
  const timeline = page.getByRole('list', { name: 'Handoffs for Spring plan' });
  // Owner → CEO, the CEO's three planning delegations (Phase 5: no security delegation) and the orchestrator's test plan.
  await expect(timeline.getByRole('article')).toHaveCount(5);
  await expect(timeline.getByRole('article', { name: 'Plan the tests' })).toBeVisible();
  await expect(timeline.getByRole('article').first()).toContainText('Olive Owner');
  const baEntry = timeline.getByRole('article', { name: 'Specify requirements' });
  await expect(baEntry.getByRole('link', { name: 'Requirements, version 1' })).toBeVisible();
  await expect(timeline.getByRole('article', { name: 'Write the technical plan' })).toContainText('Received:');
  await timeline.getByText('5 engineering tasks handed off').click();
  await expect(page.getByRole('list', { name: 'Engineering tasks from Eli Lead' }).getByRole('listitem')).toHaveCount(5);
  await expectAccessible(page);
  await switchTheme(page, 'Dark');
  await expectAccessible(page);
  await switchTheme(page, 'Light');

  // Project detail: engineering tasks grouped under the Eng Lead.
  await page.getByRole('link', { name: 'Open project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Spring plan' })).toBeVisible();
  // Phase 4: the engineering tasks wait for the technical plan; approve it so the project can finish.
  await approveTechnicalPlan(page, 'Spring plan');
  await waitForProjectToFinish(page);
  const engineering = page.getByRole('list', { name: 'Engineering tasks from Eli Lead' });
  await expect(engineering.getByRole('article')).toHaveCount(6);
  // The test plan runs first and has no estimate; QA tasks run now.
  await expect(engineering.getByRole('article').first()).toHaveAccessibleName('Plan the tests');
  await expect(engineering.getByRole('article', { name: 'Plan the tests' })).toContainText('Estimate: —');
  await expect(engineering.getByRole('article', { name: 'Test the release' })).toContainText('Merged into main.');
  await expect(page.getByRole('article', { name: 'Specify requirements' }).getByRole('link', { name: 'Requirements, version 1, for “Specify requirements”' })).toBeVisible();
  await expectAccessible(page);

  // Task Board role filter: counts follow it (the test plan and the QA task are both QA work).
  await page.goto('/tasks');
  await expect(page.getByRole('heading', { level: 2, name: /^Blocked, 0 tasks$/ })).toBeVisible();
  await page.getByLabel('Role').selectOption('QA');
  await expect(page.getByRole('heading', { level: 2, name: /^Done, 2 tasks$/ })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Test the release' })).toContainText(/Merged as PR #\d+/);
  await expectAccessible(page);

  // A tampered document is never shown or offered for download.
  const requirementsId = new URL(requirementsUrl).pathname.split('/').pop() ?? '';
  tamper(requirementsId);
  await page.goto(requirementsUrl);
  await expect(page.getByRole('heading', { level: 1, name: 'This document can’t be shown' })).toBeVisible();
  await expect(page.getByRole('note')).toContainText('Its stored content didn’t match its fingerprint, or the file is missing');
  await expect(page.getByRole('link', { name: /^Download Markdown/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expectAccessible(page);
  await page.goto(`/api/artifacts/${requirementsId}/markdown`);
  await expect(page).toHaveURL(new RegExp(`/artifacts/${requirementsId}$`));
  await expect(page.getByText('The Markdown file couldn’t be downloaded. Try again.')).toBeVisible();
});
