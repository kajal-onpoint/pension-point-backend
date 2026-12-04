# Pension Point — API (backend)

NestJS API, worker, database migrations, seed data, and **canonical** `packages/shared`.

## Setup

```bash
corepack enable
pnpm install
cp .env.example .env
# Windows local Postgres: pnpm db:setup
pnpm db:migrate && pnpm db:seed
docker compose up -d   # optional: Redis, MinIO, Mailpit
pnpm dev               # API :4000, worker
```

## Docs

- Split guide: `docs/ops/repository-split.md` (in this tree if copied from monorepo)
- Architecture: `docs/07-architecture.md`

Pair with **pension-point-frontend**; set frontend `API_ORIGIN` to this backend.
