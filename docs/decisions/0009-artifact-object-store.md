# ADR 0009: Content-addressed artifact store behind an interface, filesystem first

- **Status:** Accepted (2026-10-10)

## Context
Phase 3 agents produce documents (requirements, backlog, technical plan) that later agents read and owners download. The architecture overview reserves object storage for large artifacts, and the agent execution contract already describes `ArtifactRef { storageKey, sha256 }` with "content is not stored in the DB row". There is no S3-compatible service in local development, and the owner asked for recommendations to be applied without waiting.

## Decision
`packages/artifact-store` exposes `ArtifactStore { put(key, bytes) → { sha256, size }, get(key, sha256, { expectedSize }) → bytes, exists(key) }`. `get` checks the open file's size before reading and refuses anything larger than `max(expectedSize, 256 KiB)`. The API receives only `readOnlyArtifactStore(store)` (`{ get, exists }`, frozen); `list` and `remove` live on a separate `ArtifactStoreMaintenance` interface used only by `artifacts:gc` in the worker. A symlinked store root is refused and a group- or world-accessible root is tightened to `0700` at startup. The `filesystem` driver (default root `.data/artifacts`, `ARTIFACT_STORE_DIR`) writes each object once (temporary file, fsync, then `link()` to the final key, which fails if the key already exists — so an object can never be replaced), stores it under a server-generated key built only from ids, and verifies the sha256 on every read. An `s3` driver is reserved and fails fast if selected. Objects are written before the database row that references them, so a failure can leave an unreferenced object (swept by `pnpm artifacts:gc`) but never a row without content.

## Consequences
- No new infrastructure for development; one directory to back up with the database.
- The worker and the API must share the store root (same machine in development). A multi-host deployment needs the `s3` driver.
- Content addressing makes tampering detectable; an object that fails verification is never served.
- Markdown exports are rendered on demand, so formatting can improve without rewriting stored artifacts.
- Trust boundary (Phase 3 security review): the root and its parent directories are operator-controlled and trusted. The driver refuses a symlinked root, tightens a group- or other-accessible root to 0700, creates every directory below it 0700, refuses any symlink below the root and opens objects with `O_NOFOLLOW`, but it checks intermediate directories by path (`lstat`) before using them, so a process running as the same user could still race a swap between the check and the use. That is accepted for a single-user development store; a hardened driver would walk with directory file descriptors (`openat`-style) or use the `s3` driver.
