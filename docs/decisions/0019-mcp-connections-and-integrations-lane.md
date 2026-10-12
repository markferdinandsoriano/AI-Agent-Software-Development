# ADR 0019: MCP connections, stored credentials and the integrations lane

- **Status:** Accepted (2026-10-11)

## Context
The owner wants to import tickets from external task boards (ClickUp, Linear, Jira, GitHub Issues) and to manage "MCP" from the sidebar. Every such vendor now ships a hosted MCP server, so one MCP client can reach all of them, where vendor REST clients would mean one integration each. MCP has no standard "list tasks" operation: each server names its tools differently. Until now the platform stored no user-supplied credential in the database (GitHub used `GITHUB_TOKEN` from the environment), and only the worker talks to external systems (`docs/architecture/overview.md`).

## Decision
1. **Connector:** organizations register remote MCP servers (Streamable HTTP, legacy SSE fallback) authenticated by a bearer token or by OAuth per the MCP authorization spec (RFC 9728/8414/7591, PKCE S256). Local `stdio` servers are not supported.
2. **Board access:** a thin `BoardAdapter` per known provider maps that server's read-only tools to a normalized board/item snapshot. Unknown servers can be connected but not imported from. No model is used to read boards.
3. **Who calls out:** only the worker, through `@aico/mcp-client`, on a new `integrations` queue with its own claim loop. This includes OAuth discovery, registration, code exchange and refresh. The API validates input, encrypts, enqueues and reads snapshots; it never imports `@aico/mcp-client` (lint rule and boundary test).
4. **Credentials:** `@aico/credentials` (Node built-ins only), AES-256-GCM with a random 12-byte IV, AAD bound to organization and connection, key `INTEGRATION_CREDENTIALS_KEY` (base64, 32 bytes) and a per-row key version for rotation. The API encrypts; the worker decrypts and re-encrypts refreshed tokens under a row lock.
5. **Outbound guard:** https only (loopback allowed in development), resolved-address deny list (private, loopback, link-local, CGNAT, multicast, unspecified; v4, v6 and mapped v6) with the connection pinned to the checked address, no cross-origin redirects, time and size caps.
6. **Import:** a selection of 1–50 tickets becomes one new project whose brief is built mechanically, with ticket text quoted as data. The existing pipeline and its approvals run unchanged.

## Consequences
- One generic client and four small adapters instead of four vendor integrations; a vendor renaming a tool breaks a fixture test, not production data.
- A new secret (`INTEGRATION_CREDENTIALS_KEY`) is required by api and worker; losing it means every connection must be re-authenticated.
- OAuth sign-in has a short asynchronous step (discovery job before the redirect, exchange job after it), surfaced in the UI through SSE.
- Ticket text from outside the organization reaches agent prompts through the brief. Mitigated by quoting and by the plan approval gate; a residual prompt-injection risk is accepted and recorded.
- Granting agents MCP tools (next spec) can reuse the stored connections and the discovered tool list through the CLI transport's `--mcp-config`/`--allowedTools`, keeping `--strict-mcp-config`.
- The GitHub-connection work (ADR 0018) defines the same encryption scheme inside `packages/git-provider`; the two should converge on `@aico/credentials`.
