# Hosted environment (staging)

One hosted environment for the whole build phase (Product Owner, 30 Nov 2026): no separate stage, UAT or prod until the app is complete. It holds **synthetic data only** (CLAUDE.md §7): no real pensioner, employee or bank data, ever.

## What runs where

| Piece | Where | How it builds |
|---|---|---|
| Web (`apps/web`) | Vercel project `pension-point-web`, functions in `iad1` (next to the API) | `apps/web/vercel.json` |
| API (`apps/api`) | Railway service `@pp/api`, public domain `ppapi-production-4891bdad.up.railway.app` | Railpack. Build `pnpm turbo run build --filter=@pp/api`, start `pnpm --filter @pp/api start`, health check `/api/v1/health`, `PORT=8080` |
| Worker (`apps/worker`) | Railway service `@pp/worker`, private only | Railpack. Build `pnpm turbo run build --filter=@pp/worker`, start `pnpm --filter @pp/worker start` |
| Migrations | Railway service `db-migrate`, private, runs once per deploy then exits | Start `pnpm db:roles && pnpm db:migrate && pnpm db:seed && pnpm db:roles --check`, restart policy Never, redeploys when `/db/**`, `/seed/**`, `/scripts/db-*.ts` or `/packages/shared/src/**` change. The seed only creates missing rows, so re-running it on every deploy is safe |
| Postgres 16 | Railway `Postgres` (no public TCP proxy) | Railway template |
| Redis | Railway `Redis`, private | Railway template |
| Object storage | Not yet. Add a Railway Bucket when the first upload feature lands | |

Railway project: `adaptable-tranquility`, environment `production`, region US East. Railway settings live in the Railway dashboard (Railway no longer accepts config-as-code files for new services). If you change a build or start command there, update this table.

`infra/docker/*.Dockerfile` are not used by Railway today. They stay as the portable image recipe for the India-hosted deployment later (docs/08 §1).

## Tenant isolation

- Two database credentials. The **owner** (`DATABASE_URL = ${{Postgres.DATABASE_URL}}`) exists only on `db-migrate`. The API and worker get only `APP_DATABASE_URL` for `app_user`.
- The `app_user` password is generated once and stored only as `APP_DB_PASSWORD` on `db-migrate`. The API and worker reference it; nobody needs to copy it.
- `pnpm db:roles` creates or updates `app_user` as `NOSUPERUSER NOBYPASSRLS`, then fails if `app_user` is, or is a member of, any superuser or BYPASSRLS role, or holds a grant it must never have (UPDATE/DELETE/TRUNCATE on `audit_events`, any direct access to `platform_audit_events`, `tenants`, `tenant_domains`). It sets default privileges only; per-table grants and revokes live in the migrations, so re-running it never reopens an append-only table. `db-migrate` runs it before and after every migration.
- Never set `DATABASE_URL` on `@pp/api` or `@pp/worker`.

## Variables

| Variable | Service | Value |
|---|---|---|
| `DATABASE_URL` | db-migrate | `${{Postgres.DATABASE_URL}}` |
| `APP_DB_PASSWORD` | db-migrate | random 48 hex chars, set once |
| `APP_DATABASE_URL` | @pp/api, @pp/worker | `postgres://app_user:${{db-migrate.APP_DB_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.PGDATABASE}}` |
| `REDIS_URL` | @pp/api, @pp/worker | `${{Redis.REDIS_URL}}` |
| `NODE_ENV` | @pp/api, @pp/worker | `production` |
| `PORT` | @pp/api | `8080` (the public domain targets it) |
| `AUTH_JWT_SECRET` | @pp/api | random 64 hex chars, set once; rotating it signs everyone out |
| `AUTH_MFA_KEY` | @pp/api | base64 of 32 random bytes, set once; **never rotate without re-encrypting** `users.mfa_secret_enc`, or every enrolled user loses MFA |
| `AUTH_MFA_DISABLED` | @pp/api | Omit or any value except `false`: password-only login (build-phase default). Set `false` on @pp/api to enforce TOTP for approvers/admins (docs/08 §2) |
| `PLATFORM_IP_ALLOWLIST` | @pp/api | **required in production**: comma-separated IPs/CIDRs allowed to reach `/api/v1/platform`; `*` allows any address (trial only) |
| `SEED_DEV_PASSWORD` | db-migrate (when seeding) | password for the synthetic `users_sample` accounts and the demo platform admin `onpoint.admin` (platform console at `/platform`) |
| `API_ORIGIN` | Vercel | `https://ppapi-production-4891bdad.up.railway.app` |

## Deploys

- Merge to `main`: Vercel deploys the web app. Railway rebuilds each service whose watch paths changed. A new migration redeploys `db-migrate`, which applies it.
- Order caveat: Railway does not wait for `db-migrate` before starting a new API build. Until that matters, keep migrations backward compatible (add, then use in a later merge).
- Pull requests get a Vercel preview. Previews talk to the same API.

## Limits to know

- Railway is on the Trial plan: 5 services maximum (all used) and a time-limited credit. Upgrade to Hobby before the trial ends or the services stop.
- Vercel is on the Hobby plan, which is for non-commercial use. Move to Pro before showing it to a corporation.
- US East is far from India. Fine for building; the India-hosted deployment fixes latency and residency together.
