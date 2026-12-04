# 01 — Product Requirements (PRD)

Status: v1.0 draft for build · Owner: Product (onPoint Nexus) · Pilot tenant: TMC

Story IDs (`PP-<epic>-<n>`) are referenced by the backlog (`12-roadmap-and-backlog.md`) and by tests. "Config" means set by the Tenant Admin in the admin portal and stored as tenant configuration.

---

## E0 — Foundation
**PP-0-1 Tenant resolution.** The tenant is resolved from the subdomain (`{code}.pensionpoint.in`), with a header fallback for the mobile app. Unknown subdomain returns 404.
AC: requests carry `tenant_id` in the request context. RLS denies cross-tenant reads (see the test in 13-testing).

**PP-0-2 Staff authentication.** Username or email plus password (argon2id). TOTP MFA is mandatory for any role with approve or admin permission. Account lockout after N failed attempts (config). Password policy (config).
AC: MFA enrolment flow; recovery codes; audit of login, logout and failure.

**PP-0-3 Authorization model.** Permission = role permissions ∩ data scope (all, department(s), ward(s), own cases) ∩ workflow stage assignment.
AC: an API without a matching permission returns 403 and the denial is audited.

**PP-0-4 Audit log.** Append-only `audit_events`. A viewer lets the auditor role filter by entity, actor and date.

**PP-0-5 i18n and branding shell.** EN/MR switch saved per user. Tenant logo, name (EN/MR) and colours appear in the header. A DRAFT watermark shows until the tenant's go-live flag is set.

## E1 — Platform administration (onPoint super-admin)
**PP-1-1 Create tenant.** Fields: code (e.g. TMC, KMC), legal name EN/MR, type (Municipal Corporation, Municipal Council, Department), district, subdomain, logo, primary/secondary colours, default language, financial year start.
AC: creating a tenant applies a chosen **state baseline** (e.g. `maharashtra-mcs-1982`) for rule parameters, pension categories, document types and a starter workflow, and creates the first Tenant Admin user (invite link).

**PP-1-2 Tenant lifecycle.** States: Setup → UAT → Live → Suspended. Live requires a checklist (signatories, templates approved, rules approved, workflow published, number series set).

**PP-1-3 Baseline library.** Manage state baselines (rule sets, categories, document types, report templates) that tenants inherit. A baseline update is *offered* to tenants, never forced.

**PP-1-4 Support access.** Time-boxed "act as tenant admin" with reason, auto-expiry and full audit. Tenant admins can see support sessions.

**PP-1-5 Platform dashboard.** Tenants, status, users, cases, pensioners, last bill month, job failures and storage use.

## E2 — Tenant administration (configuration)
**PP-2-1 Corporation profile.** Address EN/MR, letterhead, office names, contact, DDO code, treasury/sub-treasury, head of account fields, outward number format, authorised signatories (designation and name, with effective dates), seal/DSC placeholders.

**PP-2-2 Organisation masters.** Departments, wards/zones/offices, designations (with class/group A–D and whether it is an approving designation), pay commissions, pay scales/levels, banks/branches (IFSC master import).

**PP-2-3 Users.** Create, deactivate and reset users. Each user has one or more *postings*: designation + department/ward scope + roles + effective dates. Supports acting charge and temporary delegation (from/to date, reason).
AC: a deactivated user's pending items reroute to the stage's other eligible users, or to a fallback the admin chooses.

**PP-2-4 Roles and permissions.** Role templates (Tenant Admin, Clerk, Verifier, Approver, Accounts, Audit, Sanctioning Authority, Disbursing, Auditor read-only, Leadership read-only, Helpdesk), matching 03 §4.3. The admin can clone and adjust permissions from a fixed permission catalogue.

**PP-2-5 Workflow designer.** For each process type (see 04-workflow-engine), the admin defines stages: name EN/MR, assignee rule (designation + scope, or role), allowed actions, checklist items, required documents, SLA days, escalation target, and conditions (e.g. "only if category = Compassionate", "only if gratuity > ₹X"). The admin also chooses the return target (previous stage, clerk, or a selectable stage). Versioned: draft → publish (maker-checker). In-flight cases keep the version they started with unless migrated by the admin.
AC: the designer shows a visual linear flow with conditional badges. A "simulate" panel takes a sample case and shows the path.

**PP-2-6 Pension rules workbench.** View the inherited baseline parameters. Create tenant overrides as new revisions with GR or resolution reference, GR date, effective-from/to, notes and attachments. Maker-checker activation. Overlapping effective ranges are blocked. A revision that has been used cannot be edited.
AC: "what-if" calculator runs a sample case on draft vs active revisions side by side.

**PP-2-7 Rate tables.** DR schedule (rate, effective-from, GR ref), commutation factor table (age next birthday → factor, by table revision), additional pension age slabs, family pension rates and durations, gratuity ceiling, minimum pension and family pension floors.

**PP-2-8 Document checklist configuration.** Per pension category and transaction type: document type, mandatory/conditional rule, allowed file types, max size, and whether verification by a stage is required.

**PP-2-9 Form configuration (light).** Per field: visible, mandatory or optional (within a safe whitelist), label override EN/MR, help text. Core statutory fields cannot be hidden.

**PP-2-10 Number series.** Patterns with tokens (`{TENANT}`, `{FY}`, `{YYYY}`, `{MM}`, `{SEQ:5}`, `{DEPT}`, `{BILLTYPE}`) for case no., PPO, GPO, CPO, bill no., request no. A preview is shown. Sequences reset per FY if configured. A pattern must contain `{SEQ}` unless the document is unique by construction; publishing a pattern that can produce a duplicate is blocked.

**PP-2-11 Templates.** Upload or edit document templates (Handlebars HTML, EN/MR) from the baseline library, with preview against a sample case. Versioned and approved before use.

**PP-2-12 Monthly cycle settings.** Cut-off day, bill stages workflow (process type `MONTHLY_BILL`), lump-sum routing (gratuity and commutation via the monthly bill or a separate bill), treasury mode (Manual export / File upload / API), bank file format, LC due month and grace rules (detach after N months without LC).

**PP-2-13 Integrations.** Per tenant: SMS sender and templates, email, life certificate provider (mock or real), treasury, bank. Credentials are stored in the secrets vault, never in the DB in plain text.

**PP-2-14 Configuration export/import.** Export the tenant config as JSON (no PII) and import it into another tenant as a starting point (e.g. clone TMC's setup to start KMC).

## E3 — Employee and pensioner master
**PP-3-1 Employee master.** Employee ID, Sevaarth or other employee ID, name EN/MR, gender, DOB, DOJ, date of confirmation, designation, department, ward, pay commission, pay level, current basic, group, mobile, email, address, scheme (OPS/NPS/RNPS).
**PP-3-2 Bulk import.** Excel/CSV import with template download, column mapping, row-level validation report (valid, error, duplicate), partial import, and an import batch record (source file, who, when). Used for employees, legacy pensioners and IFSC.
**PP-3-3 Legacy pensioner migration.** Import existing pensioners with PPO number, category, basic pension, CVP portions and restoration dates, family pensioner details, bank, DOB (needed for additional pension slabs), LC status, last paid month and running recoveries. Results in an opening roll for the go-live month.
**PP-3-4 Pensioner master.** The pensioner record (one per PPO beneficiary) with status: Active, Detached (LC hold), Suspended, Stopped (death or other), Converted (to family pension), Transferred out.
**PP-3-5 Duplicate detection.** Same employee ID, same name + DOB, same bank account across unrelated pensioners. Duplicates are flagged for human review.

## E4 — Pension case (inward to submission)
The case form follows the proven ZP structure (Form → Basic → Pay & Service → Family → Recovery → Checklist → Calculation), simplified and configurable.

**PP-4-1 Open case.** Transaction type (New, Revision, Revised PPO, Family pension conversion, Transfer), class of pension (category), pensioner type (self/family), pay commission, application date, employee lookup (from master or manual).
**PP-4-2 Basic details.** Identity, dates (DOB, DOJ, confirmation, retirement/death, pension commencement), designation, department, retiring office, address (current and after retirement), contact, bank (IFSC lookup), photo and signature, identification marks, height (needed on the PPO).
**PP-4-3 Pay and service.** Pay scale/level, basic pay, grade pay where applicable, last pay drawn. 10-month average pay calculator (month rows; auto-average). Service periods; non-qualifying periods with break type (EOL, suspension, unauthorised absence, etc.) and dates. Auto-computed qualifying service (Y-M-D) and half-year units. Provisional gratuity already paid (order no., voucher, amount).
**PP-4-4 Family and nominees.** Members with relation, DOB, marital status, minor/guardian, disability, government-employee flag, date of death, eligibility for family pension, and nomination share % for gratuity. Share total = 100% is validated when the rule requires it.
**PP-4-5 Recoveries and dues.** Type, from pension or gratuity, sanction amount, from/to, instalments total/paid, paid amount, withheld amount, status. Government accommodation NOC and no-dues certificates (issuing authority, period).
**PP-4-6 Documents.** Checklist from config. Upload (PDF/JPG, size limit from config), each file stored with type, uploader and time. Missing mandatory documents block submission.
**PP-4-7 Validation.** Mandatory and conditional field rules by category; date logic (DOB < DOJ < DOR; superannuation DOR = last day of the month of reaching retirement age, from config); duplicate open case check; IFSC format; share totals.
**PP-4-8 Save draft and submit.** Draft autosave. Submit enters the configured workflow. Status is visible to the employee in the app.
**PP-4-9 Returned case.** Shows the return remarks, field-level comments and the stage that returned it. The clerk edits and resubmits to the configured return-to stage.

## E5 — Calculation workbench
**PP-5-1 Run calculation.** Engine selects rule revisions by category and statutory event date. Outputs: qualifying service, pensionable pay (per rule: average of 10 months or last pay, whichever the rule says), basic pension, minimum pension floor, family pension (enhanced amount and end date; ordinary amount), DCRG/gratuity (capped by multiplier and ceiling), commutation (portion, factor, lump sum, residual pension, restoration date), recoveries from gratuity, net gratuity, DR at commencement, first payment arrears from commencement date.
**PP-5-2 Lineage view.** Each line shows input → parameter (revision ID, GR ref) → formula → result. Printable as the Summary/Calculation Sheet.
**PP-5-3 Re-run and history.** Every run is stored. The approved run is the one snapshotted at final authorization.
**PP-5-4 Override.** Authorised roles may override a computed value with reason and evidence. The override is highlighted on every later screen and document, and audited.
**PP-5-5 Blocking errors.** Missing rule revision, missing commutation factor, ambiguous overlapping revisions, or service below minimum without a gratuity-only path all block with a clear message.

## E6 — Approval workflow execution
**PP-6-1 Work queue.** Per user: My queue, Returned, Overdue (SLA), All I can view. Filters by department, category, stage and age.
**PP-6-2 Stage review.** Case view with sections; the stage checklist; an action panel (Approve/Forward, Return with remarks to the configured target, Reject where allowed, Put on hold). Each action records remarks and attachments.
**PP-6-3 SLA and escalation.** Reminders at configured thresholds; escalation to a configured designation; overdue shown in red.
**PP-6-4 Reassign.** An admin or supervisor can reassign within eligible users, with reason.
**PP-6-5 Timeline.** Full history: who, when, action, remarks, time spent in each stage.

## E7 — Orders and documents
**PP-7-1** On final authorization, generate (as configured) PPO office/disbursing copy, PPO pensioner copy, GPO, CPO and the summary/calculation sheet, from approved tenant templates, EN/MR. Numbers come from the series.
**PP-7-2** Documents are immutable PDFs with a hash, issue number and date. Reissue creates a new version that references the old one, with a reason.
**PP-7-3** DSC/e-sign placeholder: v1 records "digitally approved by <user> at <time>" plus a verification QR to a public verification URL showing the hash, issuer and date only.

## E8 — Monthly pension roll and adjustments (see 05-monthly-pension-cycle)
**PP-8-1 Open month.** The system creates the roll for month M from month M-1's closed roll plus events: new pensioners from authorized cases (with first-month arrears), stopped pensioners, DR revisions, commutation restorations due, age-slab changes (80/85/90/95/100), LC detach/attach, bank changes, adjustment entries.
**PP-8-2 Adjustments register.** Arrears (pension, DA, other, pending released), recoveries (excess payment, court, advance, other), income tax (TDS), one-time or recurring with instalments, each with an order reference and approval. Entries target month M if the roll is in Prepare, otherwise M+1.
**PP-8-3 Non-computational dues and deductions.** Manual per-PPO monthly entries for items the engine does not compute, with reason.
**PP-8-4 Change statement.** Component-wise per PPO: last month vs this month, difference and reason. Shows totals and the net-pay difference. "Changed only" is the default view.
**PP-8-5 Roll verification workflow.** Process type `MONTHLY_BILL` stages, e.g. Prepare (Disbursing Cell) → Verify changes (Accounts Officer) → Approve and generate bill (CAFO) → Sign and send. Send back with remarks.
**PP-8-6 Hold and release.** A pensioner on hold (LC missing, court order, investigation) is excluded from the bill. The held amount accrues as pending and is released as arrears when the hold is lifted.

## E9 — Bill, treasury and reconciliation
**PP-9-1 Consolidated bill.** Bill number, month, head of account, summary heads (gross, deductions, net), bank-wise breakup, DDO certificate text (config), signatories. The format is a tenant template (MTR-44A-style reference available).
**PP-9-2 Payment file.** Pensioner-wise file (PPO, name, IFSC, account, amount) in the configured format (CSV/XLSX/bank-specific). Generated only after the bill is signed.
**PP-9-3 Treasury hand-off.** Modes: Manual (download and record token number), File upload, API (future). Status steps: Submitted → Token issued → Passed → Paid by bank.
**PP-9-4 Reconciliation.** Import the bank/treasury response. Mark each credit success or failure with a reason. Failed credits become *pending* amounts and are released through an adjustment after correction. Month close locks the roll.
**PP-9-5 Duplicate protection.** One REGULAR bill per tenant per month; any number of SUPPLEMENTARY bills, each referencing the main bill. The same PPO + component + month cannot be paid twice across them.

## E10 — Life certificate
**PP-10-1** LC register per pensioner per cycle: Received (via provider, office, bank or app), Pending, Exempt (e.g. first year), with date and source.
**PP-10-2** Provider integration: mock in v1 (sandbox), real provider later. A daily sync matches by PPO or pensioner ID.
**PP-10-3** Auto-detach after the configured grace period. Re-attach on receipt, with automatic arrears of held months.
**PP-10-4** Reminders by SMS. Home-visit list for pensioners above a configured age.

## E11 — Pensioner requests and grievances
**PP-11-1** Request types (config): bank change, address change, mobile change, nominee update, grievance (topic), document request (PPO copy, Form 16).
**PP-11-2** Each request type can have a mini workflow. A bank change needs verification and takes effect from the next roll in Prepare.
**PP-11-3** SLA, status visible in the app, closure remarks.

## E12 — Pensioner mobile app (Phase 2)
**PP-12-1** OTP login with the registered mobile number. Choose the role (pensioner, retiring employee).
**PP-12-2** Home: last credited amount, current month (in process) with arrears and recoveries listed, LC status.
**PP-12-3** Slips (monthly breakdown), PPO, GPO and CPO PDFs, Form 16.
**PP-12-4** Life certificate via the provider flow (face authentication handled by the provider's app or SDK; we receive the certificate).
**PP-12-5** Requests and grievances.
**PP-12-6** Retiring employee: case tracker (stage, office holding it, days), document status, benefit estimate (clearly labelled as an estimate).
**PP-12-7** English default with a Marathi option (D-15), large text, high contrast, works on low-end Android.

## E13 — Reports and dashboards
**PP-13-1** Operational registers: inward, pendency by stage and ageing, returned cases and reasons, approvals, sanctions, PPO register, monthly payable, failed payments, recoveries, LC status, requests.
**PP-13-2** Leadership dashboard: pensioners by category, monthly outgo trend, cases in pipeline, expected retirements in the next 12/24/60 months (from the employee master), gratuity and commutation liability.
**PP-13-3** Exports to Excel, CSV and PDF. Every export is audited.

## E14 — Post-authorization transactions
**PP-14-1 Death of pensioner.** Record death (date, certificate). Stop pension from the day after death (pro-rata per rule). Detect overpayment and create a recovery. Open a family pension conversion case pre-filled from the PPO.
**PP-14-2 Revision.** Pay commission or court-order revision: a new calculation under the new revision, arrears computed for the effective period, and a revised PPO.
**PP-14-3 Provisional pension.** Pay a provisional pension (order no., from/to month, amount) while the final case is pending. Adjust against the final arrears.
**PP-14-4 Transfer.** Transfer a pensioner out to or in from another treasury or tenant, with PPO continuity.
**PP-14-5 Commutation restoration.** Automatic after the configured years from the commutation payment date (see rules). Appears in the change statement.

## E15 — Notifications
**PP-15-1** Event-driven SMS/email/in-app using templates (EN/MR) per tenant: case stage change, return, PPO issued, LC due, LC received, request status, credit processed.
**PP-15-2** Opt-out where legally allowed. Delivery log.

---

## Non-functional requirements (summary; details in 07 and 08)
- **Performance:** queues and case views under 2 s at p95 for tenants with up to 50,000 pensioners. Monthly roll generation for 50,000 pensioners under 10 minutes (background job with progress).
- **Availability:** 99.5% in business hours (pilot). RPO 15 minutes, RTO 4 hours (to be confirmed per tenant contract).
- **Security:** see 08. OWASP ASVS L2 as the baseline. VAPT before go-live (government empanelled auditor).
- **Data residency:** India. Backups encrypted.
- **Accessibility:** WCAG 2.1 AA. Marathi fonts render correctly in UI and PDFs.
- **Browser support:** latest Chrome/Edge/Firefox. Mobile: Android 9+ and iOS 15+.
