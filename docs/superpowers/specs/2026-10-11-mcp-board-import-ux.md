# MCP Connections and Task Board Import — UX Specification

**Date:** 2026-10-11
**Branch:** `feat/mcp-board-import` (stack parent `feat/phase6-autonomous-delivery`)
**Author stage:** `ux-ui-agent`. This spec covers behavior only. Component internals and where state lives are the frontend-agent's call unless a rule below decides them.
**Inputs:** design spec `docs/superpowers/specs/2026-10-11-mcp-board-import-design.md` (its **Amendments** override its body); requirements analysis `docs/superpowers/analysis/2026-10-11-mcp-board-import-requirements.md` (authoritative; §19 ux-ui-agent brief; corrections C-1…C-33 and assumptions A-1…A-16 applied); plan Tasks 12–14; ADR 0019; Phase 2B and Phase 6 UX specs, which this spec extends and doesn't replace.
**Accessibility target:** WCAG 2.2 AA (`docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md:113`). Targets are at least 24×24 px (SC 2.5.8). Focus must not be hidden by sticky content (SC 2.4.11). Paste must work in every credential field (SC 3.3.8).
**Decision mode:** the owner delegated undecided points ("follow what you recommend"). Where the inputs leave room, this spec decides and records the decision as **M-n** (§17.2). Nothing here is blocked.

**Contract status:** `packages/shared/src/integrations.ts` hadn't landed when this was written. Field names follow the design spec's API table, REQ-1…REQ-49 and the corrections. Fields the UI wants but the analysis doesn't guarantee are marked **(contract?)**. Each one has a fallback, and §17.3 lists them all. The frontend never invents a shape. When a field is absent, it uses the fallback.

**Settled before this spec (not reopened):**
- **Navigation:** sidebar entry "MCP Servers" (`/mcp`, lucide `Plug`) directly after Task Board. Detail page at `/mcp/[id]`.
- **Import flow:** `/tasks/import` is a stepped page (Source → Select → Review), not a modal. Entry points:
  - Task Board header "Import tasks" (OWNER/ADMIN);
  - Task Board empty state, second action "Import from a task board".
- **Provenance:** imported projects show the chip "Imported from {Provider} · N tasks" on the project page, and Task Board cards show a provider icon.
- **Roles:** OWNER and ADMIN act. VIEWER is read-only with actions hidden. There is no Member role (C-1).
- **Authentication:** bearer token or OAuth. OAuth sign-in is asynchronous ("Preparing sign-in…" → "Continue to sign in"), and the link is shown only to the admin who started it.
- **Import limits:** 1–50 tasks per import. The brief is capped at 20,000 characters with fair-share clipping, previewed through `POST /imports/preview`.
- **Live and accessibility:** live updates over SSE. WCAG 2.2 AA in both themes.
- **Wording:** the UI calls external tickets **"tasks"**, never "tickets" (analysis §16).

---

## 0. Global rules

Phase 2B §0, Phase 5 §0 and Phase 6 §0 apply in full. These rules add to them.

1. **External text stays text.** Board names, paths, task titles, keys, statuses, labels, assignees, descriptions, server names, tool names, titles and descriptions, and input schemas all come from systems outside this organization. They render as React text nodes with `whitespace-pre-wrap [overflow-wrap:anywhere]`. There is no markdown, no linkification, no HTML, and no `dangerouslySetInnerHTML` (edge 17). Bidirectional control characters stay inert because every external string sits in its own element; a `dir="auto"` on long external text blocks is allowed.
2. **External links.** An external URL (task, board) is a link only when it parses as `https:`; otherwise it shows nothing (the URL itself is never shown as text, since it adds nothing a user can act on). Every external link has:
   - `target="_blank" rel="noopener noreferrer"` and an `ExternalLink` icon (`aria-hidden`);
   - an accessible name that starts with the visible text and ends with "(opens in a new tab)" (SC 2.5.3, 3.2.5).
3. **Secrets are never shown or echoed.**
   - A stored token is shown only as "Token ending in 6789" (`secretLast4`, monospace digits).
   - Token and client-secret inputs are `type="password"` with `autocomplete="off"`, and are never re-filled after an error (the existing `StateTextField` rule).
   - The OAuth `authorizeUrl` is rendered only as an `href` with its **host** shown beside it, never as visible text (it carries `state`).
4. **Addresses.**
   - Owners and Admins see the full server URL in monospace.
   - Viewers get only `host` from the API (C-24, A-7), so they see the host everywhere.
   - Lists show the host for every role: it's shorter and enough to tell servers apart.
5. **Every status is a word first.** Connection status, board sync status, tool access hint and provider are words (badge text or plain text). Colour only reinforces (SC 1.4.1).
6. **Role-aware (2B §0.5, Phase 6 V-1).**
   - **Role-based absence:** a control the role can't use is hidden, never shown disabled. One sentence says who can act wherever the missing control would confuse.
   - **State-based absence:** a control the role *can* use but the state forbids (Add server at the 20-server limit, Test connection on a disabled server, sync with no credential key) is replaced in the same place by a plain text line: "{Action}: not available. {Reason}".
   - **One exception, decided by the brief:** task checkboxes past the 50-task limit are native-disabled with a stated reason (§9.6). They are inputs in a list the user is scanning, not an action, and removing them would shift the table.
7. **Every data view** handles initial, loading, empty, populated, error with "Try again" (`ApiErrorState`), API unreachable, not found / other organization (404 that never reveals the record exists), live update, and partial data.
8. **Nothing simulated.**
   - There are no progress bars, percentages or ETAs for syncs and sign-in. A waiting state names what it waits for ("Syncing…", "Preparing sign-in…") and changes in place.
   - No tool, board or task is shown that the API didn't return.
   - A provider without a recorded adapter says "Import not yet supported" and offers no import (REQ-21).
9. **Breakpoints and themes** follow 2B §0.7–0.8 (`sm` 640, `md` 768, `lg` 1024; sidebar from `lg`, drawer below). The narrowest checked width is **360 px** (the brief), plus 320 px for reflow (SC 1.4.10). Nothing scrolls the page horizontally at either. No new token, colour, shadow, gradient, glow or motion is added (§15).
10. **Live refreshes never disturb the reader (2B §0.9).** These survive a refresh:
    - focus, scroll position and open disclosures;
    - the dialog's typed name and URL, and the chosen auth type;
    - the import step, search text, status filter, page cursor and **the selection**;
    - the typed project name and note.

    Stable keys: connection id, board id, item id, tool id.
11. **Times** use the existing `formatDateTime` (UTC) inside `<time>`. Relative times ("3 min ago") use `RelativeTime` (`apps/web/src/components/environments/relative-time.tsx`), which recomputes on each render, never as a ticker, with the full UTC time in sr-only text.

---

## 1. Vocabulary

### 1.1 Connection status (`McpConnection.status`)
| Value | Badge | Variant | Sentence (detail page status paragraph, §6.2) |
|---|---|---|---|
| `connecting` | Connecting… | `outline` | "Checking the server: connecting and reading its tool list." |
| `connected` | Connected | `success` | "Connected. Last checked {RelativeTime}." |
| `pending_auth` | Waiting for sign-in | `warning` | §5 decides the sentence (preparing, ready, waiting for someone else, expired, finishing). |
| `error` | Connection failed | `destructive` | the `statusDetail` sentence (§1.2) |
| `disabled` | Disabled | `neutral` | "Disabled by an owner or admin. This platform doesn't contact the server while it's disabled. Boards and tasks from the last sync stay readable, and imports from them still work." |
| unknown | the raw value | `neutral` | none |

"Connecting…" keeps its ellipsis in the badge: it is the only in-progress connection state and must read as one. Status badges never animate.

### 1.2 Failure detail (`statusDetail` code → sentence and recovery)
`{credential}` is "token" for bearer and "sign-in" for OAuth. `{Recover}` is "Replace the token" (bearer) or "Sign in again" (OAuth). Each recovery phrase is followed in the same paragraph by the matching action button when the viewer can manage. Viewers get "An owner or admin can fix this." instead.

| Code | Sentence |
|---|---|
| `auth_rejected` | "The server refused the {credential}. {Recover}, then the connection is checked again." |
| `auth_expired` | "The sign-in expired and couldn’t be renewed. Sign in again." |
| `oauth_denied` | "Access was denied on the sign-in page, so nothing was connected. Sign in again to retry." |
| `unreachable` | "The server at {host} didn’t answer. Check the address, then test the connection." |
| `timeout` | "The server at {host} took too long to answer. Test the connection to try again." |
| `blocked_address` | "{host} points to a private or local network address, and this platform only connects to public https addresses. Use the server’s public address." |
| `protocol_error` | "{host} answered, but not as an MCP server. Check that the address is the provider’s MCP server URL." |
| `too_large` | "The server sent a response larger than 2 MB, so it wasn’t read. Test the connection to try again; if it repeats, the server can’t be used here." |
| `key_unavailable` | "The stored {credential} can’t be read: this platform’s credential key changed since it was saved. {Recover} to store it again." |
| unknown code | "The last check failed ({code})." |

The API's `statusDetail` is "code + short human text" (spec data model). The web keys on the code only, so the copy stays controlled here. **(contract?** the code as its own field `statusCode`; fallback: the text before the first space or colon of `statusDetail`**)**.

### 1.3 Board provider (`boardProvider`)
| Value | Label | In "Imported from …" |
|---|---|---|
| `clickup` | ClickUp | ClickUp |
| `linear` | Linear | Linear |
| `jira` | Jira | Jira |
| `github_issues` | GitHub Issues | GitHub Issues |
| `none` | Tools only | — (never imported) |

- In lists and the detail header, the provider is plain text, not a badge, so a row doesn't carry two badges.
- "Tools only" is muted.
- The connection's label is "Jira" even when the server is Atlassian's (the preset is named "Atlassian", §4.2), because what you import from is Jira.

### 1.4 Board sync status (`ExternalBoard.syncStatus`)
| Value | Word | Variant | Line (board row, step 2 header) |
|---|---|---|---|
| `never` | Not synced yet | `outline` | "Its tasks haven’t been read yet." |
| `syncing` | Syncing… | `outline` | "Reading tasks from {Provider}…" |
| `ok` | Synced | `neutral` | "Synced {RelativeTime}." |
| `partial` | Partly synced | `warning` | "Synced {RelativeTime}, with gaps: {detail}." Detail mapping: "N entries skipped" → "{n} {task|tasks} couldn’t be read and {is|are} missing"; "Showing the 1,000 most recently updated" → "only the 1,000 most recently updated tasks were read". |
| `error` | Sync failed | `destructive` | "The last sync failed: {§1.2 sentence for its detail code}. Tasks from the sync before it are shown." (or "No tasks were read." when `lastSyncedAt` is null) |

`ok` uses `neutral`, not `success`: a successful sync is the normal case and shouldn't draw the eye on every row (craft R4).

### 1.5 Tool access hint (`readOnlyHint`, `destructiveHint`)
| Condition | Word | Variant |
|---|---|---|
| `readOnlyHint === true` | Read-only | `outline` |
| `destructiveHint === true` | Can change or delete data | `warning` |
| `readOnlyHint === false` (not destructive) | Can change data | `outline` |
| both null | Not declared | `neutral` |

These are **the server's own declarations**. The Tools section says so once (§6.6).

### 1.6 Auth type
`bearer` → "API token"; `oauth` → "OAuth sign-in".

---

## 2. Navigation and live subscriptions (REQ-1, REQ-14)

| Item | Position | Icon (lucide, `aria-hidden`) | Summary |
|---|---|---|---|
| **MCP Servers** | directly after Task Board | `Plug` | "External MCP servers this organization connects to: task boards to import from, and later tools for agents." |

- `NavItem { href: '/mcp', slug: 'mcp', label: 'MCP Servers', icon: Plug, availableInPhase: null, summary }` (C-21).
- `/mcp/[id]` marks it active (prefix rule).
- `/tasks/import` keeps **Task Board** active (prefix of `/tasks`). There's no alias.
- The mobile drawer (`mobile-nav.tsx`) lists it in the same position.

### 2.1 Live subscriptions (C-19: event types `mcp_connection.status`, `external_board.status`; scopes `mcp`, `mcpConnection`, `importBoard`)
| Page | Scope | Refreshes on |
|---|---|---|
| `/mcp` | `mcp` | `mcp_connection.status` (any); `resync` |
| `/mcp/[id]` | `mcpConnection` (`connectionId`) | `mcp_connection.status` for this connection; `external_board.status` for its boards; `resync` |
| `/tasks/import` step 1 | `importBoard` (no target) | `mcp_connection.status` (any), `external_board.status` (any); `resync` |
| `/tasks/import` step 2 | `importBoard` (`boardId`) | `external_board.status` for this board; `mcp_connection.status` for its connection; `resync` |
| `/tasks/import` step 3 | none | none: the review must not change under the reader. Removed tasks are caught on submit (§10.5). |
| `/tasks` | existing `tasks` | unchanged (card icons come with the task list) |
| Project detail | existing `project` | unchanged |

Debounce, hidden-tab, fallback poll and resync follow 2B §1.4. Each live page has the **live line** under its header and exactly one page live region, mounted first in every branch (2B §1.2–1.3). Step 3 has neither.

---

## 3. MCP Servers list (`/mcp`; REQ-2, REQ-13, REQ-14, REQ-41, AC-2, AC-20)

### 3.1 Structure (DOM order = visual order)
1. Live region.
2. `PageHeader` h1 **"MCP Servers"**.
   - Description: "Servers this organization reaches over the Model Context Protocol. A server that is a task board (ClickUp, Linear, Jira, GitHub Issues) lets you import its tasks as a new project."
   - Viewer adds: " Owners and admins add and manage servers."
   - **Actions** (Owner/Admin): `Button` (primary) **"Add server"**, which opens §4. It is replaced by state text when unavailable (§3.4).
3. Live line.
4. **Sign-in failed banner**, only with `?oauth=failed` (§5.6).
5. **Credential key banner**, Owner/Admin, only when the key isn't configured (§3.4).
6. **Servers** `Card` with the table (§3.2), or the empty state (§3.3).

### 3.2 Table (`Table containerLabel="MCP servers"`, ordered by name)
| Column | Content | Phone `< 640` | Tablet `640–1023` |
|---|---|---|---|
| Server (`TableRowHeader`) | link → `/mcp/{id}`; text = name; muted line 2 = host (mono). The row's only link. | stays; line 2: host; line 3: "{Status word} · {Provider}" | stays |
| Status | badge (§1.1). `error` adds one muted line: the first sentence of §1.2, cut at the first period. | hidden | shown |
| Provider | §1.3 label | hidden | shown |
| Tools | "{n}" (`tabular-nums`); "—" before the first check | hidden | hidden |
| Last checked | `RelativeTime` or "Not yet" | hidden | hidden |

- With 20 servers at most, there's no pagination.
- `pending_auth` rows add a muted line under the badge:
  - "Sign-in not finished" (others);
  - "Continue on the server page" (the initiator).
- **Live:** status changes update the row in place. Focus and scroll are kept.

### 3.3 Empty state (no servers)
`EmptyState` titled **"No MCP servers yet"**. Description:

> "An MCP server lets this platform read another tool on your behalf. Connect your task board to import its tasks as a project:"

then the preset list (one `ul`, inline at `sm`+, stacked on phone):
- **Owner/Admin:** each preset is a button that opens the Add server dialog with that preset chosen (§4). Text: "ClickUp", "Linear", "Atlassian (Jira)", "GitHub Issues", "Another server". Accessible names: "Add a ClickUp server", and so on.
- **Viewer:** the same names as plain list items, followed by "Owners and admins can add one."

The decided count is four presets plus Custom (AC-2's "four presets"). A preset whose provider has no recorded adapter keeps its button and adds the muted suffix " — import not yet supported" (REQ-21, AC-28). Connecting still works and shows its tools.

### 3.4 State-based banners and absences
| Condition | Rendering |
|---|---|
| Credential key not configured (Owner/Admin) | `Alert variant="warning" role="note"`, title **"Servers can’t be added yet"**. Body: "This platform has no credential key, so it can’t store tokens. Whoever runs it sets `INTEGRATION_CREDENTIALS_KEY` on the API and the worker (generate one with `openssl rand -base64 32`), then restarts both." "Add server" is replaced by text: "Add server: not available until the credential key is set." **(contract?** `credentialsConfigured: boolean` on the list response; fallback: no banner up front; the dialog's 503 shows the same body as its form alert, §4.6**)**. Viewers see neither. |
| 20 servers (the limit) | "Add server" is replaced by text: "Add server: not available. This organization has 20 servers, the most allowed. Delete one to add another." |

### 3.5 States
| State | Rendering |
|---|---|
| Loading | `mcp/loading.tsx`: sr-only "Loading MCP servers…"; skeleton h1 `h-8 w-48`, button `h-9 w-28`, 3 rows `h-12`. |
| Empty | §3.3 |
| API error / unreachable | live region + `PageHeader` + `ApiErrorState` (h2). |
| Viewer | Same table. No "Add server". The description sentence says who can act. |

**Announcements** (page region, at most 2 sentences per refresh; never on first render):
- "{Name} is connected."
- "{Name}: connection failed."
- "{Name} is waiting for sign-in."
- "{Name} was removed." (a row disappeared on refresh)

`connecting` isn't announced: it always follows a user's own action, which already announced.

---

## 4. Add server dialog (REQ-3, REQ-4, REQ-13, REQ-41, AC-4, AC-5)

### 4.1 Shell
- `@aico/ui` `Dialog` + `DialogContent` with title **"Add an MCP server"**.
- Description: "Only the platform’s worker contacts this server. Tokens are stored encrypted and are never shown again."
- `ActionForm` with "Fields marked * are required."
- Field order follows the decisions a person makes: which server → what to call it → how to sign in.

### 4.2 Fields
1. **Server** * — `fieldset` with `legend` "Server". Native radios, one per line, label plus a muted hint:

| Radio | Fills Name | Fills URL **(verify, M-3)** | Hint |
|---|---|---|---|
| ClickUp | "ClickUp" | `https://mcp.clickup.com/mcp` | "ClickUp’s hosted MCP server." |
| Linear | "Linear" | `https://mcp.linear.app/mcp` | "Linear’s hosted MCP server." |
| Atlassian (Jira) | "Jira" | `https://mcp.atlassian.com/v1/mcp` | "Atlassian’s hosted MCP server, for Jira projects." |
| GitHub Issues | "GitHub Issues" | `https://api.githubcopilot.com/mcp/` | "GitHub’s hosted MCP server. It needs its own token or sign-in. The repository connection’s token isn’t reused." (K-7) |
| Another server | (keeps what’s typed) | (keeps what’s typed) | "Any remote MCP server over https. Its tools are listed; importing works only for the four boards above." |

   - Providers without a recorded adapter add " Import not yet supported." to their hint.
   - Default: the preset passed in from the empty state, otherwise **none chosen**. An honest default: the dialog doesn't guess the board.
   - **Choosing a preset** fills Name and URL only if they are empty or still hold another preset's values. It never overwrites typed text (H3). It doesn't move focus (SC 3.2.2).
2. **Name** * — `Input`, `maxLength` 60, `autoComplete="off"`.
   - Hint: "Shown in the sidebar pages and on imported projects. Up to 60 characters, unique in this organization."
3. **Server URL** * — `Input type="url"`, `inputMode="url"`, `autoComplete="off"`, `spellCheck={false}`, monospace.
   - Hint: "The https address of the MCP server."
   - It is visible and editable for presets too: presets are a shortcut, not a lock.
4. **Sign in with** * — `fieldset` with `legend`, two native radios:
   - **"API token"** (default when the preset is Another server, or no preset). Hint: "Paste a personal or workspace token from the provider’s settings."
   - **"OAuth sign-in"** (default for the four hosted presets, M-4). Hint: "You sign in on the provider’s page; this platform stores the resulting access, not your password."
5. **API token** * (API token only) — `Input type="password" autoComplete="off" spellCheck={false}`, `minLength` 8, `maxLength` 4,000.
   - Hint: "Stored encrypted. After saving, only its last 4 characters are shown."
   - Paste allowed. No show/hide toggle (M-5).
6. **Advanced: your own OAuth app** (OAuth only) — a `<details>` (closed) whose summary is "Use my own OAuth app (optional)". Inside:
   - "Most servers register this platform automatically. Fill these only if the provider asks you to register an app."
   - **Client ID** — `Input`, ≤ 500, `autoComplete="off"`.
   - **Client secret** — `Input type="password" autoComplete="off"`, ≤ 4,000. Hint: "Stored encrypted."

   Switching to API token hides the section (not just collapses it). Its values stay in client state while the dialog is open, but **they are not submitted** for API token.

Switching auth type hides the other type's fields. The token value is kept in memory while the dialog is open, so switching back restores it, and it is cleared when the dialog closes.

### 4.3 Footer
- `DialogClose` `Button variant="outline"` **"Cancel"**.
- `SubmitButton` with label **"Add server"** (API token) or **"Add and sign in"** (OAuth). Pending labels: "Adding…" / "Preparing sign-in…".

### 4.4 Client validation (on submit, before the request; same messages as the API's 400)
| Field | Rule | Message |
|---|---|---|
| Server | none chosen | "Choose a server, or “Another server”." |
| Name | empty after trim | "Enter a name." |
| Name | > 60 | "Use at most 60 characters." |
| URL | empty | "Enter the server’s URL." |
| URL | not `https:` | "Use an https:// address. This platform doesn’t connect over plain http." |
| URL | has `user:pass@` | "Remove the user name and password from the address. Put the token in “API token” instead." |
| URL | has `#…` | "Remove the part after “#”." |
| URL | > 2,000 | "Use at most 2,000 characters." |
| Token | empty | "Paste the API token." |
| Token | < 8 or > 4,000 | "A token is between 8 and 4,000 characters. Check that it was pasted whole." |

Field errors render under their field (`Field`), with `aria-invalid` and `aria-describedby`. Focus goes to the first invalid field (`ActionForm`). Name, URL, auth type and the client ID are kept. The token and client secret are cleared, and their fields say why: the token error reads "{message} For safety, paste it again."

### 4.5 After submit
| Case | Behavior |
|---|---|
| Bearer, 201 | The dialog closes. The list revalidates with the new row at "Connecting…". Focus moves to **the new row's Server link** (`focusWhenReady`). The live region says "{Name} added. Checking the connection…". When the worker finishes, the row flips live (§3.5 announcements). |
| OAuth, 201 | The dialog closes and the browser navigates to **`/mcp/{id}`**. Focus goes to the **Sign-in h2** there (§5.2, `tabIndex={-1}`), and the page shows "Preparing sign-in…". This puts the person where the next step appears instead of making them find the row. |
| Error | The dialog stays open. The form alert appears inside it (§4.6) and focus moves to it or to the flagged field. |
| Escape / Close / Cancel | Focus returns to the trigger ("Add server" or the preset button). Typed values are discarded (nothing was sent; the dialog is short). |

### 4.6 Error copy (form alert or field error)
| Code (`details.reason`) | Where | Copy |
|---|---|---|
| `CONFLICT` (`name_taken`) | Name field | "Another server already has this name. Choose a different one." |
| `CONFLICT` (`connection_limit`) | form | "This organization already has 20 servers, the most allowed. Delete one first." |
| `SERVICE_UNAVAILABLE` | form | "Servers can’t be added yet: this platform has no credential key. Whoever runs it sets INTEGRATION_CREDENTIALS_KEY on the API and the worker, then restarts both." |
| `VALIDATION_FAILED` | field | the §4.4 message for that field, else the API message |
| `FORBIDDEN` | form | "Only owners and admins can add servers. Your role may have changed; reload the page." |
| `API_UNREACHABLE` | form | "Can’t reach the API. Nothing was saved; try again." (the token field is cleared like any error) |

---

## 5. OAuth sign-in (REQ-4, REQ-5, REQ-9, AC-5, AC-8, AC-9)

### 5.1 Where it lives
Sign-in shows on the **detail page** only, in its own section placed right after the status paragraph (§6.1 item 5). It is shown while `status === 'pending_auth'`, and for an `error` OAuth connection whose code is `oauth_denied`, `auth_expired` or `auth_rejected`. The list page shows only the row hint (§3.2).

### 5.2 Section (`section aria-labelledby="signin-heading"`, h2 `id="signin-heading" tabIndex={-1}` **"Sign in to {host}"**)
The state decides the content. First match:

| # | Condition | Content |
|---|---|---|
| 1 | Viewer is the initiator, `authorizeUrl` present and unexpired | **Ready:** "Sign-in is ready. You’ll leave this platform for {authorization host} (mono), sign in there and approve access, then come back here." Then a link styled as a primary button: **"Continue to sign in"**, with sr-only " at {authorization host}". Under it, muted: "This link works until {HH:MM} UTC." **(contract?** `oauthStateExpiresAt`; fallback: "This link works for 10 minutes."**)**. |
| 2 | Initiator, `pending_auth`, no `authorizeUrl`, the callback has returned (`?signin=finishing`, M-6) | **Finishing:** "Finishing sign-in: exchanging the approval for access…" |
| 3 | Initiator, `pending_auth`, no `authorizeUrl` | **Preparing:** "Preparing sign-in… This platform is asking {host} where to sign in. It usually takes a few seconds." |
| 4 | Initiator, expiry passed (client clock vs `oauthStateExpiresAt`, or the API returns no `authorizeUrl` after it once existed) | **Expired:** "The sign-in link expired after 10 minutes, so it can’t be used." + `Button` **"Sign in again"** (§6.4). |
| 5 | Another Owner/Admin, `pending_auth` | "Waiting for {initiator name} to sign in. Only the person who started sign-in can finish it. If they can’t, start it again yourself." + `Button variant="outline"` **"Start sign-in again"** (reauthorize; this replaces their pending sign-in). **(contract?** `oauthStartedBy {id, name}`; fallback "Waiting for the admin who started it to sign in."**)** |
| 6 | Viewer, `pending_auth` | "Waiting for {initiator name} to sign in. Owners and admins finish sign-in." |
| 7 | `error` with `oauth_denied` / `auth_expired` / `auth_rejected` (manage) | the §1.2 sentence + `Button` **"Sign in again"**. Viewer: sentence + "An owner or admin can sign in again." |

**The Continue link:**
- It is rendered only when `authorizeUrl` parses as `https:`, or `http:` on a loopback host (e2e, C-23). Otherwise row 1 shows "The sign-in address this server gave isn’t https, so it isn’t offered. Check the server URL." (M-7).
- It is a plain `<a href>` for a full-page navigation in the same tab. It is not `target="_blank"`, because the provider returns to this tab through the callback.
- The authorization host is the URL's host, rendered as text; the full URL is never visible.

### 5.3 Status flips and focus
| Flip | Announcement (page region) | Focus |
|---|---|---|
| Preparing → Ready | "Sign-in is ready. Continue to sign in at {authorization host}." | If focus is on the Sign-in h2 (it lands there after creating, §4.5), focus moves to **"Continue to sign in"**. Otherwise it stays where it is. The person may be reading the tools list. |
| Preparing → error (discovery failed) | "Sign-in couldn’t start: {first sentence of §1.2}." | If focus was on the h2 or `body`, it moves to the **status h2** (§6.2). Otherwise it stays. |
| Finishing → Connecting… → Connected | "Signed in. {Name} is connected." (one message, on reaching `connected`) | The Sign-in section disappears. If focus was inside it, focus moves to the **status h2**. |
| Finishing → error | "Sign-in didn’t finish: {§1.2 sentence}." | Same as above, to the status h2. |
| Ready → Expired (client timer at expiry) | "The sign-in link expired." | If focus was on the Continue link, it moves to **"Sign in again"** in the same slot. |

### 5.4 Sign in again / Start sign-in again
These are one-button forms with no dialog: reversible, nothing is lost. The other admin's variant does replace their pending sign-in, so its accessible name is "Start sign-in again (replaces {initiator name}’s pending sign-in)".
- Pending: "Starting…". Success: the section shows Preparing (row 3) and focus goes to the Sign-in h2.
- Errors (inline alert under the button, focus to it): `SERVICE_UNAVAILABLE` → the §4.6 copy; `CONFLICT` (`connection_disabled`) → "This server is disabled. Enable it first."; others per §6.8.

### 5.5 Callback landing
- `/mcp/oauth/callback` is a route handler with no page. On success it redirects with 303 to `/mcp/{id}?signin=finishing` (M-6).
- On any failure it redirects to `/mcp?oauth=failed`, with no `state` or `code` in either URL (AC-8).
- `RouteFocus` focuses `<main>` after the navigation, and the page then focuses the Sign-in h2 because the `signin` parameter is present.
- `signin=finishing` is removed with `router.replace` once the status leaves `pending_auth`, so a reload doesn't show Finishing forever.

### 5.6 Sign-in failed banner (`/mcp?oauth=failed`)
- `Alert variant="destructive"` with `tabIndex={-1}`, placed after the live line. On load it **receives focus**: it's the result of the person's own action, arriving by redirect, so it needs to be found first.
- Title **"Sign-in didn’t finish"**.
- Body: "Nothing was connected. This happens when the sign-in link was used after 10 minutes, was opened while signed in as someone else or in another organization, was already used, or access was denied on the provider’s page. Open the server and choose Sign in again."
- A `Button variant="outline" size="sm"` **"Dismiss"** removes `oauth` from the URL (`router.replace`), and focus moves to the h1 (`tabIndex={-1}`).
- The banner shows no detail the API didn't give (C-5). If a server is in `error` with `oauth_denied`, its row says so.

---

## 6. Server detail (`/mcp/[id]`; REQ-7–12, REQ-43, AC-13, AC-14, AC-50)

### 6.1 Structure (single column; DOM order = visual order)
Headings: h1 name → h2 sections → h3 inside.
1. Live region.
2. `PageHeader wrapTitle`: h1 = name.
   - Description: status badge · host (mono) · provider (§1.3).
   - **Actions** (Owner/Admin, §6.4).
3. Live line.
4. **Status** (`section`, h2 **"Status"** `id="status-heading" tabIndex={-1}`): §6.2.
5. **Sign in to {host}** (§5), when it applies.
6. **Boards** (h2 `id="boards-heading"`): §6.5. It comes before Tools because importing is why most people open this page.
7. **Tools ({n})** (h2): §6.6.
8. **Details** (h2): §6.3.
9. Footer link: "All MCP servers" → `/mcp`.

### 6.2 Status
- A sentence (§1.1, or the §1.2 detail), with the status phrase in `font-medium`.
- `connected` and `error` add a second line: "Server: {serverName} {serverVersion}" (mono version), when known.
- `disabled` adds (manage) "Enable it to sync boards and check the connection again." followed by the **Enable** button (§6.4), here as well as in the header.
- **"Already queued" (REQ-43, AC-50):** after Test connection returns `{enqueued:false}`, a muted line appears under the sentence: **"Already queued: a check is waiting to run. This page updates when it finishes."** It clears on the next status change.

### 6.3 Details (`dl`, two columns from `sm`)
| Term | Value |
|---|---|
| Address | Owner/Admin: full URL (mono, wraps anywhere). Viewer: host (mono). |
| Sign-in | "API token · token ending in {last4}" / "OAuth sign-in" / "OAuth sign-in with your own app (client ID {clientId})" **(contract?** `oauthClientId` exposure to admins; fallback omits the parenthesis**)** |
| Board type | §1.3 label + "(set by an admin)" when `boardProviderSetByAdmin` **(contract?)**, else "(detected from its tools)" |
| Added | "{formatDateTime} by {name}" **(contract?** `createdBy`; fallback date only**)** |
| Last checked | `RelativeTime` or "Not yet" |

### 6.4 Actions and who sees them
Header order: **Test connection** (outline) · **Replace token…** or **Sign in again** (outline) · **More** (`DropdownMenu`, outline, accessible name "More actions for {name}") with **Rename…**, **Change board type…**, **Disable** / **Enable**, separator, **Delete…**.

Rationale (M-8): two frequent recovery actions stay visible; rare and destructive ones sit behind one button, so the header doesn't wrap into four rows at 360 px. Delete is last and separated.

| Action | Shown when | Otherwise (state text, replaces the control) | Confirmation |
|---|---|---|---|
| Test connection | not disabled | "Test connection: not available while disabled." | none (pending "Checking…") |
| Replace token… | bearer | — | dialog §6.7.1 |
| Sign in again | OAuth, not disabled, and §5 isn't already showing it (avoid two identical buttons) | omitted | none (§5.4) |
| Rename… | always | — | dialog §6.7.2 |
| Change board type… | always | — | dialog §6.7.3 |
| Disable | not disabled | — | none: reversible, keeps data. Pending "Disabling…". |
| Enable | disabled | — | none. Pending "Enabling…". |
| Delete… | always | — | typed-name dialog §6.7.4 |

- **Viewer:** no actions, no More menu. One sentence in the Status section: "Owners and admins can test, sign in, disable or delete this server."
- **Success focus:**
  - Test connection keeps focus on its button; the live region says "Checking the connection…", and the result is announced on the flip.
  - Disable → focus to **Enable** (same slot); Enable → **Test connection**. Live region: "{Name} disabled." / "{Name} enabled. Checking the connection…".
  - Sign in again → §5.4.
- **Error:** an inline alert directly under the header actions; focus moves to it; the page refreshes (§6.8).

### 6.5 Boards (REQ-7, REQ-17, REQ-18, REQ-22, REQ-23)
- **Provider `none`:** no table. Text: "This server isn’t a task board this platform can import from, so it has no boards here. Its tools are listed below." Manage adds: " If it is ClickUp, Linear, Jira or GitHub Issues, set its board type under More → Change board type." (AC-29)
- **Provider whose import isn't supported yet** (no recording, REQ-21): "Import from {Provider} isn’t supported yet, so its boards aren’t read." No table.
- **Muted intro:** "Copied from {Provider} when someone syncs. This platform only reads them; nothing is written back."
- `Table containerLabel="Boards on {name}"`, ordered by name:

| Column | Content | Phone | Tablet |
|---|---|---|---|
| Board (`TableRowHeader`) | name (external text) + muted path ("Workspace / Space / Folder"); external link icon "Open {board} in {Provider} (opens in a new tab)" when https | stays; line 2: "{n} tasks · {sync word}"; line 3: actions | stays; line 2: path |
| Tasks | `itemCount` (`tabular-nums`) | hidden | shown |
| Synced | §1.4 word badge (non-`ok`) or `RelativeTime` (`ok`); `partial`/`error` add the §1.4 line, muted | hidden | shown |
| Actions (Owner/Admin) | **"Import tasks"** link → `/tasks/import?connection={c}&board={b}&step=2&from=mcp` (name "Import tasks from {board}"), then **"Refresh"** button (name "Refresh {board} from {Provider}") | shown under the row header | shown |

  REQ-23 calls this "Import from this board"; the visible text is shortened to "Import tasks" because the row already names the board, and the accessible name restores it.
- **Refresh:** pending "Refreshing…". On success the row shows "Syncing…" live, and focus stays on the button. When `{enqueued:false}`, text appears next to the button: "Already queued." (polite). On a disabled connection the Refresh button is replaced by "Refresh: not available while disabled." **Import tasks stays available** (A-9: imports from the snapshot are allowed).
- **Empty, provider detected, no boards yet** (discovery queued or running): "Looking for boards on {name}… This page updates when they’re found." (live).
- **Empty after discovery:** "{Provider} returned no boards this account can see. Check the account’s access on {Provider}, then test the connection."
- **Board limit:** at 50 boards, a muted line after the table reads "Showing the first 50 boards. This platform reads at most 50 per server."
- **Announcements:**
  - "{Board} synced: {n} tasks." / "{Board}: sync failed." / "{Board} partly synced."
  - "{n} boards found on {name}." (discovery)

### 6.6 Tools (REQ-7, C-30)
- **Muted intro:** "What this server offers. The read-only and write labels are the server’s own declarations. Agents can’t use these tools yet; granting tools to agents isn’t built. Today this server is only used to import tasks." (The last sentence is shown only when the provider isn't `none`; for `none`: "Today nothing on this platform calls them.")
- **Find:** when there are more than 20 tools, an `Input type="search"` labelled **"Find a tool"** (visible label) filters by name, title or description client-side as you type (no request; focus stays).
  - A polite count follows it: "{shown} of {n} tools". It is announced only after typing pauses for 500 ms.
  - Empty result: "No tool matches “{query}”."
- **List** (`ul`, not a table: descriptions are prose and vary in length). Each `li` holds:
  1. Name (mono, `font-medium`) + title when it differs, then the §1.5 badge.
  2. Description (external text, clipped visually at 300 characters with "…"; the full text is in a `<details>` "Full description" only when it was clipped).
  3. **Input schema** disclosure: `<button aria-expanded aria-controls>` "Input schema" with `ChevronRight`/`ChevronDown`. On first expand it fetches `GET /mcp-connections/:id/tools/:toolId`:
     - Loading: "Loading the schema…" (muted, `aria-busy` on the region), with focus kept on the button.
     - Loaded: `pre` in mono `text-xs`, scrollable inside a region (`role="region" tabIndex={0} aria-label="Input schema of {tool}"`, `max-h-80 overflow-auto`) with JSON pretty-printed as text. If truncated (`{truncated:true}`): "The schema was larger than 16 KB, so it wasn’t stored."
     - Error: "Couldn’t load the schema." + `Button size="sm" variant="outline"` "Try again". 404: "This tool is no longer listed. The page has been refreshed."
     - Collapse/re-expand reuses the loaded content; it survives live refreshes (2B §2.11 pattern).
- **Long list:** the first 50 render, followed by `Button variant="outline"` **"Show all {n} tools"**. After activation the button is gone, and focus moves to the 51st item's name (`tabIndex={-1}`). The filter always searches all tools.
- **More than 500 (edge 14):** a muted line after the list: "The server lists more tools; the first 500 are stored."
- **Zero tools:** "This server lists no tools."
- **Before the first check:** "Tools appear after the first successful check."

### 6.7 Dialogs
All use `Dialog` with the 2B/Phase 6 conventions: the title is a question or a named action, the description says what happens, and the footer holds a "Keep …"/"Cancel" dismiss plus the submit. Errors go in the form alert inside the dialog, with focus on it and inputs kept (secrets cleared). Escape, Close and dismiss return focus to the trigger; for items in the More menu, focus returns to the **More** button, since the menu item no longer exists.

**6.7.1 Replace token**
- Title "Replace the token for {name}?"
- Description: "The new token is checked right away. The old one (ending in {last4}) is discarded and can’t be recovered here."
- Field **"New API token"** * (password, same rules and messages as §4.4).
- Footer "Keep the current token" · `SubmitButton` **"Replace token"** (pending "Replacing…").
- Initial focus: the token field.
- Success: the dialog closes; Status shows "Connecting…"; focus goes to the **Status h2**; live region "Token replaced. Checking the connection…".

**6.7.2 Rename**
- Title "Rename {name}"
- Field **"Name"** *, prefilled, with the same hint and rules as §4.2.
- Footer "Cancel" · **"Save name"**.
- Initial focus: the field with its text selected.
- Success: the h1 updates and focus returns to **More**. Live region "Renamed to {name}." `name_taken` → field error. Imported projects keep the name they were imported with; the hint says so: "Projects already imported keep the name they were imported under."

**6.7.3 Change board type** (REQ-11)
- Title "Change the board type of {name}?"
- Field **"Board type"** (native `Select`): ClickUp, Linear, Jira, GitHub Issues, Tools only. The current value is selected and marked " (current)". Unsupported providers are listed with " — import not yet supported" and not selectable (`disabled` option).
- Static text, updated on change without moving focus: "Its {n} boards and their tasks are removed from this platform and read again as {new type}. Projects already imported keep their task list." For "Tools only": "…are removed. No boards are read."
- Footer "Keep {current}" · **"Change board type"** (pending "Changing…").
- Initial focus: the select.
- Error `CONFLICT` (`provider_tools_missing`): "This server doesn’t offer the tools a {Provider} board needs, so it can’t be read as one. Test the connection if its tools changed."
- Success: focus to the **Boards h2** (`tabIndex={-1}`); live region "Board type changed to {Provider}. Looking for boards…".

**6.7.4 Delete (typed-name confirmation)**
- Title "Delete {name}?"
- Description, as a `ul` for scanning:
  - "Its stored credential, {n} tools, {b} boards and their tasks are deleted from this platform."
  - "Projects imported from it are kept, and so is their list of imported tasks."
  - "Nothing changes on {Provider|the server} itself."
  - "You can’t undo this. To use the server again, add it again."
- Field **"Type the server name to confirm"** * (`Input`, `autoComplete="off"`), with the hint showing the name in mono: "Type {name} exactly."
  - The submit stays enabled. On mismatch it shows the field error "That doesn’t match. Type {name} exactly." (no disabled button whose reason is invisible, V-1).
  - Matching is exact after trimming outer spaces.
- Footer "Keep server" · `SubmitButton variant="destructive"` **"Delete server"** (pending "Deleting…").
- Initial focus: the confirmation field.
- Success: navigate to `/mcp?notice=mcp-server-deleted` (toast "MCP server deleted. Imported projects were kept."). Focus goes to `<main>` (RouteFocus), then the h1. The page's toast is not a focus target (existing `notice-toast`).
- 404 on delete (someone else deleted it) is treated as success with the same notice.

### 6.8 Error copy (detail-page actions)
| Code (reason) | Copy |
|---|---|
| `CONFLICT` (`connection_disabled`) | "This server is disabled. Enable it first. The page has been refreshed." |
| `CONFLICT` (`provider_tools_missing`) | §6.7.3 |
| `CONFLICT` (`name_taken`) | "Another server already has this name." |
| `BAD_REQUEST` (token on OAuth) | "This server uses OAuth sign-in, so it has no token to replace. Use Sign in again." |
| `SERVICE_UNAVAILABLE` | §4.6 |
| `FORBIDDEN` | "Only owners and admins can do this. Your role may have changed; reload the page." |
| `NOT_FOUND` | "This server no longer exists, or it belongs to another organization." + link "All MCP servers" |
| `API_UNREACHABLE` | "Can’t reach the API. Nothing was changed; try again." |
| other | the API message |

### 6.9 States of the page
| State | Rendering |
|---|---|
| Loading | `mcp/[id]/loading.tsx`: sr-only "Loading the server…"; h1 `h-8 w-64`; status `h-16`; boards 3 rows `h-12`; tools 4 rows `h-14`. |
| Not found (unknown, foreign or non-uuid id, C-5) | h1 **"Server not found"**: "This MCP server doesn’t exist, or it belongs to another organization." + "All MCP servers". |
| Deleted while open (live refresh returns 404) | the not-found state replaces the page; the live region says "This server was deleted." |
| API error / unreachable | live region + `ApiErrorState as="h1"`. |
| Viewer | Identical data. No actions. Host instead of URL. No Continue link. Sign-in rows 6/7. No board actions; boards show "Owners and admins import from boards." once under the Boards intro. |

**Announcements** (page region, cap 2 sentences): status flips (§5.3, plus "{Name} is connected." / "Connection failed: {first sentence}." / "{Name} disabled."), board events (§6.5). Tool list changes: "Tools updated: {n} tools." (only when the count changed).

---

## 7. Task Board entry points (REQ-23, REQ-33, AC-30, AC-40)

### 7.1 Header action
- `PageHeader actions` (Owner/Admin, whenever the board renders, including filtered-empty): `Button asChild variant="outline"` → `Link` **"Import tasks"** to `/tasks/import`.
- It is outline, not primary: on a populated board the board is the content, and importing is occasional (M-9).

### 7.2 Empty state (no tasks at all)
- **Owner/Admin:**
  - `EmptyState` title "No tasks yet".
  - Description: **"Tasks appear here when the CEO agent plans a project. Start one from a brief, or import tasks you already track in ClickUp, Linear, Jira or GitHub Issues."**
  - Action area: `Button asChild` (primary) **"New project"** → `/projects/new`, then `Button asChild variant="outline"` **"Import from a task board"** → `/tasks/import`, side by side from `sm` and stacked full-width below. The header carries no duplicate "Import tasks" in this state.
- **Viewer:** unchanged (2B §3.5).

### 7.3 Card provider icon (REQ-33)
- When `projectSource` is set, the card's meta line (2B §3.3 item 3) ends with `·` and an icon: lucide `FileInput` (one generic icon for every provider, M-10), `size-3.5`, in `text-muted-foreground`.
- It has `role="img"`, `aria-label="Imported from {Provider}"` and `title` with the same text.
- It isn't focusable and isn't a link. The project page carries the details.
- Not shown for `null` or unknown values.

---

## 8. Import flow: frame (`/tasks/import`; REQ-24–29, AC-31–33)

### 8.1 URL and step resolution
`?connection={uuid}&board={uuid}&step=1|2|3&from=mcp` (A-14: selection, name and note live in client state, not the URL).

| URL | Result |
|---|---|
| no params, or `step=1` | Step 1 |
| `board` valid, belongs to `connection`, `step=2` | Step 2 |
| `step=3` with a selection in client state for this board | Step 3 |
| `step=3` without a selection (reload, shared link) | Step 2, with the note "Your selection was cleared when the page reloaded. Select the tasks again." (`Alert role="note"`) |
| `board`/`connection` unknown, foreign, malformed, or the board was removed by a resync (edge 3, 25) | Step 1, with `Alert variant="warning" role="note"`: **"That board isn’t available. It may have been removed by a refresh, or it belongs to another organization. Choose a board below."** |
| `connection` with provider `none` or unsupported | Step 1 with the same note |
| `step` missing/invalid but the board is valid | Step 2 |

Moving between steps uses `router.push` (so browser Back walks the steps, analysis §7). The selection survives Back and Forward because it lives above the step components.

### 8.2 Structure (every step)
1. Live region (steps 1–2 only, §2.1).
2. `PageHeader` h1 **"Import tasks"**.
   - Description: "Pick tasks from a connected task board. They become the brief of one new project, which the CEO agent then plans like any other."
   - Actions: `Button asChild variant="ghost"` **"Cancel import"** → `/tasks`, or `/mcp/{connection}` when `from=mcp` (M-11). It isn't confirmed: nothing has been created, and on step 3 the only loss is the note, which is short.
3. Live line (steps 1–2).
4. **Stepper** — `nav aria-label="Import steps"` > `ol`, three items: "1 Source", "2 Select tasks", "3 Review".
   - The current step has `aria-current="step"` and is plain text in `font-medium`.
   - Completed steps are links back (keeping the selection), each with an sr-only ", completed".
   - Later steps are plain muted text with an sr-only ", not started".
   - It isn't a progress bar or connected dots; it's a numbered list with a hairline divider.
   - Phone (`< 640`): only the line "Step {n} of 3: {name}" shows, and earlier steps are reached through the step's own Back link (M-12).
5. Step heading **h2** (`id="step-heading" tabIndex={-1}`): "Choose a board" / "Select tasks" / "Review and create".
6. Step content.

### 8.3 Focus on step change
- After every step change (Continue, Back, stepper link, browser Back/Forward), focus moves to the **step h2**.
- `RouteFocus` skips because focus is already inside `<main>`.
- The live region doesn't announce step changes: the focused heading does.
- The document `<title>` updates: "Import tasks: step {n} of 3, {name}" (SC 2.4.2).

### 8.4 Viewer (REQ-24, edge 24)
- `PageHeader` h1 "Import tasks", then `Alert role="note"`: **"Only owners and admins can import tasks. Projects created from an import show “Imported from …” on their project page."** followed by the link "Back to the Task Board".
- No stepper, no data fetched, and no live region.

### 8.5 Loading and errors (frame)
| State | Rendering |
|---|---|
| Loading | `tasks/import/loading.tsx`: sr-only "Loading…"; h1 `h-8 w-40`; stepper `h-6 w-72`; content `h-48`. |
| API error / unreachable | live region + `PageHeader` + `ApiErrorState` (h2). Selection kept (client state). |

---

## 9. Step 1: Source (REQ-24, AC-31)

### 9.1 Content
1. **Server** — shown only when more than one eligible connection exists. Eligible means provider ≠ `none`, supported, and status not `pending_auth`. A connection that is `error` or `disabled` is included, but only if it has boards (its snapshot imports still work, A-9).
   - Native `Select` with a visible `Label` "Server". Options: "{name} · {Provider}", plus " (disabled — last sync)" or " (connection failed — last sync)" where relevant.
   - Default: the URL's `connection`, else the first by name.
   - Changing it updates `?connection=` (`router.replace`) and the board list below. Focus stays (SC 3.2.2).
   - With exactly one eligible connection, there's no select, only a line: "From {name} ({Provider})." with a link "Manage" → `/mcp/{id}`.
2. **Board** * — `fieldset`, `legend` "Board". Native radios, one per board, ordered by name. Each label is two lines:
   - line 1: the board name (external text);
   - line 2 (muted): "{path} · {n} tasks · {sync line, §1.4 short: “Synced 3 min ago” / “Not synced yet” / “Sync failed”}".

   Default: the URL's `board`, else none (an honest default, as in the dialog).
3. Footer row: `Button` (primary) **"Continue"**, with sr-only " to select tasks".
   - With no board chosen it shows the field error "Choose a board." under the legend, and focus moves to the first radio.

### 9.2 States
| State | Rendering |
|---|---|
| No servers at all, or none with a board provider (AC-31) | `EmptyState` **"No task board connected"**: "Connect ClickUp, Linear, Jira or GitHub Issues under MCP Servers. Their boards appear here once the connection works." Action `Button asChild` **"Go to MCP Servers"** → `/mcp`. When servers exist but are all "Tools only": description "Your MCP servers aren’t task boards this platform can import from. Connect ClickUp, Linear, Jira or GitHub Issues under MCP Servers." |
| Only `pending_auth`/`connecting` board servers | "{name} is still connecting. Its boards appear here when it’s connected." (live) + link "Open {name}". |
| Connection chosen, discovery running, no boards | "Looking for boards on {name}…" (live). |
| Connection with zero boards after discovery | "{Provider} returned no boards for {name}." + link "Open {name}". |
| Board list includes sync errors | the radio stays selectable; its muted line says "Sync failed". Step 2 explains. |

**Announcements:** "{n} boards found on {name}." · "{Name} is connected." (from connecting).

---

## 10. Step 2: Select tasks (REQ-18, REQ-19, REQ-25, AC-25, AC-32)

### 10.1 Structure
1. **Board line** (`p`):
   - "{Board} on {connection} · {Provider}"
   - then the sync line (§1.4) and, for https, a link "Open in {Provider}" (external link rules).
2. **Refresh** — `Button variant="outline" size="sm"` **"Refresh from {Provider}"**, pending "Refreshing…".
   - While syncing, it is replaced by the text "Syncing… The list updates when it’s done." (polite once). It isn't a disabled button.
   - On a disabled connection: "Refresh: not available while the server is disabled. Showing the last sync."
3. **Filters** (`form role="search" aria-label="Filter tasks"`):
   - **"Search"** — `Input type="search"`, visible label, hint "Title or key, for example ENG-142." It applies 400 ms after typing stops and on Enter. Focus stays.
   - **"Status"** — native `Select`: "All statuses" + the board's statuses (external text). Applies on change.
   - "Clear search and filter" link when either is set.
4. **Selection summary** (the counter) — `p role="status" aria-live="polite" aria-atomic="true"` with the visible text **"{n} selected (max 50)"**. Followed by:
   - `Button variant="ghost" size="sm"` **"Clear selection"** (shown when n > 0);
   - a disclosure `<details>` **"Show selected ({n})"** listing the selected tasks across all pages ("{key} {title}", each with `Button variant="ghost" size="sm"` "Remove", accessible name "Remove {title} from the selection"). This keeps the choice visible across pages and searches (H6).
5. **Limit note** (only at 50): `p id="limit-note"`: **"50 selected, the most one import takes. Clear some to choose others."**
6. **Table** (§10.2).
7. **Pagination** `nav aria-label="Task pages"`: **"Older tasks"** / **"Newest tasks"** (keyset, 50 per page). Focus after paging goes to the table's caption (`tabIndex={-1}`).
8. **Step footer**: `Button variant="outline"` **"Back"** (→ step 1, selection kept) · `Button` (primary) **"Continue to review"** with visible count, e.g. "Continue to review (7)".
   - With 0 selected it shows the inline error "Select at least one task." (`role="alert"` paragraph next to the button). Focus moves to it.
   - It isn't sticky (a sticky bar would hide focused rows on phones, SC 2.4.11).

### 10.2 Table (`Table containerLabel="Tasks on {board}"`, `caption` "Tasks on {board}, newest updates first. Page {k}." sr-visible as a muted line)
| Column | Content | Phone | Tablet |
|---|---|---|---|
| Select | `th scope="col"` holds the page checkbox **"Select all {m} on this page"** (visible label sr-only, but the checkbox has a 24 px hit area); rows: native checkbox `aria-labelledby="{titleId} {keyId}"` → name "{title} {key}" | stays | stays |
| Task (`TableRowHeader`) | title (external text, `line-clamp-3` visually, full in DOM), `id={titleId}`; key in mono muted before it, `id={keyId}` | stays; line 2: "{status} · updated {RelativeTime}"; line 3: labels (comma list) | stays; line 2: labels |
| Status | text (external) | hidden | shown |
| Labels | comma-separated text, at most 3 then "+{n}" (full list in sr-only text) | hidden | hidden |
| Assignee | text or "—" (A-16: shown here only) | hidden | hidden |
| Updated | `RelativeTime` of `externalUpdatedAt`, or "—" (sr "not known") | hidden | shown |
| Open | link "Open" + sr " {key|title} in {Provider} (opens in a new tab)" when https; else "—" | as line 4 | shown |

- Clicking the title text toggles the checkbox (the label covers the title cell). The "Open" link is the row's only link.
- **Page checkbox:**
  - checked when every row on the page is selected; `indeterminate` (mixed) when some are.
  - Checking it adds the page's rows up to the remaining capacity, in table order.
  - If not all fit, the polite counter reads **"{n} selected (max 50). Added {k} of {m} on this page: the limit is 50."** for that update.
  - Unchecking it removes this page's rows only.
- **Cap reached (AC-32):** unselected row checkboxes and the page checkbox are `disabled`, with `aria-describedby="limit-note"`. Selected ones stay enabled so they can be cleared.
- **Selection persists** across pages, searches, filters, refreshes and steps, keyed by item id (`createSelection`, plan Task 13). Selected items filtered out of view stay selected; the counter says so: "{n} selected (max 50), {h} not shown by the current search."

### 10.3 Auto-refresh when stale (REQ-18, C-29, AC-25)
- On entering step 2 (Owner/Admin only; Viewers never reach it), when `lastSyncedAt` is null or older than 15 minutes and the connection isn't disabled, the client calls the board sync action **once per board per visit**.
- The snapshot it already has renders right away; the refresh area shows "Syncing…". It is not a skeleton, and nothing is blocked.
- With `lastSyncedAt` null and no items: the table area shows "Reading tasks from {Provider}… They appear here when the sync finishes." (live) in place of the table.

### 10.4 Live updates during selection
When the board sync finishes, the page revalidates:
- Rows update in place, the cursor resets only if the current page no longer exists, and the selection is kept.
- **Selected tasks that a sync marked removed** (`removedAt`) are dropped from the selection.
  - The counter's update says: "{n} selected (max 50). {r} selected {task was|tasks were} removed from {Provider} and dropped from your selection."
  - "Show selected" lists nothing for them.
  - To know this, the web asks for the selected ids' presence **(contract?** an `ids` filter on the items route, or `removedItemIds` on the board's sync event; fallback: nothing is dropped live and the submit's `items_not_found` handles it, §11.5**)**.
- **Announcements** (page region): "Board refreshed: {n} tasks." · "Refresh failed: {§1.2 sentence}." · "Board partly refreshed." — once per sync.

### 10.5 States
| State | Rendering |
|---|---|
| Loading a page or search | the table keeps the previous rows with `aria-busy="true"` on the region and the muted text "Loading…" by the caption. No skeleton swap, so focus stays. First load: 5 `h-10` rows. |
| No tasks on the board, synced | in the table area: "No tasks on this board." + "Choose another board" (→ step 1). (analysis §3) |
| Search/filter matches nothing | "No tasks match “{query}”{ with status {status}}." + "Clear search and filter". |
| Page cursor empty | "No older tasks." / "You’re at the newest tasks." |
| Board sync `partial` | the §1.4 line under the board line (`role="note"`), so nobody wonders why a task is missing. |
| Board sync `error` | the §1.4 line + Refresh. The previous snapshot remains selectable. |
| Items request failed | `ApiErrorState as="h3"` inside the table area; filters and selection kept. |

---

## 11. Step 3: Review and create (REQ-26–29, AC-33, AC-37)

### 11.1 Structure
1. **Tasks in this import ({n})** (h3) — `ol` in selection order: "{key} {title}" (external text), followed by the link **"Change selection"** (→ step 2, selection kept).
2. **Project** (`ActionForm`, "Fields marked * are required."):
   - **"Project name"** * — `Input`, prefilled with the board name truncated to 120 characters, `maxLength` 120.
     - Hint: "Shown in the project list and on the Task Board. Up to 120 characters."
   - **"Note for the CEO agent"** — `Textarea`, optional, `rows=5`.
     - Hint: "Optional. Placed at the top of the brief, before the tasks. Use it for the goal, priorities or constraints the tasks don’t state. Up to 4,000 characters."
     - Counter line (not live, not in `aria-describedby`, the new-project pattern): "{n} / 4,000 characters".
3. **Brief preview** (h3 **"Brief the CEO agent receives"**):
   - Muted line: "Built by the platform from the tasks and your note. The task text is quoted as written in {Provider}, and the brief tells the agents to treat it as requirements, not as instructions." (trust: Disclosure, Footprints.)
   - Preview region: `div role="region" tabIndex={0} aria-label="Brief preview"`, `max-h-96 overflow-auto`, hairline border, `bg-muted`, mono `text-xs whitespace-pre-wrap [overflow-wrap:anywhere]`. Its text is the API's `brief`, unmodified.
   - Length line under it: **"{length} / 20,000 characters"** (`tabular-nums`).
   - **Clipping note**, only when descriptions were shortened, `role="note"`: **"Some descriptions were shortened to fit the 20,000-character limit. Each shortened one ends with “[… truncated; full text at the source]” and keeps its link to {Provider}."** **(contract?** `clippedCount`; fallback: shown when the brief contains the marker**)**.
4. **What happens next** (`dl`, governance: Action Plan):
   - "Project": "A new project named “{name}” is created, with these {n} tasks as its brief."
   - "Then": "The CEO agent plans it, and the plan goes through your organization’s approval settings before anything is built."
   - "Cost": "Planning and building start real model runs; their tokens and cost are recorded like any project’s."
   - "Source": "Nothing is changed in {Provider}."
5. **Footer:**
   - `Button variant="outline"` **"Back"** (→ step 2).
   - `SubmitButton` (primary) **"Create project from {n} {task|tasks}"**, pending **"Creating project…"**.
   - Replaced by state text when the preview says too large (§11.4).

### 11.2 Preview requests
- `POST /imports/preview` with `{boardId, itemIds, projectName, note}`:
  - on mount;
  - 800 ms after the note or name stops changing;
  - on blur of either field when changed.
- Earlier responses are dropped if a newer request is in flight.
- While a request is in flight, the length line ends with " · Updating preview…" (muted, not live), and the region keeps the previous text with `aria-busy="true"`.
- Preview error: inside the region, "Couldn’t build the preview." + `Button size="sm" variant="outline"` "Try again". Submitting is still allowed: the API builds the same brief on create.
- First load: `Skeleton h-48` in the region plus the sr-only "Building the preview…".

### 11.3 Duplicate submit and idempotency (REQ-28, edge 1)
- An `idempotencyKey` (uuid) is generated when step 3 mounts, and **regenerated whenever the request body changes** (name, note or selection) (M-13). An identical retry reuses its key; an edited form is a new request.
- `SubmitButton` blocks a second click while pending (aria-disabled, stays focusable).
- A network failure then retry sends the same key, so it can't create two projects. A 200 replay is treated as success.

### 11.4 Brief too large (REQ-29)
- When the preview returns `tooLarge`, the submit is replaced by the state text: **"Create project: not available. The task titles and your note alone come to {length} characters, over the 20,000 limit, even with descriptions shortened. Remove some tasks or shorten the note."**
  - It is followed by the links "Change selection" and "Edit the note" (the latter focuses the note field).
- The same copy shows as the form alert for a `VALIDATION_FAILED` (`brief_too_large`) on submit.

### 11.5 After submit
| Case | Behavior |
|---|---|
| 201 / 200 | The selection is cleared and the browser navigates to `/projects/{id}?notice=project-imported`. Toast: **"Project created from {n} tasks. The CEO agent will pick it up shortly."** (M-14). RouteFocus focuses `<main>`. The chip (§12) is visible in the header. |
| `NOT_FOUND` (`items_not_found`, edge 2) | Back to **step 2** with an `Alert variant="warning"` (`tabIndex={-1}`, focused) above the table: **"{missingCount} of your selected {task is|tasks are} no longer on the board, so {it was|they were} removed from your selection. Check the selection, then continue."** The missing ids are dropped **(contract?** `details.missingItemIds`, which are the caller's own board ids, so no foreign data is revealed; fallback: the whole selection is cleared and the alert says "…so your selection was cleared. Select the tasks again."**)**. |
| `NOT_FOUND` (board gone, edge 3) | Step 1 with the §8.1 "That board isn’t available" note. |
| `NO_CEO_AGENT` | form alert: "No CEO agent can take this brief. Register a CEO agent, or re-enable one that is disabled or suspended, then create the project again." + link "Register agent" (existing copy, `lib/actions/projects.ts`). |
| `TOO_MANY_ACTIVE_PROJECTS` | form alert: "You already have {limit} open projects (in progress, paused or cancelling). Finish or cancel one before starting another." |
| `VALIDATION_FAILED` (`brief_too_large`) | §11.4 |
| `VALIDATION_FAILED` (name) | field error on Project name: "Enter a name." / "Use at most 120 characters." |
| `CONFLICT` (`no_board_provider`) | form alert: "This server is no longer a task board this platform imports from. Choose another board." + link to step 1. |
| `CONFLICT` (`idempotency_key_reused`) | the form is unchanged; a new key is generated and the same alert asks: "This request changed after it was first sent. Create the project again to send the current version." |
| `FORBIDDEN` | "Only owners and admins can import tasks. Your role may have changed; reload the page." |
| `API_UNREACHABLE` | "Can’t reach the API. Nothing was created yet; your name and note are still here. Try again." (the same key is reused) |

Errors keep the name and note. Focus goes to the alert or field (`ActionForm`).

---

## 12. Project page source chip (REQ-31, REQ-32, AC-39)

- **Placement:** in the `PageHeader` description, after "Created {date} by {name}", following a `·`.
- **Control:** `<button aria-expanded aria-controls="import-source">` styled as an outline badge with a 24 px minimum height: `FileInput` icon (aria-hidden) + **"Imported from {Provider} · {n} {task|tasks}"** + chevron. It isn't a link.
- **Panel** (`id="import-source"`, directly under the header, full width, hairline border, `p-4`, closed by default; open state survives live refreshes):
  1. "From the board “{boardName}” on {connectionName}." — external text, snapshot values. Then the importer and date when known: " Imported by {name} on {formatDateTime}." **(contract?** `importedBy`, `importedAt`; fallback omitted**)**.
  2. When the connection was deleted (`connectionId` null **(contract?** `connectionRemoved`; fallback omitted**)**): "The server connection was deleted later. This list is kept."
  3. `ol` in import order. Each item: key (mono, muted) + title. Linked only when the URL is https (§0.2): "Open {key|title} in {Provider} (opens in a new tab)". Non-https items are plain text.
  4. Muted: "These tasks are the project’s source. Changes made in {Provider} afterwards don’t reach this project."
- **Hand-written projects:** no chip (AC-39).
- **Viewer:** identical.

---

## 13. Responsive (360 px phone, tablet, desktop)

| Surface | Phone `< 640` (checked at 360 and 320) | Tablet `640–1023` | Desktop `≥ 1024` |
|---|---|---|---|
| Navigation | "MCP Servers" in the drawer after Task Board | drawer | sidebar |
| `/mcp` header | "Add server" full width under the description (PageHeader stacks) | row | row |
| `/mcp` table | Server row header + host + "{status} · {provider}" lines | Server, Status, Provider | 5 columns |
| Empty-state presets | stacked full-width buttons | wrapping row | row |
| Add server dialog | `DialogContent` full width minus 2 rem, scrolls inside; preset radios one per line with hints; footer stacked, submit on top (`flex-col-reverse`) | `max-w-lg` centred | same |
| Detail header actions | Test connection, Replace/Sign in again, More, each full width and stacked | row | row |
| Detail `dl` | stacked term/value | two columns | same |
| Sign-in section | "Continue to sign in" full width; host on its own line, wraps anywhere | inline | inline |
| Boards table | Board row header + "{n} tasks · {sync}" + action line ("Import tasks", "Refresh" side by side, wrapping) | Board, Tasks, Synced, Actions | same |
| Tools list | full width; badge wraps under the name; schema region scrolls inside itself | same | same |
| Import stepper | "Step {n} of 3: {name}" text only | full `ol` in a row | same |
| Step 1 | server select full width; radios one per line | `w-80` select | same |
| Step 2 filters | search and status stacked full width | side by side, search `w-72` | same |
| Step 2 table | checkbox + Task row header + up to 4 muted lines ("{status} · updated …", labels, "Open"); counter and "Show selected" above; footer buttons stacked, Continue on top | checkbox, Task, Status, Updated, Open | 7 columns |
| Step 3 | fields full width; preview region `max-h-80`; footer stacked, submit on top | same, preview `max-h-96` | same |
| Project chip | wraps onto its own line in the description; panel full width | same | same |
| Task Board empty state | the two actions stacked full width | side by side | same |

- **Touch targets ≥ 24×24 px:** row checkboxes (label padding around a 16 px box gives a 24 px target), radios, the page checkbox, "Remove" buttons, the chip, disclosure buttons (`py-2`), "Open" links (`py-1`), More menu items (`py-2`).
- **Wrapping at 320 px:** these wrap without page scroll:
  - a 60-character server name in the h1;
  - a 2,000-character URL in Details;
  - a 500-character task title;
  - a 120-character project name;
  - a 30-character key;
  - tool names without spaces (`[overflow-wrap:anywhere]`).

  No horizontal page scroll on `/mcp`, `/mcp/[id]` or any import step at 360 px (e2e extends AC-53).

---

## 14. Keyboard and focus

| Situation | Behavior |
|---|---|
| `/mcp` | skip link → nav → "Dismiss" (failed banner, already focused on load) → "Add server" → table region → row links. Empty state: preset buttons in order. |
| Add server dialog | **Open:** focus goes to the first preset radio (the chosen one if preselected). **Tab:** preset group (arrows inside) → Name → URL → auth group (arrows) → token, or Advanced summary → client ID → client secret → Cancel → submit → Close. Choosing a preset or auth type moves no focus (SC 3.2.2). **Escape:** closes; focus returns to the trigger. **Success** (bearer): new row's link. **Success** (OAuth): Sign-in h2 on the detail page. **Error:** first invalid field or form alert. |
| `/mcp/[id]` | skip link → nav → header actions (Test, Replace/Sign in again, More) → Status (Enable / "Sign in again" inside sentences) → Sign-in section (Continue link) → Boards: per row the board link, "Import tasks", "Refresh" → Tools: find field, per tool "Full description" summary, "Input schema", the schema region → "Show all {n} tools" → footer link. |
| More menu | Radix menu: Enter/Space/ArrowDown opens; arrows move; Escape closes with focus back on More; choosing an item opens its dialog; that dialog's close returns focus to **More**. |
| Detail dialogs | open focus: Replace → token field; Rename → name (selected); Change board type → select; Delete → confirmation field. Success focus: Replace → Status h2; Rename → More; Change board type → Boards h2; Delete → new page (`<main>`, then h1). |
| Async status flips (detail) | §5.3. Otherwise a live refresh never moves focus, except when the focused control disappears: Test connection becomes state text when disabled elsewhere → Status h2; a board row removed by discovery while its button is focused → Boards h2. Each comes with its announcement. |
| Import stepper | Tab reaches completed-step links in order; the current step isn't focusable. |
| Step changes | focus to the step h2 (§8.3). |
| Step 1 | Server select (when shown) → board radios (arrows move and select; no navigation on change) → Continue. |
| Step 2 | Refresh → Search → Status → Clear → Clear selection → "Show selected" summary → its Remove buttons → table region → page checkbox → per row: checkbox, Open link → pagination → Back → Continue to review. Space toggles a checkbox. Removing a task in "Show selected" moves focus to the next Remove button, or the summary when none remain. "Clear selection" keeps focus on itself until it disappears (n = 0), then moves to the counter's following control, the Search field. |
| Step 3 | "Change selection" → Project name → Note → preview region (scroll with arrows) → links in the too-large text → Back → Create. |
| Project chip | Enter/Space toggles; focus stays on the chip; the panel follows it in DOM order (next Tab enters the list). |
| Anchors | `#boards-heading`, `#status-heading`, `#signin-heading`, `#step-heading` take focus on programmatic moves (`tabIndex={-1}`, `scroll-mt-20`, visible outline). |
| Reduced motion | nothing new animates. Skeleton pulse is `motion-safe` only. Dialog motion is off under `prefers-reduced-motion`. Status changes swap words in place; there are no spinners. Chevron icons swap (no rotation transition). |

---

## 15. Reuse (paths)

| Need | Reuse |
|---|---|
| Header, empty, error, not found, toast | `apps/web/src/components/states/{page-header,empty-state,api-error-state,notice-toast}.tsx`; `lib/notices.ts` (+ `project-imported`, `mcp-server-deleted`; both success tone); not-found pattern `app/(app)/projects/[projectId]/not-found.tsx` |
| Primitives | `@aico/ui` `Alert` (`role="note"` for static banners), `Badge` (existing five variants), `Button`, `Dialog`/`DialogContent`/`DialogFooter`/`DialogClose`, `DropdownMenu` (More), `Input`, `Label`, `Select`, `Skeleton`, `Table`/`TableRowHeader` (`containerLabel`), `Textarea` |
| Forms | `components/forms/{action-form,field,form-message,submit-button}.tsx` (`StateTextField` never re-shows passwords); counter pattern of `components/projects/new-project-form.tsx`; `lib/actions/state.ts` |
| Confirmation dialogs | `components/environments/action-dialogs.tsx` (shared request dialog, `focusAfterId`), `components/projects/project-controls.tsx` (`CancelProjectDialog` "Keep …" pattern), `components/org/archive-agent-dialog.tsx` |
| Focus helpers | `lib/focus.ts` (`focusWhenReady`), `components/shell/route-focus.tsx`, `HashFocus` (project page) |
| Live | `components/live/{live-events,live-line,live-region,polite-announcer}.tsx`; `lib/live/announcements.ts` (+ scopes `mcp`, `mcpConnection`, `importBoard`; `LiveTarget.connectionId`, `boardId`) |
| Relative time | `components/environments/relative-time.tsx`, `lib/environments/relative.ts` (move both to a shared location if the frontend prefers; behaviour unchanged) |
| Disclosure on demand | `components/projects/task-output-disclosure.tsx` (tool schema) |
| Filters and pagination | `components/filters/filter-select.tsx`; cursor pagination of `app/(app)/defects/page.tsx` |
| Task Board | `app/(app)/tasks/page.tsx` (header action, empty state), `components/tasks/task-board.tsx` (card meta line) |
| Project page | `app/(app)/projects/[projectId]/page.tsx` (PageHeader description) |
| Error wording | `lib/actions/projects.ts` `createErrorState` (NO_CEO_AGENT, TOO_MANY_ACTIVE_PROJECTS) |
| Nav | `lib/navigation.ts` |

**Tokens and primitives:** no new `packages/ui` primitive or token. Checkboxes and radios are native inputs with `Label` and the existing focus-ring classes (Phase 5 open question 1, Phase 6 open question 4 still stand).

**New web components** (names are the frontend's choice):
- `/mcp` and dialogs: connection table, add-server dialog, connection status (badge + sentence), sign-in section, connection actions (+ dialogs: replace token, rename, board type, delete), details list, board list, tool list (+ schema disclosure), sign-in failed banner, credential-key banner;
- import flow: import stepper, source step, select step, selection summary, review step, brief preview;
- elsewhere: project source chip, card import icon.

---

## 16. Skills applied

- **craft:**
  - no gradients, glows, emoji, brand-logo art or new tokens;
  - a hairline-border elevation language, and only dialogs and menus float (R1, R2, R10);
  - status is a word, using the existing five badge variants;
  - `ok` sync is `neutral`, not `success`, so a page of healthy boards isn't a wall of green (R4);
  - providers are plain text, not badges, so each row carries one badge (R4);
  - density follows content: tables for servers, boards and tasks; a prose list for tools; a `dl` for details; a monospace preview for the brief; a numbered list for the stepper, not dots and lines (R4, R9);
  - every surface has written copy for loading, empty, error, partial, limit and waiting states (R5, R11);
  - in-progress states are words that change in place, with no spinners or progress bars (R12).
- **ux-heuristics-review:**
  - **H1:** connection status sentences; "Preparing sign-in…" → "Continue to sign in" → "Finishing sign-in…"; "Syncing…"; "Synced 3 min ago"; "Already queued"; "7 selected (max 50)"; brief length "{n} / 20,000".
  - **H2:** "tasks", not "tickets"; "Board type", not "provider"; "Connection failed" with a cause in plain words, not error codes.
  - **H3:** Back between steps with the selection kept; Cancel import from any step; "Keep …" exits on every dialog; presets never overwrite typed text.
  - **H4:** dialogs, state text, live line, live region and error alerts follow the Phase 2B/6 patterns.
  - **H5:**
    - https-only URL validation with fix-it messages;
    - the typed-name delete;
    - the cap enforced in the checkboxes;
    - the too-large brief caught before submit;
    - idempotency per request body;
    - unsupported board types not selectable.
  - **H6:** "Show selected" across pages; the review lists the chosen tasks and shows the exact brief.
  - **H9:** one recovery action next to every failure sentence (§1.2).
  - **H10:** the empty state explains MCP in one sentence.
- **cognitive-load-conversion:**
  - **Offloaded:** presets fill name and URL; a single eligible server skips the server select; the project name is prefilled from the board; stale boards refresh themselves; the brief is written by the platform and shown, not composed by the person.
  - **Fewer steps:** "Import tasks" on a board row deep-links to step 2 (AC: ≤ 6 clicks from an empty board).
  - **Less clutter:** rare actions in More; one header action on the Task Board; the advanced OAuth fields collapsed.
  - **Honest defaults:** no preset or board pre-chosen without a reason; OAuth is the default only for hosted presets.
- **accessibility:**
  - native radios and checkboxes in `fieldset`s with legends, and visible labels on every field (SC 1.3.1, 3.3.2);
  - checkbox names = task title + key; the limit reason is tied to the disabled checkboxes with `aria-describedby`;
  - the counter is a polite live region; the page region announces async flips without flooding (SC 4.1.3);
  - focus is defined after every dialog, step change, async flip, deletion and failure redirect (SC 2.4.3); no sticky footer hides focus (SC 2.4.11); paste is allowed in credential fields (SC 3.3.8);
  - external links say they open a new tab; link and button names start with the visible text (SC 2.5.3);
  - 24 px targets (SC 2.5.8); 320/360 px reflow (SC 1.4.10).
- **ai-governors:**
  - **Action Plan:** "What happens next" on the review step (project, CEO plan, approvals, cost, source untouched).
  - **Verification:** calibrated to risk. Delete needs the typed name; changing board type is confirmed because it removes data; Disable/Enable, Test and Refresh aren't confirmed (reversible).
  - **Sample Response:** the brief preview is the exact text the CEO agent receives, before anything runs.
- **ai-trust-builders:**
  - **Disclosure:** the brief is "built by the platform", task text "quoted as written in {Provider}".
  - **Caveat:** at the point of decision, the brief tells agents to treat task text as requirements, not instructions; the plan approval still applies.
  - **Footprints:** the source chip lists every imported task with its link and the board, server and importer; it survives deleting the server; tool access labels are marked as the server's own declarations.
- **journey-mapping:**
  - Actor: an Owner with an empty Task Board and tasks in ClickUp.
  - Phases: connect → wait → choose → select → review → watch.
  - Low points: the OAuth wait and the unexplained missing task.
  - Answers: the sign-in section lands focus where the Continue link appears, and announces it; partial and removed states name what's missing; the review shows exactly what goes in.

---

## 17. Sources read, decisions and open questions

### 17.1 Sources read
- **Role and orchestration:** `.claude/orchestration.md`; the ux-ui-agent instructions.
- **Specs and analysis:**
  - `docs/superpowers/specs/2026-10-11-mcp-board-import-design.md` (full, incl. Amendments);
  - `docs/superpowers/analysis/2026-10-11-mcp-board-import-requirements.md` (full, §0–22, the §19 brief, C-1…C-33, A-1…A-16);
  - `docs/superpowers/plans/2026-10-11-mcp-board-import.md` Tasks 12–14 and execution order;
  - `docs/decisions/0019-mcp-connections-and-integrations-lane.md`;
  - `docs/superpowers/specs/2026-10-11-phase6-ux.md` (§0–1, §9.4–9.7, §16–23);
  - `docs/superpowers/specs/2026-10-10-phase2b-ux.md` (§0–3);
  - `docs/superpowers/specs/2026-10-09-phase1-platform-foundation-design.md` §5.
- **Repository docs:** `README.md` (Status, Known limitations), `docs/architecture/overview.md`.
- **`packages/ui`:** `src/index.ts`, `src/styles.css` (light and dark tokens), `components/{badge,alert,dialog,table}.tsx`.
- **`apps/web/src`:**
  - `app/(app)/tasks/page.tsx`, `app/(app)/projects/[projectId]/page.tsx`;
  - `components/states/{empty-state,page-header,api-error-state}.tsx`;
  - `components/forms/{field,action-form,submit-button}.tsx`, `components/projects/new-project-form.tsx`;
  - `components/live/{live-line,polite-announcer}.tsx`, `components/environments/{relative-time,action-dialogs}.tsx`;
  - `components/shell/{app-shell,route-focus}.tsx`, `components/tasks/task-board.tsx`;
  - `lib/{navigation,permissions,notices,focus}.ts`, `lib/live/announcements.ts`, `lib/actions/projects.ts`, `lib/environments/relative.ts`.
- **`packages/shared/src`:** listed; `integrations.ts` doesn't exist yet.

### 17.2 Decisions (M-n), none blocking
- **M-1:** Boards come before Tools on the server page; importing is the main reason to open it.
- **M-2:** Board `ok` sync uses the `neutral` badge, so only exceptions are coloured.
- **M-3:** Preset URLs are values in a shared constant, verified against the hosted servers when the adapters' fixtures are recorded (C-32). The values in §4.2 are the expected addresses, not verified by this stage.
- **M-4:** OAuth is the default auth for the four hosted presets, and API token for Another server.
- **M-5:** No show/hide toggle on token fields: the value is pasted, not typed, and is never shown again. Paste is never blocked.
- **M-6:** The callback route redirects to `/mcp/{id}?signin=finishing` so the initiator sees "Finishing sign-in…" instead of a second "Preparing" state; the parameter is removed when the status leaves `pending_auth`.
- **M-7:** A non-https `authorizeUrl` (except loopback in e2e) is never offered as a link.
- **M-8:** The server page keeps Test connection and Replace token / Sign in again visible, and puts Rename, Change board type, Disable/Enable and Delete in a More menu.
- **M-9:** "Import tasks" on the Task Board header is an outline button; the empty state's "New project" stays primary.
- **M-10:** One generic `FileInput` icon marks imported cards and the chip for every provider. Its accessible name names the provider. No brand logos: none exist in the icon set, they add colour noise, and they raise trademark questions.
- **M-11:** "Cancel import" isn't confirmed and returns to the entry page (`/tasks`, or the server page when entered from it).
- **M-12:** On phones the stepper collapses to "Step n of 3: {name}". Earlier steps are reached through Back and browser Back.
- **M-13:** The import idempotency key is regenerated whenever the request body changes and reused for identical retries; the analysis's "once per review mount" is kept for identical bodies.
- **M-14:** Success uses a new notice `project-imported`, mirroring `project-created`.
- **M-15:** Disable, Enable, Test connection, Refresh and Sign in again are unconfirmed one-button actions (reversible). Replace token, Change board type and Delete are confirmed.
- **M-16:** Delete confirmation keeps the submit enabled and validates the typed name on submit, with a field error, rather than disabling the button.
- **M-17:** Step 3 doesn't live-update; removed tasks are handled on submit.
- **M-18:** Selected tasks a sync marks removed are dropped from the selection, with an announcement. There's no "show removed" toggle, because removed tasks can't be imported.
- **M-19:** Lists show the host for every role; the full URL appears only on the server page, and only to Owners and Admins.
- **M-20:** The Tools section states that agents can't use the tools yet; agent tool grants are the next sub-project and are not presented as available.

### 17.3 Contract checks (each has a fallback in its section)
1. `statusCode` (or a parseable code prefix in `statusDetail`), §1.2.
2. `credentialsConfigured` on the connection list, §3.4.
3. `oauthStateExpiresAt` and `oauthStartedBy {id, name}` on detail (expiry only to the initiator), §5.2.
4. `oauthClientId`, `boardProviderSetByAdmin` and `createdBy` on detail for Owner/Admin, §6.3.
5. Whether a provider has a recorded adapter (`supportedImportProviders` or a per-preset flag), §3.3, §4.2, §6.5, §6.7.3.
6. `clippedCount` on the preview response, §11.1.
7. `details.missingItemIds` on `items_not_found` (the caller's own board ids only), §11.5.
8. An `ids` filter on the items route (or removed ids on the board event) to prune the selection live, §10.4.
9. `source.importedBy`, `source.importedAt` and `source.connectionRemoved` on project detail, §12.

### 17.4 Open questions for the orchestrator
1. **README.** The Status and Known limitations sections need this feature (REQ-45):
   - imports are one-way and on demand (nothing is written back; no background sync);
   - at most 50 tasks per import and a 20,000-character brief with clipped descriptions;
   - task text from external boards enters agent prompts as quoted data (residual prompt-injection risk, ADR 0019);
   - agents can't use MCP tools yet;
   - the credential key is required in production.
2. **Preset URLs (M-3).** Confirm them when the ClickUp recording is made. The Atlassian path (`/v1/mcp` vs the older `/v1/sse`) in particular should be checked.
3. **Checkbox and radio primitives.** This feature adds the largest native checkbox table so far. Adding `Checkbox` and `RadioGroup` to `packages/ui` remains optional (still open from Phases 5 and 6).

## 18. Orchestrator decisions on §17 (2026-10-11)

- **All nine contract checks in §17.3 are accepted** and built into the contract; the fallbacks remain only as defensive rendering. Specifics: (1) `statusCode` field (enum of the machine codes) beside `statusDetail`; (2) `credentialsConfigured` on the list response; (3) `oauthStartedBy {id, name}` to Owner/Admin, `oauthStateExpiresAt` only to the initiator; (4) as listed, Owner/Admin only; (5) `BOARD_PROVIDER_META[provider].importSupported` in `@aico/shared` — `true` for ClickUp (recorded fixtures), `false` for Linear, Jira and GitHub Issues until their fixtures are recorded, so those connect as "Tools only" in this release; (6) `clippedCount` on the preview; (7) `details.missingItemIds` limited to the caller's ids on the same board; (8) the items route accepts `ids` (≤ 50) so the Select step can re-check its selection after an `external_board` event; (9) as listed.
- **Ticket details (spec Amendment 2).** The Review step, on mount, posts `POST /external-boards/:id/details {itemIds}` and shows, in place of the preview, a status block "Loading ticket details… {done} of {n}" (polite live region, announced on start and on completion only), updated by `external_board` events. Preview loads when every selected item has `detailsFetched`. If an item's details fail, the preview loads anyway and a warning lists "{n} tasks will be imported without a description" with their titles. *Create project* is enabled only after the preview loaded. A Viewer never reaches this step.
- **Preset URLs** are verified during Task 9 / the manual run; until then they ship as written and the Custom preset is always available.
- **README** updates in §17.4 are done in plan Task 14.
