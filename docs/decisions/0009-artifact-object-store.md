# ADR 0009: Content-addressed artifact store behind an interface, filesystem first

- **Status:** Accepted (2026-10-10)

## Context
Phase 3 agents produce documents (requirements, backlog, technical plan) that later agents read and owners download. The architecture overview reserves object storage for large artifacts, and the agent execution contract already describes `ArtifactRef { storageKey, sha256 }` with "content is not stored in the DB row". There is no S3-compatible service in local development, and the owner asked for recommendations to be applied without waiting.

## Decision
`packages/artifact-store` exposes `ArtifactStore { put(key, bytes) → { sha256, size }, get(key, sha256) → bytes, exists(key) }`. The `filesystem` driver (default root `.data/artifacts`, `ARTIFACT_STORE_DIR`) writes each object once (temporary file, fsync, then `link()` to the final key, which fails if the key already exists — so an object can never be replaced), stores it under a server-generated key built only from ids, and verifies the sha256 on every read. An `s3` driver is reserved and fails fast if selected. Objects are written before the database row that references them, so a failure can leave an unreferenced object (swept by `pnpm artifacts:gc`) but never a row without content.

## Consequences
- No new infrastructure for development; one directory to back up with the database.
- The worker and the API must share the store root (same machine in development). A multi-host deployment needs the `s3` driver.
- Content addressing makes tampering detectable; an object that fails verification is never served.
- Markdown exports are rendered on demand, so formatting can improve without rewriting stored artifacts.
