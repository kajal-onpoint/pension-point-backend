-- Story 1.10: full pension case intake (docs/01 PP-4-1..4-7, docs/06 §5). Owned by the cases
-- module. Numbering: 0600-0699 belong to the case-intake thread (0700-0799: pay commissions/GRs).
--
-- Scalar sections of the pension file (header, identity, service, pay at retirement, bank,
-- commutation, gratuity, other benefits) live in `case_profile`, one row per case, as jsonb
-- validated by the shared Zod schemas, with the columns reports filter on lifted out. Repeating
-- data (service periods, breaks, pay fixations, the 10 month pay rows, family members,
-- recoveries, no-dues certificates and the document checklist) gets its own table.
--
-- Privacy (CLAUDE.md §2.8): Aadhaar last 4 only, bank account last 4 only (on `cases`), no
-- religion or caste. Child rows are replaced as a set while the case is with the initiator; the
-- API refuses edits at any other stage and every save is audited with before/after.

-- Transaction types from PP-4-1.
ALTER TABLE cases DROP CONSTRAINT IF EXISTS cases_transaction_type_check;
ALTER TABLE cases ADD CONSTRAINT cases_transaction_type_check CHECK (transaction_type IN
  ('NEW', 'REVISION', 'REVISED_PPO', 'FAMILY_CONVERSION', 'TRANSFER'));

CREATE TABLE case_profile (
  id                  uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id           uuid NOT NULL REFERENCES tenants (id),
  case_id             uuid NOT NULL,
  scheme              text CHECK (scheme IN ('OPS', 'NPS', 'RNPS')),
  pensioner_type      text CHECK (pensioner_type IN ('SELF', 'FAMILY')),
  pay_commission_code text CHECK (pay_commission_code IN ('4PC', '5PC', '6PC', '7PC')),
  proceedings_pending boolean NOT NULL DEFAULT false,
  header              jsonb NOT NULL DEFAULT '{}',
  personal            jsonb NOT NULL DEFAULT '{}',
  service             jsonb NOT NULL DEFAULT '{}',
  pay                 jsonb NOT NULL DEFAULT '{}',
  family              jsonb NOT NULL DEFAULT '{}',
  bank                jsonb NOT NULL DEFAULT '{}',
  commutation         jsonb NOT NULL DEFAULT '{}',
  gratuity            jsonb NOT NULL DEFAULT '{}',
  other_benefits      jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id),
  -- never a full Aadhaar number (CLAUDE.md §2.8)
  CHECK (personal ->> 'aadhaarLast4' IS NULL OR personal ->> 'aadhaarLast4' ~ '^[0-9]{4}$')
);
CREATE TRIGGER case_profile_touch BEFORE UPDATE ON case_profile
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- Service book: periods of service, in this body or elsewhere (liability share later, Q-29).
CREATE TABLE case_service_periods (
  id            uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  case_id       uuid NOT NULL,
  seq           int NOT NULL,
  from_date     date NOT NULL,
  to_date       date NOT NULL,
  post          text,
  body_type     text NOT NULL CHECK (body_type IN
                  ('THIS_BODY', 'OTHER_LOCAL_BODY', 'STATE_GOVT', 'CENTRAL_GOVT', 'DEPUTATION')),
  body_name     text,
  pay_commission_code text,
  qualifying    boolean NOT NULL,
  pension_contribution_received boolean,
  service_book_ref text,
  remarks       text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id),
  CHECK (to_date >= from_date)
);

-- Non-qualifying breaks; break_type is a code of the `break_types` rate table (rules as data).
CREATE TABLE case_service_breaks (
  id            uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id     uuid NOT NULL REFERENCES tenants (id),
  case_id       uuid NOT NULL,
  seq           int NOT NULL,
  from_date     date NOT NULL,
  to_date       date NOT NULL,
  break_type    text NOT NULL,
  order_ref     text,
  condoned      boolean,
  condonation_order_ref text,
  condonation_date date,
  remarks       text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id),
  CHECK (to_date >= from_date)
);

-- Pay fixation history as recorded in the service book. Notional fixation and bulk revision
-- belong to the pay-commission module (0700-0799); these rows are facts the clerk copies.
CREATE TABLE case_pay_fixations (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  case_id          uuid NOT NULL,
  seq              int NOT NULL,
  effective_date   date NOT NULL,
  reason           text NOT NULL CHECK (reason IN ('APPOINTMENT', 'ANNUAL_INCREMENT', 'PROMOTION',
                     'ASSURED_PROGRESSION', 'PAY_REVISION', 'STEPPING_UP', 'PENALTY_REDUCTION', 'OTHER')),
  order_no         text,
  order_date       date,
  pay_commission_code text,
  level_code       text,
  pay_cell         int,
  basic_pay        numeric(14,2),
  grade_pay        numeric(14,2),
  dearness_pay     numeric(14,2),
  npa              numeric(14,2),
  special_pay      numeric(14,2),
  other_pensionable numeric(14,2),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);

-- The emoluments of each month in the averaging window (avg_pay_months, a rule), with the pay
-- structure of that month, so a window that straddles a revision or increment is exact.
CREATE TABLE case_pay_months (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  case_id          uuid NOT NULL,
  seq              int NOT NULL,
  month            date NOT NULL CHECK (extract(day FROM month) = 1),
  pay_commission_code text,
  level_code       text,
  pay_cell         int,
  basic_pay        numeric(14,2),
  grade_pay        numeric(14,2),
  dearness_pay     numeric(14,2),
  npa              numeric(14,2),
  special_pay      numeric(14,2),
  other_pensionable numeric(14,2),
  eol_days         int CHECK (eol_days IS NULL OR eol_days BETWEEN 0 AND 31),
  remarks          text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  UNIQUE (tenant_id, case_id, month),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);

-- Family members and nominees (docs/06 §4 family_members, case side).
CREATE TABLE case_family_members (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  case_id          uuid NOT NULL,
  seq              int NOT NULL,
  name             text NOT NULL,
  relation         text NOT NULL CHECK (relation IN
                     ('SPOUSE', 'SON', 'DAUGHTER', 'FATHER', 'MOTHER', 'BROTHER', 'SISTER', 'OTHER')),
  gender           text CHECK (gender IN ('M', 'F', 'O')),
  date_of_birth    date,
  marital_status   text CHECK (marital_status IN ('UNMARRIED', 'MARRIED', 'WIDOWED', 'DIVORCED')),
  date_of_marriage date,
  is_disabled      boolean,
  disability_cert_ref text,
  is_dependent     boolean,
  is_govt_employee_or_pensioner boolean,
  guardian_name    text,
  guardian_relation text,
  date_of_death    date,
  divorced_or_separated boolean,
  is_claimant      boolean,
  nomination_pct   numeric(5,2) CHECK (nomination_pct IS NULL OR nomination_pct BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);

CREATE TABLE case_recoveries (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  case_id          uuid NOT NULL,
  seq              int NOT NULL,
  type             text NOT NULL CHECK (type IN ('HBA', 'VEHICLE_ADVANCE', 'FESTIVAL_ADVANCE',
                     'EXCESS_PAY', 'QUARTERS_LICENCE_FEE', 'COURT_ORDER', 'OTHER')),
  from_source      text NOT NULL CHECK (from_source IN ('PENSION', 'GRATUITY')),
  sanction_amount  numeric(14,2),
  from_date        date,
  to_date          date,
  instalments_total int,
  instalments_paid int,
  instalment_amount numeric(14,2),
  balance_amount   numeric(14,2) NOT NULL CHECK (balance_amount >= 0),
  order_ref        text,
  remarks          text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);

CREATE TABLE case_dues_certificates (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  case_id          uuid NOT NULL,
  seq              int NOT NULL,
  certificate_type text NOT NULL CHECK (certificate_type IN ('NO_DUES_ACCOUNTS', 'NO_DUES_STORES',
                     'NO_DUES_LIBRARY', 'NO_DUES_HOUSING', 'ACCOMMODATION_NOC',
                     'NO_INQUIRY_VIGILANCE', 'UNDERTAKING_REFUND')),
  status           text NOT NULL CHECK (status IN ('RECEIVED', 'PENDING', 'NOT_APPLICABLE')),
  issuing_authority text,
  certificate_no   text,
  issued_on        date,
  quarters_vacated_on date,
  remarks          text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);

-- Physical-file checklist until uploads (object storage) arrive; one row per document type.
CREATE TABLE case_document_checklist (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  case_id          uuid NOT NULL,
  seq              int NOT NULL,
  document_type_code text NOT NULL,
  status           text NOT NULL CHECK (status IN ('RECEIVED', 'PENDING', 'NOT_APPLICABLE')),
  received_on      date,
  remarks          text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, case_id, seq),
  UNIQUE (tenant_id, case_id, document_type_code),
  FOREIGN KEY (case_id, tenant_id) REFERENCES cases (id, tenant_id)
);

SELECT pp_enable_tenant_rls(t::regclass)
  FROM unnest(ARRAY['case_profile', 'case_service_periods', 'case_service_breaks',
                    'case_pay_fixations', 'case_pay_months', 'case_family_members',
                    'case_recoveries', 'case_dues_certificates', 'case_document_checklist']) AS t;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE DELETE, TRUNCATE ON case_profile FROM app_user;
    REVOKE TRUNCATE ON case_service_periods, case_service_breaks, case_pay_fixations,
      case_pay_months, case_family_members, case_recoveries, case_dues_certificates,
      case_document_checklist FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- document checklist matrix
-- Which document types must be received before a case of a category can be submitted
-- (PP-2-8, PP-4-6). '*' = every category. NULL on a tenant row = never configured, filled from
-- the baseline by the seed and by the insert trigger below; '{}' = optional.
ALTER TABLE baseline_document_types ADD COLUMN IF NOT EXISTS mandatory_for text[];
ALTER TABLE document_types ADD COLUMN IF NOT EXISTS mandatory_for text[];

-- New tenant document types inherit the baseline's mandatory_for (the tenant can change it).
CREATE OR REPLACE FUNCTION pp_document_type_defaults() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.mandatory_for IS NULL THEN
    SELECT b.mandatory_for INTO NEW.mandatory_for
      FROM public.baseline_document_types b
      JOIN public.tenants t ON t.baseline_id = b.baseline_id
     WHERE t.id = NEW.tenant_id AND b.code = NEW.code;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION pp_document_type_defaults() FROM PUBLIC;
CREATE TRIGGER document_types_defaults BEFORE INSERT ON document_types
  FOR EACH ROW EXECUTE FUNCTION pp_document_type_defaults();

-- ---------------------------------------------------------------- configurable intake (D-19)
-- Which intake fields are shown and for which categories each is mandatory, plus intake
-- settings. The vocabulary of fields lives in packages/shared (INTAKE_FIELDS); the choices are
-- data: a platform baseline default and a tenant override merged field by field.
CREATE TABLE baseline_intake_configs (
  baseline_id uuid PRIMARY KEY REFERENCES baselines (id),
  config      jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON baseline_intake_configs FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE ALL ON baseline_intake_configs FROM app_user;
  END IF;
END $$;

CREATE TABLE intake_configs (
  id         uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id  uuid NOT NULL UNIQUE REFERENCES tenants (id),
  config     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1
);
CREATE TRIGGER intake_configs_touch BEFORE UPDATE ON intake_configs
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();
SELECT pp_enable_tenant_rls('intake_configs');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE DELETE, TRUNCATE ON intake_configs FROM app_user;
  END IF;
END $$;

-- The current tenant's baseline intake default (platform table, read through this function).
CREATE OR REPLACE FUNCTION pp_tenant_baseline_intake_config() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT b.config FROM public.baseline_intake_configs b
    JOIN public.tenants t ON t.baseline_id = b.baseline_id
   WHERE t.id = public.pp_current_tenant()
$$;
REVOKE ALL ON FUNCTION pp_tenant_baseline_intake_config() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_tenant_baseline_intake_config() TO app_user;
  END IF;
END $$;
