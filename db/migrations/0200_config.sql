-- Stories 0.7 / 0.8: rule baseline, body-type presets (ADR-005) and tenant configuration tables.
-- Depends on 0001_tenancy.sql (tenants, pp_uuid_v7, pp_enable_tenant_rls).
--
-- Platform tables have no tenant_id and are not reachable by app_user; runtime access goes through
-- SECURITY DEFINER functions (0201). Tenant tables carry tenant_id and forced RLS.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------- platform: baseline library
CREATE TABLE baselines (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  code text NOT NULL UNIQUE CHECK (code = 'maharashtra-mcs-1982'), -- one baseline only (D-16)
  version text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE tenants
  ADD CONSTRAINT tenants_baseline_fk FOREIGN KEY (baseline_id) REFERENCES baselines (id);

CREATE TABLE government_resolutions (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  gr_no text NOT NULL,
  gr_date date NOT NULL,
  subject_en text NOT NULL,
  subject_mr text,
  issuing_department text,
  statewide_effective_from date,
  storage_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gr_no, gr_date)
);

CREATE TABLE body_type_presets (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  body_type text NOT NULL CHECK (body_type IN
    ('MUNICIPAL_CORPORATION', 'MUNICIPAL_COUNCIL', 'NAGAR_PANCHAYAT', 'ZILLA_PARISHAD')),
  version int NOT NULL CHECK (version > 0),
  label_en text NOT NULL,
  label_mr text,
  defaults jsonb NOT NULL, -- workflows, payment route, bill template, number patterns; never rule values
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (body_type, version)
);

-- Confidence of a seeded value (docs/02): separate from the revision lifecycle status.
-- Lifecycle: DRAFT -> PENDING_APPROVAL -> ACTIVE -> SUPERSEDED (or REJECTED).
CREATE TABLE baseline_rule_revisions (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  baseline_id uuid NOT NULL REFERENCES baselines (id),
  rule_key text NOT NULL CHECK (rule_key ~ '^[a-z][a-z0-9_]*$'),
  category text,
  value jsonb, -- NULL (SQL) when the value is unknown; the engine blocks
  confidence text NOT NULL CHECK (confidence IN ('CONFIRMED_OBS', 'CANDIDATE', 'TO_CONFIRM')),
  unit text,
  note text,
  government_resolution_id uuid REFERENCES government_resolutions (id),
  gr_ref text NOT NULL,
  gr_date date,
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'SUPERSEDED', 'REJECTED')),
  used boolean NOT NULL DEFAULT false,
  source_version text NOT NULL, -- baseline file version that last wrote this row
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (confidence <> 'TO_CONFIRM' OR value IS NULL),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE UNIQUE INDEX baseline_rule_revisions_natural
  ON baseline_rule_revisions (baseline_id, rule_key, coalesce(category, '*'), effective_from);
ALTER TABLE baseline_rule_revisions ADD CONSTRAINT baseline_rule_revisions_no_overlap
  EXCLUDE USING gist (
    baseline_id WITH =, rule_key WITH =, (coalesce(category, '*')) WITH =,
    daterange(effective_from, effective_to, '[]') WITH &&
  ) WHERE (status = 'ACTIVE');

CREATE TABLE baseline_rate_tables (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  baseline_id uuid NOT NULL REFERENCES baselines (id),
  table_key text NOT NULL CHECK (table_key ~ '^[A-Z][A-Z0-9_]*$'),
  confidence text NOT NULL CHECK (confidence IN ('CONFIRMED_OBS', 'CANDIDATE', 'TO_CONFIRM')),
  rows jsonb NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}', -- note, applies_to and other descriptive fields
  government_resolution_id uuid REFERENCES government_resolutions (id),
  gr_ref text NOT NULL,
  gr_date date,
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'SUPERSEDED', 'REJECTED')),
  used boolean NOT NULL DEFAULT false,
  source_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (baseline_id, table_key, effective_from)
);

CREATE TABLE baseline_categories (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  baseline_id uuid NOT NULL REFERENCES baselines (id),
  code text NOT NULL,
  label_en text NOT NULL,
  label_mr text,
  rule_ref text,
  UNIQUE (baseline_id, code)
);

CREATE TABLE baseline_document_types (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  baseline_id uuid NOT NULL REFERENCES baselines (id),
  code text NOT NULL,
  label_en text NOT NULL,
  label_mr text,
  UNIQUE (baseline_id, code)
);

-- Platform tables: no direct runtime access (default privileges would otherwise grant it).
REVOKE ALL ON baselines, government_resolutions, body_type_presets, baseline_rule_revisions,
  baseline_rate_tables, baseline_categories, baseline_document_types FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE ALL ON baselines, government_resolutions, body_type_presets, baseline_rule_revisions,
      baseline_rate_tables, baseline_categories, baseline_document_types FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- tenant configuration
-- Common columns on every tenant table (CLAUDE.md §7).
CREATE TABLE tenant_profile (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants (id),
  product_name_en text,
  product_name_mr text,
  fy_start_month int NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  payment_route text NOT NULL CHECK (payment_route IN ('OWN_FUND_BANK', 'TREASURY')),
  bill_template text NOT NULL,
  payment_file_format text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}', -- address, ddo_code, treasury, head_of_account (non-PII)
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name_en text NOT NULL,
  name_mr text,
  parent_id uuid REFERENCES departments (id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE offices (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name_en text NOT NULL,
  name_mr text,
  type text NOT NULL,
  parent_id uuid REFERENCES offices (id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE designations (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name_en text NOT NULL,
  name_mr text,
  "group" text NOT NULL CHECK ("group" IN ('A', 'B', 'C', 'D')),
  superannuation_age_override int,
  is_approver boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE number_series (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  doc_type text NOT NULL CHECK (doc_type ~ '^[A-Z][A-Z0-9_]*$'),
  pattern text NOT NULL,
  reset_policy text NOT NULL CHECK (reset_policy IN ('NEVER', 'YEARLY', 'FINANCIAL_YEAR', 'MONTHLY')),
  current_value bigint NOT NULL DEFAULT 0 CHECK (current_value >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, doc_type)
);

CREATE TABLE workflow_definitions (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  process_type text NOT NULL,
  def_version int NOT NULL CHECK (def_version > 0),
  definition jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('DRAFT', 'PUBLISHED', 'RETIRED')),
  maker_id uuid,
  checker_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, process_type, def_version)
);
CREATE UNIQUE INDEX workflow_definitions_one_published
  ON workflow_definitions (tenant_id, process_type) WHERE status = 'PUBLISHED';

CREATE TABLE cycle_settings (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants (id),
  open_day int NOT NULL CHECK (open_day BETWEEN 1 AND 28),
  cutoff_day int NOT NULL CHECK (cutoff_day BETWEEN 1 AND 28),
  lump_sum_routing text NOT NULL,
  treasury_mode text NOT NULL,
  bank_file_format text NOT NULL,
  lc_due_month int NOT NULL CHECK (lc_due_month BETWEEN 1 AND 12),
  lc_grace_months int CHECK (lc_grace_months >= 0),
  lc_exempt_first_months int CHECK (lc_exempt_first_months >= 0),
  auto_detach boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1
);

CREATE TABLE integration_configs (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  kind text NOT NULL,
  mode text NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}', -- non-secret only
  secret_ref text,                      -- vault reference, never the secret
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, kind)
);

CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  code text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  label_en text NOT NULL,
  label_mr text,
  rule_ref text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

CREATE TABLE document_types (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  code text NOT NULL,
  name_en text NOT NULL,
  name_mr text,
  mime_types text[] NOT NULL DEFAULT ARRAY['application/pdf', 'image/jpeg', 'image/png'],
  max_mb int NOT NULL DEFAULT 10 CHECK (max_mb > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, code)
);

-- Tenant rule overrides. Baseline values are not copied here; the resolver falls back to the
-- baseline (ADR-005 consequences).
CREATE TABLE rule_revisions (
  id uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  rule_key text NOT NULL CHECK (rule_key ~ '^[a-z][a-z0-9_]*$'),
  category text,
  value jsonb,
  gr_ref text NOT NULL,
  gr_date date,
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'SUPERSEDED', 'REJECTED')),
  maker_id uuid,
  checker_id uuid,
  notes text,
  used boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  -- Maker-checker: an ACTIVE revision needs a checker who is not the maker (CLAUDE.md §2.2).
  CHECK (status <> 'ACTIVE' OR (checker_id IS NOT NULL AND checker_id IS DISTINCT FROM maker_id))
);
CREATE UNIQUE INDEX rule_revisions_natural
  ON rule_revisions (tenant_id, rule_key, coalesce(category, '*'), effective_from)
  WHERE status IN ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE');
ALTER TABLE rule_revisions ADD CONSTRAINT rule_revisions_no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =, rule_key WITH =, (coalesce(category, '*')) WITH =,
    daterange(effective_from, effective_to, '[]') WITH &&
  ) WHERE (status = 'ACTIVE');

SELECT pp_enable_tenant_rls('tenant_profile');
SELECT pp_enable_tenant_rls('departments');
SELECT pp_enable_tenant_rls('offices');
SELECT pp_enable_tenant_rls('designations');
SELECT pp_enable_tenant_rls('number_series');
SELECT pp_enable_tenant_rls('workflow_definitions');
SELECT pp_enable_tenant_rls('cycle_settings');
SELECT pp_enable_tenant_rls('integration_configs');
SELECT pp_enable_tenant_rls('categories');
SELECT pp_enable_tenant_rls('document_types');
SELECT pp_enable_tenant_rls('rule_revisions');

-- postings (0300_auth_access.sql) may have been applied before this file on an existing
-- database. Whichever of the two runs second adds the FK; the shared name stops a duplicate.
DO $$ BEGIN
  IF to_regclass('public.postings') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'postings_designation_fk') THEN
    ALTER TABLE postings ADD CONSTRAINT postings_designation_fk
      FOREIGN KEY (designation_id) REFERENCES designations (id);
  END IF;
END $$;
