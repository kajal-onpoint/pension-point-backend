-- Stories 1.1-1.3 (tenant admin configuration): authorised signatories, number-series
-- maker-checker, safe increment, tenant branding edit and a read-only GR register.
-- Admin-config thread owns 0500-0599. Depends on 0200 (config tables) and 0300 (users).

-- ---------------------------------------------------------------- signatories (PP-2-1)
-- Effective-dated: an order picks the signatory in force on its issue date. Rows are never
-- deleted; a signatory is ended with to_date (and a reason in the audit trail).
CREATE TABLE signatories (
  id             uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  purpose        text NOT NULL CHECK (purpose IN ('PPO', 'GPO', 'CPO', 'BILL', 'GENERAL')),
  designation_id uuid NOT NULL REFERENCES designations (id),
  name_en        text NOT NULL,
  name_mr        text,
  from_date      date NOT NULL,
  to_date        date,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version int NOT NULL DEFAULT 1,
  CHECK (to_date IS NULL OR to_date >= from_date)
);
CREATE INDEX signatories_tenant_idx ON signatories (tenant_id, purpose, from_date);
-- One signatory per purpose and designation at a time.
ALTER TABLE signatories ADD CONSTRAINT signatories_no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =, purpose WITH =, designation_id WITH =,
    daterange(from_date, to_date, '[]') WITH &&
  );
SELECT pp_enable_tenant_rls('signatories');

-- ---------------------------------------------------------------- number series (PP-2-10)
-- A pattern change is proposed (pending_*) and applied only when a second admin approves.
-- period_key is the reset period current_value belongs to ('' for NEVER).
ALTER TABLE number_series
  ADD COLUMN period_key text NOT NULL DEFAULT '',
  ADD COLUMN pending_pattern text,
  ADD COLUMN pending_reset_policy text
    CHECK (pending_reset_policy IN ('NEVER', 'YEARLY', 'FINANCIAL_YEAR', 'MONTHLY')),
  ADD COLUMN pending_reason text,
  ADD COLUMN pending_by uuid,
  ADD COLUMN pending_at timestamptz,
  ADD CONSTRAINT number_series_pending_complete CHECK (
    (pending_pattern IS NULL) = (pending_reset_policy IS NULL)
    AND (pending_pattern IS NULL) = (pending_at IS NULL));

-- Every number ever issued, so a number can never be reused even if a pattern changes.
CREATE TABLE issued_numbers (
  id          uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id   uuid NOT NULL REFERENCES tenants (id),
  doc_type    text NOT NULL,
  number      text NOT NULL,
  seq         bigint NOT NULL,
  period_key  text NOT NULL,
  entity_type text,
  entity_id   uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  UNIQUE (tenant_id, doc_type, number)
);
SELECT pp_enable_tenant_rls('issued_numbers');
-- Append-only: issued numbers are never edited or deleted.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON issued_numbers FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- branding (tenants is closed to app_user)
-- Updates the current tenant's colours only (pp_current_tenant(), never a caller-chosen id).
-- Keys other than the five colours (e.g. logo) are kept. Returns the new version, or NULL when
-- the expected version is stale.
CREATE OR REPLACE FUNCTION pp_tenant_set_branding(p_colours jsonb, p_expected_version int, p_actor uuid)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant uuid := pp_current_tenant();
  v_version int;
  k text;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'no tenant context' USING ERRCODE = '42501';
  END IF;
  FOR k IN SELECT jsonb_object_keys(p_colours) LOOP
    IF k NOT IN ('primary', 'secondary', 'accent', 'accent2', 'background')
       OR (p_colours ->> k) !~ '^#[0-9A-Fa-f]{6}$' THEN
      RAISE EXCEPTION 'invalid branding key or colour: %', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  UPDATE tenants
     SET branding = branding || p_colours, version = version + 1, updated_by = p_actor
   WHERE id = v_tenant AND version = p_expected_version
  RETURNING version INTO v_version;
  RETURN v_version;
END;
$$;

CREATE OR REPLACE FUNCTION pp_tenant_branding()
RETURNS TABLE (code text, branding jsonb, version int, type text, district text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT t.code, t.branding, t.version, t.type, t.district FROM tenants t WHERE t.id = pp_current_tenant();
$$;

-- ---------------------------------------------------------------- GR register (1.7, read-only)
CREATE OR REPLACE FUNCTION pp_list_government_resolutions()
RETURNS TABLE (id uuid, gr_no text, gr_date date, subject_en text, subject_mr text,
               issuing_department text, statewide_effective_from date, rule_keys text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT g.id, g.gr_no, g.gr_date, g.subject_en, g.subject_mr, g.issuing_department,
         g.statewide_effective_from,
         coalesce((SELECT array_agg(DISTINCT r.rule_key ORDER BY r.rule_key)
                     FROM baseline_rule_revisions r
                    WHERE r.government_resolution_id = g.id
                       OR (r.gr_ref = g.gr_no AND r.gr_date IS NOT DISTINCT FROM g.gr_date)), '{}')
    FROM government_resolutions g
   ORDER BY g.gr_date DESC, g.gr_no;
$$;

REVOKE ALL ON FUNCTION pp_tenant_set_branding(jsonb, int, uuid), pp_tenant_branding(),
  pp_list_government_resolutions() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_tenant_set_branding(jsonb, int, uuid), pp_tenant_branding(),
      pp_list_government_resolutions() TO app_user;
  END IF;
END $$;
