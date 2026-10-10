# ADR 0010: Coding agents edit files only; all execution runs in rootless Podman

- **Status:** Accepted (2026-10-10)

## Context
Phase 4 agents write code. Agent-authored code must never run on the worker host, and the agent itself must not be able to read or change anything outside its task. The model transport is the local `claude` CLI (ADR 0007). The owner chose rootless Podman for sandboxes; Podman 4.9.3 is installed and verified (rootless, cgroups v2).

Probes on 2026-10-10:
- `claude -p --tools Read,Write,Edit,Glob,Grep --permission-mode acceptEdits` with cwd = a scratch workspace created a file inside the workspace; reading `../outside/secret.txt` and writing `../outside/pwned.txt` were denied and reported in `permission_denials`; no shell tool exists, so it cannot run commands.
- `podman run --rm --network=none --read-only --tmpfs /tmp --memory=512m --pids-limit=256 --cpus=1 --user 1000:1000 --cap-drop=all --security-opt no-new-privileges node:24-alpine` ran Node 24 as uid 1000 and an outbound connection failed with `ENETUNREACH`.
- Tools combined with `--json-schema` (cwd inside the repository's `.data`): the agent created two files with its tools and still returned a schema-valid `structured_output` (6 turns, $0.0015, no denials), so coding runs use the same structured-output path as planning runs.
- `--userns=keep-id --user $(id -u):$(id -g)` with the workspace bind-mounted: a file the container wrote under `node_modules` is owned by the host user, so the worker deletes workspaces without privileges.
- Escape and memory probe (same coding argv, workspace under `.data`): reading an absolute path outside the workspace, `~/.claude/.credentials.json`, `Glob` and `Grep` with an out-of-tree `path`, and a workspace symlink pointing outside were all denied (`permission_denials` lists all five; no secret bytes in the output). A committed `CLAUDE.md` and `CLAUDE.local.md` carrying canary instructions were **not** loaded with `--setting-sources ""`. Guardrails still reject `claude*.md`, `agents.md`, `.claude/` and `.mcp.json` as defence in depth. Repeat on every CLI upgrade.

## Decision
A coding run has two halves. The **agent half** is the CLI with file tools only, its working directory set to a fresh per-run workspace, no added directories, no MCP servers, no settings, and the allowlisted environment of ADR 0007. The **execution half** is `packages/execution-sandbox`: every install, build and test runs in a rootless Podman container with the workspace bind-mounted, a read-only root filesystem, a non-root user, all capabilities dropped, `no-new-privileges`, CPU, memory, process and wall-clock limits, and no network except during `npm ci --ignore-scripts` against a lockfile agents cannot modify. The worker never runs repository code on the host.

## Consequences
- Agent confinement is enforced by the CLI's permission policy, not by the kernel; the probe is part of the test suite's fixtures and must be repeated on CLI upgrades (with the ADR 0007 probe). Defence in depth comes from the Podman half: nothing the agent writes executes outside the container.
- Agents cannot run tests themselves; they get check results and log tails back from the orchestrator for one corrective attempt.
- The install step needs registry access; a registry mirror or vendored cache can remove that later.
- The `fake` sandbox driver keeps unit tests and e2e independent of Podman; integration tests exercise the real driver when Podman is present and are skipped with a clear message otherwise.
- Install network (security review S-L3): the install container uses the default network, so it can reach any external host, not only the registry; the worker host's loopback is not reachable. Mitigations: no secrets or tokens in the container, `--ignore-scripts`, a lockfile agents cannot change, and a shared npm cache mounted read-only once warm (one per lockfile). A registry mirror with egress filtering would close it.
- Disk (S-M1): `--ulimit fsize` (512 MiB per file), `--ulimit nofile=4096`, the workspace mounted `nosuid,nodev`, and a watchdog that stops a step when the workspace passes 2 GiB.
