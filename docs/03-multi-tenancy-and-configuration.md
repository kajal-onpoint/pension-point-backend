# 03 — Multi-tenancy and Configuration

## 1. Tenancy model
- **Tenant** = one Maharashtra local body running its own pension office: a municipal corporation now; a municipal council, nagar panchayat or zilla parishad later. Maharashtra only (D-16). Branded "<CODE> – Pension Point".
- **One platform, shared schema, row-level isolation** (ADR-002): every tenant-owned row has `tenant_id`. Postgres RLS policies use `current_setting('app.tenant_id')`. The API sets it per request inside a transaction (`SET LOCAL`).
- **Deployment flexibility:** the same build can run as (a) the shared multi-tenant cloud (default), or (b) a dedicated single-tenant deployment for a corporation whose policy requires its own data centre. Code must never assume a single deployment model; tenant context is always explicit.
- **Object storage:** keys are prefixed `tenants/{tenant_id}/…`. Optional per-tenant encryption key.
- **Subdomains:** `tmc.pensionpoint.in`, `kmc.pensionpoint.in`; `admin.pensionpoint.in` for the platform. Custom domains are allowed (e.g. `pension.thanecity.gov.in`), mapped in the `tenant_domains` table.
- **Resolution order (story 0.2):** (1) a host `{code}.<base domain>` (base domains from `TENANT_BASE_DOMAINS`, default `pensionpoint.in,localhost`; reserved labels `admin`, `api`, `www`, `app`, `static`, `verify` never name a tenant); (2) an exact `tenant_domains.hostname`; (3) the `X-Tenant-Code` header, for the mobile app and API hosts that are not tenant subdomains. If the host names a tenant and the header names another, the request is rejected (400). Unknown tenant → 404; SUSPENDED → 403. Routes marked `@NoTenant()` (health, platform) skip resolution.

## 2. Configuration layers (inheritance)
```
Maharashtra baseline (maharashtra-mcs-1982)     ← the only baseline; maintained by onPoint; versioned; each revision cites its GR
   └── Body-type preset                          ← corporation / council / nagar panchayat / zilla parishad defaults (no rule values)
          └── Tenant configuration (TMC, KMC, …) ← GR adoptions with their own dates, local resolutions, workflows, templates
                 └── Effective-dated revisions   ← rules, rates, workflows, templates all versioned
```
See ADR-005.
- When resolving a value, use the tenant override if present, else the baseline. **All resolution is by effective date.**
- When a baseline is updated (e.g. a new DR GR), tenants see "Baseline update available" with a diff and **adopt** it explicitly (maker-checker). For statewide GRs onPoint may pre-stage the update; the tenant still activates it.
- **GR adoption date.** A tenant adopts a GR with its own effective date (default: the GR's date), or declines it with a written reason. Local bodies often adopt a DR or pay commission GR later by General Body resolution. Resolution by event date and all arrears use the tenant's adopted date.
- **Impact simulation.** Before an adoption or override is activated, a dry-run roll shows the pensioners affected, the arrears total and the largest changes. It writes nothing.
- **Body-type presets** give a new tenant default workflows, payment route (own fund through a bank, or treasury for ZPs with the MTR-44A bill), bill template, payment file format, checklists and number patterns. Presets never hold rule values.

## 3. Who configures what
| Area | Platform Super Admin (onPoint) | Tenant Admin |
|---|---|---|
| Create, suspend tenant; subdomain; go-live flag | ✔ | – |
| Baseline libraries (rules, categories, document types, templates) | ✔ | view, adopt |
| Corporation profile, branding, signatories | ✔ (on behalf) | ✔ |
| Departments, wards, designations, pay scales, banks | ✔ (on behalf) | ✔ |
| Users, postings, roles, delegation | ✔ (on behalf, audited) | ✔ |
| Workflows (all process types) | ✔ (on behalf) | ✔ (publish needs a checker) |
| Rule overrides and rate tables | ✔ (on behalf) | ✔ (activation needs a checker with the Accounts role) |
| Templates, number series, form field config, checklists | ✔ (on behalf) | ✔ |
| Integrations (SMS, LC provider, bank, treasury) | ✔ | ✔ (secrets entered once, write-only) |
| Monthly cycle settings | ✔ (on behalf) | ✔ |

*Initially onPoint acts as the admin for every tenant (as the business expects). The product must still keep these as tenant-level permissions so a corporation can take over later.*

## 4. Configuration catalogue (what is configurable)

### 4.1 Corporation profile
`code`, `name_en`, `name_mr`, `type` (MUNICIPAL_CORPORATION | MUNICIPAL_COUNCIL | NAGAR_PANCHAYAT | ZILLA_PARISHAD | OTHER), `payment_route` (OWN_FUND_BANK | TREASURY), district, address EN/MR, phone, email, website, logo, letterhead header/footer (EN/MR), primary/accent colours, default language, financial year start month, timezone (Asia/Kolkata), DDO code, treasury/sub-treasury name and code, head of account (demand no., major/minor/sub/detailed/sub-detailed heads, scheme code), PAN/TAN for TDS, go-live date.

### 4.2 Organisation
- **Departments** (code, name EN/MR, parent, active).
- **Offices / wards / zones** (code, name, type, parent). The ward structure varies by corporation (TMC has prabhag samitis; others have zones).
- **Designations** (code, name EN/MR, group A/B/C/D, superannuation age override, is_approver flag).
- **Pay commissions** (5th, 6th, 7th…), **pay scales / pay matrix levels**.
- **Banks & IFSC master** (imported; RBI list).

### 4.3 Users, postings and roles
- A **user** is a person with login credentials.
- A **posting** = user + designation + scope (department(s), ward(s) or all) + roles + `from_date` / `to_date`. One user may hold multiple postings (e.g. additional charge).
- **Delegation**: posting A delegates its stage work to user B for a period, with a reason. B's actions are recorded as "B for A".
- **Roles** are bundles of permissions from a fixed catalogue (see 08 §3). The tenant can clone and adjust roles. Built-in role templates:
  `TENANT_ADMIN`, `CLERK`, `VERIFIER`, `APPROVER`, `ACCOUNTS`, `AUDIT`, `SANCTIONING_AUTHORITY`, `DISBURSING`, `AUDITOR_READONLY`, `LEADERSHIP_READONLY`, `HELPDESK`.

### 4.4 Workflows
Per **process type** (see 04): stages, assignee rules, actions, checklists, required documents, SLA, escalation, conditions, return targets. Versioned and published.

### 4.5 Pension rules
- Rule parameters and rate tables (see 02 §13), as **rule revisions** with GR reference, effective dates, status (DRAFT → PENDING_APPROVAL → ACTIVE → SUPERSEDED), maker and checker.
- Enabled pension categories and transaction types, with labels EN/MR.

### 4.6 Forms and checklists
- Document types (code, name EN/MR, allowed MIME types, max MB).
- Checklist matrix: category × transaction type → documents (mandatory / conditional with an expression / optional).
- Field config: visibility and mandatory flags (safe whitelist), label overrides, help text.

### 4.7 Numbering
Series per document type, with pattern tokens. Examples (TMC):
- Case: `TMC/PEN/{FY}/{SEQ:5}` → `TMC/PEN/2026-27/00046`
- PPO: `TMC/PPO/{YYYY}/{SEQ:4}` → `TMC/PPO/2026/1185`
- Bill: `TMC/PB/{FY}/{MM}/{BILLTYPE}{SEQ:2}` → `TMC/PB/2026-27/08/R01` (supplementary: `…/08/S01`)

### 4.8 Templates
Document templates (PPO office copy, PPO pensioner copy, GPO, CPO, summary sheet, change statement, consolidated bill, payment file layout, letters, SMS texts) in EN/MR, versioned, approved before use.

### 4.9 Monthly cycle
Roll opening day, cut-off day for adjustments, bill workflow version, lump-sum routing, bill type(s) (regular, supplementary), treasury mode, bank file format, LC due month, grace months, auto-detach on/off.

### 4.10 Integrations
SMS gateway (DLT template IDs), email, LC provider (mock/real), treasury (manual/file/API), bank (file/API), HRMS import (file/API), e-sign/DSC (future).

## 5. Config lifecycle and safety
- Every config entity is **versioned**. Edits create a draft. **Publish** requires a second user with permission (maker-checker) for workflows, rules, templates and number series.
- **Impact preview** before publish: e.g. "37 in-flight cases use workflow v3; they will stay on v3" or "migrate N cases to v4 at their current stage (only if the stage exists in v4)".
- Config changes are audited with a diff.
- **Config export/import (PP-2-14):** JSON bundle of a tenant's non-PII config. Used to clone TMC's setup as KMC's starting point, and for UAT → Prod promotion.

## 6. Onboarding a new corporation (target ≤ 10 working days of configuration)
1. Platform admin creates the tenant (code, names, subdomain, logo), picks its body type, which applies that preset, on the baseline `maharashtra-mcs-1982`.
2. Optionally imports a config bundle from a similar tenant (e.g. clone TMC).
3. Corporation profile, signatories, head of account.
4. Import departments, wards, designations (Excel templates).
5. Create users and postings (Excel import + invite emails/SMS).
6. Adjust workflows to the corporation's delegation of powers. Simulate. Publish.
7. Review rule parameters; record the corporation's resolutions as overrides; activate (Accounts checker).
8. Configure templates (letterhead, Marathi wording) and preview with sample data.
9. Number series and monthly cycle settings.
10. Data migration: employees, legacy pensioners, running recoveries, opening roll. Parallel-run one month against the legacy bill (compare totals and the change statement).
11. UAT sign-off → go-live flag (removes the DRAFT watermark).

## 7. Example tenant configs
See `seed/tenants/tmc.json` and `seed/tenants/kmc.json`. KMC deliberately differs from TMC (fewer stages, a different designation for the sanctioning authority, ward names, number formats) to prove that nothing is hard-coded.
