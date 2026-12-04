# 14 — Open Questions and Decision Log

Claude: when you hit an unknown, add it here (next ID) and build it as configurable with a placeholder. Never guess a statutory value.

## A. Decisions taken
| ID | Decision | Date | By |
|---|---|---|---|
| D-01 | Product name "Pension Point"; tenant branding "<CODE> – Pension Point" (TMC, KMC first) | 30 Nov 2026 | Product Owner |
| D-02 | Multi-tenant shared schema with Postgres RLS; dedicated deployment possible for a tenant that needs it | 30 Nov 2026 | Product |
| D-03 | onPoint acts as admin for all tenants initially; tenant-admin permissions still exist in product | 30 Nov 2026 | Product Owner |
| D-04 | No AI in v1 (Phases 1–3). AI only assistive, Phase 4, under the governance doc | 17 Nov 2026 | Product Owner |
| D-05 | Life certificate provider integration is mock in v1 | 17 Nov 2026 | Product Owner |
| D-06 | Monthly bill cycle (roll → change statement → bill → treasury → reconcile) is in scope for v1, with "changes vs last month" at every stage | 17 Nov 2026 | Product Owner |
| D-07 | Treasury hand-off manual/file in v1; future direct credit by treasury to pensioners via integration | 17 Nov 2026 | Product Owner |
| D-08 | All rule values are configuration (rules-as-data), resolved by statutory event date | 29 Nov 2026 | Research team BRD/PRD |
| D-09 | Tech stack per ADR-001 | 30 Nov 2026 | Product Owner |
| D-10 | onPoint staff act inside a tenant only through time-boxed support sessions (PP-1-4). The seeded `*.admin` tenant users exist for local dev only | 30 Nov 2026 | Product Owner |
| D-11 | Workflow conditions are JSONLogic, not string expressions | 30 Nov 2026 | Product Owner |
| D-12 | A PPO is its own entity; beneficiaries (original pensioner, then family pensioner) are pensioner records under it | 30 Nov 2026 | Product Owner |
| D-13 | One rule revision per GR; DR is one rate per revision; table rules are replaced whole | 30 Nov 2026 | Product Owner |
| D-14 | One hosted environment during the build phase (synthetic data only): web on Vercel; API, worker, migrations, Postgres and Redis on Railway. Stage/UAT/prod split and India hosting are decided when the app is complete (docs/ops/staging.md) | 30 Nov 2026 | Product Owner |
| D-15 | English is the default language everywhere: staff web (seeded tenants `default_lang: en`) and the pensioner app (PP-12-7). Marathi stays available via a language switch to show multilingual support | 30 Nov 2026 | Product Owner |
| D-16 | Scope is Maharashtra only. One baseline (`maharashtra-mcs-1982`); configurability means across Maharashtra local bodies (corporations, councils, nagar panchayats, zilla parishads), never other states | 30 Nov 2026 | Product Owner |
| D-17 | Build on best-answer defaults instead of waiting for tenant answers. Values go in as CANDIDATE (never active without the tenant's Accounts sign-off). Answers and sources: https://claude.ai/artifact/6QGGXtwVQD9Yw8hvgE2SPJ | 30 Nov 2026 | Product Owner |
| D-18 | Seed loading rules (story 0.7). Baseline revisions load as ACTIVE in the platform baseline, keeping the file's CONFIRMED_OBS/CANDIDATE/TO_CONFIRM as a separate `confidence`; the engine blocks on TO_CONFIRM (NULL) values. ACTIVE in the baseline does not make a value usable by a tenant: a tenant calculation may use a baseline value only after that tenant has adopted it through a GR adoption approved by its Accounts checker (ADR-005 §5), and the engine never uses an unadopted value for a tenant. The confidence stays visible on the rules workbench and in calculation lineage. A parameter without its own `effective_from` takes the file's `default_revision` dates, so set `effective_from` explicitly when a GR starts a new period. Tenant seed rule overrides load as DRAFT only. Re-running the seed creates missing tenant rows and never overwrites existing tenant configuration; a baseline row a calculation has used is never edited (the run fails). Presets are versioned: changing one needs a new version number. **Implemented 1 Dec 2026 (migration 0700):** the resolver uses only adopted GRs; TMC and KMC get sample adoptions (source SEED, labelled as samples) at the statewide dates, and the TMC sample leaves the DR 60% GR unadopted so the adoption flow can be shown | 30 Nov 2026 | Product/domain lead (adoption condition), seed loader thread |
| D-19 | Generic by configuration. Any question that differs between corporations (case papers and field order, pay-commission eras, GR adoption dates, revision method, gratuity emoluments basis, notional increment, benefits in the same file, liability shares) is answered by tenant or platform configuration, never by code and never by waiting for a tenant. GR configuration is the centre: an admin adds any old or new GR (identity, effective and adoption dates, applicability by event date, category, pay commission and group, new cases vs existing pensioners) with its rule changes (parameters, rate tables, option choices, intake requirements), approved maker-checker, and behaviour follows by statutory event date. Pay commissions are admin data. Employee ID is the tenant's own code; Sevaarth ID is an optional field, hidden until a tenant enables it | 1 Dec 2026 | Product Owner |

## B1. UAT feedback (2 Dec 2026 — intake/calc)
| Item | Status | Notes |
|---|---|---|
| PAN accepts lowercase / mixed case | Fixed | Uppercase on save + validation |
| Height decimals | Fixed | cm with 0.1 step |
| Invalid numeric shows NaN | Fixed | Shows validation message |
| Designation dropdown | Fixed | Tenant master designations on `/cases/form-options` |
| Pension commencement date | Fixed | Field + default day after event |
| Other benefits step | Hidden | Step removed from wizard (TMC UAT) |
| Pay fixation history | Documented | Hint on pay fixation table |
| Service breaks label (MR) | Updated | खंड व अपात्र सेवा कालावधी |
| Other-body service blocks submit | Clarified | Severity is **warning** only; review screen notes warnings do not block |
| Total service round-off | Open | `qs_fraction_rule` in rules revision (Q-36); needs TMC Accounts sign-off |
| Gratuity incorrect | Open | Needs golden case + Q-04 (emoluments basis, ceiling) |
| Commutation factor table | Open | `COMMUTATION_FACTOR` in rate tables; admin rules UI Q-05 |

## B. Open questions — to confirm with each corporation (TMC first)
| ID | Question | Area | Owner | Blocks |
|---|---|---|---|---|
| Q-01 | Exact approval chain and delegation of powers (designations, thresholds for AMC sanction, final authority). **Candidate mapping and workflow v2** are in [§ Q-01 below](#q-01--tmc-roles-permissions-and-approval-chain-candidate). | Workflow | TMC GAD/Accounts | 1.5 config |
| Q-02 | Does TMC follow MCS Pension Rules 1982 as-is? List of local General Body resolutions | Rules | TMC Legal/Accounts | 1.7 activation |
| Q-03 | Pensionable pay basis: average of 10 months, last pay, or higher of the two | Rules | Accounts | calc activation |
| Q-04 | Gratuity monetary ceiling, emoluments basis (basic vs basic+DA), death gratuity slabs | Rules | Accounts | calc activation |
| Q-05 | Commutation factor table in force (GR) and age basis | Rules | Accounts | CVP calc |
| Q-06 | Additional pension slabs at 85/90/95/100 (only 80 → 20% observed) and effective-month rule | Rules | Accounts | roll |
| Q-07 | Family pension: enhanced period rule (7 years / age 65 observed in ZP), eligibility order, minimum family pension | Rules | Accounts | family calc |
| Q-08 | Minimum pension (7,500 observed in ZP) and DR GR history needed for arrears | Rules | Accounts | roll |
| Q-09 | Part-month rule for commencement and death; overpayment recovery practice | Rules | Accounts | roll |
| Q-10 | Recovery cap as % of pension, if any | Rules | Accounts | adjustments |
| Q-11 | Is TMC's monthly bill presented to the Government Treasury (as stated) or paid from TMC's own fund via its bank? Bill format, head of account, DDO code | Monthly | CAFO | 2.7 |
| Q-12 | Lump sums (gratuity, commutation) through the monthly bill or a separate bill? | Monthly | CAFO | 2.2 |
| Q-13 | Bank/CPPC used today; payment file format; response file format | Monthly | Disbursing Cell | 2.7–2.9 |
| Q-14 | LC cycle month, grace period, exemptions; current LC channels | LC | Disbursing Cell | 2.10 |
| Q-15 | Number formats (case, PPO, GPO, CPO, bill, outward no.) | Config | Accounts | 1.3 |
| Q-16 | Official letterhead, Marathi wording for PPO/GPO/CPO, signatory designations, DSC availability | Documents | TMC | 1.13 go-live |
| Q-17 | Does the PPO office copy need the month-wise payment acknowledgement grid? | Documents | Accounts | 1.13 |
| Q-18 | HRMS/payroll system in use; can we get an export of employees and last pay? | Data | TMC IT | 1.8 |
| Q-19 | Legacy pensioner data source and quality (Excel? software?); number of pensioners and family pensioners | Migration | Disbursing Cell | 2.1 |
| Q-20 | Hosting policy: cloud (MeitY-empanelled) vs state data centre vs TMC on-prem | Infra | TMC IT | deployment |
| Q-21 | NPS/RNPS employees: anything the system must do in v1 beyond recording? | Scope | TMC | — |
| Q-22 | Superannuation ages by group; birthday-on-the-1st rule | Rules | GAD | calc |
| Q-23 | Income tax: who computes TDS today; Form 16 issuer | Tax | Accounts | 2.4 |
| Q-24 | Data retention period for pension files and audit logs | Compliance | TMC | — |
| Q-25 | In ZP's first bill for a new pensioner (golden row RL-05), the commutation lump sum is paid but CVP1 is not deducted that month. When does the reduced pension start relative to the lump-sum payment: the payment month or the month after? | Rules | Accounts | 2.2 |
| Q-26 | Amount in words in Marathi on orders and bills: exact wording conventions (e.g. "रुपये … फक्त", paise wording). `amountInWords` is English-only until confirmed | Documents | TMC Accounts | 1.13 |
| Q-27 | Which local-body types come after TMC and KMC (councils, nagar panchayats, zilla parishads), and any named prospects? Decides when the ZP treasury preset is built | Scope | Product Owner | ADR-005 presets |
| Q-28 | Does TMC adopt DR and pay commission GRs from the state's effective date or from a later General Body date? Does TMC issue the PPO itself, or does Local Fund Audit or a chief auditor authorise it? | Rules / Workflow | TMC Accounts | GR adoption |
| Q-29 | How many staff have service in state government or another local body, and is the other body billed for its share? Do municipal teachers carry a state share of pension liability? | Rules | TMC Accounts | liability shares |
| Q-30 | How are missing-employee cases handled today (waiting period, indemnity bond), and how many are open? | Rules | TMC Accounts | MISSING category |
| Q-31 | What interest is paid on delayed gratuity or pension, from when, and on whose order? | Rules | TMC Accounts | delay interest |
| Q-32 | How are departmental or judicial proceedings reflected today: provisional pension, gratuity withheld, pension cut? | Rules | TMC GAD/Accounts | proceedings |
| Q-33 | If an employee dies after applying to commute but before commutation becomes absolute, what does TMC do? | Rules | TMC Accounts | commutation |
| Q-34 | How is regularised temporary or daily-wage service counted for qualifying service? | Rules | TMC GAD | QS |
| Q-35 | For the 7th pay commission revision of existing pensioners, was a multiplier or a concordance table used, and is the working sheet available? | Rules | TMC Accounts | bulk revision |
| Q-36 | Qualifying service arithmetic: the engine adds and subtracts Y-M-D periods (breaks, added service) with 30 days to a month and 12 months to a year, as in service-book practice. Is that TMC's convention, or are breaks counted in calendar days? | Rules | TMC Accounts | QS |
| Q-37 | Are extraordinary-leave days without a medical certificate inside the 10-month window excluded from average emoluments, and is the window extended to make up 10 months? The case papers record EOL days per month and warn; the average does not yet adjust. | Rules | TMC Accounts | average pay |
| Q-38 | Notional increment falling due the day after retirement: is it added to last pay for pension (as some GRs allow)? The papers record the date; the engine does not use it until a GR sets the rule. | Rules | TMC Accounts | last pay |
| Q-39 | Which documents does TMC require per pension category? The baseline matrix (`mandatory_for` on document types) is a draft; Settings > Case intake changes it per tenant. | Process | TMC Pension cell | documents |
| Q-40 | Non-qualifying service periods entered in the service book are passed to the engine as a break of type `OTHER` (non-qualifying). Should they have their own break type in the `break_types` rule? | Rules | TMC Accounts | QS |
| Q-41 | Gratuity emoluments: which pay components (basic, grade pay, dearness pay, NPA, DA) count, by pay commission? The papers capture every component; the engine uses the configured `gratuity_emoluments_basis`. | Rules | TMC Accounts | gratuity |

### Q-01 — TMC roles, permissions, and approval chain (candidate)

**Model (unchanged):** authorization = permission from a **builtin or tenant-cloned role** ∧ **posting scope** ∧ **workflow stage assignee**. Officer titles are **designations** in org config, not one permission code each (`docs/08` §3, `packages/shared/src/permissions.ts`).

**Older preset tenants (KMC / body-type presets):** still use the short chain `INITIATE` → `DEPT_VERIFY` → … until each tenant publishes an updated definition.

**TMC candidate `PENSION_CASE_NEW` v3 in `seed/tenants/tmc.json` (sign-off pending):**

| # | Officer | Workflow stage key | Notes |
|---|---|---|---|
| — | (draft) | — | Case opened; clerk edits until submit |
| 2 | Establishment Clerk | `SERVICE_VERIFICATION` | Initiator; compile service book, QS, no-dues; `SUBMIT` |
| 3 | HOD / Ward Officer | `DEPARTMENTAL_VERIFICATION` | Department records, discipline |
| 4 | Personnel Officer (GAD) | `PERSONNEL_AUDIT` | Career, promotions, pay fixation |
| 5 | Dy Commissioner (GAD) | `ADMIN_CLEARANCE` | Forward to Finance |
| 6 | Pension Auditor / Accountant | `PENSION_CALCULATION` | Pension, CVP, DCRG (`calc.run`) |
| 7 | Internal Auditor | `PRE_AUDIT` | Pre-audit verification |
| 8 | CFAO | `FINANCE_APPROVAL` | `SNAPSHOT_CALC` on approve |
| 9 | MC / AMC | `EXECUTIVE_SANCTION` | **After** finance approval (order confirmed by TMC table) |
| 10 | Pension Section | `PPO_GENERATION` | `ISSUE_PPO` / `ISSUE_GPO` / `ISSUE_CPO`, pensioner + roll |

**TMC `MONTHLY_BILL` v3 (after roll prepare/verify — unchanged assignees):**

| # | Officer | Stage key | Notes |
|---|---|---|---|
| 11 | DDO (CAFO as DDO signatory) | `BILL_PROCESSING` | Consolidated bill ~20th–25th; generate bill + payment file |
| 12 | Cashier / Treasury Coordinator | `TREASURY_RELEASE` | Upload cleared payment archive; `recon.import` |
| 13 | Partner Bank | `PAYMENT_PROCESSING` | `SYSTEM` stage; treasury/bank status updates |

| TMC officer role | Designation (seed) | Builtin / tenant role |
|---|---|---|
| Establishment Clerk | `EST_CLERK` | `CLERK` |
| HOD / Ward Officer | `HOD`, `WARD_OFFICER` | `APPROVER` |
| Personnel Officer (GAD) | `PERSONNEL_OFFICER_GAD` | `APPROVER` |
| Dy Commissioner (GAD) | `DY_COMMISSIONER_GAD` | `APPROVER` |
| Pension Auditor / Finance | `PENSION_AUDITOR` | `PENSION_FINANCE` |
| Internal Auditor | `MUNICIPAL_AUDIT_OFFICER` | `AUDIT` |
| CFAO | `CAFO` | `ACCOUNTS` |
| MC / AMC | `ADDL_COMMISSIONER`, `COMMISSIONER` | `SANCTIONING_AUTHORITY` |
| Pension Section | `PENSION_CELL` | `DISBURSING` |
| DDO | profile `ddo_code` + CAFO posting | `ACCOUNTS` (`bill.approve`, `bill.sign`) |
| Treasury Cashier | `TREASURY_CASHIER` | `TREASURY_OPS` |

**Still to confirm with TMC (blocks publish in UAT):** executive sanction conditional thresholds; whether Commissioner and AMC are interchangeable at stage 9; treasury vs own-fund route (Q-11).

**Not RBAC blockers (product backlog):** PPO/GPO/CPO PDF issue (1.13), pensioner portal (Phase 2), treasury reconciliation file UI (Q-11), full DDO bill MTR layout (2.7–2.9).

## C. Proposed answers loaded as CANDIDATE (D-17, baseline 0.3.0)
| Q | Proposed answer now in `seed/rules` | Basis |
|---|---|---|
| Q-03 | `pensionable_pay_basis = MAX_OF_BOTH` | 2019 GR para 5.1 |
| Q-04 | `gratuity_ceiling = 14,00,000` (₹20 lakh revision pending its GR); `gratuity_emoluments_basis = BASIC` | 2019 GR para 6; workbook |
| Q-05 | Commutation factors from 2019 GR Annexure I (retirements from 1 Jan 2019); ages 52 and 76 flagged as possible misprints | 2019 GR para 8 |
| Q-07 | Death in service: enhanced FP for 10 years, no age limit (`fp_enhanced_years_death_in_service`); death after retirement unchanged (7 years / 65); `minimum_family_pension = 7,500`; default `family_eligibility_rules` | 2019 GR para 7.1, 7.2 |
| Q-09 | `part_month_rule = PRO_RATA_CALENDAR_DAYS` | Practice |
| Q-22 | `birthday_on_first_rule = PREVIOUS_MONTH_END` | Service rules |
| Q-25 | `commutation_reduction_start_rule = FROM_MONTH_AFTER_PAYMENT` | ZP row RL-05 |
| Others | `qs_fraction_rule`, `service_gratuity_rule` given low-confidence defaults; Q-06, Q-08, Q-10 unchanged | — |

The questions stay open in section B until the tenant confirms.

## C2. Risks
| Risk | Mitigation |
|---|---|
| Statutory rules wrong or unconfirmed | Rules-as-data, maker-checker, golden tests, parallel run before go-live |
| Each corporation demands custom features | Push to configuration; keep a "tenant extension" backlog; refuse forks |
| Legacy data quality | Import validation reports, data-cleansing sprint, parallel run |
| Treasury/bank integration delays | Manual/file mode first; adapter interface stable |
| Marathi rendering in PDFs | Font embedding tests early (Phase 1A) |
| Security review blocks go-live | ASVS L2 from day 1, VAPT scheduled before each go-live |
