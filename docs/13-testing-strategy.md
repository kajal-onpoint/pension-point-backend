# 13 — Testing Strategy

## 1. Layers
| Layer | Tool | What |
|---|---|---|
| Pure engines | Vitest | `rules-engine` golden cases and properties; `workflow-engine` state transitions |
| API | Vitest + Supertest against a real Postgres (Testcontainers) | Permissions, scope, RLS, workflow actions, roll generation |
| Web e2e | Playwright | Clerk-to-PPO happy path; monthly cycle happy path; admin publishes a workflow |
| PDF | Snapshot of the view-model JSON + visual diff of rendered pages (tolerance) | PPO, GPO, CPO, bill, change statement |
| Security | ZAP baseline in CI; dependency and container scans | |

## 2. Golden calculation cases
`seed/calc-golden-cases.json` is the contract. Each case has inputs, an explicit rule-parameter fixture (so tests don't depend on live config), and expected outputs to the rupee. **Never change an expected value to make a test pass**; if a rule is wrong, add a new case with the new revision.

## 3. Mandatory tenancy tests
1. **RLS coverage test:** query `information_schema` for every table with a `tenant_id` column; assert RLS is enabled and forced. Platform tables use `owner_tenant_id` instead (06 §1); a second assertion checks that no platform table has a `tenant_id` column and that `resolve_tenant(hostname)` works with no tenant context.
2. **Isolation test:** create data in TMC; with KMC context, every list/get endpoint returns 404 or empty; direct SQL with KMC context returns 0 rows.
3. **Job context test:** every BullMQ job without `tenantId` fails fast.
4. **Config isolation:** publishing a workflow in TMC does not affect KMC.

Tests 1 and 2 live in `apps/api/src/tenancy/*.db.test.ts` and run against a real migrated Postgres (a CI service container; Testcontainers is not needed). Locally: `docker compose up -d && pnpm db:migrate`, then set `TEST_DATABASE_URL` (owner) and `TEST_APP_DATABASE_URL` (app_user) before `pnpm test`. Without them the DB suites are skipped with a notice; in CI they are required. Each new tenant-owned module adds its list/get endpoints to the HTTP isolation test.

## 4. Workflow tests (from 04 §8)
Happy path; return to initiator and resubmit to the returning stage; return to a middle stage; conditional stage skipped and logged; no eligible assignee → unassigned queue; delegation acts "for"; separation of duties blocks the same actor; reject allowed only at configured stages; checklist required; version pinning and migration rules.

## 5. Monthly cycle tests (from 05 §12)
All 12 listed acceptance tests, plus: rounding per component; DR retro arrears across a rate change; LC detach/attach arrears with different DR rates across held months; supplementary bill duplicate guard; totals reconcile (lines = bill = file).

## 6. Data migration tests
Import fixtures with known errors (bad IFSC, duplicate PPO, DOB after DOJ, missing DR base) → the error report lists each row and reason; a partial import commits only valid rows; the opening roll total equals the legacy total in the fixture.

## 7. Synthetic data
Factories generate realistic Marathi and English names, departments and service histories. **Never** use real pensioner data from ZP or TMC samples in tests or seeds; the golden rows in this kit are anonymised amounts only.
