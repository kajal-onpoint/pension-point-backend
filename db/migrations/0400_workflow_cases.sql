-- Stories 1.4/1.5 runtime, plus the minimal case, pensioner and monthly-roll records the demo
-- workflows move through (docs/04 §3, docs/06 §4-§7). Owned by the workflow, cases and roll
-- modules. Numbering: 0400-0499 belong to the workflows thread.
--
-- `cases` here is deliberately compact: personal, pay and service details sit in jsonb columns
-- until story 1.10 splits them into case_personal / case_pay / case_service_periods.
-- `pensioners` and `roll_months` / `roll_lines` are the smallest shape the MONTHLY_BILL chain
-- needs; stories 2.1-2.9 extend them. Never store a full Aadhaar or bank account number here.

-- ---------------------------------------------------------------- workflow runtime
CREATE TABLE workflow_instances (
  id                 uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  process_type       text NOT NULL,
  definition_id      uuid NOT NULL REFERENCES workflow_definitions (id),
  definition_version int NOT NULL,
  subject_type       text NOT NULL CHECK (subject_type IN ('case', 'roll_month')),
  subject_id         uuid NOT NULL,
  current_stage_key  text,
  status             text NOT NULL CHECK (status IN
                       ('IN_PROGRESS', 'RETURNED', 'ON_HOLD', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  assigned_user_id   uuid,
  stage_entered_at   timestamptz NOT NULL,
  sla_due_at         date,
  state              jsonb NOT NULL, -- the engine's InstanceState, authoritative
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, subject_type, subject_id),
  UNIQUE (id, tenant_id)
);
CREATE INDEX workflow_instances_open_idx
  ON workflow_instances (tenant_id, process_type, current_stage_key)
  WHERE status NOT IN ('APPROVED', 'REJECTED');
CREATE TRIGGER workflow_instances_touch BEFORE UPDATE ON workflow_instances
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- Append-only timeline (docs/04 §3).
CREATE TABLE workflow_events (
  id                   uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id            uuid NOT NULL,
  instance_id          uuid NOT NULL,
  from_stage           text,
  to_stage             text,
  action               text NOT NULL CHECK (action IN ('START', 'SUBMIT', 'APPROVE', 'RETURN',
                         'REJECT', 'HOLD', 'RESUME', 'REASSIGN', 'WITHDRAW', 'STATUS_UPDATE')),
  actor_user_id        uuid,
  on_behalf_posting_id uuid,
  delegation_id        uuid,
  remarks              text,
  checklist            jsonb,
  skipped              text[] NOT NULL DEFAULT '{}',
  external_status      text,
  hooks                text[] NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL DEFAULT now(),
  -- Returns, rejections, holds, withdrawals and reassignments carry a written reason (CLAUDE.md §2.7).
  CHECK (action NOT IN ('RETURN', 'REJECT', 'HOLD', 'RESUME', 'REASSIGN', 'WITHDRAW')
         OR length(btrim(coalesce(remarks, ''))) > 0),
  FOREIGN KEY (instance_id, tenant_id) REFERENCES workflow_instances (id, tenant_id)
);
CREATE INDEX workflow_events_instance_idx ON workflow_events (tenant_id, instance_id, created_at);

CREATE OR REPLACE FUNCTION pp_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER workflow_events_append_only BEFORE UPDATE OR DELETE ON workflow_events
  FOR EACH ROW EXECUTE FUNCTION pp_reject_change();

-- ---------------------------------------------------------------- pension cases (compact)
CREATE TABLE cases (
  id                    uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id             uuid NOT NULL REFERENCES tenants (id),
  case_no               text NOT NULL,
  transaction_type      text NOT NULL DEFAULT 'NEW' CHECK (transaction_type IN ('NEW', 'REVISION', 'FAMILY_CONVERSION')),
  category              text NOT NULL,
  department_id         uuid NOT NULL REFERENCES departments (id),
  office_id             uuid REFERENCES offices (id),
  employee_no           text,
  employee_name         text NOT NULL,
  designation_name      text,
  gender                text CHECK (gender IN ('M', 'F', 'O')),
  date_of_birth         date NOT NULL,
  date_of_joining       date NOT NULL,
  event_date            date NOT NULL, -- date of retirement or death (statutory event date)
  pay                   jsonb NOT NULL DEFAULT '{}',  -- {last_pay, monthly_pay[10]}
  service               jsonb NOT NULL DEFAULT '{}',  -- {breaks: [...], non_qualifying_days}
  commutation_pct       numeric(5,4) CHECK (commutation_pct IS NULL OR (commutation_pct > 0 AND commutation_pct <= 1)),
  commutation_payment_date date,
  family                jsonb NOT NULL DEFAULT '{}',  -- FAMILY: {date_of_death, death_type, claimant_name, relation}
  bank_ifsc             text,
  bank_account_last4    text CHECK (bank_account_last4 IS NULL OR bank_account_last4 ~ '^[0-9]{4}$'),
  mobile_last4          text CHECK (mobile_last4 IS NULL OR mobile_last4 ~ '^[0-9]{4}$'),
  status                text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'UNDER_REVIEW', 'RETURNED',
                          'ON_HOLD', 'WITHDRAWN', 'AUTHORIZED', 'PENSION_ACTIVE', 'REJECTED')),
  workflow_instance_id  uuid,
  latest_calc_run_id    uuid,
  orders                jsonb NOT NULL DEFAULT '{}',  -- {ppo_no, gpo_no, cpo_no, issued_at} until story 1.13
  pensioner_id          uuid,
  source                text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'IMPORT', 'DEMO')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_no),
  UNIQUE (id, tenant_id),
  CHECK (event_date >= date_of_joining AND date_of_joining > date_of_birth)
);
CREATE TRIGGER cases_touch BEFORE UPDATE ON cases FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- Every calculation run with full lineage (CLAUDE.md §2.3). Never edited once approved.
CREATE TABLE calc_runs (
  id                uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id         uuid NOT NULL,
  case_id           uuid NOT NULL,
  status            text NOT NULL CHECK (status IN ('OK', 'BLOCKED')),
  blocked_code      text,
  inputs            jsonb NOT NULL,
  outputs           jsonb NOT NULL,
  steps             jsonb NOT NULL,
  flags             jsonb NOT NULL DEFAULT '[]',
  rule_revision_ids text[] NOT NULL DEFAULT '{}',
  engine_version    text NOT NULL,
  is_approved       boolean NOT NULL DEFAULT false,
  approved_at       timestamptz,
  approved_by       uuid,
  snapshot_hash     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);
CREATE INDEX calc_runs_case_idx ON calc_runs (tenant_id, case_id, created_at);

CREATE OR REPLACE FUNCTION pp_calc_run_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'calc_runs are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.is_approved THEN
    RAISE EXCEPTION 'an approved calculation is immutable' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.inputs IS DISTINCT FROM OLD.inputs OR NEW.outputs IS DISTINCT FROM OLD.outputs
     OR NEW.steps IS DISTINCT FROM OLD.steps THEN
    RAISE EXCEPTION 'calculation results are never edited' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER calc_runs_immutable BEFORE UPDATE OR DELETE ON calc_runs
  FOR EACH ROW EXECUTE FUNCTION pp_calc_run_immutable();

-- ---------------------------------------------------------------- pensioners (minimal)
CREATE TABLE pensioners (
  id                 uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  pensioner_no       text NOT NULL,
  ppo_no             text,
  case_id            uuid,
  name               text NOT NULL,
  date_of_birth      date NOT NULL,
  category           text NOT NULL,
  department_id      uuid REFERENCES departments (id),
  basic_pension      numeric(14,2) NOT NULL CHECK (basic_pension >= 0),
  cvp_amount         numeric(14,2) NOT NULL DEFAULT 0 CHECK (cvp_amount >= 0),
  cvp_from           date,
  cvp_restored_from  date,
  commencement_date  date NOT NULL,
  bank_account_last4 text CHECK (bank_account_last4 IS NULL OR bank_account_last4 ~ '^[0-9]{4}$'),
  status             text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DETACHED', 'SUSPENDED', 'STOPPED')),
  source             text NOT NULL CHECK (source IN ('CASE', 'MIGRATION', 'DEMO')),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, pensioner_no),
  UNIQUE (id, tenant_id)
);
CREATE UNIQUE INDEX pensioners_case_uq ON pensioners (tenant_id, case_id) WHERE case_id IS NOT NULL;
CREATE TRIGGER pensioners_touch BEFORE UPDATE ON pensioners FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- ---------------------------------------------------------------- monthly roll (minimal)
CREATE TABLE roll_months (
  id                   uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id            uuid NOT NULL REFERENCES tenants (id),
  month                date NOT NULL CHECK (extract(day FROM month) = 1),
  status               text NOT NULL DEFAULT 'PREPARE' CHECK (status IN
                         ('PREPARE', 'FROZEN', 'VERIFIED', 'BILLED', 'SENT', 'RECONCILING', 'CLOSED')),
  workflow_instance_id uuid,
  pensioner_count      int NOT NULL DEFAULT 0,
  gross                numeric(14,2) NOT NULL DEFAULT 0,
  deductions           numeric(14,2) NOT NULL DEFAULT 0,
  net                  numeric(14,2) NOT NULL DEFAULT 0,
  prev_net             numeric(14,2),
  components           jsonb NOT NULL DEFAULT '{}', -- component totals for the bill
  bill_no              text,
  treasury_status      text,
  generated_at         timestamptz,
  frozen_at            timestamptz,
  billed_at            timestamptz,
  sent_at              timestamptz,
  closed_at            timestamptz,
  rule_revision_ids    text[] NOT NULL DEFAULT '{}',
  engine_version       text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, month),
  UNIQUE (id, tenant_id)
);
CREATE UNIQUE INDEX roll_months_bill_no_uq ON roll_months (tenant_id, bill_no) WHERE bill_no IS NOT NULL;
CREATE TRIGGER roll_months_touch BEFORE UPDATE ON roll_months FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

CREATE TABLE roll_lines (
  id             uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id      uuid NOT NULL,
  roll_month_id  uuid NOT NULL,
  pensioner_id   uuid NOT NULL,
  components     jsonb NOT NULL, -- basic, additional, dr, cvp, arrears, recoveries ...
  gross          numeric(14,2) NOT NULL,
  deductions     numeric(14,2) NOT NULL,
  net            numeric(14,2) NOT NULL,
  prev_net       numeric(14,2),
  change_reasons text[] NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (roll_month_id, pensioner_id),
  FOREIGN KEY (roll_month_id, tenant_id) REFERENCES roll_months (id, tenant_id),
  FOREIGN KEY (pensioner_id, tenant_id) REFERENCES pensioners (id, tenant_id)
);

-- A frozen roll is immutable (CLAUDE.md §2.4): lines can only change while the month is in PREPARE.
CREATE OR REPLACE FUNCTION pp_roll_lines_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM roll_months
   WHERE id = coalesce(NEW.roll_month_id, OLD.roll_month_id);
  IF v_status IS DISTINCT FROM 'PREPARE' THEN
    RAISE EXCEPTION 'roll lines are frozen' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER roll_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON roll_lines
  FOR EACH ROW EXECUTE FUNCTION pp_roll_lines_guard();

SELECT pp_enable_tenant_rls(t::regclass)
  FROM unnest(ARRAY['workflow_instances', 'workflow_events', 'cases', 'calc_runs', 'pensioners',
                    'roll_months', 'roll_lines']) AS t;

-- The runtime role appends to the timeline but never rewrites it.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON workflow_events FROM app_user;
    REVOKE DELETE, TRUNCATE ON calc_runs, cases, workflow_instances, pensioners, roll_months FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- rule revisions for the engine
-- The rules engine needs the tenant's eligible revisions: the platform baseline (ACTIVE rows
-- and rate tables of the tenant's baseline) plus the tenant's own ACTIVE overrides. Baseline
-- tables are platform-only, so this audited-by-design read is SECURITY DEFINER and returns rows
-- for the current tenant context only. Rate tables come back as `TABLE:<table_key>`; the API
-- maps them with RATE_TABLE_RULE_KEYS. GR adoption per tenant (D-18) narrows this later (1.7).
CREATE OR REPLACE FUNCTION pp_tenant_rule_revisions()
RETURNS TABLE (id text, source text, rule_key text, category text, value jsonb,
               effective_from date, effective_to date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT b.id::text, 'BASELINE', b.rule_key, b.category, b.value, b.effective_from, b.effective_to
    FROM public.baseline_rule_revisions b
    JOIN public.tenants t ON t.baseline_id = b.baseline_id
   WHERE t.id = public.pp_current_tenant() AND b.status = 'ACTIVE'
  UNION ALL
  SELECT r.id::text, 'BASELINE', 'TABLE:' || r.table_key, NULL, r.rows, r.effective_from, r.effective_to
    FROM public.baseline_rate_tables r
    JOIN public.tenants t ON t.baseline_id = r.baseline_id
   WHERE t.id = public.pp_current_tenant() AND r.status = 'ACTIVE'
  UNION ALL
  SELECT o.id::text, 'TENANT', o.rule_key, o.category, o.value, o.effective_from, o.effective_to
    FROM public.rule_revisions o
   WHERE o.tenant_id = public.pp_current_tenant() AND o.status = 'ACTIVE'
$$;
REVOKE ALL ON FUNCTION pp_tenant_rule_revisions() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_tenant_rule_revisions() TO app_user;
  END IF;
END $$;
