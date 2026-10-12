# GitHub Repository Connection — UX Specification

**Date:** 2026-10-11
**Branch:** `feat/github-repository-connection` (stack parent and `REVIEW_BASE` `feat/phase6-autonomous-delivery`)
**Author stage:** `ux-ui-agent`. This spec covers behaviour only. Component internals and where state lives are the frontend-agent's call unless a rule below decides them.
**Inputs:** design spec `docs/superpowers/specs/2026-10-11-github-repository-connection-design.md`; ADR 0020; requirements analysis `docs/superpowers/analysis/2026-10-11-github-repository-connection-analysis.md`. Its ux-ui-agent brief (§19) is the primary brief, and its corrections **C-1 to C-36 override the design spec** where they differ. The ones that shape this UI: roles are Owner, Admin and Viewer only (C-2); only `github_pat_` tokens (C-13); `failureDetail = link_incompatible` plus `incompatibleReason` (C-6); a protected branch that AI Company didn't protect is refused (C-23); linked repositories get no releases (C-20); "Check again" and "Remove link" on a failed link (C-30, A-5); a failed retarget keeps the old target (C-29, A-2); the two branch lists are named differently (C-28); `baseBranch` on pull requests (C-27); the token is never echoed into form state (C-25); 30 s web timeouts (C-26). Also assumptions A-1 to A-17 and REQ-1 to REQ-60, plus the Phase 4 and Phase 6 UX specs, which this spec extends rather than replaces.
**Accessibility target:** WCAG 2.2 AA (`docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113`). Targets are at least 24×24 px (SC 2.5.8).
**Decision mode:** the owner asked for autonomous delivery. Where the inputs leave room, this spec decides and records the decision as **G-n** (§17). Nothing here is blocked.
**Contract status:** the backend is landing the contract in `packages/shared` at the same time. Field names follow REQ-1, REQ-12, REQ-13, REQ-21, REQ-39 to REQ-41. Fields the UI wants that the analysis doesn't define are marked **(contract?)**. Each has a fallback, and §17.3 lists them all. The frontend never invents a shape.

---

## 0. Global rules

Phase 4 UX §0 and Phase 6 UX §0 apply in full. These rules add to them.

1. **GitHub data is text.** Owner logins, repository names (`owner/name`), branch names and SHAs are React text nodes in `MONO` (`font-mono text-xs [overflow-wrap:anywhere]`). They are never linkified from text and never rendered as HTML. A 200-character branch name wraps at 320 px.
2. **Two owners, two words.** The member role is "Owner". The GitHub account is always **"GitHub owner"** in labels and "{login}" in sentences, and never "owner" alone (glossary, analysis §16).
3. **One name for the branch agents use.** **"Target branch"** is the noun everywhere. **"Set as agent base"** is the action (decided in the brief). "Default branch" means GitHub's default branch and is display only. Where the page knows the target, copy names it (`aico/todo-app`, `main`). Where it doesn't, copy says "the target branch". No user-facing copy says `main` unless it is the actual branch name (§13).
4. **The token is write-only.** It appears in exactly one input type (`type="password"`), is never prefilled, is never in action state, a URL or a toast, and the field is empty after **every** submit, successful or not (C-25). Owners and Admins see only `•••• {last4}` and the expiry. Viewers see neither (REQ-1).
5. **External GitHub links** (owner page, token page): visible text first, `ExternalLink` icon `aria-hidden`, sr-only " (opens in a new tab)", `target="_blank" rel="noopener noreferrer"`. URLs are built from the API's `ownerLogin` only as `https://github.com/{encodeURIComponent(login)}`, or they are the fixed token page `https://github.com/settings/personal-access-tokens/new`. The existing `OpenOnGitHub` and `isGitHubUrl` (`components/repositories/parts.tsx`) are used for repositories.
6. **Role-aware** (Phase 6 §0.5, V-1):
   - **Owner and Admin:** everything in this spec. The Owner and Admin columns are identical: no action here is owner-only.
   - **Viewer:** reads connection status (GitHub owner, type, status, status reason, last check), repositories, origins, target branches and the GitHub branches list. Sees no form, button or dialog, and never sees `last4` or the expiry.
   - **Role-based absence:** controls are hidden. One sentence says who can act, where a missing control would confuse.
   - **State-based absence:** a control the role may use but the state forbids is replaced by a plain line naming the action and the reason, for example "Set as agent base: not available while an agent pull request is open." It is not rendered as a disabled button.
   - The API stays the authority. Every 4xx in this feature has copy (§14).
7. **Every data view** handles loading, empty, populated, error with "Try again", API unreachable, **GitHub unavailable**, **GitHub timeout**, not found or other organization (404, never revealing existence), and live update where a scope exists.
8. **GitHub-backed calls** (connect, verify, repository list, branch lists, link, create branch, set target, check again) use `timeoutMs: 30_000` (REQ-53). A timed-out read says "GitHub didn't answer in time. Nothing changed." and offers "Try again". A timed-out write says the outcome is unknown: "GitHub didn't answer in time, so we don't know whether {it was saved\|the branch was created\|…}. Reload the page to see the current state." plus a "Reload" button. The web request layer must tell a timeout apart from an unreachable API (§17.3 item 10).
9. **Nothing simulated.** No spinners standing in for state, no progress bars, no "usually takes N seconds". A repository being checked says what is being checked. A connection's health is only what the last check recorded, plus the expiry date compared at render time.
10. **No live event for the connection** (A-15). Settings → Integrations and the connection banners reflect the state at page load. Repository status changes are live through the existing `repositories` and `repository` scopes.
11. **Breakpoints and themes** follow Phase 2B §0.7–0.8. No new token, colour, shadow, gradient, icon set or motion. Axe runs (REQ-51, AC-52) on `/settings/integrations` (not connected as Admin, connected as Admin, invalid, Viewer), on `/repositories` with the link dialog open (each step state), and on `/repositories/[id]` (linked: checking, ready with the GitHub branches section, failed, and with the New branch and Set as agent base dialogs open), at 320 px, 375 px, tablet and desktop, in light and dark.
12. **Live refreshes never disturb the reader.** Focus, scroll, an open dialog, a typed branch name, a chosen repository, the repository filter text and loaded "Load more" pages all survive a refresh. Stable keys: repository id, GitHub repository id, branch name.

---

## 1. Vocabulary

### 1.1 Connection status (`GET /github/connection`)
| Condition (first match) | Status word | Badge variant | Short reason (used in banners and announcements) |
|---|---|---|---|
| `connected: false` | Not connected | `outline` | — |
| `status = invalid`, `statusDetail = token_rejected` | Not working | `destructive` | "GitHub rejected the token" |
| `invalid`, `owner_not_found` | Not working | `destructive` | "GitHub no longer finds {login}" |
| `invalid`, `permission_missing:<p>` | Not working | `destructive` | "the token lacks the {Permission} permission" |
| `invalid`, `key_unavailable` | Not working | `destructive` | "the stored token can't be read" |
| `invalid`, other or null | Not working | `destructive` | "the last check failed" |
| `active`, `tokenExpiresAt ≤ now` (Owner/Admin only: they have the date) | Expired | `destructive` | "the token expired on {date}" |
| `active`, `tokenExpiresAt − now ≤ 14 days` | Connected, plus a second badge **"Expires in {n} {day\|days}"** (`warning`; "Expires today" when n = 0) | `success` | — |
| `active` | Connected | `success` | — |

Permission words: `administration` Administration · `contents` Contents · `pull_requests` Pull requests · `statuses` Commit statuses. "{n} days" uses whole days, `floor((expiresAt − now) / 1 day)`, computed on the server at render time from UTC instants (analysis §3, data analyst). Dates use the existing `formatDateTime` (`… UTC`).

### 1.2 Owner type
`ownerType` `Organization` reads "GitHub organization". `User` reads "Personal GitHub account".

### 1.3 Repository origin (`Repository.origin`)
| Value | Table word | About sentence |
|---|---|---|
| `created` | Created | "Created by AI Company from the project template (version {templateVersion})." |
| `linked` | Linked | "An existing GitHub repository an owner or admin linked to this project." |
| unknown | the raw value | none |

The origin is plain text, not a badge, so the provider badge stays the only badge in the column group (§3.3).

### 1.4 Repository status, extended (`status` × `origin` × `pendingTargetBranch`)
The existing Phase 4 §1.1 badges stay for created repositories. Linked repositories and retargets get specific words, so "Setting up" never claims a template is being copied.

| Condition | Badge | Variant |
|---|---|---|
| `provisioning`, `pendingTargetBranch` set | Switching branch | `outline` |
| `provisioning`, `origin linked` | Checking | `outline` |
| `provisioning`, `origin created` | Setting up | `outline` |
| `ready` | Ready | `success` |
| `failed`, `origin linked` | Check failed | `destructive` |
| `failed`, `origin created` | Setup failed | `destructive` |

### 1.5 Link incompatibility (`incompatibleReason`, with `failureDetail = link_incompatible`)
"{target}" is the target branch name in `MONO`.

| Value | Sentence | Short (announcements, runs) |
|---|---|---|
| `no_package_json` | "There's no `package.json` at the root of {target}. AI Company works only with npm projects." | "no package.json" |
| `package_json_invalid` | "The `package.json` at the root of {target} isn't valid JSON, or is larger than 1 MB." | "package.json can't be read" |
| `no_lockfile` | "There's no `package-lock.json` at the root of {target}. Run `npm install`, commit the lockfile, then check again." | "no package-lock.json" |
| `not_npm` | "The repository uses pnpm or Yarn: it has their lockfile but no `package-lock.json`. AI Company installs with npm only." | "uses pnpm or Yarn" |
| `missing_script_build` | "`package.json` has no `build` script. An agent's change must build before it merges." | "no build script" |
| `missing_script_test` | "`package.json` has no `test` script. An agent's change must pass its tests before it merges." | "no test script" |
| null or unknown | "The repository didn't pass the compatibility check." | "check failed" |

### 1.6 Repository failure details (extends `repositoryFailureText`, `lib/repositories/format.ts:336`)
These are used in the repository status note (§6.2) and replace today's copy, which assumes a process-wide worker token and `main`.

| `failureDetail` | Sentence |
|---|---|
| `link_incompatible` | §1.5 sentence |
| `branch_protection_unavailable` | linked: "GitHub wouldn't protect {target}, so agents can't use it: without protection, {target} could change without passing checks. Private repositories on GitHub Free can't have protected branches. Make the repository public or move to a paid plan, then check again." · created: "GitHub wouldn't protect {target} on the new repository, so it wasn't used: without protection, {target} could change without passing checks. Use a public repository or a plan that supports protected branches." |
| `target_branch_missing` | "{target} no longer exists on GitHub. Create it again under GitHub branches below, then check again, or remove the link." |
| `provider_not_found` | "GitHub no longer finds this repository under {githubOwner}. It was deleted or moved to another owner, or the token can't reach it." |
| `provider_refused` | "GitHub refused access to this repository. The token may not include it (“Only select repositories”), or it lacks a permission." |
| `github_not_connected` | "GitHub isn't connected for {githubOwner}, so AI Company can't reach this repository." |
| `github_connection_invalid` | "The GitHub connection isn't working: {§1.1 short reason}." |
| `github_permission_missing` | "The token lacks a permission this repository needs{: {Permission}}." |
| `provider_unavailable` | "GitHub didn't respond or asked to slow down." |
| others | the existing Phase 4 §9.3 text |

### 1.7 Run failure details (extends `engineeringFailureText`, `lib/projects/format.ts:141`)
Owner/Admin get the next step. Viewers end at "Nothing was pushed." (Phase 6 §1.11 pattern). None of these retry automatically (C-21), so no "it retries" tail.

| `failureDetail` | "Why it failed:" text |
|---|---|
| `github_not_connected` | "GitHub isn't connected for {githubOwner\|this repository's GitHub owner}, so the agent couldn't reach the repository. Nothing was pushed." + manage: " Connect GitHub in Settings → Integrations, then retry the task." (link "Settings → Integrations" → `/settings/integrations`) |
| `github_connection_invalid` | "The GitHub connection stopped working ({§1.1 short reason}), so the run stopped. Nothing was pushed." + manage: " Fix the connection in Settings → Integrations, then retry the task." |
| `github_permission_missing` | "GitHub refused because the token lacks the {Permission\|a required} permission. Nothing was pushed." + manage: " Add it to the token on GitHub, choose Verify again in Settings → Integrations, then retry the task." |
| `target_branch_missing` | "The target branch {target} no longer exists on GitHub, so the agent had nothing to start from. Nothing was pushed." + manage: " On the repository page, set another branch as the agent base or create {target} again, then retry the task." (link "repository page" → `/repositories/{id}#github-branches-heading`) |
| `link_incompatible` | "The linked repository didn't pass its check ({§1.5 short}), so no agent can work in it. Nothing was pushed." + manage: " Fix it on GitHub and choose Check again on the repository page, or remove the link; then retry the task." |
| `provider_refused` + reason `branch_exists` **(contract?)** | "A branch named {branch} already exists in the repository and this run didn't create it, so the agent's work wasn't pushed over it. Nothing was overwritten." + manage: " Rename or delete that branch on GitHub, then retry the task." |
| `provider_refused` (other) | replaces today's "An operator must fix the worker's GitHub token": "GitHub refused access to this repository: the token may not include it, or it lacks a permission. Nothing was pushed." + manage: " Check the connection in Settings → Integrations, then retry the task." |
| `provider_not_found` | "GitHub couldn't find this repository under {githubOwner}: it may have been deleted or moved, or the token can't reach it." |
| `branch_protection_unavailable` | §1.6 created sentence + " Start a new project, or link a repository whose target branch can be protected." |

Fallback when `provider_refused` has no reason field: the "(other)" text.

### 1.8 Release block for linked repositories (C-20, A-4, REQ-33)
| Where | Copy |
|---|---|
| Release task `blocked`, `blockedReason = release_needs_template_repository` (project page release block status line) | "Not released: releases and staging and production environments need a repository created from the project template, and this project's repository was linked. The project finished when its pull requests merged." |
| Task Board short label | "Release not available (linked repository)" |
| No-release panel (§11.3 of Phase 6) when `project.repository.origin = linked` | "This project's repository was linked, and releases aren't available for linked repositories yet, so nothing from it runs on staging or production." No "Create release" button for any role. |
| 409 `linked_repository` (§14) | "Releases aren't available for linked repositories yet." |
| Repository About (§6.3) | "Releases": "Not available for linked repositories yet." |

`release_needs_template_repository` is in `LATER_PHASE_BLOCKED_REASONS`, so the project's outcome note treats it as complete. The completed note adds one sentence when it applies: "Its repository was linked, so it has no release."

---

## 2. Navigation and live subscriptions

- **No new nav item.** GitHub lives in Settings → Integrations and on the Repositories pages.
- **Settings tabs** (`components/settings/settings-tabs.tsx`): add **"Integrations"** (`/settings/integrations`, `manageOnly: false`) **last**, after Scheduling. The tab name is decided in the brief.
- **Settings layout description** becomes: "People, access, the quality and release policies, scheduling, the GitHub connection, and the record of every change."
- **Live** (extends Phase 4 §2.1):

| Page | Refreshes on |
|---|---|
| `/repositories` | unchanged: `repository.status` (now also fired by link, check-again and retarget transitions), `pull_request.*`; `resync` |
| `/repositories/[id]` | unchanged scope `repository` for this id. A refresh re-renders About, the status note and the Agent branches list. The **GitHub branches** section is not refetched on live events (it reads GitHub, REQ-60). It refetches only after this page's own branch actions and on "Try again". |
| `/settings/integrations` | none (A-15) |
| Project detail | unchanged (a `repository.status` event with this `projectId` refreshes the repository section, §9) |

---

## 3. Repositories page (`/repositories`; REQ-46, AC-49)

### 3.1 Structure (DOM order = visual order)
1. Live region.
2. `PageHeader` h1 **"Repositories"**. Description: "One repository per project. Agents' changes reach its target branch only through pull requests whose checks passed." **Actions** (§3.2).
3. Live line.
4. **Connection banner** (§3.4), when one applies.
5. `Card` with the table (§3.3), or the empty state (§3.5).
6. Pagination: unchanged.

The connection is read with `GET /github/connection` in parallel with the list. If that call fails, the header action and banner are omitted and the page still renders: the list doesn't depend on it.

### 3.2 Header actions
| Viewer state | Action |
|---|---|
| Owner/Admin, connection `active` (and not expired) | `Button` (default variant, the page's one primary action) **"Link repository…"** → link dialog (§4) |
| Owner/Admin, not connected | `Button variant="outline" asChild` **"Connect GitHub"** → `/settings/integrations` |
| Owner/Admin, `invalid` or expired | none in the header: the banner carries "Fix the connection" (one path, G-1) |
| Viewer | none |

The connection-call error case is covered in §3.1.

### 3.3 Table (extends Phase 4 §3.2)
| Column | Content | Phone `< 640` | Tablet `640–1023` | Desktop |
|---|---|---|---|---|
| Repository (`TableRowHeader`) | link, `name` mono (unchanged) | stays; line 2 (muted): "{Project} · {Provider} · {Origin}"; line 3: "Target: " + target mono | stays; line 2 "{Project}" | stays |
| Status | §1.4 badge | stays | stays | stays |
| Project | text | hidden | hidden | shown |
| Provider | badge (unchanged) | hidden | shown | shown |
| **Origin** (new) | §1.3 word | hidden | shown | shown |
| **Target branch** (new) | target mono. While switching: target, then a muted line "Switching to {pendingTargetBranch}". | hidden (line 3) | shown | shown |
| Pull requests | unchanged | hidden | hidden | shown |
| Created | unchanged | hidden | hidden | shown |

Local repositories show "Local" provider, "Created" origin and target `main` (C-9: always `main`).

### 3.4 Connection banner
`Alert role="note"` (page content at load, not a status change: Phase 6 V-31), after the live line, at most one at a time. First match wins:

| Condition | Variant, title | Body |
|---|---|---|
| connection `invalid` | `destructive`, **"The GitHub connection isn't working"** | "{§1.1 short reason, sentence case}. Agents can't work on {login}'s repositories, and new repositories can't be created there, until it's fixed." + manage: link **"Fix the connection"** → `/settings/integrations#github-heading`; Viewer: " An owner or admin can fix it in Settings → Integrations." |
| Owner/Admin, `active` but expired | `destructive`, **"The GitHub token has expired"** | "It expired on {date}, so GitHub will reject it. Replace it to keep agents working on {login}'s repositories." + link **"Replace the token"** → `/settings/integrations#github-heading` |
| Owner/Admin, expires in ≤ 14 days | `warning`, **"The GitHub token expires in {n} {day\|days}"** | "Replace it before {date} so agents keep working on {login}'s repositories." + link **"Replace the token"** |

No banner for "not connected". A page with only local repositories is normal operation. GitHub repositories without a connection may still work through the deprecated server configuration, which the UI can't see (G-2). Runs that fail say why (§1.7), and Integrations shows the gap (§7.5).

### 3.5 Empty state (no repositories at all)
| Viewer state | `EmptyState` title **"No repositories yet"**, description | Actions |
|---|---|---|
| Owner/Admin, connected active | "Link an existing GitHub repository to a project, or let AI Company create one under {login}: a project's repository is created when its first engineering task starts, after you approve its technical plan." | **"Link repository…"** (default variant) · **"Go to Approvals"** (outline) |
| Owner/Admin, not connected | "AI Company creates a project's repository on its worker's machine when the first engineering task starts, after you approve the technical plan. Connect GitHub to keep repositories in your GitHub account or to link one you already have." | **"Go to Approvals"** (default) · **"Connect GitHub"** (outline) |
| Owner/Admin, invalid or expired | as "connected", minus "Link repository…", plus the §3.4 banner above | **"Go to Approvals"** |
| Viewer | "A repository is created when a project's first engineering task starts, or an owner or admin links an existing GitHub repository." | none |

"First frontend or backend task" becomes "first engineering task", because Security and QA tasks also code (C-5).

### 3.6 Announcements (extends Phase 4 §3.4)
- New row with `origin linked`: **"{name} linked to “{project}”. Checking it now."**
- `provisioning → ready` (linked): **"{name} for “{project}” is ready."**
- `provisioning → failed` (linked): **"{name} for “{project}” didn't pass its check: {§1.5 short\|§1.6 first clause}."**
- Retarget finished: **"{name}: agents now work against {target}."** or **"{name}: the target branch stayed {target}."**
- Cap: 3 sentences, then "{n} more repositories changed." (unchanged).

---

## 4. Link repository dialog (REQ-14, REQ-15, REQ-47, REQ-54; AC-17–AC-21, AC-49, AC-54)

### 4.1 Where it opens
- `/repositories`: the header action and the empty-state action. The project is chosen in the dialog.
- Project page, Repository section (§9): **"Link a GitHub repository…"**, with the project fixed.
- After success it navigates to the repository page (§4.8), so it is never opened twice for the same project.

### 4.2 Shell
`@aico/ui` `Dialog` + `DialogContent` with the wider `sm:max-w-2xl` (a layout width, not a token; the repository list needs room for `owner/name`). One `ActionForm`, one submit. It is not a multi-step wizard: the three choices depend on each other and fit one screen, and a wizard would hide the target-branch consequences until the end (G-3).

- **Title:** "Link a GitHub repository"
- **Description:** "Agents will work in this repository instead of a new one made from the project template. Once linked, the repository stays with the project; a link can be removed only while its check is failing."
- Line under the description: "Fields marked * are required."

### 4.3 Fields, in order

**1. Project** \* (`Select` native, label above)
- Options from `GET /github/linkable-projects`, newest first, the first option "Choose a project" (empty value). Each option shows the project name. Paused projects add " (paused)".
- Hint: "Open projects without a repository whose engineering work hasn't started."
- Opened from a project page: the select is replaced by static text **"Project: {name}"** plus a hidden input.
- **No linkable project:** the whole form is replaced by one paragraph and the footer keeps only "Close": "No project can be linked right now. A repository can be linked only to an active or paused project that has no repository and whose engineering work hasn't started. Link one before you approve a project's technical plan." + link "New project" → `/projects/new`.
- Changing the project re-derives the proposed branch name (field 3a) **only if the user hasn't edited it** (no surprise overwrite).

**2. Repository** \* (`fieldset`, legend **"Repository on {login}"**)
- **Filter** (`Input type="search"`, label **"Filter loaded repositories"**, `autocomplete="off"`, `spellcheck="false"`). Hint (live count, `aria-describedby`): "{n} {repository\|repositories} loaded." It filters case-insensitively on `fullName` while typing, with no request (A-12).
- **List:** a native radio group (`role` from `fieldset`, one `input type="radio" name="githubRepositoryId"` per item). Each label is `fullName` (mono) and a muted line "{Private\|Public} · default branch {defaultBranch}". A repository already linked in this organization is shown with its radio `disabled` and the visible muted line "Linked to {project name\|another project}" **(contract?** `linkedProject {id, name}`; fallback "Linked to another project"**)**. The reason is part of the label, so it is read, not hidden in a tooltip. Order: GitHub's (most recently pushed first, as returned).
- From `sm`, the list sits in a `max-h-72 overflow-y-auto` region (`role="group"` is the fieldset; the scroll region is not a tab stop because the radios inside are). On phones it has no inner scroll and the dialog scrolls (§10).
- **Load more:** `Button variant="outline" size="sm"` **"Load more repositories"** under the list while `nextCursor` exists and fewer than 10 pages are loaded. Pending text "Loading…" (the button keeps focus). After it loads, a polite announcement "{k} more loaded, {n} in total." At 10 pages: the button becomes the muted line "Showing the first {n} repositories. Filter them, or check that the token can reach the one you want."
- **States inside the fieldset:**

| State | Rendering |
|---|---|
| Loading (on open) | 3 skeleton rows `h-10` + sr-only status "Loading repositories from GitHub…" |
| None reachable | "The token can't reach any repository under {login}. If the token uses “Only select repositories”, add the repository on GitHub, then open this dialog again." + external link "Edit tokens on GitHub" → `https://github.com/settings/personal-access-tokens` |
| Filter matches nothing | "No loaded repository matches “{filter}”." + "Load more repositories" when more exist |
| Error / GitHub unavailable / timeout | inline `Alert variant="destructive"` with the §14 copy + `Button variant="outline" size="sm"` **"Try again"** (focus stays on it while it reloads) |
| `GITHUB_CONNECTION_INVALID` / `GITHUB_NOT_CONNECTED` | the whole form is replaced by "The GitHub connection {isn't working\|was removed}, so repositories can't be listed. Fix it in Settings → Integrations." + link; footer "Close" |

**3. Target branch** \* (`fieldset`, legend **"Branch agents work against"**)
- Hint under the legend (always visible, Shared Vision): "Agents branch from it, open pull requests against it and merge into it. AI Company protects it: every change to it, including your own, needs a pull request whose `aico/checks` status passed."
- Radio **(a) "Create a new branch"** (selected by default; the label adds "(recommended)"). When selected, it shows:
  - `Input` **"New branch name"** \* (mono, `autocomplete="off"`, `spellcheck="false"`, `autocapitalize="none"`), prefilled `aico/{projectSlug}` (REQ-15, the shared `projectSlug`). It is editable, so a name collision is fixed in place (G-4).
  - Static line: "Created from {defaultBranch}, the repository's default branch. {defaultBranch} itself stays as it is."
  - Before a repository is chosen: "Created from the repository's default branch."
- Radio **(b) "Use an existing branch"**. When selected, it shows:
  - `Select` **"Branch"** \*, options from **`GET /github/repositories/:githubRepositoryId/branches`** **(contract?**, §17.3 item 1). The first option is "Choose a branch". Each option reads "{name}", plus " (default branch)" where it applies, plus " — protected by AI Company" for platform-protected branches. A branch protected by other rules is a `disabled` option with the text "{name} — protected on GitHub by other rules, can't be used" (A-3, C-23) **(contract?** `protection`; fallback: protected branches stay selectable with the suffix " — protected on GitHub", and the API's 409 explains the refusal**)**.
  - "Load more branches" (outline, small) under the select while more exist (same 10-page cap).
  - Before a repository is chosen: the select is replaced by "Choose a repository first."
  - Loading: "Loading branches…" (sr status) and a skeleton `h-9`. Error: the inline alert with "Try again".
  - **Default-branch warning**, shown when the chosen branch `isDefault`: `Alert variant="warning"` (its default `role="status"`, so the warning is announced when it appears), title **"Agents will merge into your default branch"**: "AI Company will protect {name}: from now on, direct pushes to it are refused for everyone, including admins, and every change needs a pull request whose `aico/checks` passed. A new branch keeps {name} as it is." The submit stays enabled: this choice is allowed (A-3).
  - Any other existing branch shows the muted line: "AI Company will protect {name}. Pushes to it will need a pull request whose `aico/checks` passed."
- The radios use arrow keys within the group. Switching radios keeps both sub-fields' values (G-5).

**4. What happens** (static `section`, h3 **"What happens when you link"**, `dl`, placed **before** the footer so it is read before submitting; Governors: Action Plan)
| Term | Description |
|---|---|
| Now | "{(a): The branch {name} is created on GitHub from {defaultBranch}. }The repository is linked to “{project}”." |
| Then | "AI Company checks that it's an npm project it can build (`package.json` with `build` and `test` scripts, and a `package-lock.json`) and protects {branch}. The repository page shows the result; engineering tasks wait until it passes." |
| Agents | "They push only their own `task/…` branches and change {branch} only through pull requests. They never push to your other branches, and never overwrite a branch they didn't create." |
| Your GitHub Actions | "Workflows in this repository run on agents' branches with the repository's secrets. Agents can't change workflow files, but a workflow can run scripts they edit. Remove secrets the workflows don't need." |
| Releases | "Linked repositories don't get releases or staging and production environments yet. The project finishes when its pull requests merge." |

Placeholders that aren't chosen yet read "the chosen branch" / "the chosen repository". Text updates in place and never moves focus (SC 3.2.2).

### 4.4 Footer
"Cancel" (`DialogClose`, outline) · `SubmitButton` **"Link repository"** (default variant), pending **"Linking…"**. While pending, every field is read-only and the submit can't fire twice (edge 23).

### 4.5 Client validation (shared schemas; on submit, then on change for fields already in error)
| Field | Message |
|---|---|
| Project empty | "Choose a project." |
| Repository empty | "Choose a repository." |
| Existing branch empty | "Choose a branch." |
| New branch name | §8.4 messages |

Focus moves to the first invalid control. Errors are linked with `aria-describedby` and `aria-invalid`. A fieldset error sits under its legend and is referenced by the first radio.

### 4.6 Server errors (form alert at the top of the form, focused; every choice kept)
§14 copy. Specific recoveries:
- **`branch_exists`** (option a): field error on "New branch name": "A branch named {name} already exists in {fullName}." + `Button variant="outline" size="sm"` **"Use the existing branch {name}"**. It switches to option (b), selects that branch once the list has it, and moves focus to the Branch select (edge 12). A D/F conflict (`aico` exists when creating `aico/x`) uses the conflicting-name copy (§8.4).
- **`target_branch_protected`**: field error on the Branch select (b): "{name} is already protected on GitHub by rules AI Company didn't set. AI Company won't replace them. Choose another branch or create a new one."
- **`project_repository_exists` / `project_coding_started` / `project_not_open`**: field error on Project. The linkable list is refetched and the chosen value is cleared, with an announcement "The project list was refreshed."
- **`repository_already_linked`**: field error on Repository. That item becomes disabled ("Linked to another project").
- **Write timeout:** form alert "GitHub didn't answer in time, so we don't know whether the repository was linked{ or the branch created}. Close this dialog and reload: a linked repository appears in the list." + **"Reload"**.

### 4.7 Cancel and Escape
Escape, Close or "Cancel" closes without a request. Focus returns to the trigger. Choices are kept while the page stays mounted (reopening shows them; loaded pages are kept).

### 4.8 Success (201)
The dialog closes and the browser navigates to `/repositories/{id}` (the page shows "Checking", §6.2). The existing route focus moves focus to the h1. The repository page's live region says once: **"{fullName} linked to “{project}”. Checking it now."** No toast.

---

## 5. Settings → Integrations, shared rules
`/settings/integrations` (page + `loading.tsx`), inside the settings layout. One `Card` with the h2 **"GitHub"** (`id="github-heading" tabIndex={-1}`, the focus target after every action on this page). There is no other integration, so there is no list of integrations (G-6).

Intro (muted, `max-w-prose`), all roles: "Connect a GitHub account to keep this organization's project repositories there and to link repositories you already have. One account per organization. Without a connection, new repositories are kept on the AI Company worker's machine."

| State | Rendering |
|---|---|
| Loading | sr-only "Loading the GitHub connection…"; h2 skeleton `h-6 w-28`; intro `h-4 w-96`; block `h-40` |
| API error / unreachable | `ApiErrorState` (h2) under the tabs |
| Connected and not connected | §7 (the card), §8.5–8.6 (dialogs) |

---

## 6. Repository detail (`/repositories/[id]`; REQ-48, REQ-59; AC-50, AC-59)

### 6.1 Structure (single column; extends Phase 4 §4.1)
1. Live region.
2. **Header:** h1 name (unchanged). Description: provider badge · status badge (§1.4) · **origin word** (§1.3) · "Project:" link · "Created {date}" (linked: "Linked {date}"). Action: "Open on GitHub" (unchanged).
3. Live line.
4. **Status note** (§6.2), `id="repository-status" tabIndex={-1}` (the focus target after Check again and Set as agent base). Below it, the **connection note** (§6.2.6) for GitHub repositories.
5. **About** (§6.3).
6. **Pull requests** (unchanged section).
7. **Agent branches** (renamed, §6.4).
8. **GitHub branches** (new, GitHub provider only, streamed, §6.5).
9. Footer link "Back to repositories".

### 6.2 Status note
`Alert role="note"`. Its actions sit inside the alert, after the text, as a row of buttons (`flex flex-wrap gap-2`, stacked full width on phones).

**6.2.1 Checking (linked, `provisioning`, no `pendingTargetBranch`)** — `info`, title **"Checking the repository"**: "AI Company is checking that {name} is an npm project it can build and is protecting {target}. Engineering tasks of “{project}” wait until this finishes."

**6.2.2 Switching (`provisioning`, `pendingTargetBranch` set)** — `info`, title **"Switching the target branch to {pending}"**: "AI Company is protecting {pending}. Until it finishes, the target stays {target} and new engineering runs wait. {target} keeps its protection; remove it on GitHub if you no longer want it."

**6.2.3 Setting up (created, `provisioning`)** — unchanged Phase 4 copy.

**6.2.4 Check failed (linked, `failed`)** — `warning`, title **"This repository can't be used yet"**:
- Body: §1.6 sentence, then " Agents haven't changed anything in it."
- Owner/Admin actions:
  - **"Check again"** (`Button variant="outline"`, no dialog: repeatable, nothing irreversible). Pending "Requesting…". On 202 the note becomes 6.2.1, focus moves to `#repository-status`, and the live region says "Checking {name} again."
  - **"Remove link…"** (`Button variant="outline"`) → dialog (§8.3). Shown when REQ-20 is built. A 409 `repository_in_use` after submit shows its copy.
- Viewer: " An owner or admin can check it again once it's fixed, or remove the link."

**6.2.5 Setup failed (created, `failed`)** — Phase 4 copy with §1.6 sentences.

**6.2.6 Connection note** (GitHub repositories, `status ≠ failed`, shown under the status note):
| Condition | Note |
|---|---|
| connection `invalid` (owner matches) | `destructive`, title **"Agents can't work on this repository right now"**: "The GitHub connection isn't working: {§1.1 short reason}." + manage link **"Fix the connection"** → `/settings/integrations#github-heading`; Viewer: " An owner or admin can fix it." |
| not connected, or connected to another owner | `warning`, title **"No GitHub connection for {githubOwner}"**: "Agents can work on this repository only if GitHub is connected for {githubOwner}, or if whoever runs AI Company set up the worker with its own GitHub account for it." + manage link **"Connect GitHub"**. Shown only when the repository has `githubOwner` (G-2). |

**6.2.7 Retarget failed** (`ready`, `retargetFailureDetail` set) — `warning`, title **"The target branch wasn't changed"**: "Switching to {failedBranch\|another branch} failed{ on {date}}: {§1.6 sentence for the detail}. Agents still work against {target}." + manage: "You can try again from GitHub branches below." The note stays until the next retarget succeeds or is requested, which clears `retargetFailureDetail` **(contract?** `retargetFailedBranch`, `retargetFailedAt`; fallback: without the branch and date**)**.

`target_branch_busy` at retarget-job time (a pull request opened after the request): "an agent pull request opened before the switch, so it was cancelled to keep that pull request's base".

### 6.3 About (`dl`; extends Phase 4 §4.1 item 5)
| Term | Description |
|---|---|
| **Target branch** (first) | target mono; muted line "Agents branch from it, open pull requests against it and merge into it. Protected by AI Company." While switching: "{target}, switching to {pending}". |
| **Default branch** | `defaultBranch` mono. When it differs from the target: muted "GitHub's default branch. Agents don't use it." When equal: muted "Also the target branch." Local: omitted, because the target row says `main`. |
| **Target branch is at** (was "Main is at") | `Sha` of `mainSha` |
| **Origin** | §1.3 sentence |
| **Template** | created only: unchanged |
| **Checks** | linked only: "Install, build and test run on every change. Lint {runs\|is skipped: the repository has no `lint` script}. Smoke tests aren't used for linked repositories." **(contract?** `checkCapabilities`; fallback: the row reads "Install, build, test and, when the repository has a `lint` script, lint run on every change."**)** |
| **How changes merge** | "Agents work on their own branches. A pull request merges into {target} automatically after its quality gate passes and the tasks it depends on have merged. Merges happen one at a time." |
| **Releases** | linked only: §1.8 |
| **GitHub branches** | local only: "Branch management is available for GitHub repositories only." |

### 6.4 Agent branches (renamed from "Branches", C-28)
- h2 **"Agent branches ({n})"**. Intro (muted): "Branches agents pushed for their pull requests, plus the target branch they merge into."
- First item: target mono · "target branch" (was the default branch). Then one item per pull request branch (unchanged).
- Footnote unchanged.

### 6.5 GitHub branches (GitHub provider only; REQ-21, REQ-48)
**Structure.**
- `section aria-labelledby="github-branches-heading"`, h2 **"GitHub branches"** (`tabIndex={-1}`, the anchor and the focus target after New branch).
- Intro (muted): "Every branch in the repository on GitHub, in alphabetical order. Agents use only the target branch and their own `task/…` branches."
- Header row action (Owner/Admin, state permitting): `Button variant="outline"` **"New branch…"** (§8.1).
- **Retarget availability line** (Owner/Admin, state-based absence, one line instead of a reason on every row). First match:

| Condition | Line |
|---|---|
| `status = provisioning` | "Set as agent base: not available while the repository is {being checked\|switching to {pending}}." |
| `status = failed` | "Set as agent base: not available until the repository passes its check." |
| an open pull request (`pullRequestCounts.open > 0`) | "Set as agent base: not available while an agent pull request is open ({n}). It becomes available when they merge or close." |
| a coding or release run in progress **(contract?** `targetChangeBlockedReason`; fallback: not shown, and the 409 explains**)** | "Set as agent base: not available while an engineering task is running." |
| connection `invalid` or not connected | "Set as agent base: not available until GitHub is connected for {githubOwner}." |

  When none applies, rows carry the action.
- **Table** `Table containerLabel="GitHub branches of {name}"`, GitHub's order (alphabetical):

| Column | Content | Phone | Tablet+ |
|---|---|---|---|
| Branch (`TableRowHeader`) | name mono, then words as `Badge variant="outline"`: **Target**, **Default**, **Protected** (Protected also says who protected it where known: "Protected by AI Company" / "Protected on GitHub" **(contract?** `protection`**)**). The words are badges with text, not colour. | name + badges; muted line "commit {sha7}"; then the action (full width) | name + badges |
| Commit | `Sha` | in the row header | shown |
| Action (Owner/Admin only; Viewers have no column) | §6.5 row action | in the row header | shown |

- **Row action** (Owner/Admin, when the availability line is absent):
  - target row: muted text "Agents' target" (no button);
  - protected by other rules **(contract?)**: muted text "Can't be the target: protected on GitHub by other rules.";
  - otherwise `Button variant="outline" size="sm"` **"Set as agent base…"** with an sr-only suffix ": {name}" (visible text first, SC 2.5.3).
- **Pagination:** `nav aria-label="GitHub branch pages"`. The links **"More branches"** (`?branches={nextCursor}`) and **"First branches"** keep the pull request `cursor` parameter. A sr-only status reads "Showing the first branches" / "Showing more branches". The cursor is a separate URL parameter, so the two tables page independently.

**States** (the section streams in its own Suspense boundary and fails alone, REQ-59, AC-59):
| State | Rendering |
|---|---|
| Loading | sr-only "Loading branches from GitHub…"; 4 skeleton rows `h-10`. The rest of the page is already interactive. |
| Only the target exists | the table with one row + muted "No other branches yet." (+ manage: "Create one with New branch.") |
| `GITHUB_NOT_CONNECTED` / `GITHUB_CONNECTION_INVALID` | "Branches can't be read: {there's no GitHub connection for {githubOwner}\|the GitHub connection isn't working}." + manage link "Settings → Integrations". No "Try again". |
| 429 `github_proxy_limit` | "Branch lists were read too often in the last minute for this organization. Try again in a minute." + "Try again" |
| 429 `github_rate_limited` | "GitHub asked to slow down. Try again in {retry}." + "Try again" |
| GitHub unavailable / timeout / API unreachable | `ApiErrorState as="h3"` inside the section, with §14 copy and **"Try again"** (refetches the section only) |
| 404 `branches_unavailable` | the section is absent (local); About says so |
| Long names | wrap anywhere; badges wrap under the name |

### 6.6 Repository page states (extends Phase 4 §4.4)
- Loading adds a skeleton for the GitHub branches section (`h-40`).
- Deep link to a linked repository while provisioning: 6.2.1 copy, never "creating from the project template" (edge 24).
- Viewer: identical, minus actions.
- `templateVersion: null` never renders "Version null": the Template row is created-only.

### 6.7 Announcements (one message per refresh, in this order; extends Phase 4 §4.5)
1. Link check: "{name} passed its check. Agents work against {target}." / "{name} didn't pass its check: {short}."
2. Retarget: "Agents now work against {target}." / "The target branch stayed {target}: {short}."
3. The existing pull request sentences.

Focus never moves on a live refresh. The exception (Phase 6 §19): when the focused button disappears because the state changed elsewhere (for example "Check again" while another admin's check starts), focus moves to `#repository-status`.

---

## 7. Integrations states (one GitHub card)

### 7.1 Not connected — Owner/Admin: the connect form
Under the intro, an `ol` of two steps, each with an h3:

**Step 1 — h3 "Create a fine-grained token on GitHub"**
- External link (outline button size sm) **"Create a token on GitHub"** → token page (§0.5).
- `dl` of settings to choose on GitHub (a real list, not a picture):
  - "Resource owner": "The GitHub user or organization you'll enter below."
  - "Expiration": "Any. AI Company warns 14 days before it ends; you then replace the token here."
  - "Repository access": "**All repositories**, if AI Company should create new project repositories there. **Only select repositories** is enough if you only link existing ones; select those."
  - "Repository permissions": a nested `ul`: "Administration: Read and write (creates repositories and protects the target branch)" · "Contents: Read and write" · "Pull requests: Read and write" · "Commit statuses: Read and write" · "Metadata: Read-only (GitHub adds it automatically)".
- Muted line: "Classic tokens (starting with `ghp_`) aren't accepted: they reach every repository the account can." (A-1)

**Step 2 — h3 "Connect it here"** — `ActionForm` (`autocomplete="off"` on the form):
- "Fields marked * are required."
- `Input` **"GitHub owner"** \* (`name="owner"`, `autocomplete="off"`, `autocapitalize="none"`, `spellcheck="false"`). Hint: "The name in github.com/<name>, for a user or an organization." Kept after an error.
- `Input type="password"` **"Token"** \* (`name="token"`, `autocomplete="off"`, `spellcheck="false"`, `autocapitalize="none"`). Hint: "Starts with `github_pat_`. It's checked with GitHub, then stored encrypted. Nobody can see it again; owners and admins see its last 4 characters." **Empty after every submit.** No "show token" toggle (G-7: the field is pasted into, never typed, and a reveal control would put the secret on screen).
- `SubmitButton` **"Connect GitHub"**, pending **"Checking with GitHub…"** (up to about 30 s; the pending text says what is happening instead of a spinner).
- Validation (shared schema; focus to the first invalid field):
  - owner empty: "Required."; owner malformed: "Enter a GitHub user or organization name: letters, numbers and single hyphens, up to 39 characters."
  - token empty: "Required."; `ghp_…`: "Use a fine-grained personal access token. It starts with `github_pat_`."; other formats: "This doesn't look like a fine-grained token. Copy the whole token from GitHub; it starts with `github_pat_`."
- Server errors: §14.1 (field-level where a field is at fault, otherwise the form alert). Focus goes to the first field error or the alert. The owner is kept and the token is empty.
- **Success (200):** the card re-renders connected (§7.2). Focus moves to the h2 "GitHub". The page's live region says "GitHub connected: {login}." There is no toast, because the state change is the confirmation.

### 7.2 Connected — all roles
1. **Status line:** status badge(s) (§1.1) + "{ownerType words}".
2. **Status notice** (first match, `Alert role="note"`):
   - `invalid`: `destructive`, title **"The GitHub connection isn't working"**, body by `statusDetail`:
     - `token_rejected`: "GitHub rejected the token. It was revoked, expired or regenerated on GitHub."
     - `owner_not_found`: "GitHub no longer finds {login}. The account may have been renamed or deleted."
     - `permission_missing:<p>`: "The token lacks the {Permission} permission (read and write)."
     - `key_unavailable`: "The stored token can't be decrypted with this server's encryption key; the key or its version changed. Replace the token to store it again."
     - other: "The last check with GitHub failed."
     - then manage: " Agents can't work on {login}'s repositories until it's fixed. Replace the token, or fix it on GitHub and choose Verify again." / Viewer: " Agents can't work on {login}'s repositories until an owner or admin fixes it."
   - Owner/Admin, expired: `destructive`, title **"The token expired on {date}"**: "GitHub will reject it. Create a new token with the same settings and replace this one."
   - Owner/Admin, ≤ 14 days: `warning`, title **"The token expires on {date}"** ("in {n} days"): "Create a new token with the same settings and replace this one before then."
3. **Facts** (`dl`, two columns from `sm`):
   - "GitHub owner": login mono + external link "View on GitHub".
   - "Account type": §1.2.
   - "Token" (Owner/Admin): `•••• {last4}` mono, with sr-only text "token ending in {last4}".
   - "Expires" (Owner/Admin): "No expiry" / "{date}" (+ "· {n} days left" when ≤ 30) / "Expired {date}".
   - "Last checked": "{verifiedAt}" + muted "Checked when connected and when you choose Verify again. Agents' runs also mark it not working when GitHub refuses the token."
4. **Actions** (Owner/Admin; a row from `sm`, stacked full width on phones; all `variant="outline"` so none is the default click, Phase 6 V-14):
   - **"Verify again"**: no dialog (read-only check). Pending "Checking with GitHub…". On 200 the page revalidates, focus stays on the button, and the region says "GitHub connection checked: working." or "GitHub connection checked: not working, {short reason}." On 404 (stale): "The GitHub connection was already removed, perhaps by another admin. The page has been refreshed." (focus to the h2).
   - **"Replace token…"** → dialog (§8.4).
   - **"Disconnect…"** → dialog (§8.5).
5. **Viewer:** facts without Token and Expires. Line: "Owners and admins manage the GitHub connection."

### 7.3 Not connected — Viewer
"GitHub isn't connected. New project repositories are kept on the AI Company worker's machine. Owners and admins can connect a GitHub account here."

### 7.4 Credentials key missing
Known only from the 503 `credentials_key_missing` on submit: the form alert (§14.1). The form stays, so it works once the key is set.

### 7.5 Not connected, with GitHub repositories ("disconnected with repositories")
When `connected: false` and the first page of `GET /repositories` holds rows with `provider = github`, the form (or the Viewer text) is preceded by `Alert variant="warning" role="note"`, title **"This organization has repositories on GitHub"**: "{n} {repository is\|repositories are} under {owners joined}. Agents can work on {it\|them} again once GitHub is connected for that owner, unless whoever runs AI Company set up the worker with its own GitHub account." + link "Repositories" → `/repositories`. The owner field is prefilled with the single owner when there is exactly one (smart default, editable). Counts come from the first page only; at 50 rows the copy says "At least {n}" (G-8).

---

## 8. Dialogs

All dialogs use `@aico/ui` `Dialog`/`DialogContent` with the Phase 2B and Phase 6 conventions: the title names the object, the description says what happens, the footer has a dismiss button and a submit, Escape and Close return focus to the trigger, and typed input is kept while the page stays mounted (the token excepted: never kept).

### 8.1 New branch (Owner/Admin; REQ-22, AC-27)
- Title: "New branch in {name}"
- Fields (`ActionForm`, "Fields marked * are required."):
  - `Input` **"Branch name"** \* (mono, `autocomplete="off"`, `spellcheck="false"`, `autocapitalize="none"`). Hint: "For example `feature/login`. Names starting with `task/` are reserved for agents."
  - `fieldset` legend **"Start from"** \*, radios:
    - **"A branch"** (default) → `Select` **"Branch"** with the branches loaded in the section (default value: the target branch) and "Load more branches" when more exist.
    - **"A commit"** → `Input` **"Commit SHA"** \* (mono, `maxLength=40`). Hint: "The full 40-character SHA, for example from the repository's history on GitHub."
- Footer: "Cancel" · `SubmitButton` **"Create branch"**, pending **"Creating…"**.
- Initial focus: Branch name.
- Validation (§8.4 names; SHA: "Enter all 40 characters of the commit SHA (0–9, a–f).").
- Errors: `branch_exists`: field error "A branch named {name} already exists, or an existing branch's name conflicts with it (for example `aico` when creating `aico/x`)."; `branch_not_found`: field error on the source "{The branch {from}\|That commit} no longer exists on GitHub."; others §14.
- Success (201): dialog closes, the section refetches, focus moves to the h2 "GitHub branches", and the region says "Branch {name} created from {from}. Branches are listed alphabetically." The new branch is not auto-selected and the page doesn't jump to it.
- The dialog doesn't offer "Set as agent base" right after creation (one decision per dialog, H5). The section is where that happens.

### 8.2 Set as agent base (Owner/Admin; REQ-23, AC-28)
- Title: "Make {branch} the agents' target branch?"
- Description, then a `dl` **"What changes"** (Action Plan):
  - "Agents": "Starting with the next engineering task, agents branch from {branch}, open pull requests against it and merge into it."
  - "{branch}": "AI Company protects it: every change, including your own, needs a pull request whose `aico/checks` passed." + when `isDefault`: " It's GitHub's default branch, so direct pushes to it will be refused for everyone, including admins."
  - "{current target}": "Keeps its protection and everything already merged into it. Remove the protection on GitHub if you no longer want it."
  - "While it switches": "Engineering tasks wait a few seconds until {branch} is protected. If protecting it fails, the target stays {current target}."
- Footer: **"Keep {current target}"** (outline, `DialogClose`) · `SubmitButton` (default variant) **"Set as agent base"**, pending **"Requesting…"**.
- Initial focus: the dismiss button (a change of what agents merge into deserves a deliberate press; Phase 6 §9.5.2 rationale).
- Success (202): the dialog closes, the page revalidates, the status note shows 6.2.2, focus moves to `#repository-status`, and the region says "Switching the target branch to {branch}."
- Errors in the dialog (§14): `target_branch_busy`, `target_branch_unchanged`, `target_branch_protected`, `branch_not_found`, `branches_unavailable`. Each 409 also revalidates, so the availability line updates behind the dialog.

### 8.3 Remove link (Owner/Admin; REQ-20, AC-25)
- Title: "Remove the link between {name} and “{project}”?"
- Description: "“{project}” goes back to having no repository: you can link another one, or let AI Company create one when its first engineering task starts. Nothing changes on GitHub: {target}{, which was created when you linked,} and its protection stay. Delete them on GitHub if you don't need them." **(contract?** whether the branch was created at link time; fallback: omit the clause**)**
- Footer: **"Keep the link"** · `SubmitButton variant="destructive"` **"Remove link"**, pending **"Removing…"**.
- Initial focus: the dismiss button.
- Success (204): navigate to `/repositories?notice=link-removed` (new notice in `lib/notices.ts`: "The link was removed. Its project can be linked to another repository."). Route focus goes to the h1.
- `repository_in_use`: "This repository already has pull requests, defects or releases, so the link stays. Fix the repository and choose Check again." `repository_not_failed` (another admin's check passed meanwhile): "The repository passed its check in the meantime, so the link can't be removed. The page has been refreshed."

### 8.4 Branch name messages (shared by the link dialog and New branch; REQ-17, AC-22)
Validated with the shared `branchNameSchema`. One message per field, first match:
| Rule | Message |
|---|---|
| empty | "Required." |
| > 200 characters | "Must be at most 200 characters." |
| starts with `task/` | "`task/` is reserved for agents' branches. Choose another name." |
| starts with `refs/` | "Enter the branch name only, without `refs/`, for example `feature/x`." |
| `@` or `HEAD` | "`@` and `HEAD` can't be branch names." |
| space, control characters, `~ ^ : ? * [ \` | "Branch names can't contain spaces or any of ~ ^ : ? * [ \\" |
| `..` | "Can't contain two dots in a row." |
| `@{` | "Can't contain `@{`." |
| `//` | "Can't contain two slashes in a row." |
| starts with `-` or `/` | "Can't start with - or /." |
| ends with `/`, `.` or `.lock` | "Can't end with /, . or .lock." |
| a part starting with `.` | "No part between slashes can start with a dot." |

### 8.5 Replace token (Owner/Admin; REQ-2, REQ-4)
- Title: "Replace the GitHub token?"
- Description: "Paste a new fine-grained token for {login} with the same settings (Settings → step 1). The current token keeps working until GitHub accepts the new one."
- Fields: **"GitHub owner"** \* prefilled with `login` (editable; hint "Changing it works only while no repository of this organization is under {login}.") and **"Token"** \* (`type=password`, never prefilled, empty after every submit). The step-1 permission list sits in a `<details>` **"Token settings to choose on GitHub"** (closed: the admin did this before; recognition when needed, not reading by default).
- Footer: "Keep the current token" · `SubmitButton` **"Replace token"**, pending **"Checking with GitHub…"**.
- Initial focus: Token.
- Success: the dialog closes, focus moves to the h2 "GitHub", and the region says "GitHub token replaced. It ends in {last4}."
- Errors §14.1; `github_owner_change_blocked` is a field error on GitHub owner.

### 8.6 Disconnect (Owner/Admin; REQ-7, REQ-45)
- Title: "Disconnect GitHub ({login})?"
- Description: "The token is deleted from AI Company. Repositories stay on GitHub and stay listed here, but agents can't work on {login}'s repositories until GitHub is connected again: their runs fail with “GitHub isn't connected”. New projects get repositories on the AI Company worker's machine instead." + when the first repository page shows GitHub repositories under `login`: " {n} {repository is\|repositories are} affected." + " To revoke the token itself, delete it on GitHub."
- Footer: **"Keep connected"** · `SubmitButton variant="destructive"` **"Disconnect"**, pending **"Disconnecting…"**.
- Initial focus: the dismiss button.
- Success (204): the card shows §7.1 (or §7.5), focus moves to the h2, and the region says "GitHub disconnected."
- 404 (stale): "GitHub was already disconnected, perhaps by another admin. The page has been refreshed."

---

## 9. Project page: Repository section (entry point; REQ-47, REQ-39 `linkable`)
- Shown to **Owner/Admin only** when `projectDetail.linkable` is true. Viewers get nothing new: they have nothing to do here, and the outcome note already links the repository later.
- Placement: after the status banner and **before** the technical-plan card. Linking must happen before that approval starts coding, so the option is seen before the approve button.
- `section aria-labelledby` h2 **"Repository"**, the card shell (hairline border, `p-4`):
  - Connected active: "No repository yet. AI Company creates one under {login} on GitHub when the first engineering task starts. Until then, you can link an existing GitHub repository instead." + `Button variant="outline"` **"Link a GitHub repository…"** → §4 with the project fixed.
  - Not connected: "No repository yet. AI Company creates one on its worker's machine when the first engineering task starts. To use an existing GitHub repository, connect GitHub first." + link "Connect GitHub" → `/settings/integrations`.
  - Invalid or expired: "…To link an existing GitHub repository, fix the GitHub connection first." + link "Fix the connection".
- After a link the section disappears (`linkable` false). The page's outcome and blocked notes use the §1.7 copy when runs fail on the repository.
- The technical-plan card gains one line when the project's repository is linked and still `provisioning` or `failed` (from `projectDetail.repository` with `origin`): "Engineering tasks wait until the linked repository {passes its check\|is fixed: it didn't pass its check}." + link to the repository.

---

## 10. Responsive

| Surface | Phone `< 640` | Tablet `640–1023` | Desktop `≥ 1024` |
|---|---|---|---|
| Settings tabs | 7 tabs scroll inside the tab row (existing `overflow-x-auto`); the active tab is scrolled into view | same | row |
| Integrations card | steps stacked; permission `dl` stacked; fields full width; actions stacked full width in order Verify again, Replace token…, Disconnect… | facts `dl` two columns; fields `max-w-md` | same |
| Repositories header action | full width under the title (PageHeader stacks) | inline | inline |
| Repositories table | row header + 2 muted lines (project · provider · origin; target) | adds Status, Provider, Origin, Target branch | all 8 |
| Link dialog | full width minus 2 rem; the dialog scrolls (`max-h` `100dvh − 2rem`); the repository list has **no inner scroll**; "Load more" full width; footer stacked, submit on top | `max-w-2xl` centred; list `max-h-72` inner scroll | same |
| Repository detail status note actions | stacked full width | row | row |
| GitHub branches table | one column: name, badges, "commit {sha7}", action button full width | Branch, Commit, Action | same |
| New branch / Set as agent base / Remove link / Replace / Disconnect | Phase 6 §18 dialog rules | `max-w-lg` | same |
| Project Repository section | button full width | inline | inline |

- **Touch targets** ≥ 24×24 px: radios and their labels (the whole label is the target, `py-2`), "Load more" buttons (`h-9`), table action buttons (`size sm` = `h-8`), links in notes (`py-1`), badges aren't targets.
- **Wrapping at 320 px:** a 100-character `owner/name`, a 200-character branch name, `•••• abcd`, the token page link text, the 39-character owner login and every banner wrap without page scroll. AC-52 checks no horizontal scroll at 375 px on `/settings/integrations`, `/repositories` (dialog open) and `/repositories/[id]`.

---

## 11. Keyboard and focus

| Situation | Behaviour |
|---|---|
| `/settings/integrations` tab order | skip link → nav → settings tabs → (not connected) "Create a token on GitHub" → GitHub owner → Token → "Connect GitHub"; (connected) "View on GitHub" → banner links → Verify again → Replace token… → Disconnect… |
| After connect / replace / disconnect / stale 404 | focus → h2 "GitHub" (`#github-heading`); polite announcement |
| After Verify again | focus stays on the button; polite announcement of the result |
| Connect form errors | focus → first field in error (owner or token) or the form alert; the token field is empty |
| `/repositories` | skip link → nav → "Link repository…" / "Connect GitHub" → banner link → table links → pagination |
| Link dialog open | initial focus: the Project select (or, with the project fixed, the repository filter). Tab: Project → filter → repository radios (one tab stop; arrows move and select; disabled items skipped) → "Load more repositories" → target radios (one tab stop; arrows) → New branch name / Branch select → "Load more branches" → "Use the existing branch" (when shown) → What happens (text) → Cancel → Link repository → Close. |
| Link dialog: Load more | focus stays on "Load more"; when the button disappears (last page), focus moves to the last loaded radio |
| Link dialog: filter typing | never moves focus; the count hint updates (polite, debounced 500 ms) |
| Link dialog: radio (b) chosen | focus stays on the radio; the Branch select appears next in tab order |
| Link dialog errors | focus → first invalid field, or the form alert for form-level codes |
| Link success | navigation; route focus → h1 |
| Escape in any dialog | closes it; focus → its trigger; input kept (token never) |
| Repository detail tab order | skip link → nav → "Open on GitHub" → status-note actions (Check again, Remove link…) → connection-note link → project link → pull request links → Agent branches PR links → "New branch…" → table: per row "Set as agent base…" → "More branches" / "First branches" → "Back to repositories" |
| After Check again / Set as agent base | focus → `#repository-status` |
| After New branch | focus → `#github-branches-heading` |
| After Remove link | navigation; route focus → h1; the notice toast doesn't take focus |
| Branches section error "Try again" | focus stays on "Try again" while loading; then moves to the section h2 |
| Live refresh | never moves focus, except when the focused control vanished (§6.7) |
| Anchors | `#github-heading`, `#github-branches-heading`, `#repository-status` take focus on navigation (`HashFocus`, `tabIndex={-1}`, `scroll-mt-20`, visible outline) |
| Reduced motion | nothing new animates; skeletons `motion-safe`; dialogs keep their existing motion, off under `prefers-reduced-motion` |

---

## 12. Accessibility specifics (WCAG 2.2 AA)
- **Labels:** every input has a persistent `Label` above it. The placeholder is never the label; none of these fields has a placeholder at all. Required fields show \* plus the "Fields marked * are required." line, and set `aria-required`.
- **Token field:** `type="password"`, its label and hint linked with `aria-describedby`, the error linked with `aria-describedby` + `aria-invalid`. Password managers may offer to save it; `autocomplete="off"` is a hint only and nothing breaks if ignored. SC 3.3.7 (redundant entry) does not apply, because the secret must not be retained.
- **Radio groups:** `fieldset` + `legend` for Repository, Branch agents work against, and Start from. Disabled repositories keep their reason inside the label.
- **Status words:** connection, repository status, origin and branch badges are text (SC 1.4.1).
- **Announcements:** one polite live region per page (the existing `LiveRegion`/`PoliteAnnouncer`). The default-branch warning is a `role="status"` alert because it appears in response to a choice. Persistent page notices are `role="note"`. Errors in forms are in the form alert (`role="alert"` through the destructive variant) and focused.
- **Names:** "Set as agent base…: {branch}", "Load more repositories", "Open on GitHub (opens in a new tab): {name}", "View {login} on GitHub (opens in a new tab)" all start with the visible text (SC 2.5.3).
- **Tables:** `TableRowHeader` per row and named scroll regions (`containerLabel`).
- **Dialog:** focus trap, initial focus as specified, focus return. No action triggers on pointer down.
- **Focus visible:** existing ring classes on native radios, selects and buttons (SC 2.4.7, 2.4.11 not obscured: sticky headers don't cover a focused row because of `scroll-mt-20`).
- **Reflow** 320 px (SC 1.4.10). **Targets** 24 px (SC 2.5.8).

---

## 13. "main" becomes target-branch aware (REQ-49, AC-51, C-27)

**Rule.** Where a sentence is about a project's or pull request's base branch:
- a pull request uses its **`baseBranch`** (REQ-40), which is history: a PR merged into `main` before a retarget still says `main`;
- a repository or project uses its **`targetBranch`**;
- general text with no repository uses **"the project's target branch"**;
- when the field is unavailable: **"the target branch"**.

In JSX the name is in `MONO`. In string formatters (announcements, failure text) it is plain text. One helper decides (for example `baseBranchPhrase(name | null)`; the name is the frontend's choice). Local and pre-existing repositories have target `main`, so their copy reads exactly as today.

| # | Site | Today | New copy (`{b}` = branch per the rule) | Source of `{b}` |
|---|---|---|---|---|
| 1 | `app/(app)/repositories/page.tsx:18` description | "…reach main only through…" | "One repository per project. Agents' changes reach its target branch only through pull requests whose checks passed." | general |
| 2 | `app/(app)/repositories/[repositoryId]/page.tsx:35-37` provisioning note | template copy for all | created: unchanged; linked/retarget: §6.2.1–6.2.2 | repository |
| 3 | same `:69` "Main is at" | | "Target branch is at" | repository |
| 4 | same `:80` How changes merge | "merges into main" | §6.3 "merges into {b}" | `targetBranch` |
| 5 | `app/(app)/settings/quality/page.tsx:33` | "merges into main" | "…before it merges into its project's target branch…" | general |
| 6 | `app/(app)/releases/page.tsx:24` | "a commit on main" | "…built from a commit on the project's target branch after…" | general |
| 7 | `lib/navigation.ts:58` Releases summary | "Versions cut from main" | "Versions cut from each project's target branch: …" | general |
| 8 | `components/releases/release-sections.tsx:96` | "merge commits on main since" | "…merge commits on {b} since…" | release detail repository **(contract?** `repository.targetBranch` on release detail; fallback "the target branch"**)** |
| 9 | same `:139` | "can break main together" | "…can break {b} together." | same |
| 10 | `lib/releases/format.ts:263-264` `release_build_failed` | "failed on main … repairs main … Fix main" | "…failed on {b}{commit}{step}. … no agent repairs {b} by itself. … Fix {b}, then retry the release task." | same |
| 11 | same `:273` rejected | "from the latest main" | "…from the latest {b}." | same |
| 12 | same `:287` short reason | "main didn't build…" | "{b} didn't build or pass its checks" | same |
| 13 | same `:316` build_failed sentence | "repair main" | "No agent can repair {b} by itself…" | same |
| 14 | `components/approvals/production-release-card.tsx:233` | "latest main" | "…cuts a new candidate from the latest {b}." | same fallback |
| 15 | `components/approvals/quality-gate-card.tsx:217` | "If main has moved" | "If {b} has moved, install, build, lint and test run again first." | approval payload **(contract?** `targetBranch`; fallback "the target branch"**)** |
| 16 | same `:225` | "latest main" | "…starts over from the latest {b} and is paid again." | same |
| 17 | `components/approvals/approval-actions.tsx:226-227` | "merges into main" | "…the change merges into {b} without another review." | same |
| 18 | same `:263` | "latest main" | "…retry the task from the latest {b}." | same |
| 19 | `lib/approvals/technical-plan.ts:86` | "merges into main" | "A pull request merges into the project's target branch{ ({b})} automatically once…" (name only when the project already has a repository) | project detail |
| 20 | `components/projects/engineering-task.tsx:108` | "Merged into main." | "Merged into {b}." | `latestPullRequest.baseBranch` **(contract?**; fallback project `repository.targetBranch`, else "Merged."**)** |
| 21 | `components/projects/create-release.tsx:38` | "release checks on main" | "It runs the release checks on {b}, …" | project `repository.targetBranch` |
| 22 | `components/projects/release-block.tsx:167` | "latest main" | "…from the latest {b}, with fresh fix rounds." | same |
| 23 | `lib/projects/release-block.ts:69` | "nothing changed on main since" | "…nothing changed on {b} since {tag}." | same |
| 24 | `components/projects/project-controls.tsx:99` | "merged into main stay there" | "Changes already merged into {b} stay there." | same |
| 25 | `components/projects/status-banner.tsx:75` | "merged into main before the cancel" | "Changes merged into {b} before the cancel stay there." | same |
| 26 | `lib/projects/format.ts:128,155,164,188,192,194` | "latest main", "main is unchanged", "merged into main" | the same sentences with {b} | project repository (failure context gains the branch) |
| 27 | same `:172` | protection failure naming main | §1.7 `branch_protection_unavailable` | repository |
| 28 | same `:360` completed note | "merged into main" | "{n} pull requests merged into {b}." | same |
| 29 | `components/repositories/pull-request-view.tsx:40,49,164` | "latest main" | "…from the latest {b}…" | PR `baseBranch` |
| 30 | same `:168,170` rebasing | "Main changed… latest main" | "{B} changed after this branch was created, so the branch is being updated with the latest {b}." / "The branch was updated with the latest {b}, so…" | PR `baseBranch` |
| 31 | same `:174` | "Merged into main" | "Merged into {b} {time}" | PR `baseBranch` |
| 32 | same `:187` | "merged into main" | "…conflicted with changes merged into {b}." | PR `baseBranch` |
| 33 | same `:243` | "stays in main" | "This change stays in {b}: cancelling a project doesn't undo merges." | PR `baseBranch` |
| 34 | same `:284` Branch row | "{branch} into {defaultBranch}" | "{branch} into {baseBranch}" (REQ-40, MUST) | PR `baseBranch` (fallback `repository.targetBranch`, per REQ-40 the API already falls back) |
| 35 | `components/repositories/reviews.tsx:292` | "latest main" | "…the task again from the latest {b}." | PR `baseBranch` |
| 36 | `lib/repositories/format.ts:155,158` merge shorts | "Updating with main", "Closed: conflicted with main" | "Updating with {b}", "Closed: conflicted with {b}" (table cells; fallback "the target branch") | PR summary `baseBranch` **(contract?)** |
| 37 | same `:206` trigger | "after updating with main" | "after updating with {b}" | PR `baseBranch` |
| 38 | same `:329-330` merge path | "Branch is up to date with main", "Merged into main" | "Branch is up to date with {b}", "Merged into {b}" | PR `baseBranch` |
| 39 | same `:340` failure text | §1.6 | §1.6 | repository |
| 40 | `lib/repositories/announce.ts:126,129` | "Updating with main.", "conflicted with main." | "Updating with {b}." / "Pull request closed: conflicted with {b}." | PR `baseBranch` |
| 41 | `components/repositories/pull-request-table.tsx:80-86` BranchList | default branch first | §6.4 (target first, "target branch") | `targetBranch` |
| 42 | `lib/runs/format.ts:116` | "Workspace prepared from main at commit" | "Workspace prepared from {b} at commit {sha}." | run event preview **(contract?** `baseBranch`; fallback "from the target branch"**)** |
| 43 | same `:142-143` | "merged into main" | "Already merged into {b} as {sha}; recorded." / "Merged into {b} as {sha}." | same |
| 44 | same `:146` | "update the branch with main" | "Couldn't update the branch with {b}: it conflicts. …" | same |
| 45 | `components/defects/defect-detail.tsx:81` | "never reached main" | "…the code it was found in never reached {b}." | defect's PR `baseBranch` **(contract?**; fallback "the target branch"**)** |
| 46 | `components/settings/release-policy.tsx:200` hint | "cuts a release from main" | "…the system cuts a release from the project's target branch, verifies it…" | general |

Not changed: `agent-config-fields.tsx:56` (a GitHub URL example), `main-content` ids, code comments (`settings/release/page.tsx:20`, `release-settings.ts:80`), and the local provider's hook copy (none in the UI). The audit log renders raw action codes (`app/(app)/settings/audit-log/page.tsx:50`), so the new actions (REQ-42) need no labels.

---

## 14. Error copy

Errors are shown in the form alert of the form or dialog that sent the request (field errors where a field is named). Focus moves there, input is kept (never the token), and the page revalidates when the copy says so. `{retry}` formats `retryAfterSeconds` as "{n} seconds" below 90 s, else "{m} minutes" (rounded up).

### 14.1 Connection (PUT, verify, DELETE)
| Code (reason) | Copy | Where |
|---|---|---|
| `VALIDATION_FAILED` (token `ghp_`) | "Use a fine-grained personal access token. It starts with `github_pat_`." | Token field |
| `VALIDATION_FAILED` (other) | the §7.1 field messages | fields |
| `GITHUB_TOKEN_REJECTED` | "GitHub didn't accept this token. It may be mistyped, expired or revoked. Copy it again from GitHub, or create a new one." | Token field |
| `GITHUB_OWNER_INVALID` (`not_found`) | "GitHub has no user or organization named “{owner}”." | Owner field |
| `GITHUB_OWNER_INVALID` (`not_token_user`) | "“{owner}” is a personal account, and this token belongs to a different account. A personal account can be connected only with its own token. For an organization, enter the organization's name." | Owner field |
| `GITHUB_PERMISSION_MISSING` (`permission`) | "The token lacks the {Permission} permission (read and write). Edit the token's permissions on GitHub, then connect again." | Token field |
| `CONFLICT` (`github_owner_change_blocked`) | "This organization has repositories under {current login}, so the GitHub owner can't change. Use a token for {current login}." | Owner field |
| `RATE_LIMITED` (route limit) | "Too many connection attempts for this organization in the last hour. Try again {in {retry}\|later this hour}. Nothing was saved." | form |
| `RATE_LIMITED` (`github_rate_limited`) | "GitHub asked to slow down. Try again in {retry}. Nothing was saved." | form |
| `SERVICE_UNAVAILABLE` (`github_unavailable`) | "GitHub didn't respond. Nothing was saved; try again." | form |
| `SERVICE_UNAVAILABLE` (`credentials_key_missing`) | "AI Company can't store GitHub tokens yet: the server has no encryption key. Whoever runs AI Company must set `INTEGRATION_CREDENTIALS_KEY` on the API and the worker. Nothing was saved." | form |
| `NOT_FOUND` (verify, disconnect) | "The GitHub connection was already removed, perhaps by another admin. The page has been refreshed." | form/page |
| timeout (write) | "GitHub didn't answer in time, so we don't know whether the connection was saved. Reload the page to see it." + "Reload" | form |
| `FORBIDDEN` | "Only owners and admins can manage the GitHub connection. Your role may have changed; reload the page." | form |
| `API_UNREACHABLE` | "Can't reach the API. Nothing was saved. Paste the token again and retry." | form |

### 14.2 Repositories, link and branches
| Code (reason) | Copy |
|---|---|
| `GITHUB_NOT_CONNECTED` | "GitHub isn't connected{ for {githubOwner}}. An owner or admin can connect it in Settings → Integrations." (+ manage link) |
| `GITHUB_CONNECTION_INVALID` (`statusDetail`) | "The GitHub connection isn't working: {§1.1 short reason}. Fix it in Settings → Integrations." (+ link) |
| `GITHUB_PERMISSION_MISSING` (409) | "The token lacks the {Permission} permission for this. Add it on GitHub, then choose Verify again in Settings → Integrations." |
| `RATE_LIMITED` (`github_rate_limited`) | "GitHub asked to slow down. Try again in {retry}. Nothing changed." |
| `RATE_LIMITED` (`github_proxy_limit`) | "GitHub was asked too often in the last minute for this organization. Try again in a minute. Nothing changed." |
| `SERVICE_UNAVAILABLE` (`github_unavailable`) | reads: "GitHub didn't respond. Try again." · writes: "GitHub didn't respond, so nothing changed. Try again." |
| timeout | §0.8 |
| `NOT_FOUND` (`github_not_found`) | "GitHub doesn't find this repository under {login} any more, or the token can't reach it. Choose another one." (the list refetches) |
| `NOT_FOUND` (`branch_not_found`) | "{branch} no longer exists on GitHub. The list has been refreshed." |
| `NOT_FOUND` (`branches_unavailable`) / `CONFLICT` (`branches_unavailable`) | "Branches can be managed for GitHub repositories only." |
| `NOT_FOUND` (other) | "This {repository\|project} no longer exists, or it belongs to another organization." |
| `CONFLICT` (`project_repository_exists`) | "“{project}” already has a repository. The project list has been refreshed." |
| `CONFLICT` (`project_coding_started`) | "Engineering work on “{project}” has started, so AI Company is creating its repository. A repository can be linked only before that." |
| `CONFLICT` (`project_not_open`) | "Only active or paused projects can be linked. “{project}” is {status word}." |
| `CONFLICT` (`repository_already_linked`) | "{fullName} is already linked to another project in this organization." |
| `CONFLICT` (`branch_exists`) | §4.6 / §8.1 |
| `CONFLICT` (`target_branch_protected`) | "{branch} is already protected on GitHub by rules AI Company didn't set. AI Company won't replace them. Choose another branch, or remove that protection on GitHub first." |
| `CONFLICT` (`target_branch_busy`) | "The target branch can't change while an agent pull request is open or an engineering task is running: switching would move work that's in progress. Try again when they finish. The page has been refreshed." |
| `CONFLICT` (`target_branch_unchanged`) | "{branch} is already the target branch. The page has been refreshed." |
| `CONFLICT` (`repository_not_failed`) | "The repository isn't failing{ any more}, so there's nothing to check again. The page has been refreshed." |
| `CONFLICT` (`repository_in_use`) | §8.3 |
| `CONFLICT` (`linked_repository`) | §1.8 |
| `CONFLICT` (create branch while provisioning) **(contract?** reason name**)** | "Branches can't be created while the repository is being checked or switched. Try again when it's ready." |
| `VALIDATION_FAILED` | field errors (§8.4, §4.5) |
| `FORBIDDEN` | "Only owners and admins can do this. Your role may have changed; reload the page." |
| `API_UNREACHABLE` | "Can't reach the API. Nothing changed; try again." |

---

## 15. Reuse (paths)

| Need | Reuse |
|---|---|
| Settings page shell, tabs, read-only patterns | `apps/web/src/components/settings/settings-tabs.tsx`; `app/(app)/settings/layout.tsx`; `app/(app)/settings/release/page.tsx` (card, h2/h3, `HashFocus`, owner/viewer branches) |
| Forms | `components/forms/{action-form,field,form-message,submit-button}.tsx`; `lib/actions/state.ts` (**add `'token'` to `SECRET_FIELDS`**, C-25); `lib/actions/organization-settings.ts` (action pattern); actions in `lib/actions/github.ts`, loaders in `lib/data/github.ts` (C-12) |
| Dialogs | `@aico/ui` `Dialog`, `DialogContent`, `DialogFooter`; `components/environments/action-dialogs.tsx` (confirmation shells, dismiss-first focus); `components/projects/project-controls.tsx` (`CancelProjectDialog`) |
| Header, empty, error, notices | `components/states/{page-header,empty-state,api-error-state,notice-toast}.tsx`; `lib/notices.ts` (+ `link-removed`) |
| Repository parts | `components/repositories/parts.tsx` (`MONO`, `LINK`, `Sha`, `ProviderBadge`, `RepositoryStatusBadge` extended per §1.4, `OpenOnGitHub`, `isGitHubUrl`); `lib/repositories/format.ts` (`repositoryStatusBadge`, `repositoryFailureText`) |
| Tables and pagination | `@aico/ui` `Table`, `TableRowHeader`; `components/repositories/repository-table.tsx` (columns, responsive lines); cursor nav pattern of `app/(app)/repositories/[repositoryId]/page.tsx` |
| Branch lists | `components/repositories/pull-request-table.tsx` `BranchList` (renamed section, target first) |
| Live | `components/live/{live-region,live-line,polite-announcer}.tsx`; `lib/repositories/announce.ts` (new sentences §3.6, §6.7) |
| Project page | `app/(app)/projects/[projectId]/page.tsx` (section placement), `components/projects/no-release-panel.tsx`, `release-block.tsx`, `lib/projects/format.ts` (`engineeringFailureText`, `LATER_PHASE`) |
| Anchors | `components/artifacts/anchor` `HashFocus` |
| Request timeouts | `lib/api/request.ts` (`timeoutMs`) |

**Tokens and primitives:** no new `packages/ui` primitive or token. Radios are native inputs with `Label` and the existing focus-ring classes (Phase 5 open question 1 still stands). `sm:max-w-2xl` on one dialog is a Tailwind width, not a token. New web components (names are the frontend's choice): GitHub connection card, connect form, replace-token and disconnect dialogs, connection banner, link dialog (project select, repository picker, target choice, "what happens"), repository status note variants, GitHub branches section and table, New branch, Set as agent base and Remove link dialogs, project Repository section.

---

## 16. Skills applied

- **craft**
  - No new colours, gradients, glows, icons or motion. The one primary-coloured action per surface is "Link repository…" on Repositories and "Connect GitHub" in the form. Connection actions are all outline (R4, R10).
  - Status, origin and branch roles are words. Origin is plain text so the table doesn't become a row of pills (R4, R11).
  - Every state has real copy, including GitHub-unavailable and timeout (R5, R11).
  - In-progress states are sentences that change in place: "Checking with GitHub…", "Checking the repository". There are no spinners (R12).
  - Density varies: a `dl` for facts, a table for branches, a radio list for repositories, one step list for the token (R4).
- **ux-heuristics-review**
  - **H1:** pending texts name GitHub; the connection's "last checked" date; Checking / Switching notes say what's being done and that tasks wait.
  - **H2:** "GitHub owner" vs the member role; "target branch" / "Set as agent base"; incompatibility in npm terms.
  - **H3:** every dialog has a "Keep …" exit; Check again is repeatable; Remove link un-bricks a failed project; a failed retarget keeps the old target.
  - **H4:** Phase 4/6 table, dialog, notice and focus patterns.
  - **H5:**
    - protected-by-others branches can't be chosen;
    - linked repositories are disabled in the picker with the reason;
    - shared branch-name validation runs before the request;
    - the default-branch warning appears at the moment of choice;
    - Set as agent base is replaced by a reason line while busy;
    - the token is format-checked before the 30 s call.
  - **H6:** the permission list sits next to the token field; "What happens" restates project, repository and branch before submit.
  - **H9:** every REQ-41 code has a cause and a next step, with field-level placement.
- **cognitive-load-conversion**
  - One dialog instead of a wizard, with a smart, editable default (`aico/<slug>` from the default branch).
  - Only linkable projects are offered.
  - A local filter on the repositories already loaded.
  - One availability line instead of the same disabled reason on 30 rows.
  - The permission list is collapsed when replacing a token (already done once).
  - Owner prefilled when exactly one GitHub owner exists in the organization.
  - The "main" sweep removes a mismatch users would otherwise have to reconcile.
- **accessibility:** §12. Fieldsets with legends, persistent labels, `aria-describedby` errors, status words, label-in-name, defined focus after each action, polite capped announcements, 320 px reflow, 24 px targets.
- **ai-governors**
  - **Action Plan:** "What happens when you link" and "What changes" before the irreversible-feeling choices.
  - **Verification calibrated to risk:**
    - confirmation dialogs for Set as agent base, Remove link and Disconnect;
    - no dialog for Verify again and Check again (repeatable, no side effects on code);
    - initial focus on the dismiss button where agents' merge target changes.
  - **Shared Vision:**
    - the target-branch hint states what agents may touch ("only their own `task/…` branches");
    - the GitHub Actions secrets note;
    - the protection consequence for admins.
- **ai-trust-builders** (Disclosure, Footprints):
  - the token's handling is stated where it is entered (checked, encrypted, never shown again, last 4 only);
  - "To revoke the token itself, delete it on GitHub";
  - nothing on GitHub is silently deleted when a link is removed, and the copy says so.

---

## 17. Sources, decisions, contract needs, open questions

### 17.1 Sources read
- **Specs and decisions:**
  - `docs/superpowers/specs/2026-10-11-github-repository-connection-design.md` (full);
  - `docs/decisions/0020-organization-github-connection.md` (full);
  - `docs/superpowers/analysis/2026-10-11-github-repository-connection-analysis.md` (full, including §0.1, §19 ux-ui-agent brief);
  - `docs/superpowers/specs/2026-10-11-phase6-ux.md` (full, house style);
  - `docs/superpowers/specs/2026-10-10-phase4-ux.md` §0, §1.1–1.2, §3, §4;
  - `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md` §5.
- **Repository docs:** `docs/architecture/overview.md` (full); `README.md` (Known limitations, env table incl. `GITHUB_TOKEN` permissions at :116).
- **`packages/ui`:**
  - `src/index.ts`, `src/styles.css` (light and dark tokens);
  - `components/{badge,alert,dialog}.tsx`.
- **`apps/web/src`:**
  - `components/settings/settings-tabs.tsx`;
  - `app/(app)/settings/{layout.tsx,release/page.tsx}`;
  - `app/(app)/repositories/page.tsx`;
  - `app/(app)/repositories/[repositoryId]/page.tsx`;
  - `components/repositories/{repository-table,parts,pull-request-table}.tsx`;
  - `components/repositories/pull-request-view.tsx` (:270-295);
  - `lib/repositories/format.ts` (:1-60, :285-380);
  - `lib/projects/format.ts` (:140-200);
  - `app/(app)/projects/[projectId]/page.tsx` (:95-200);
  - `components/projects/no-release-panel.tsx`;
  - `lib/actions/state.ts`;
  - `lib/api/request.ts`;
  - `components/live/live-region.tsx` (scopes);
  - `app/(app)/settings/audit-log/page.tsx`;
  - a grep of every user-facing `main` (§13).

### 17.2 Decisions (G-n)
- **G-1:** With an invalid or expired connection, Repositories offers one path ("Fix the connection" in the banner) and no "Link repository…".
- **G-2:** No banner for "not connected" on Repositories. The UI can't see the deprecated server GitHub configuration, so it never claims GitHub repositories are broken without a connection. It says so per repository (§6.2.6) and on Integrations (§7.5) with the "unless" clause.
- **G-3:** The link flow is one dialog with three dependent fields and a "What happens" list, not a wizard.
- **G-4:** The new-branch name in the link dialog is editable and prefilled with `aico/<slug>`. The "from" branch is fixed to the repository's default branch, as the spec proposes.
- **G-5:** Switching between "Create a new branch" and "Use an existing branch" keeps both sub-fields' values.
- **G-6:** Integrations shows one GitHub card. There is no integrations index until a second integration exists.
- **G-7:** The token field has no reveal toggle.
- **G-8:** Integrations counts GitHub repositories from the first repository page only ("At least {n}" at 50).
- **G-9:** The GitHub branches section lists GitHub's order (alphabetical) and doesn't pin the target row. The target is the first row of About, and the target row carries the "Target" word wherever it falls.
- **G-10:** The GitHub branches section isn't refetched on live events (REQ-60 budget); only after this page's own actions and on "Try again".
- **G-11:** "Set as agent base" is unavailable while the repository is failed (link not passing), even though REQ-23 lists only provisioning as busy. A failed linked repository is fixed with Check again or Remove link.
- **G-12:** The retarget failure note persists until the next retarget, rather than for a fixed time.
- **G-13:** The project-page Repository section is for Owner/Admin only and sits before the technical-plan card.
- **G-14:** Remove link navigates to `/repositories` with a notice, because the repository page no longer exists.
- **G-15:** Origin is plain text, not a badge.

### 17.3 Contract needs the analysis doesn't define (each has a fallback above)
1. **Branches of an unlinked GitHub repository** for the link dialog's "Use an existing branch": `GET /api/v1/github/repositories/:githubRepositoryId/branches?cursor=` (ADMIN, 30 per page, `{ name, sha, protected, isDefault, protection? }`, the same GitHub-proxy limit and errors as REQ-21). REQ-21 needs a `Repository` row and so can't serve the dialog. **Without it, option (b) can't be built**; the fallback is a free-text branch name with the API's 404/409 as validation.
2. **Protection kind** on both branch lists: `protection: 'none' | 'platform' | 'other'` (`platform` = its required checks include `aico/checks`), so protected-by-others branches are unselectable with the reason (A-3, REQ-47/48). Fallback: selectable, with the 409 copy.
3. **Linked project name** on `GET /github/repositories` items: `linkedProject: { id, name } | null` (beside or instead of `linkedProjectId`). Fallback "Linked to another project".
4. **Retarget availability** on repository detail: `targetChangeBlockedReason: 'open_pull_request' | 'run_in_progress' | 'updating' | null` (or the inputs: running coding/release work). Fallback: open PR count and status only, plus the 409.
5. **Last retarget failure branch and time:** `retargetFailedBranch`, `retargetFailedAt` (the pending branch is cleared on failure, so the name is otherwise lost).
6. **`checkCapabilities`** on repository detail (About "Checks").
7. **Base branch where "main" copy lives:**
   - `baseBranch` on `PullRequestSummary` (tables, announcements) and on project tasks' `latestPullRequest`;
   - `repository.targetBranch` on release detail;
   - `targetBranch` on the quality-gate approval payload;
   - `baseBranch` in the `workspace.prepared` / `merged` / `rebase_conflict` run-event previews;
   - the PR's `baseBranch` on defect detail.
8. **Run failure discriminator** for `provider_refused` with reason `branch_exists` (C-18), and the `permission` name on `github_permission_missing` runs.
9. **`retryAfterSeconds`** on the route-level 429 of `PUT /github/connection` (REQ-5), like the GitHub one.
10. **Web request layer:** `lib/api/request.ts` maps every fetch failure to `API_UNREACHABLE`; REQ-53 needs a distinct web-side timeout result (for example `code: 'API_TIMEOUT'` when `AbortSignal.timeout` fires).
11. **409 reason name** for creating a branch while the repository is `provisioning` (REQ-22 requires `ready` or `failed` but names no reason); proposed `repository_updating`.
12. **Whether the target branch was created at link time** (for the Remove link copy): `createdTargetBranch: boolean` on linked repositories (the audit has `createdBranch`). Fallback: omit the clause.
13. `projectDetail.repository.githubOwner` (for project-page failure copy naming the owner). Fallback "this repository's GitHub owner".

### 17.4 Open questions for the orchestrator
1. Contract item 1 is the only need without an acceptable fallback (the existing-branch picker). Confirm the backend adds the unlinked-repository branch route, or accept a free-text branch field for option (b).
2. The analysis's busy definition (REQ-23) treats a `failed` repository as not busy. This spec hides Set as agent base while the link check fails (G-11). Confirm the API should also refuse (409 `target_branch_busy` or a new reason), so UI and API agree.
3. README **Known limitations** (master-owned) should gain:
   - linked repositories have no releases;
   - their GitHub Actions run agent-edited scripts with the repository's secrets (R-3);
   - their `lint`/`test` scripts replace the template's guarantees (R-4);
   - a removed link leaves its branch and protection on GitHub;
   - the GitHub owner can't change while repositories live under it.
