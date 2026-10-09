# ADR 0004: Fastify API with a shared Zod contract

- **Status:** Accepted (2026-10-09)

## Context
The brief allows Fastify or NestJS and requires runtime validation and strict types. The web app and API must agree on request and response shapes.

## Decision
Use Fastify 5 with `fastify-type-provider-zod`. All request and response schemas live in `@aico/shared` and are used by both the API (validation and serialization) and the web app (form validation and response parsing). Errors use one shape: `{ error: { code, message, details? } }`.

## Consequences
- One source of truth for the contract; drift between the two sides fails type checking or tests.
- Less framework structure than NestJS. Module boundaries are kept by convention (`modules/<domain>/{service,routes}.ts`) and review.
- Response validation adds a small per-request cost. Payloads in Phase 1 are small.
