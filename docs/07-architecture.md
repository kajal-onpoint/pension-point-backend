# 07 — Architecture

## 1. Context
```
 Staff (browser) ─┐                         ┌─ SMS / Email gateways
 Tenant admins ───┼─► Web (Next.js) ──► API (NestJS) ──► PostgreSQL (RLS)
 Platform admin ──┘                    │        │        Redis (BullMQ)
 Pensioners (mobile app) ──────────────┘        │        Object store (S3/MinIO)
                                                ├─► Worker (PDF, imports, roll jobs, LC sync, notifications)
                                                └─► Adapters: LC provider · Treasury · Bank · HRMS · e-Sign (later)
```

## 2. Modules (NestJS, one folder each; communicate via services and domain events, never via another module's tables)
| Module | Responsibility |
|---|---|
| `tenancy` | Resolve tenant from host/header; set `app.tenant_id` per transaction; tenant config cache |
| `platform` | Tenants, baselines, support sessions (cross-tenant, audited) |
| `auth` | Staff login, MFA, sessions; pensioner OTP |
| `access` | Roles, permissions, postings, delegations, scope checks (guard + decorators) |
| `config` | Profile, org masters, field config, checklists, number series, templates, cycle settings, integrations; versioning and maker-checker publish |
| `rules` | Rule revisions and rate tables; resolver `getRuleSet(tenant, category, eventDate)` |
| `employees`, `pensioners` | Masters, events, entitlements, bank accounts, commutations |
| `cases` | Case CRUD, validation, documents, returns |
| `calc` | Wraps `packages/rules-engine`; stores runs and snapshots |
| `workflow` | Wraps `packages/workflow-engine`; queues; SLA jobs; hooks dispatcher |
| `documents` | Template render → PDF (worker), numbering, hashing, verification URL |
| `roll` | Month open/regenerate/freeze/close; change statement |
| `adjustments` | Arrears, recoveries, TDS, manual dues |
| `bills`, `treasury` | Bill generation, payment file, treasury adapter, reconciliation |
| `lifecert` | LC register, provider adapter, detach/attach |
| `requests` | Pensioner requests and grievances |
| `reports` | Registers, dashboards, exports |
| `notifications` | Templates, dispatch, delivery log |
| `imports` | Excel/CSV import pipeline with mapping and validation |
| `audit` | Append-only writer and viewer |

## 3. Pure packages (no framework, no I/O; ≥90% line coverage and every golden case passing)
- **`rules-engine`**: `calculateCase(input, ruleSet) → {outputs, steps[]}` and `calculateRollLine(pensionerState, month, ruleSet, adjustments) → {components, reasons}`. Deterministic. Money in `Decimal`. Each step = `{key, label_en, label_mr, formula, inputs, params:{key, value, revisionId, grRef}, result}`. Golden tests from `seed/calc-golden-cases.json`.
- **`workflow-engine`**: `evaluate(definition, instance, actor, action, context) → {nextState, events, hooks, notifications}`; `resolveAssignees(stage, postings, case)`; `simulate(definition, context)`.

## 4. Request lifecycle
1. Host → tenant (cache). Session → user, postings, permissions.
2. Guard checks permission + scope + (for workflow actions) stage eligibility.
3. `TenantTx` interceptor opens a transaction, runs `SET LOCAL app.tenant_id = …`, and runs the handler.
4. Domain events → `outbox` in the same transaction → worker dispatches (PDF, notifications, LC sync).
5. Audit writer records the action (same transaction).

## 5. Rule resolution
`getRuleSet(tenantId, category, eventDate)`: for each required `rule_key`, take the first ACTIVE revision covering `eventDate` in this order: tenant + category, tenant + all categories, baseline + category, baseline + all categories. Error if none or more than one. The returned rule set lists revision IDs; the calc run stores them; the first sanction-time use sets `used = true`.

## 6. Documents and PDFs
- Templates: Handlebars HTML + CSS (print), per language. Data comes from a typed view-model builder per doc type (never the raw DB).
- Rendering: worker uses headless Chromium (Playwright) → PDF/A where possible; fonts embedded (Noto Sans / Noto Sans Devanagari).
- Amount in words: Indian system, EN and MR (unit-tested helper).
- Each issued PDF: sha256 stored; QR → `https://{tenant}.pensionpoint.in/verify/{docId}` showing doc type, number, issue date, issuer designation, and hash match. No PII.

## 7. Background jobs (BullMQ)
`pdf.render`, `import.process`, `roll.open`, `roll.regenerate`, `lifecert.sync` (daily), `sla.tick` (hourly), `notify.send`, `treasury.poll` (when API mode), `reports.export`. All jobs carry `tenantId` and set tenant context.

## 8. Caching
Tenant config and active rule sets cached in Redis with explicit invalidation on publish. Never cache PII responses.

## 9. Environments
`local` (docker compose), `dev`, `uat` (per-tenant UAT data), `prod`. Config bundles are promoted UAT → Prod via export/import. Seeds only in local/dev.

During the build phase there is one hosted environment (synthetic data only): web on Vercel; API, worker, migrations, Postgres and Redis on Railway. See `docs/ops/staging.md`. UAT and prod will run in India on a MeitY-empanelled cloud or state data centre (D-14).

## 10. Observability
Structured JSON logs (no PII; request id, tenant code, user id hash), OpenTelemetry traces, metrics (queue depth, job failures, p95 latency per route, roll generation time). Alerting on job failures and SLA breaches.

## 11. Mobile app
Expo React Native; talks to the same API under `/api/v1/app/*` with pensioner OTP auth; tenant chosen at first launch (list or QR) and then fixed; offline-tolerant read of the last slip; deep links from SMS.

## 12. Scalability targets
Up to 50k pensioners and 20k employees per tenant; 30+ tenants on the shared cluster. Roll generation is batched (1,000 pensioners per chunk) with progress reporting.
