# Splitting frontend and backend into separate repositories

Pension Point is developed as a **monorepo** (`apps/web`, `apps/api`, shared `packages/*`). Teams can ship **two Git repositories** while keeping the same runtime architecture: Next.js on one host, NestJS on another, connected via `API_ORIGIN` and `/api/v1` rewrites.

This doc is the canonical guide for that split. The monorepo remains valid for full-stack work until you cut over CI and remotes.

**Naming:** backend repo = `pension-point-backend` (contains `apps/api`). Frontend repo = `pension-point-frontend` (contains `apps/web`).

---

## What moves where

| Backend repo (`pension-point-backend`) | Frontend repo (`pension-point-frontend`) |
|----------------------------------------|------------------------------------------|
| `apps/api` | `apps/web` |
| `apps/worker` | `packages/ui` |
| `packages/shared` **(canonical contract)** | `packages/shared` *(copy; keep in sync with backend)* |
| `packages/rules-engine`, `workflow-engine`, `doc-templates` | — |
| `db/migrations`, `seed/` | — |
| `scripts/` (db, seed, platform-user) | — |
| `infra/`, `docker-compose.yml` | — |
| Backend `.env` (DB, Redis, auth secrets) | Frontend `.env` (`API_ORIGIN` + public vars) |
| Playwright optional (API e2e only) | `e2e/`, Playwright (may target staging API) |

**Worker** always goes with the **backend** repo (same DB/Redis).

---

## Shared package (`@pp/shared`)

Both apps import Zod schemas, permissions, and enums from `@pp/shared`. After the split:

1. **Treat the backend repo’s `packages/shared` as source of truth** for contract changes.
2. When the API changes request/response shapes, update `packages/shared` in the backend repo, then **copy or cherry-pick** the same folder into the frontend repo (or publish `@pp/shared` to a private registry and pin versions in both repos).

Do not duplicate business logic in the frontend repo—only types and Zod.

---

## Local development (two repos)

**Terminal 1 — backend** (Postgres running, migrate/seed once):

```bash
cd pension-point-backend
pnpm install
cp .env.example .env   # DATABASE_URL, SEED_DEV_PASSWORD, …
pnpm db:migrate && pnpm db:seed
pnpm dev               # :4000
```

**Terminal 2 — frontend**:

```bash
cd pension-point-frontend
pnpm install
cp .env.example .env   # API_ORIGIN=http://localhost:4000
pnpm dev               # :3000
```

Browser: `http://localhost:3000` (staff) or `http://kmc.localhost:3000` (KMC users).

---

## Production / staging

- Deploy **backend** to your container host (e.g. Railway). Migrations run from the backend pipeline.
- Deploy **frontend** to your static/Node host (e.g. Vercel). Set **`API_ORIGIN`** to the public API base URL (no trailing path).
- Prefer keeping the browser on **same-origin** `/api/v1` via Next.js rewrites (see `apps/web/next.config.ts`) so httpOnly auth cookies stay first-party. Cross-origin API + cookies requires a separate auth/CORS design—avoid unless necessary.

See also `docs/ops/staging.md` (monorepo staging notes; same env names apply per repo).

---

## Generate the two folders (from monorepo root)

```bash
pnpm split:repos
# or: pnpm split:repos -- --out E:\Onpoint
```

Creates:

- `../pension-point-backend/`
- `../pension-point-frontend/`

Each folder is a standalone pnpm workspace with its own `README.md`, `.env.example`, and CI workflow. Review, `git init`, and push to separate remotes.

Options:

- `--out <dir>` — parent directory (default: parent of monorepo root)
- `--dry-run` — print what would be copied, no writes

---

## Alternative: `git subtree split`

If you need history per repo without the extract script:

```bash
git subtree split -P apps/api -b split/api
# … repeat for each path, or use the extract script for a clean layout
```

The extract script rearranges paths into a conventional backend/frontend workspace layout; subtree split preserves history but keeps monorepo paths.

---

## Team workflow after split

| Role | Repo | Main folders |
|------|------|----------------|
| Backend | `pension-point-backend` | `apps/api`, `db/`, `packages/shared` (owner) |
| Frontend | `pension-point-frontend` | `apps/web`, `packages/ui` |
| Contract change | Backend first | Sync `packages/shared` to frontend before release |

Coordinate releases when `packages/shared` changes: bump both repos in the same release window or use a published `@pp/shared` version.

---

## Monorepo scripts (unchanged)

Until cutover, the root repo still supports:

- `pnpm dev` — API + web + worker
- `pnpm db:migrate` / `pnpm db:seed`

Use the monorepo for combined PRs; use split repos when remotes and CI are separated.