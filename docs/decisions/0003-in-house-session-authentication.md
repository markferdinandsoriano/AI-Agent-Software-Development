# ADR 0003: In-house session authentication

- **Status:** Accepted (2026-10-09)

## Context
Phase 1 needs sign-up, sign-in, sessions, organizations, roles and invitations. Authentication events must appear in the same append-only audit log as other changes, and authorization must sit in one layer that the future worker also respects. Libraries such as Better Auth bring their own organization and member tables, which would become the core domain model.

## Decision
Implement authentication in `apps/api`: argon2id password hashing (`@node-rs/argon2`), 256-bit random session tokens stored only as SHA-256 hashes, an httpOnly `SameSite=Lax` cookie, 7-day sliding expiry with a 30-day absolute lifetime, single-use 72-hour invitation tokens, per-IP rate limiting on authentication routes, and identical errors for unknown email and wrong password (with timing equalization).

## Consequences
- Full control over the organization model and the audit trail. Everything is covered by integration tests.
- More code to maintain. Password reset, email verification, MFA and SSO are not included and are in the backlog.
- The web app keeps its own cookie with the same token on its origin and forwards it to the API. The browser never talks to the API directly.
