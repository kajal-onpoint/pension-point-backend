# 06 — Data Model (logical; PostgreSQL 16)

Conventions: every tenant-owned table has `id uuid (v7) PK`, `tenant_id uuid NOT NULL`, `created_at`, `created_by`, `updated_at`, `updated_by`, `version int` (optimistic lock). Money is `numeric(14,2)`. Dates are `date`; timestamps are `timestamptz`. Bilingual text uses `name_en`, `name_mr`. JSONB only for genuinely flexible payloads (definitions, snapshots, checklists).

## 1. Platform (not tenant-scoped)
Platform tables never have a `tenant_id` column. Where they point at a tenant they use `owner_tenant_id`, so the RLS coverage test (13 §3) does not apply to them. They are reachable only through the platform DB role or audited SECURITY DEFINER functions.

| Table | Key columns |
|---|---|
| `tenants` | code (unique), name_en, name_mr, type (body type, see `body_type_presets`), preset_version, district, status (SETUP/UAT/LIVE/SUSPENDED), baseline_id, go_live_date, branding jsonb |
| `tenant_domains` | owner_tenant_id, hostname (unique), is_primary (read through the SECURITY DEFINER function `resolve_tenant(hostname)`, because it runs before tenant context exists) |
| `baselines` | code (only maharashtra-mcs-1982, D-16), version, description |
| `government_resolutions` | gr_no, gr_date, subject_en/mr, issuing_department, statewide_effective_from, gr_type (PAY_COMMISSION/PENSION/PENSION_REVISION/DR/FAMILY_PENSION/COMMUTATION/GRATUITY/OTHER), pay_commission, confidence (READ/VERIFY), summary_en/mr, note, source_url, document storage_key (ADR-005, migration 0700) |
| `body_type_presets` | body_type (MUNICIPAL_CORPORATION/MUNICIPAL_COUNCIL/NAGAR_PANCHAYAT/ZILLA_PARISHAD), version, defaults jsonb (workflows, payment_route, bill template, payment file format, checklists, number patterns; never rule values) |
| `baseline_rule_revisions` | baseline_id, rule_key, category, value jsonb, confidence (CONFIRMED_OBS/CANDIDATE/TO_CONFIRM, from the seed file; TO_CONFIRM ⇒ value NULL), government_resolution_id, gr_ref, gr_date, effective_from, effective_to, status (DRAFT/PENDING_APPROVAL/ACTIVE/SUPERSEDED/REJECTED), used, source_version |
| `baseline_rate_tables` | baseline_id, table_key, confidence, rows jsonb, meta jsonb (note, applies_to…), government_resolution_id, gr_ref, gr_date, effective_from, effective_to, status, used |
| `baseline_intake_configs` | baseline_code, config jsonb: Maharashtra default for which intake fields are shown, mandatory per category, and intake settings (read by tenants through `pp_tenant_baseline_intake_config()`) |
| `baseline_templates`, `baseline_document_types`, `baseline_categories` | library items tenants inherit (categories and document types are copied into the tenant's own tables when the tenant is set up) |
| `platform_users` | username, name, password_hash, mfa_secret_enc, mfa_enrolled_at, permissions text[] (PLATFORM_PERMISSIONS), status, failed_attempts, locked_until; MFA mandatory |
| `platform_sessions` | user_id, token_hash (sha256 only), idle_expires_at, absolute_expires_at, revoked_at, ip, user_agent |
| `support_sessions` | platform_user_id, owner_tenant_id, reason, started_at, expires_at |
| `platform_audit_events` | owner_tenant_id (nullable), actor_type, actor_id, action, entity_type, entity_id, before jsonb, after jsonb, reason, ip, user_agent, created_at (**append-only**; platform role only) |

## 2. Tenant configuration
| Table | Key columns |
|---|---|
| `tenant_profile` | product_name_en/mr, fy_start_month, payment_route (OWN_FUND_BANK/TREASURY), bill_template, payment_file_format (from the body-type preset), details jsonb (address, letterhead, ddo_code, treasury, head_of_account, tan) |
| `signatories` | designation_id, display_name_en/mr, role_in_docs (PPO_SIGNER, BILL_DDO…), effective_from/to |
| `departments` | code, name_en/mr, parent_id, active |
| `offices` (wards/zones) | code, name_en/mr, type, parent_id |
| `designations` | code, name_en/mr, group (A/B/C/D), superannuation_age_override, is_approver |
| `pay_commissions` (platform) | Pay-commission master (migration 0710): code (free, format-checked, so an 8th commission is a record), name_en/mr, structure_type (SCALE/PAY_BAND_GP/PAY_MATRIX), effective_from/to, government_resolution_id (the tenant adopts that GR to bring the commission into force from its own date), confidence (READ/VERIFY), note, fitment {factor, round_up_to}, concordance_from + concordance [{from_level, to_level}], levels jsonb [{code, scale \| band, band_min, band_max, grade_pay \| cells[]}]. Seeded from seed/pay. Read through `pp_list_pay_commissions()`. |
| `tenant_pay_commissions` | A commission the tenant records itself (new, or its own tables for a state code), same columns plus gr_ref/gr_date, status DRAFT→PENDING_APPROVAL→ACTIVE (or REJECTED/WITHDRAWN; SUPERSEDED by a new version), supersedes_id, maker/checker; one ACTIVE per code; immutable once decided (trigger). |
| `banks`, `bank_branches` | ifsc (unique per tenant or global master), bank, branch, address |
| `holidays` | date, name (for SLA working days) |
| `categories` | code, enabled, label_en/mr, rule_ref |
| `document_types` | code, name_en/mr, mime_types[], max_mb, mandatory_for text[] (categories for which the document must be received before submission; '*' = all; copied from the baseline) |
| `checklist_rules` | category, transaction_type, document_type_id, requirement (MANDATORY/CONDITIONAL/OPTIONAL), condition_expr |
| `intake_configs` | 1 row per tenant: config jsonb (per intake field: visible, requiredFor categories, label en/mr; intake settings), version. Holds only what differs from the baseline; field keys come from `INTAKE_FIELDS` in packages/shared. Replaces the planned `field_config` |
| `number_series` | doc_type, pattern, reset_policy, current_value (row-locked increment) |
| `templates` | doc_type, lang, version, body (Handlebars), status, approved_by |
| `rule_revisions` | rule_key, category (nullable; NULL = all categories), value jsonb, gr_ref, gr_date, effective_from, effective_to, status, maker_id, checker_id, notes, attachments, **used bool** |
| `gr_adoptions` | government_resolution_id, decision (ADOPTED/DECLINED), effective_from (tenant's date; default the GR's), resolution_ref, resolution_date, reason (required when DECLINED), impact jsonb (rule-level diff at proposal), status (PENDING_APPROVAL/ACTIVE/REJECTED/SUPERSEDED), source (MANUAL/SEED), maker_id, checker_id (≠ maker for ACTIVE, except SEED), decision_reason |
| `tenant_resolutions` | A GR or General Body resolution the tenant records itself (old or new): kind (STATE_GR/LOCAL_RESOLUTION), gr_no, gr_date, subject_en/mr, issuing_authority, gr_type, pay_commission, effective_from/to, resolution_ref/date, storage_key, applies_categories[], applies_event_from/to, applies_groups[], applies_to (NEW_CASES_ONLY/NEW_CASES_AND_EXISTING), revision_method (MULTIPLIER/CONCORDANCE/RECALCULATION/BETTER_OF), revision_multiplier, arrears_from, revised_ppo, intake_requirements jsonb, rule_changes jsonb [{ruleKey, category, value, effectiveFrom, effectiveTo}], status (DRAFT→PENDING_APPROVAL→ACTIVE, or REJECTED/WITHDRAWN; SUPERSEDED by an amendment), revision_no, supersedes_id, maker/checker. Approval writes ACTIVE `rule_revisions` with `tenant_resolution_id`. Immutable once decided (trigger). |
| `rate_tables` | table_key (COMMUTATION_FACTOR, ADDITIONAL_PENSION_SLABS, DEATH_GRATUITY_SLABS, BREAK_TYPES), revision_id, rows jsonb (rows carry no dates of their own; a change replaces the whole table with a new revision) |
| `workflow_definitions` | process_type, version, definition jsonb, status (DRAFT/PUBLISHED/RETIRED), maker_id, checker_id |
| `cycle_settings` | open_day, cutoff_day, lump_sum_routing, treasury_mode, bank_file_format, lc_due_month, lc_grace_months, lc_exempt_first_months, auto_detach (the only home for these; they are not rule revisions) |
| `integration_configs` | kind (SMS, EMAIL, LC_PROVIDER, TREASURY, BANK, HRMS), mode, settings jsonb (non-secret), secret_ref (vault) |

## 3. Identity and access
| Table | Key columns |
|---|---|
| `users` | username, email, mobile, name, password_hash, mfa_secret_enc, status, last_login_at |
| `user_invites` | user_id, token_hash (sha256 only), expires_at (72 h), accepted_at, revoked_at; single use, a reissue revokes the earlier link |
| `roles` | code, name, is_builtin |
| `role_permissions` | role_id, permission_code |
| `postings` | user_id, designation_id (nullable only for admin-only postings with no workflow role), scope_type (ALL/DEPARTMENTS/OFFICES), scope_ids uuid[], from_date, to_date |
| `posting_roles` | posting_id, role_id |
| `delegations` | from_posting_id, to_user_id, from_date, to_date, reason |
| `pensioner_accounts` | pensioner_id, mobile, otp state, device tokens (app login) |

## 4. Employees and pensioners
| Table | Key columns |
|---|---|
| `employees` | employee_no, sevaarth_id, name_en/mr, gender, dob, doj, confirmation_date, designation_id, department_id, office_id, pay_commission_id, pay_level_id, basic_pay, group, scheme (OPS/NPS/RNPS), mobile, email, address jsonb, aadhaar_last4, aadhaar_token_ref, pan_enc, status |
| `ppos` | ppo_no, case_id, issued_document_id, status (one PPO; its beneficiaries change over time, e.g. a family pensioner after death) |
| `pensioners` | pensioner_no, ppo_id, beneficiary_seq (1 = original pensioner, 2+ = later beneficiaries under the same PPO), case_id, employee_id, beneficiary_type (SELF/FAMILY), share_fraction (default 1; split when more than one spouse is eligible, Q-07), name_en/mr, dob, gender, category, status (ACTIVE/DETACHED/SUSPENDED/STOPPED/CONVERTED/TRANSFERRED_OUT), commencement_date, stop_date, stop_reason, mobile, address jsonb |
| `liability_shares` | ppo_id, party_type (TENANT/STATE/OTHER_BODY), party_name, share_fraction or service_period, basis_ref, effective_from (proposed; Q-29) |
| `departmental_proceedings` | employee_id, case_id, kind (DEPARTMENTAL/JUDICIAL), order_ref, started_on, concluded_on, outcome, gratuity_withheld bool, pension_cut_fraction (proposed; Q-32) |
| `pensioner_bank_accounts` | pensioner_id, ifsc, bank, branch, account_no_enc, account_last4, holder_name, effective_from, effective_to, verified_by |
| `pension_entitlements` | pensioner_id, basic_pension, family_pension_enhanced, enhanced_until, family_pension_ordinary, effective_from, effective_to, source (CASE/REVISION/MIGRATION), calc_snapshot_id |
| `commutations` | pensioner_id, slot (1/2/3), portion, factor, lump_sum, cpo_no, payment_date, reduction_start, restoration_date |
| `pensioner_events` | pensioner_id, type (DEATH, SUSPEND, RESUME, DETACH, ATTACH, TRANSFER_OUT, REVISION), effective_date, reason, document_id |
| `family_members` | pensioner_id or case_id, name, relation, dob, marital_status, is_minor, guardian, is_disabled, is_govt_employee, date_of_death, fp_eligible_from/to, nomination_share_pct |
| `life_certificates` | pensioner_id, cycle_year, status (RECEIVED/PENDING/EXEMPT), source (PROVIDER/OFFICE/BANK/APP), received_on, provider_ref |

## 5. Pension cases
| Table | Key columns |
|---|---|
| `cases` | case_no, transaction_type (NEW/REVISION/REVISED_PPO/FAMILY_CONVERSION/TRANSFER), category, pensioner_type, pay_commission_id, application_date, employee_id, event_date (DOR/death), commencement_date, status, workflow_instance_id, source (MANUAL/IMPORT), department_id, office_id |
| `case_profile` | 1:1 with cases; scheme, pensioner_type, pay_commission_code, proceedings_pending; jsonb sections header, personal (identity, addresses, aadhaar_last4 only, PAN, mobile, height, identification marks, Sevaarth ID optional), service, pay (pay at retirement by component, LPC), family, bank (bank name, branch; account last 4 stays on `cases`), commutation, gratuity (provisional, withheld), other_benefits (recorded only) |
| `case_service_periods` | seq, from_date, to_date, post, body_type (THIS_BODY/OTHER_LOCAL_BODY/STATE_GOVT/…), qualifying, order_ref, service_book_ref (other-body service captured now, calculated later) |
| `case_service_breaks` | seq, from_date, to_date, break_type (codes from the `break_types` rule), condoned, order_ref |
| `case_pay_fixations` | seq, effective_date, reason, order_no, pay_commission_code, level_code, pay components |
| `case_pay_months` | month (first day, unique per case), pay_commission_code, level_code, basic_pay, grade_pay, dearness_pay, npa, special_pay, other_pensionable, eol_days: the averaging window as drawn, across pay commissions |
| `case_family_members` | seq, name, relation, gender, date_of_birth, marital_status, date_of_marriage, is_disabled, disability_cert_ref, is_dependent, is_govt_employee_or_pensioner, guardian_name, is_claimant, nomination_pct |
| `case_recoveries` | seq, type, from_source (PENSION/GRATUITY), sanction_amount, from_date, to_date, instalments_total, instalments_paid, instalment_amount, balance_amount, order_ref, remarks |
| `case_dues_certificates` | seq, certificate_type, status (RECEIVED/PENDING/NOT_APPLICABLE), issuing_authority, certificate_no, certificate_date |
| `case_document_checklist` | seq, document_type_code, status, received_on, remarks (the paper checklist; file upload is `case_documents`) |
| `case_documents` | document_type_id, storage_key, sha256, mime, size, uploaded_by, verified_by, verified_at |
| `case_field_comments` | field_key, comment, stage_key, resolved (for returns) |
| `calc_runs` | case_id, inputs jsonb, outputs jsonb, steps jsonb (lineage), rule_revision_ids uuid[], engine_version, is_approved, overrides jsonb |
| `calc_snapshots` | immutable copy of the approved calc_run + hash |
| `issued_documents` | subject_type, subject_id, doc_type (PPO_OFFICE, PPO_PENSIONER, GPO, CPO, SUMMARY, BILL, CHANGE_STATEMENT…), number, version, template_id+version, storage_key, sha256, issued_by, issued_at, supersedes_id, reason |

## 6. Workflow
| Table | Key columns |
|---|---|
| `workflow_instances` | process_type, definition_id, definition_version, subject_type, subject_id, current_stage_key, status, assigned_user_id, stage_entered_at, sla_due_at |
| `workflow_events` | instance_id, from_stage, to_stage, action, actor_user_id, on_behalf_posting_id, remarks, checklist jsonb, attachments uuid[], created_at (append-only) |

## 7. Monthly cycle
| Table | Key columns |
|---|---|
| `roll_months` | month (date, 1st of month), status (OPEN/PREPARE/FROZEN/VERIFIED/BILLED/SENT/RECONCILING/CLOSED), workflow_instance_id, opened_at, closed_at, snapshot_hash |
| `roll_lines` | roll_month_id, pensioner_id, held bool, hold_reason, gross, deductions, net, prev_net, reasons text[], bank snapshot (ifsc, last4, bank) |
| `roll_line_components` | roll_line_id, component_code, amount, prev_amount, source_type (ENGINE/ADJUSTMENT/MANUAL), source_id |
| `adjustments` | pensioner_id, kind (ARREAR/RECOVERY/TDS/LUMP_SUM/MANUAL_DUE), component_code, amount, recurring, start_month, end_month, instalments_total, instalments_done, balance, order_ref, status (PENDING_APPROVAL/ACTIVE/STOPPED/COMPLETED), approved_by |
| `held_amounts` | pensioner_id, month, amount, reason, released_in_month |
| `bills` | roll_month_id, bill_type (REGULAR/SUPPLEMENTARY), main_bill_id (supplementary only), bill_no, gross, deductions jsonb, net, pensioner_count, document_id, payment_file_id, signed_by, signed_at |
| `treasury_submissions` | bill_id, mode, token_no, token_date, status (SUBMITTED/TOKEN/PASSED/PAID/REJECTED), status_log jsonb |
| `payment_results` | bill_id, roll_line_id, status (CREDITED/FAILED), reason, bank_ref, value_date |

## 8. Requests, notifications, imports, audit
| Table | Key columns |
|---|---|
| `requests` | request_no, pensioner_id, type, payload jsonb, status, workflow_instance_id, channel (APP/OFFICE), sla_due_at |
| `notifications` | channel, template_code, to (masked), payload, status, provider_ref |
| `import_batches` | kind (EMPLOYEES/PENSIONERS/IFSC/…), file storage_key, mapping jsonb, totals, status, error_report_key |
| `audit_events` | tenant_id NOT NULL (platform-level events go to `platform_audit_events`; a cross-tenant read writes to both), actor_type, actor_id, action, entity_type, entity_id, before jsonb, after jsonb, reason, ip, user_agent, created_at (**append-only; no UPDATE/DELETE grants**) |
| `outbox` | event_type, payload, status (for reliable async hooks) |

## 9. RLS pattern (apply to every tenant table)
```sql
ALTER TABLE cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE cases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cases
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
-- With no tenant context the setting is NULL, so the policy matches no rows (fail closed).
-- API connects as role app_user (no BYPASSRLS). Migrations run as app_owner.
-- Platform module uses a separate role with explicit, audited cross-tenant functions.
```
A migration-time test asserts that every table with a `tenant_id` column has RLS enabled and forced.

Helpers from `db/migrations/0001_tenancy.sql` that every later migration uses:
- `SELECT pp_enable_tenant_rls('my_table');` enables and forces RLS and creates the `tenant_isolation` policy above (via `pp_current_tenant()`).
- `pp_uuid_v7()` as the `id` default; `pp_touch_updated()` as a BEFORE UPDATE trigger for `updated_at`.
- Default privileges grant `app_user` SELECT/INSERT/UPDATE/DELETE on new tables. A migration that creates a platform table must `REVOKE ALL ... FROM app_user`, and expose runtime access through an audited SECURITY DEFINER function (like `resolve_tenant`, `pp_platform_audit_write`).
- The owner role is also subject to FORCE RLS: seed scripts set `app.tenant_id` before writing tenant rows.

## 10. Key constraints
- `ppos`: `UNIQUE (tenant_id, ppo_no)`. `pensioners`: `UNIQUE (tenant_id, ppo_id, beneficiary_seq)` and `UNIQUE (tenant_id, ppo_id) WHERE status IN ('ACTIVE','DETACHED','SUSPENDED')` (one live beneficiary per PPO).
- `UNIQUE (tenant_id, case_no)`, `UNIQUE (tenant_id, bill_no)`.
- `UNIQUE (roll_month_id) WHERE bill_type='REGULAR'` (one regular bill per month; any number of supplementary bills, each with `main_bill_id`).
- `UNIQUE (roll_month_id, pensioner_id)`.
- Exclusion constraint: no overlapping `effective_from/effective_to` per `(tenant_id, rule_key, coalesce(category,'*'))` among ACTIVE revisions.
- `audit_events`, `platform_audit_events`: REVOKE UPDATE, DELETE, TRUNCATE, plus BEFORE UPDATE/DELETE/TRUNCATE triggers that raise, so even the owner cannot rewrite history. `app_user` may INSERT and SELECT `audit_events` only; it reaches `platform_audit_events` only through `pp_platform_audit_write(...)`.
