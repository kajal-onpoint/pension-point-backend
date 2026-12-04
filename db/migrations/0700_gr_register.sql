-- Story 1.7 (part): GR register, per-tenant GR adoption and tenant-recorded GRs (ADR-005 §4-5, D-18).
-- Migration range 0700-0799 belongs to the GR / pay commission thread.
--
-- * government_resolutions (platform) gains type, pay commission, confidence and summary columns.
-- * gr_adoptions (tenant): ADOPTED with the tenant's own effective date, or DECLINED with a reason,
--   approved by a second user (maker-checker). The rule resolver uses only adopted GRs.
-- * tenant_resolutions (tenant): a GR or General Body resolution the tenant records itself, with
--   the rule changes it makes. Approval turns the changes into ACTIVE tenant rule_revisions.

-- ---------------------------------------------------------------- platform GR register
ALTER TABLE government_resolutions
  ADD COLUMN gr_type text NOT NULL DEFAULT 'OTHER' CHECK (gr_type IN
    ('PAY_COMMISSION', 'PENSION', 'PENSION_REVISION', 'DR', 'FAMILY_PENSION', 'COMMUTATION', 'GRATUITY', 'OTHER')),
  ADD COLUMN pay_commission text CHECK (pay_commission IS NULL OR pay_commission IN ('4PC', '5PC', '6PC', '7PC')),
  -- READ = text read and checked; VERIFY = entered from memory or a secondary source (DRAFT)
  ADD COLUMN confidence text NOT NULL DEFAULT 'VERIFY' CHECK (confidence IN ('READ', 'VERIFY')),
  ADD COLUMN summary_en text,
  ADD COLUMN summary_mr text,
  ADD COLUMN note text,
  ADD COLUMN source_url text;

-- ---------------------------------------------------------------- tenant: GR adoption
CREATE TABLE gr_adoptions (
  id                       uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id                uuid NOT NULL REFERENCES tenants (id),
  government_resolution_id uuid NOT NULL REFERENCES government_resolutions (id),
  decision                 text NOT NULL CHECK (decision IN ('ADOPTED', 'DECLINED')),
  effective_from           date,          -- tenant's date; default the GR's statewide date
  resolution_ref           text,          -- General Body / standing committee resolution no.
  resolution_date          date,
  reason                   text,          -- required when DECLINED; the maker's note otherwise
  status                   text NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUPERSEDED')),
  source                   text NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'SEED')),
  maker_id                 uuid,
  checker_id               uuid,
  decided_at               timestamptz,
  decision_reason          text,
  impact                   jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  CHECK (decision <> 'ADOPTED' OR effective_from IS NOT NULL),
  CHECK (decision <> 'DECLINED' OR length(btrim(coalesce(reason, ''))) > 0),
  -- Maker-checker (CLAUDE.md §2.2): an ACTIVE adoption needs a checker who is not the maker.
  -- Seeded sample adoptions (source SEED) are the only exception and are labelled as such.
  CHECK (status <> 'ACTIVE' OR source = 'SEED' OR (checker_id IS NOT NULL AND checker_id IS DISTINCT FROM maker_id)),
  CHECK (status <> 'REJECTED' OR length(btrim(coalesce(decision_reason, ''))) > 0)
);
CREATE UNIQUE INDEX gr_adoptions_one_active ON gr_adoptions (tenant_id, government_resolution_id)
  WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX gr_adoptions_one_pending ON gr_adoptions (tenant_id, government_resolution_id)
  WHERE status = 'PENDING_APPROVAL';
CREATE TRIGGER gr_adoptions_touch BEFORE UPDATE ON gr_adoptions FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- ---------------------------------------------------------------- tenant: recorded GRs
CREATE TABLE tenant_resolutions (
  id                 uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id          uuid NOT NULL REFERENCES tenants (id),
  kind               text NOT NULL CHECK (kind IN ('STATE_GR', 'LOCAL_RESOLUTION')),
  gr_no              text NOT NULL,
  gr_date            date NOT NULL,
  subject_en         text NOT NULL,
  subject_mr         text,
  issuing_authority  text,
  gr_type            text NOT NULL CHECK (gr_type IN
    ('PAY_COMMISSION', 'PENSION', 'PENSION_REVISION', 'DR', 'FAMILY_PENSION', 'COMMUTATION', 'GRATUITY', 'OTHER')),
  pay_commission     text CHECK (pay_commission IS NULL OR pay_commission IN ('4PC', '5PC', '6PC', '7PC')),
  effective_from     date NOT NULL,
  effective_to       date,
  resolution_ref     text,          -- tenant's General Body resolution adopting it, if any
  resolution_date    date,
  storage_key        text,          -- uploaded GR PDF (object store, per-tenant prefix)
  summary_en         text,
  -- Applicability (brief Part 3 §3.1). Categories narrow each rule change; event dates limit it.
  applies_categories text[] NOT NULL DEFAULT '{}',   -- empty = every category
  applies_event_from date,
  applies_event_to   date,
  applies_groups     text[] NOT NULL DEFAULT '{}',   -- recorded; group-wise rules come later
  applies_to         text NOT NULL DEFAULT 'NEW_CASES_AND_EXISTING'
                       CHECK (applies_to IN ('NEW_CASES_ONLY', 'NEW_CASES_AND_EXISTING')),
  -- Existing pensioners: how a bulk revision batch revises them, with arrears from a date.
  revision_method    text CHECK (revision_method IS NULL OR revision_method IN ('MULTIPLIER', 'CONCORDANCE', 'RECALCULATION', 'BETTER_OF')),
  revision_multiplier numeric(8,4),
  arrears_from       date,
  revised_ppo        boolean NOT NULL DEFAULT false,
  intake_requirements jsonb NOT NULL DEFAULT '[]', -- [{field_key | document_type, requirement}] for 1.9
  -- [{rule_key, category, value, effective_from, effective_to}]; validated by the API against the
  -- engine's known keys and option registry.
  rule_changes       jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(rule_changes) = 'array'),
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN
    ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUPERSEDED', 'WITHDRAWN')),
  revision_no        int NOT NULL DEFAULT 1 CHECK (revision_no > 0),
  supersedes_id      uuid REFERENCES tenant_resolutions (id),
  maker_id           uuid,
  submitted_at       timestamptz,
  checker_id         uuid,
  decided_at         timestamptz,
  decision_reason    text,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  version    int NOT NULL DEFAULT 1,
  CHECK (status <> 'ACTIVE' OR (checker_id IS NOT NULL AND checker_id IS DISTINCT FROM maker_id))
);
CREATE INDEX tenant_resolutions_tenant_idx ON tenant_resolutions (tenant_id, gr_date DESC);
CREATE TRIGGER tenant_resolutions_touch BEFORE UPDATE ON tenant_resolutions
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- An approved GR is immutable apart from its life-cycle columns (CLAUDE.md §2.4).
CREATE OR REPLACE FUNCTION pp_tenant_resolution_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'tenant resolutions are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('ACTIVE', 'SUPERSEDED', 'REJECTED', 'WITHDRAWN')
     AND (NEW.rule_changes IS DISTINCT FROM OLD.rule_changes OR NEW.gr_no IS DISTINCT FROM OLD.gr_no
          OR NEW.gr_date IS DISTINCT FROM OLD.gr_date OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
          OR NEW.subject_en IS DISTINCT FROM OLD.subject_en) THEN
    RAISE EXCEPTION 'a decided resolution is immutable; record an amendment instead'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tenant_resolutions_guard BEFORE UPDATE OR DELETE ON tenant_resolutions
  FOR EACH ROW EXECUTE FUNCTION pp_tenant_resolution_guard();

ALTER TABLE rule_revisions ADD COLUMN tenant_resolution_id uuid REFERENCES tenant_resolutions (id);

SELECT pp_enable_tenant_rls('gr_adoptions');
SELECT pp_enable_tenant_rls('tenant_resolutions');

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE DELETE, TRUNCATE ON gr_adoptions, tenant_resolutions FROM app_user;
  END IF;
END $$;

-- ---------------------------------------------------------------- reads for the runtime role
-- Baseline revisions with their GR, plus the tenant's ACTIVE overrides. GR adoption is applied by
-- the pure composer in packages/rules-engine (composeTenantRevisions), so the date logic is unit-tested.
DROP FUNCTION IF EXISTS pp_tenant_rule_revisions();
CREATE FUNCTION pp_tenant_rule_revisions()
RETURNS TABLE (id text, source text, rule_key text, category text, value jsonb,
               effective_from date, effective_to date, gr_id text, gr_ref text, gr_date date,
               confidence text, note text, tenant_resolution_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT b.id::text, 'BASELINE', b.rule_key, b.category, b.value, b.effective_from, b.effective_to,
         b.government_resolution_id::text, b.gr_ref, b.gr_date, b.confidence, b.note, NULL
    FROM public.baseline_rule_revisions b
    JOIN public.tenants t ON t.baseline_id = b.baseline_id
   WHERE t.id = public.pp_current_tenant() AND b.status = 'ACTIVE'
  UNION ALL
  SELECT r.id::text, 'BASELINE', 'TABLE:' || r.table_key, NULL, r.rows, r.effective_from, r.effective_to,
         r.government_resolution_id::text, r.gr_ref, r.gr_date, r.confidence, r.meta ->> 'note', NULL
    FROM public.baseline_rate_tables r
    JOIN public.tenants t ON t.baseline_id = r.baseline_id
   WHERE t.id = public.pp_current_tenant() AND r.status = 'ACTIVE'
  UNION ALL
  SELECT o.id::text, 'TENANT', o.rule_key, o.category, o.value, o.effective_from, o.effective_to,
         NULL, o.gr_ref, o.gr_date, 'TENANT', o.notes, o.tenant_resolution_id::text
    FROM public.rule_revisions o
   WHERE o.tenant_id = public.pp_current_tenant() AND o.status = 'ACTIVE'
$$;
REVOKE ALL ON FUNCTION pp_tenant_rule_revisions() FROM PUBLIC;

-- The GR register for the current tenant's baseline: every GR with the revisions it created.
DROP FUNCTION IF EXISTS pp_list_government_resolutions();
CREATE FUNCTION pp_list_government_resolutions()
RETURNS TABLE (id uuid, gr_no text, gr_date date, subject_en text, subject_mr text,
               issuing_department text, statewide_effective_from date, rule_keys text[],
               gr_type text, pay_commission text, confidence text, summary_en text, summary_mr text,
               note text, source_url text, revisions jsonb)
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
                     FROM revs v WHERE v.gid = g.id), '[]'::jsonb)
    FROM government_resolutions g
   ORDER BY g.gr_date DESC, g.gr_no;
$$;
REVOKE ALL ON FUNCTION pp_list_government_resolutions() FROM PUBLIC;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_tenant_rule_revisions(), pp_list_government_resolutions() TO app_user;
  END IF;
END $$;
