# Agent Skill Links — Design

**Status:** Approved in conversation 2026-10-10. Awaiting written-spec review.

## Goal

Let an owner attach Claude Agent Skills to an agent by pasting links (GitHub or any other site), the same way skills are added to Claude. In this iteration the links are **stored and shown only**: nothing is downloaded, and agent execution does not load them yet.

## Decisions

| Question | Decision |
|---|---|
| What happens to a link? | Stored as text. The server never fetches it. |
| Where do skills live? | Per agent, on the versioned `AgentConfigVersion`, like `capabilities`. |
| Capabilities box | Kept. Skills is a separate box next to it. |
| Allowed hosts | Any host, `https` only. |

## Behaviour

### Form (register and edit agent)

- A **Skills** textarea directly below **Capabilities**, name `skills`.
- Hint: *One link per line, for example https://github.com/anthropics/skills/tree/main/skills/pdf*
- Parsed like capabilities: split on line breaks, trim, drop blank lines. The web parser also removes exact duplicates, keeping the first occurrence, so pasting the same link twice is not an error.
- Validation errors appear under the box and name the offending line (`skills.N`), using the existing nested-error handling in `apps/web/src/lib/actions/state.ts`.

### Validation (`packages/shared/src/schemas/agents.ts`)

A `skillLinkSchema` applied to each entry:

- Trimmed, at most 2,048 characters, no null characters.
- Parses as an absolute URL with protocol `https:`. Rejected otherwise (`http:`, `javascript:`, `data:`, relative paths, plain text) with the message *Enter an https:// link*.
- No username or password in the URL. Rejected with *Links must not contain credentials*.

On `agentConfigInputSchema`:

- `skills: z.array(skillLinkSchema).max(20, 'At most 20 skills').refine(unique, 'Skills must be unique').default([])`.
- `.default([])` keeps existing API callers, seeds and test fixtures that omit `skills` valid.
- A new configuration version (`POST /agents/:id/config-versions`, `configVersionInputSchema`) has no default: omitted `skills` keeps the previous version's skills, and `skills: []` clears them (QA API-1). Agent creation keeps `.default([])`.
- Uniqueness is exact string match after trimming. (The API rejects duplicates; the web form never sends them because its parser de-duplicates.)

`agentConfigVersionSchema` gains `skills: z.array(z.string())`.

### Data (`packages/database`)

- `AgentConfigVersion.skills String[] @default([])`.
- New Prisma migration adding the column as `TEXT[] DEFAULT ARRAY[]::TEXT[]` (same shape as `capabilities`). PostgreSQL fills the default into existing rows, so earlier versions read as `[]`.

### API (`apps/api/src/modules/agents`)

- `service.ts` writes `config.skills` when creating a config version; `mappers.ts` returns it.
- Because skills are part of the config, changing them creates a new version, exactly like any other config field. Submitting identical config (including identical skills) stays a no-op under the existing rules.
- No new endpoints. No outbound network requests.

### Version diff and audit (`packages/shared/src/diff.ts`)

- Add `skills` to `DIFFABLE_CONFIG_FIELDS` with label **Skills**.
- Compared and rendered the same way as capabilities (order-sensitive compare, joined list for display, "None" when empty).
- The audit log records the change through the existing config-version path; no audit changes are needed.

### Display (`apps/web/src/components/agents/config-summary.tsx`)

- New **Skills** row in the config summary.
- Each skill is an `<a href={url} target="_blank" rel="noopener noreferrer nofollow">` whose visible text is the full URL, rendered as text (never as HTML).
- `href` is only ever a value that passed `skillLinkSchema`, so it is always `https:`. The component also checks the protocol before rendering a link and falls back to plain text otherwise, as defence in depth against legacy or hand-edited rows.
- Empty list shows **None**, matching capabilities.

## Out of scope

- Fetching, importing or snapshotting `SKILL.md` or skill folders.
- Reading a skill's name or description from its front matter.
- An organisation-wide skills library or picker.
- Pinning beyond what the link itself encodes (paste a tag or commit URL to pin).
- Loading skills during agent execution. The orchestration engine ignores the field for now.

## Testing

- **Shared schema:** valid GitHub and non-GitHub `https` links pass; `http:`, `javascript:`, `data:`, relative, plain text, credentials, over-length and null-character entries fail; 21 entries fail; duplicates fail; omitted `skills` parses to `[]`.
- **Diff:** a skills change is reported with label **Skills**; reordering is a change, as with capabilities; no change when both empty.
- **API:** create an agent with skills and read them back; update skills creates a new version; invalid link returns 400 with the `skills.N` path; existing tests that omit skills still pass.
- **Web unit:** form parser trims, drops blanks and de-duplicates; `ConfigSummary` renders links with `target="_blank"` and `rel="noopener noreferrer nofollow"`, renders a non-https stored value as plain text, and renders a script-like URL as text.
- **E2E:** register an agent with a skill link and see it as a link on the agent page.
