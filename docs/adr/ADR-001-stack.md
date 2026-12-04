# ADR-001 — Technology stack
Status: **Accepted** by the Product Owner, 30 Nov 2026 (D-09); the onPoint engineering lead may still revise it · Date: 30 Nov 2026

## Context
A multi-tenant government financial platform needs strong typing, a mature relational database with row-level security, reliable background jobs, high-quality bilingual PDF output, a web admin and staff portal, and a pensioner mobile app. It must be built quickly with Claude Code and maintained by a small team.

## Decision
TypeScript end to end in a pnpm/Turborepo monorepo:
- API: NestJS, PostgreSQL 16 (RLS), Drizzle ORM + SQL migrations, Zod, BullMQ/Redis, OpenAPI.
- Web: Next.js App Router, Tailwind, shadcn/ui, TanStack Query, next-intl.
- Mobile: Expo React Native.
- PDFs: Handlebars templates rendered by headless Chromium (Playwright) in a worker.
- Storage: S3-compatible (MinIO locally).
- Testing: Vitest, Testcontainers, Playwright.
- Containers, cloud-agnostic; hosted in India.

## Consequences
+ One language across engines, API, web and mobile; shared Zod schemas.
+ RLS gives defence in depth for tenant isolation.
+ Pure engines are easy for Claude to test thoroughly.
− NestJS/Drizzle RLS needs a careful transaction-per-request pattern (documented in 07 §4).
− If the team prefers PHP/Laravel or Java/Spring (common in government projects), the domain docs still apply. Only CLAUDE.md §3–5 and this ADR change.
