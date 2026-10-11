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
  scrollsSideways,
  signUp,
  submitProject,
  switchTheme,
  uniqueEmail,
  waitForProjectToFinish,
} from './helpers';

// Phase 4 end to end on the fake transport, the fake sandbox and the local git provider: plan approval → technical
// plan approval → design spec → backend and frontend pull requests whose checks pass, merged in dependency order →
// Repositories and pull request pages, with a log download (AC-19).

/** Flips one byte of a stored check log (same size), as a tampered or corrupted store would. */
function tamperLog(checkRunId: string) {
  const relative = readdirSync(E2E_ARTIFACT_STORE_DIR, { recursive: true, encoding: 'utf8' }).find((entry) => entry.endsWith(`${checkRunId}.log`));
  if (!relative) throw new Error(`No stored log for ${checkRunId}`);
  const file = path.join(E2E_ARTIFACT_STORE_DIR, relative);
  const bytes = readFileSync(file);
  bytes[0] = bytes[0] === 0x41 ? 0x42 : 0x41;
  writeFileSync(file, bytes);
}

/** axe in both themes at the current viewport, back to light. */
async function accessibleInBothThemes(page: Page) {
  await expectAccessible(page);
  await switchTheme(page, 'Dark');
  await expectAccessible(page);
  await switchTheme(page, 'Light');
}

test('technical-plan approval runs design, backend and frontend; pull requests merge in order and show on Repositories and the pull request page', async ({ page }) => {
  test.setTimeout(300_000);
  await signUp(page, { name: 'Olive Owner', email: uniqueEmail('owner'), company: 'Engineering Co' });

  // Repositories is a live section now, with an empty state before any project.
  await mainNav(page).getByRole('link', { name: 'Repositories', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Repositories' })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Repositories', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'No repositories yet' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to Approvals' })).toHaveAttribute('href', '/approvals');
  await expectAccessible(page);

  await registerPlanningTeam(page);
  await registerEngineeringTeam(page);
  await page.goto('/projects/new');
  await expect(page.getByText('Chief Executive (CEO) will receive this brief.', { exact: false })).toBeVisible();
  await submitProject(page, { name: 'Booking app', brief: 'Build a booking app: submit a brief, follow task status.' });

  // The CEO's plan: Security now runs in Phase 5, and UI/UX, frontend and backend come only from the technical plan.
  await expect(page.getByRole('note').filter({ hasText: 'Plan waiting for approval' })).toBeVisible({ timeout: 30_000 });
  await page.goto('/approvals');
  const plan = page.getByRole('article', { name: 'Plan for “Booking app”' });
  await expect(plan).toContainText('Project plan');
  await expect(plan).toContainText('Audit the release · Security Engineer · runs in Phase 5');
  await plan.getByRole('button', { name: 'Approve plan for “Booking app”' }).click();
  await expect(page.getByRole('heading', { name: 'Waiting for a decision' })).toBeFocused();

  // The technical plan waits on Approvals, with what runs, what doesn't, what happens next and the cost.
  const technical = page.getByRole('article', { name: 'Technical plan for “Booking app”' });
  await expect(technical).toBeVisible({ timeout: 60_000 });
  await expect(liveRegion(page)).toContainText('New technical plan waiting for approval: “Booking app”.');
  await expect(technical).toContainText('Technical plan');
  await expect(technical).toContainText('by Eli Lead (Engineering Team Lead)');
  await expect(technical).toContainText('3 tasks will run when the technical plan is approved: 1 UI/UX, 1 frontend and 1 backend.');
  await expect(technical).toContainText('Build the web pages· Frontend Developer· Fern Frontend· Estimate: M');
  await expect(technical).toContainText('After: “Design the brief and status pages”, “Build the briefs API”');
  await expect(technical.getByText('2 tasks won’t run now')).toBeVisible();
  await expect(technical.getByRole('heading', { name: 'What happens next' })).toBeVisible();
  await expect(technical).toContainText('No person reviews the code first; security and QA review arrive in Phase 5.');
  await expect(technical).toContainText('Approving starts paid runs for the UI/UX, frontend and backend agents.');
  await accessibleInBothThemes(page);

  // Decide it on the project page instead: the same card, one heading level higher, focus to Tasks afterwards.
  await technical.getByRole('link', { name: 'Booking app' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Booking app' })).toBeVisible();
  const projectUrl = page.url();
  const engineering = page.getByRole('list', { name: 'Engineering tasks from Eli Lead' });
  await expect(engineering.getByRole('article', { name: 'Build the web pages' })).toContainText('Waiting for the technical plan to be approved.');
  await expect(page.getByRole('article', { name: 'Technical plan for “Booking app”' }).getByRole('heading', { level: 2 })).toBeVisible();
  await expectAccessible(page);
  await approveTechnicalPlan(page, 'Booking app');

  // The repository appears on Repositories without a reload while the engineering tasks run.
  await mainNav(page).getByRole('link', { name: 'Repositories', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Repositories' })).toBeVisible();
  const repositories = page.getByRole('region', { name: 'Repositories' });
  const repositoriesUrl = page.url();
  await expect(repositories.getByRole('row')).toHaveCount(2, { timeout: 60_000 });
  expect(page.url()).toBe(repositoriesUrl);

  // The project finishes once both pull requests merged (web after api and the design spec).
  await page.goto(projectUrl);
  await waitForProjectToFinish(page);
  const outcome = page.getByRole('note').filter({ hasText: 'Completed. 2 pull requests merged into main.' });
  await expect(outcome).toBeVisible();
  await expect(outcome).toContainText('waiting for roles that run in Phase 5');
  await expect(outcome.getByRole('link', { name: 'Open the repository' })).toBeVisible();
  await expect(page.getByText(/Phase 4/)).toHaveCount(0);
  const web = engineering.getByRole('article', { name: 'Build the web pages' });
  await expect(web).toContainText('Merged into main.');
  await expect(web).toContainText('Branch: task/web-1');
  await expect(web).toContainText('Checks passed');
  await expect(web).toContainText('Merge: Merged');
  const api = engineering.getByRole('article', { name: 'Build the briefs API' });
  await expect(api).toContainText('Merge: Merged');
  const design = engineering.getByRole('article', { name: 'Design the brief and status pages' });
  await expect(design.getByRole('link', { name: 'Design spec, version 1, for “Design the brief and status pages”' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Repository', exact: true })).toBeVisible();
  await expectAccessible(page);
  const webPullRequest = web.getByRole('link', { name: /^Pull request #\d+ for “Build the web pages”$/ });
  const webPullRequestHref = (await webPullRequest.getAttribute('href')) ?? '';

  // The design spec and both code changes are on Artifacts.
  await page.goto('/artifacts?kind=design_spec');
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Design the brief and status pages' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Screens (2)' })).toBeVisible();
  await expect(page.getByText('Written by an AI agent and checked only for format and for story ids that exist in the backlog.', { exact: false })).toBeVisible();
  await page.locator('[id="SC-2"]').getByRole('link', { name: 'Status label' }).click();
  await expect(page.locator('[id="component-0"]')).toBeFocused();
  await expectAccessible(page);
  await page.goto('/artifacts?kind=code_change');
  await expect(page.getByRole('region', { name: 'Artifacts' }).getByRole('row')).toHaveCount(3);
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Build the web pages' }).click();
  await expect(page.getByRole('heading', { level: 2, name: /^Files changed \(\d+\)$/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /^#\d+ in / })).toBeVisible();
  await expectAccessible(page);

  // Repositories: one repository with two merged pull requests.
  await mainNav(page).getByRole('link', { name: 'Repositories', exact: true }).click();
  const row = page.getByRole('region', { name: 'Repositories' }).getByRole('row').nth(1);
  await expect(row).toContainText('Ready');
  await expect(row).toContainText('0 open · 2 merged');
  await expect(row).toContainText('Local');
  await accessibleInBothThemes(page);
  await row.getByRole('link').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Pull requests (2)' })).toBeVisible();
  const prs = page.getByRole('region', { name: 'Pull requests' });
  await expect(prs.getByRole('row')).toHaveCount(3);
  await expect(prs.getByRole('row').nth(1)).toContainText('Merged');
  await expect(page.getByRole('heading', { level: 2, name: 'Branches (3)' })).toBeVisible();
  await expect(page.getByText('Default branch', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Open on GitHub/ })).toHaveCount(0);
  await expect(mainNav(page).getByRole('link', { name: 'Repositories', exact: true })).toHaveAttribute('aria-current', 'page');
  await accessibleInBothThemes(page);

  // The pull request page: merged, three passed checks with log downloads, files changed, then the agent's account.
  await page.goto(webPullRequestHref);
  await expect(page.getByRole('heading', { level: 1, name: 'Build the web pages' })).toBeVisible();
  await expect(mainNav(page).getByRole('link', { name: 'Repositories', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('Status:').locator('..')).toContainText('Status: Merged. Merged into main');
  const steps = page.getByRole('list', { name: 'Steps to merge' });
  await expect(steps.getByRole('listitem')).toHaveText([
    'Checks pass on the branch — Done',
    'Tasks it depends on are merged — Done',
    'Branch is up to date with main — Done',
    'Merged into main — Done',
  ]);
  const current = page.getByRole('region', { name: /^Checks on commit [0-9a-f]{7}$/ }).first();
  await expect(current.getByRole('row')).toHaveCount(4);
  await expect(current.getByRole('cell', { name: 'Passed', exact: true })).toHaveCount(3);
  const download = current.getByRole('link', { name: /^Download log: Install, passed, commit [0-9a-f]{7}$/ });
  const [file] = await Promise.all([page.waitForEvent('download'), download.click()]);
  expect(file.suggestedFilename()).toMatch(/^pr-\d+-install-[0-9a-f]{8}\.log$/);
  const href = (await download.getAttribute('href')) ?? '';
  const response = await page.request.get(href);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toBe('text/plain; charset=utf-8');
  expect(response.headers()['content-disposition']).toMatch(/^attachment; filename="pr-\d+-install-[0-9a-f]{8}\.log"$/);
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
  await expect(page.getByRole('heading', { level: 2, name: /^Files changed \(2\)$/ })).toBeVisible();
  await expect(page.getByText('Counted by the system from the commit, not reported by the agent.', { exact: false })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Files changed', exact: true })).toContainText('web/src/Feature');
  await expect(page.getByRole('heading', { level: 2, name: 'Agent’s summary' })).toBeVisible();
  await expect(page.getByText(/^Written by the Frontend Developer agent\. The files changed and check results above are recorded by the system;/)).toBeVisible();
  await accessibleInBothThemes(page);

  // A log that fails its integrity check isn't served: the page says so in a notice.
  const pullRequestPath = new URL(page.url()).pathname;
  const checkRunId = new URL(href, 'http://localhost').pathname.split('/')[3] ?? '';
  tamperLog(checkRunId);
  await page.goto(href);
  // The notice toast reads `?notice=log-unavailable` and then removes it from the address.
  await expect(page).toHaveURL(new RegExp(`${pullRequestPath}(\\?notice=log-unavailable)?$`));
  await expect(page.getByText('This log failed its integrity check or is missing, so it isn’t offered for download. Other logs aren’t affected.')).toBeVisible();
  // Another organization's or a missing log returns to the pull request without a notice.
  await page.goto(`/api/check-runs/0190a000-0000-7000-8000-000000000000/log?pr=${pullRequestPath.split('/').pop()}`);
  await expect(page).toHaveURL(new RegExp(`${pullRequestPath}$`));

  // A missing pull request or repository is "not found", never another organization's data.
  await page.goto('/pull-requests/0190a000-0000-7000-8000-000000000000');
  await expect(page.getByRole('heading', { level: 1, name: 'Pull request not found' })).toBeVisible();
  await page.goto('/repositories/0190a000-0000-7000-8000-000000000000');
  await expect(page.getByRole('heading', { level: 1, name: 'Repository not found' })).toBeVisible();

  // Phone and tablet widths: the pull request page never scrolls sideways, and stays accessible.
  await page.goto(webPullRequestHref);
  for (const width of [320, 375, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('heading', { level: 1, name: 'Build the web pages' })).toBeVisible();
    expect(await scrollsSideways(page), `no horizontal scroll at ${width}px`).toBe(false);
    await expectAccessible(page);
  }
  await switchTheme(page, 'Dark');
  await page.setViewportSize({ width: 320, height: 900 });
  await expectAccessible(page);
  await switchTheme(page, 'Light');
  await page.setViewportSize({ width: 1280, height: 800 });
});
