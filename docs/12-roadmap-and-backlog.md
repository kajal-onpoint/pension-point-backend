# 12 — Roadmap and Build Backlog

Build in this order. Each line is a buildable slice for Claude Code (one story ≈ one PR). Story IDs map to `01-prd.md`. Status column: ☐ todo · ◐ in progress · ☑ done (keep this file updated).

## Phase 0 — Foundation (2–3 weeks)
| # | Story | Slice | Status |
|---|---|---|---|
| 0.1 | — | Monorepo scaffold (pnpm, turbo, TS strict, ESLint, Prettier, Vitest, Playwright), docker compose (Postgres, Redis, MinIO, Mailpit), CI | ☑ |
| 0.2 | PP-0-1 | `tenancy` module, subdomain resolution, `TenantTx` interceptor, RLS migration helper, **RLS isolation test** | ☑ |
| 0.3 | PP-0-4 | `audit` module, append-only table, writer, viewer API | ☑ (viewer UI with 0.5 permissions) |
| 0.4 | PP-0-2 | Staff auth (argon2id, sessions, TOTP MFA, lockout) | ◐ API and web done (login, MFA enrolment + recovery codes, lockout, rotating sessions, CSRF, forced password change, step-up); staff invites (single-use 72 h link at /invite) and platform login API (mandatory MFA, IP allowlist) done; platform console screens done (0.8, `/platform`) |
| 0.5 | PP-0-3 | Roles, permissions, postings, scope guard, delegation | ☑ Catalogue in packages/shared/permissions.ts, PermissionGuard, AccessService.assertOn, delegations, nav gated by permission (admin screens for roles/postings come with 0.8) |
| 0.6 | PP-0-5 | Web shell: tenant branding, i18n (en/mr), nav by permissions, DRAFT watermark | ◐ UI foundation done (ADR-004); permission-gated nav and signed-in user done; branding API on 0.2/0.7 |
| 0.7 | — | Seed loader for `seed/rules/*` (baseline) and `seed/tenants/tmc.json`, `kmc.json` | ◐ Loader, presets for the 4 body types, config tables and `pp_apply_tenant_setup` done; sample staff logins seeded when SEED_DEV_PASSWORD is set |
| 0.8 | PP-1-1, 1-2 | Platform admin: create tenant from baseline, lifecycle, first admin invite | ◐ Platform tenants API (create from body-type preset, lifecycle with Live checklist) and web branding from `GET /api/v1/tenant` done; platform login and staff invites done in the auth module; creating a tenant now invites its first Tenant Admin in the same transaction (one-time `/invite` link returned once); platform console at `/platform` (sign-in, corporations list, create with branding preview and invite link, corporation page with lifecycle + Live checklist, audited branding edit with optimistic lock, invite another Tenant Admin) done |

**Exit:** two tenants exist; users of TMC cannot see KMC data (automated test); audit records every action.

## Phase 1A — Configuration and case processing (6–8 weeks) → TMC pilot of new cases
| # | Story | Slice | Status |
|---|---|---|---|
| 1.1 | PP-2-1, 2-2 | Corporation profile, departments, offices, designations, pay levels, IFSC import | ◐ Profile, branding (contrast-checked), effective-dated signatories, departments, wards/offices, designations: API + admin screens at /admin (migration 0500). Pay levels, banks/IFSC import and logo upload next |
| 1.2 | PP-2-3, 2-4 | Users and postings admin UI, role templates | ◐ Users list with postings, invite, add/end posting, disable/enable with reason (sessions revoked) at /admin/users. Role clone/edit screen and rerouting a disabled user's pending items (needs 1.12 queues) next |
| 1.3 | PP-2-10 | Number series with preview and safe increment | ☑ Live preview, duplicate-risk validation, maker-checker publish, atomic `ConfigService.issueNumber` with `issued_numbers` (never reused) |
| 1.4 | — | `workflow-engine` package with full test suite (04 §8) | ☑ Pure engine: definition validation, JSONLogic allowlist, eligibility (designation/role/user + department/ward scope, delegation), SUBMIT/APPROVE/RETURN/REJECT/HOLD/RESUME/WITHDRAW/REASSIGN/STATUS_UPDATE, resubmit modes, claim mode, separation of duties, checklists, SLA (working days or dueDay), simulation, version migration check |
| 1.5 | PP-2-5 | Workflow designer (list editor first; visual later), simulate, maker-checker publish | ☑ List editor at /admin/workflows: stages, designation/role/system assignee and scope, actions, return targets, checklist, SLA days or due day, on-approval hooks, JSON condition; simulate with a sample department; publish needs a second user (maker ≠ checker in SQL) and a reason. Visual editor later. |
| 1.6 | — | `rules-engine` package: QS, average pay, service pension, family pension, gratuity (retirement + death), commutation; golden tests GC-01..GC-15 | ☑ |
| 1.7 | PP-2-6, 2-7 | Rules workbench: revisions, rate tables, maker-checker, what-if | ◐ GR configuration at /admin/grs (migration 0700): GR register (state GRs from the baseline + GRs the tenant records itself, old or new), rule changes against the engine's rule catalogue (any rate, amount, option or table), applicability (categories, new cases vs existing pensioners, revision method, arrears from), adoption of state GRs with the tenant's own date or decline with reason, amendments (corrigendum) that supersede, maker-checker on every decision, rule-level impact preview, and a "rules in force on a date" view with the GR behind each value. Rule resolution composes baseline + adoptions + tenant GRs by statutory event date (`composeTenantRevisions`). Next: pensioner-level impact and bulk revision (3.4), pay commission masters, GR PDF upload. |
| 1.8 | PP-3-1, 3-2 | Employee master + Excel import pipeline | ☐ |
| 1.9 | PP-2-8, 2-9 | Document types, checklist matrix, field config | ☐ |
| 1.10 | PP-4-1..4-7 | Case form (7 tabs), validation, documents upload, draft autosave | ◐ Full intake done (migration 0600): an 11-step case papers form (case and employee, identity and address, service book, pay, family and nominees, bank, commutation and gratuity, recoveries and no-dues, other benefits, documents checklist, review) with save-as-draft, live qualifying service, average emoluments and estimates, and a readiness check that blocks submission until the configured papers are complete. Fields shown, mandatory-by-category, wording and the document matrix are tenant configuration (Settings > Case intake, D-19). Document file upload and timed autosave still to do. |
| 1.11 | PP-5-1..5-5 | Calculation workbench + lineage + overrides | ◐ Demo slice: run/recalculate, summary, step lineage, snapshot hash on approval. Overrides still to do. |
| 1.12 | PP-6-1..6-5, 4-8, 4-9 | Queues, stage review, checklist, return/resubmit, SLA job, timeline | ◐ My queue / all cases, action panel with checklist and reasons, return/resubmit, hold, timeline, SLA due dates. Required documents are shown but not enforced; SLA escalation job still to do. |
| 1.13 | PP-2-11, 7-1..7-3 | Templates + PDF worker; PPO (2 copies), GPO, CPO, summary; numbering; verify URL | ☐ |
| 1.14 | PP-13-1 (part) | Registers: inward, pendency/ageing, returns, PPO register; Excel export | ☐ |
| 1.15 | PP-15-1 (part) | SMS/email notifications for stage changes, return, PPO issued | ☐ |

**Exit:** a TMC clerk creates a case, it flows through the configured chain, the calculation matches golden cases, and the PPO, GPO and CPO PDFs are issued. KMC runs the same with a different chain and no code change.

## Phase 1B — Monthly pension cycle (6–8 weeks) → TMC parallel run
| # | Story | Slice | Status |
|---|---|---|---|
| 2.1 | PP-3-3, 3-4 | Legacy pensioner migration import (entitlements, CVP slots, DOB, bank, recoveries, LC status), opening roll | ☐ |
| 2.2 | — | Roll engine in `rules-engine` (`calculateRollLine`) incl. additional pension slabs, DR, CVP, rounding; golden rows RL-01..RL-09 (RL-01..05 = ZP-A..ZP-E) | ☑ engine (roll generation job pending) |
| 2.3 | PP-8-1 | Month open / regenerate / freeze; change reasons | ◐ Open month, recompute, freeze via workflow hook, change reasons. Arrears for missed months not computed yet. |
| 2.4 | PP-8-2, 8-3 | Adjustments register + non-computational dues; approval threshold workflow | ☐ |
| 2.5 | PP-8-4 | Change statement (UI + PDF) | ◐ UI done; PDF still to do. |
| 2.6 | PP-8-5 | `MONTHLY_BILL` workflow wiring with stage panels and "What changed" header | ☑ Bill number from the number series, treasury status recording on the SYSTEM stage, close month. |
| 2.7 | PP-9-1, 9-2 | Consolidated bill PDF + payment file | ☐ |
| 2.8 | PP-9-3 | Treasury adapter (Manual + Mock), status tracking | ☐ |
| 2.9 | PP-9-4, 9-5 | Reconciliation import, failed → pending, month close + snapshot, duplicate guards | ☐ |
| 2.10 | PP-10-1..10-4 | LC register, mock provider sync, auto-detach/attach with held arrears | ☐ |
| 2.11 | PP-14-1, 14-5 | Death → stop + recovery + family pension conversion case; commutation restoration | ☐ |
| 2.12 | PP-8-6 | Holds and pending release | ☐ |
| 2.13 | PP-11-1..11-3 | Requests (bank, address, grievance) staff side | ☐ |
| 2.14 | PP-13-1 | Monthly reports (bill, bank-wise, held, failed, recovery, TDS) | ☐ |

**Exit:** a parallel run for one month: the Pension Point bill totals and change statement match TMC's legacy bill (differences explained). Sign-off to go live for the monthly cycle.

## Phase 2 — Pensioner app and second tenant live (6 weeks)
| # | Story | Slice |
|---|---|---|
| 3.1 | PP-12-1..12-7 | Expo app: OTP login, home, slips, documents, LC hand-off (mock), requests, case tracker |
| 3.2 | PP-1-3, 1-4, 1-5, 2-14 | Baseline updates offer/adopt, support sessions, platform dashboard, config export/import |
| 3.3 | PP-13-2 | Leadership dashboard |
| 3.4 | PP-14-2, 14-3, 14-4 | Revision with arrears, provisional pension, transfer |
| 3.5 | — | KMC onboarding using the playbook (03 §6); measure days to onboard |

## Phase 3 — Integrations
Real LC provider; treasury API (direct credit to pensioners); bank API / penny-drop; HRMS API per tenant; e-sign/DSC; WhatsApp notifications; Form 16.

## Phase 4 — Assistive AI (only after governance approval)
OCR extraction in shadow mode → assisted confirmation; mismatch flags; anomaly flags (duplicate bank accounts, unusual month-on-month changes); bilingual helpdesk on approved content. Follows `08 §9`.

## Proposed additions (domain brainstorm, 30 Nov 2026; see ADR-005)
Not yet scheduled into a phase number. Priority P0 = do before the slice it extends, P3 = only after the tenant confirms the case occurs.
| Priority | Slice | Extends | Status |
|---|---|---|---|
| P0 | Body-type presets in the seed loader (`body_type_presets`, tenant `type`, `payment_route`) | 0.7, 0.8 | ☑ seed/presets/*.json loaded and used by the 0.8 create-tenant API |
| P0 | Option registry exported from `rules-engine` (codes for every formula choice) | 1.6 | ☑ |
| P0 | GR configuration (D-19): add any old or new GR with applicability (event dates, categories, pay commission, groups, new cases vs existing pensioners) and its rule changes (parameters, rate tables, option choices, intake requirements); maker-checker; linked to rule revisions | 1.7 | ◐ Register, adoption with own date, tenant-recorded GRs with rule changes, maker-checker and rules-in-force view done; baseline 0.4.0 links every revision to its GR with 5th/6th/7th PC era values and DR history from 1996 (VERIFY). GR PDF upload, group-wise rules and intake requirements wiring to follow |
| P0 | Pay-commission master and pay structures (scales, band + grade pay, matrix) as admin data; any commission addable | 1.1, 1.7 | ☑ /admin/pay-commissions (migration 0710): 4th–7th PC seeded (VERIFY), in force from the tenant's adoption of each commission's GR; tenant can record an 8th commission or its own tables (maker-checker); API for the intake: list, levels, in-force by date, pay check, fitment via concordance |
| P0 | Full case intake (service book periods, pay history across commissions, 10-month rows, family, commutation, recoveries, other benefits, documents) driven by field configuration | 1.9, 1.10 | ◐ Done except GR intake requirements: the hook (`GR_INTAKE_REQUIREMENTS`) is in place; the GR module still has to supply each adopted GR's required fields and documents |
| P1 | GR adoption per tenant (own effective date, decline with reason) + impact simulation dry-run | 1.7 | ◐ Adoption with maker-checker and rule-level impact done; pensioner-level arrears preview comes with bulk revision |
| P1 | Family eligibility rules (JSONLogic) and beneficiary shares | 1.6, 1.10 | ☐ |
| P1 | Departmental proceedings record; final gratuity blocked while open | 1.10 | ☐ |
| P1 | Death before PPO (arrears to heirs) and next-beneficiary transfer | 2.11 | ☐ |
| P1 | Corrective re-run: impact list and arrears/recovery after a wrong revision | 2.2 | ☐ |
| P1 | Bulk pension revision from a GR (multiplier, concordance or recalculation, whichever is more beneficial; arrears; revised PPO) | 3.4 | ☐ |
| P2 | Provisional pension and interest on delay | 3.4 | ☐ |
| P2 | Liability shares across bodies (state government, other local bodies, teachers) | 3.4 | ☐ |
| P2 | ZP treasury preset (MTR-44A bill, treasury hand-off) | 2.7, 2.8 | ☐ |
| P3 | Missing-person, OPS restoration and re-employment case types | 1.10 | ☐ |
| P3 | Third tenant of a different body type (a council or ZP) to prove the presets | 3.5 | ☐ |

## Definition of Done (every story)
- Acceptance criteria met; unit tests (≥90% coverage for rules-engine and workflow-engine); API e2e for the happy path plus permission denial plus cross-tenant denial.
- i18n keys added (en + mr placeholders flagged for translation).
- Audit events emitted for state changes.
- No PII in logs; masked in UI by default.
- Lint, typecheck and tests green in CI.
- Docs updated (PRD status here, data model, open questions).
