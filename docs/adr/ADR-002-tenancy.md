# ADR-002 — Tenancy: shared schema with row-level security
Status: Accepted · Date: 30 Nov 2026

## Options
1. Database per tenant: strongest isolation, but heavy operations at 30+ tenants and harder cross-tenant platform reporting.
2. Schema per tenant: migrations multiply; connection pool complexity.
3. **Shared schema + `tenant_id` + Postgres RLS** with app-level guards.

## Decision
Option 3 by default. The application never relies on RLS alone: every repository method also filters by tenant. RLS is the safety net. The build must still run single-tenant (its own DB) for corporations that require a dedicated deployment, with no code change.

## Rules
- `SET LOCAL app.tenant_id` in every transaction; the API DB role has no BYPASSRLS.
- RLS coverage test in CI.
- Object storage prefixed by tenant.
- Cross-tenant access only in the `platform` module via audited functions.
