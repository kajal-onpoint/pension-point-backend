-- Pay-commission master (brief Part 2 §2.1, Part 3 §3.2; story 1.7 / 1.9 support).
-- Migration range 0700-0799 belongs to the GR / pay commission thread.
--
-- * pay_commissions (platform): the state commissions with their pay structure (scales, bands +
--   grade pay, or matrix), fitment and concordance from the previous commission. Each is linked to
--   the state GR that brought it in; a tenant adopts that GR (gr_adoptions) with its own date.
-- * tenant_pay_commissions (tenant): a commission the tenant records itself, or its own tables for a
--   state commission (same code), with maker-checker.
-- * Pay commission codes are free (format-checked) instead of a fixed list, so an 8th commission is
--   a record, not a migration.

-- ---------------------------------------------------------------- codes are data
ALTER TABLE government_resolutions DROP CONSTRAINT IF EXISTS government_resolutions_pay_commission_check;
ALTER TABLE government_resolutions ADD CONSTRAINT government_resolutions_pay_commission_check
  CHECK (pay_commission IS NULL OR pay_commission ~ '^[0-9A-Z][0-9A-Z_-]{1,15}$');
ALTER TABLE tenant_resolutions DROP CONSTRAINT IF EXISTS tenant_resolutions_pay_commission_check;
ALTER TABLE tenant_resolutions ADD CONSTRAINT tenant_resolutions_pay_commission_check
  CHECK (pay_commission IS NULL OR pay_commission ~ '^[0-9A-Z][0-9A-Z_-]{1,15}$');

-- ---------------------------------------------------------------- platform master
CREATE TABLE pay_commissions (
  id                       uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  code                     text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-Z][0-9A-Z_-]{1,15}$'),
  name_en                  text NOT NULL,
  name_mr                  text,
  structure_type           text NOT NULL CHECK (structure_type IN ('SCALE', 'PAY_BAND_GP', 'PAY_MATRIX')),
  effective_from           date NOT NULL,
  effective_to             date,
  government_resolution_id uuid REFERENCES government_resolutions (id),
  confidence               text NOT NULL DEFAULT 'VERIFY' CHECK (confidence IN ('READ', 'VERIFY')),
  note                     text,
  fitment                  jsonb,          -- {factor, round_up_to}
  concordance_from         text,
  concordance              jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(concordance) = 'array'),
  levels                   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(levels) = 'array'),
  meta                     jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE TRIGGER pay_commissions_touch BEFORE UPDATE ON pay_commissions
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();
REVOKE ALL ON pay_commissions FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE ALL ON pay_commissions FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- tenant records
CREATE TABLE tenant_pay_commissions (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id        uuid NOT NULL REFERENCES tenants (id),
  code             text NOT NULL CHECK (code ~ '^[0-9A-Z][0-9A-Z_-]{1,15}$'),
  name_en          text NOT NULL,
  name_mr          text,
  structure_type   text NOT NULL CHECK (structure_type IN ('SCALE', 'PAY_BAND_GP', 'PAY_MATRIX')),
  effective_from   date NOT NULL,
  effective_to     date,
  gr_ref           text,
  gr_date          date,
  note             text,
  fitment          jsonb,
  concordance_from text,
  concordance      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(concordance) = 'array'),
  levels           jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(levels) = 'array'),
  status           text NOT NULL DEFAULT 'DRAFT' CHECK (status IN
                     ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUPERSEDED', 'WITHDRAWN')),
  supersedes_id    uuid REFERENCES tenant_pay_commissions (id),
  maker_id         uuid,
  submitted_at     timestamptz,
  checker_id       uuid,
  decided_at       timestamptz,
  decision_reason  text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  CHECK (effective_to IS NULL OR effective_to >= effective_from),
  CHECK (status <> 'ACTIVE' OR (checker_id IS NOT NULL AND checker_id IS DISTINCT FROM maker_id)),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) > 0)
);
CREATE UNIQUE INDEX tenant_pay_commissions_one_active ON tenant_pay_commissions (tenant_id, code)
  WHERE status = 'ACTIVE';
CREATE TRIGGER tenant_pay_commissions_touch BEFORE UPDATE ON tenant_pay_commissions
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- A decided record is immutable apart from its life-cycle columns (CLAUDE.md §2.4).
CREATE OR REPLACE FUNCTION pp_tenant_pay_commission_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pay commission records are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('ACTIVE', 'SUPERSEDED', 'REJECTED', 'WITHDRAWN')
     AND (NEW.levels IS DISTINCT FROM OLD.levels OR NEW.code IS DISTINCT FROM OLD.code
          OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
          OR NEW.concordance IS DISTINCT FROM OLD.concordance OR NEW.fitment IS DISTINCT FROM OLD.fitment) THEN
    RAISE EXCEPTION 'a decided pay commission record is immutable; record a new version instead'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_pay_commissions_guard BEFORE UPDATE OR DELETE ON tenant_pay_commissions
  FOR EACH ROW EXECUTE FUNCTION pp_tenant_pay_commission_guard();

SELECT pp_enable_tenant_rls('tenant_pay_commissions');
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE DELETE, TRUNCATE ON tenant_pay_commissions FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- reads for the runtime role
CREATE FUNCTION pp_list_pay_commissions()
RETURNS TABLE (id uuid, code text, name_en text, name_mr text, structure_type text,
               effective_from date, effective_to date, gr_id uuid, gr_no text, gr_date date,
               confidence text, note text, fitment jsonb, concordance_from text, concordance jsonb,
               levels jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT p.id, p.code, p.name_en, p.name_mr, p.structure_type, p.effective_from, p.effective_to,
         g.id, g.gr_no, g.gr_date, p.confidence, p.note, p.fitment, p.concordance_from,
         p.concordance, p.levels
    FROM pay_commissions p
    LEFT JOIN government_resolutions g ON g.id = p.government_resolution_id
   ORDER BY p.effective_from;
$$;
REVOKE ALL ON FUNCTION pp_list_pay_commissions() FROM PUBLIC;

-- The GR register also says which pay commissions each GR brings in, so a pay-commission GR with
-- no rule revisions can still be adopted.
DROP FUNCTION IF EXISTS pp_list_government_resolutions();
CREATE FUNCTION pp_list_government_resolutions()
RETURNS TABLE (id uuid, gr_no text, gr_date date, subject_en text, subject_mr text,
               issuing_department text, statewide_effective_from date, rule_keys text[],
               gr_type text, pay_commission text, confidence text, summary_en text, summary_mr text,
               note text, source_url text, revisions jsonb, pay_commission_codes text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH revs AS (
    SELECT r.government_resolution_id AS gid, r.rule_key, r.category, r.value, r.effective_from,
           r.effective_to, r.confidence, r.note
      FROM baseline_rule_revisions r WHERE r.status = 'ACTIVE' AND r.government_resolution_id IS NOT NULL
    UNION ALL
    SELECT t.government_resolution_id, 'TABLE:' || t.table_key, NULL, NULL, t.effective_from,
           t.effective_to, t.confidence, t.meta ->> 'note'
      FROM baseline_rate_tables t WHERE t.status = 'ACTIVE' AND t.government_resolution_id IS NOT NULL
  )
  SELECT g.id, g.gr_no, g.gr_date, g.subject_en, g.subject_mr, g.issuing_department,
         g.statewide_effective_from,
         coalesce((SELECT array_agg(DISTINCT v.rule_key ORDER BY v.rule_key) FROM revs v WHERE v.gid = g.id), '{}'),
         g.gr_type, g.pay_commission, g.confidence, g.summary_en, g.summary_mr, g.note, g.source_url,
         coalesce((SELECT jsonb_agg(jsonb_build_object(
                     'ruleKey', v.rule_key, 'category', v.category, 'value', v.value,
                     'effectiveFrom', v.effective_from, 'effectiveTo', v.effective_to,
                     'confidence', v.confidence, 'note', v.note)
                     ORDER BY v.rule_key, v.effective_from)
                     FROM revs v WHERE v.gid = g.id), '[]'::jsonb),
         coalesce((SELECT array_agg(p.code ORDER BY p.code) FROM pay_commissions p
                    WHERE p.government_resolution_id = g.id), '{}')
    FROM government_resolutions g
   ORDER BY g.gr_date DESC, g.gr_no;
$$;
REVOKE ALL ON FUNCTION pp_list_government_resolutions() FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_list_pay_commissions(), pp_list_government_resolutions() TO app_user;
  END IF;
END $$;
