-- Story 0.8 (PP-1-1, PP-1-2): platform-admin tenant creation and lifecycle.
-- app_user has no grants on tenants or platform tables; the API calls these audited
-- SECURITY DEFINER functions instead (ADR-002, docs/06 §1).

-- Latest version of a body-type preset, for the API to build a tenant setup from.
CREATE OR REPLACE FUNCTION pp_platform_get_preset(p_body_type text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object('body_type', body_type, 'version', version, 'label_en', label_en,
                            'label_mr', label_mr, 'defaults', defaults)
    FROM body_type_presets WHERE body_type = p_body_type
   ORDER BY version DESC LIMIT 1
$$;

-- What a tenant setup is checked against (document types, rule keys) — see BaselineRef.
CREATE OR REPLACE FUNCTION pp_platform_baseline_ref(p_code text DEFAULT 'maharashtra-mcs-1982')
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'baselineId', b.id,
    'version', b.version,
    'documentTypes', coalesce((SELECT jsonb_agg(code ORDER BY code) FROM baseline_document_types WHERE baseline_id = b.id), '[]'),
    'ruleKeys', coalesce((SELECT jsonb_agg(DISTINCT rule_key) FROM baseline_rule_revisions WHERE baseline_id = b.id), '[]'))
    FROM baselines b WHERE b.code = p_code
$$;

-- Tenant list for the platform console. Public, non-PII columns only.
CREATE OR REPLACE FUNCTION pp_platform_list_tenants()
RETURNS TABLE (id uuid, code text, name_en text, name_mr text, type text, district text,
               status text, preset_version int, go_live_date date, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT id, code, name_en, name_mr, type, district, status, preset_version, go_live_date, created_at
    FROM tenants ORDER BY code
$$;

-- Create a tenant on the baseline and apply its starter setup, in the caller's transaction.
CREATE OR REPLACE FUNCTION pp_platform_create_tenant(
  p_identity jsonb,
  p_setup jsonb,
  p_actor_id uuid,
  p_reason text DEFAULT NULL,
  p_ip inet DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_baseline uuid;
  v_counts jsonb;
BEGIN
  SELECT id INTO v_baseline FROM baselines WHERE code = coalesce(p_identity ->> 'baseline', 'maharashtra-mcs-1982');
  IF v_baseline IS NULL THEN
    RAISE EXCEPTION 'baseline not loaded' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM tenants WHERE code = p_identity ->> 'code') THEN
    RAISE EXCEPTION 'tenant code already exists' USING ERRCODE = '23505';
  END IF;
  INSERT INTO tenants (code, name_en, name_mr, type, preset_version, district, baseline_id,
                       default_lang, branding, created_by, updated_by)
  VALUES (p_identity ->> 'code', p_identity ->> 'name_en', p_identity ->> 'name_mr',
          p_identity ->> 'type', (p_setup ->> 'preset_version')::int, p_identity ->> 'district',
          v_baseline, coalesce(p_identity ->> 'default_lang', 'en'),
          coalesce(p_identity -> 'branding', '{}'), p_actor_id, p_actor_id)
  RETURNING id INTO v_id;

  v_counts := pp_apply_tenant_setup(v_id, p_setup, 'PLATFORM_USER', p_actor_id, p_reason);

  PERFORM pp_platform_audit_write(v_id, 'PLATFORM_USER', p_actor_id, NULL, 'tenant.created',
    'tenant', v_id::text, NULL,
    jsonb_build_object('identity', p_identity, 'preset_version', p_setup -> 'preset_version',
                       'created', v_counts),
    p_reason, p_ip, p_user_agent, NULL);
  RETURN v_id;
END;
$$;

-- Live checklist (PP-1-2). Items whose tables do not exist yet report false, so no tenant can
-- go LIVE before signatories and templates are built (and the DRAFT banner stays, §2.11).
CREATE OR REPLACE FUNCTION pp_platform_tenant_live_checklist(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev text := current_setting('app.tenant_id', true);
  v_out jsonb := '{}';
  v_ok boolean;
BEGIN
  PERFORM set_config('app.tenant_id', p_tenant_id::text, true);

  -- signatories arrives in story 1.1; dynamic SQL so this function compiles before it exists.
  v_ok := false;
  IF to_regclass('public.signatories') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) > 0 FROM signatories WHERE tenant_id = $1' INTO v_ok USING p_tenant_id;
  END IF;
  v_out := v_out || jsonb_build_object('SIGNATORIES', v_ok);
  v_out := v_out || jsonb_build_object('TEMPLATES_APPROVED', false); -- templates arrive in 1.13
  -- Rules: nothing waits for maker-checker.
  SELECT NOT EXISTS (SELECT 1 FROM rule_revisions WHERE tenant_id = p_tenant_id
                       AND status IN ('DRAFT', 'PENDING_APPROVAL')) INTO v_ok;
  v_out := v_out || jsonb_build_object('RULES_APPROVED', v_ok);
  SELECT count(DISTINCT process_type) = 2 FROM workflow_definitions
   WHERE tenant_id = p_tenant_id AND status = 'PUBLISHED'
     AND process_type IN ('PENSION_CASE_NEW', 'MONTHLY_BILL') INTO v_ok;
  v_out := v_out || jsonb_build_object('WORKFLOWS_PUBLISHED', v_ok);
  SELECT count(DISTINCT doc_type) = 5 FROM number_series
   WHERE tenant_id = p_tenant_id AND doc_type IN ('CASE', 'PPO', 'GPO', 'CPO', 'BILL') INTO v_ok;
  v_out := v_out || jsonb_build_object('NUMBER_SERIES_SET', v_ok);

  PERFORM set_config('app.tenant_id', coalesce(v_prev, ''), true);
  RETURN v_out;
END;
$$;

-- Lifecycle move. Mirrors TENANT_TRANSITIONS in packages/shared/src/tenant-lifecycle.ts.
CREATE OR REPLACE FUNCTION pp_platform_set_tenant_status(
  p_tenant_id uuid,
  p_status text,
  p_actor_id uuid,
  p_reason text DEFAULT NULL,
  p_ip inet DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_from text;
  v_checklist jsonb;
BEGIN
  SELECT status INTO v_from FROM tenants WHERE id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown tenant' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (v_from, p_status) IN (
      ('SETUP', 'UAT'), ('SETUP', 'SUSPENDED'),
      ('UAT', 'SETUP'), ('UAT', 'LIVE'), ('UAT', 'SUSPENDED'),
      ('LIVE', 'SUSPENDED'),
      ('SUSPENDED', 'SETUP'), ('SUSPENDED', 'UAT'), ('SUSPENDED', 'LIVE')) THEN
    RAISE EXCEPTION 'tenant status cannot move from % to %', v_from, p_status USING ERRCODE = '22023';
  END IF;
  IF (p_status = 'SUSPENDED' OR (v_from = 'UAT' AND p_status = 'SETUP') OR v_from = 'SUSPENDED')
     AND length(trim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'a written reason is required' USING ERRCODE = '22023';
  END IF;
  IF p_status = 'LIVE' THEN
    v_checklist := pp_platform_tenant_live_checklist(p_tenant_id);
    IF EXISTS (SELECT 1 FROM jsonb_each(v_checklist) WHERE value = 'false'::jsonb) THEN
      RAISE EXCEPTION 'live checklist incomplete: %', v_checklist USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE tenants SET status = p_status, updated_at = now(), updated_by = p_actor_id,
         version = version + 1,
         go_live_date = CASE WHEN p_status = 'LIVE' AND go_live_date IS NULL THEN current_date ELSE go_live_date END
   WHERE id = p_tenant_id;
  PERFORM pp_platform_audit_write(p_tenant_id, 'PLATFORM_USER', p_actor_id, NULL,
    'tenant.status_changed', 'tenant', p_tenant_id::text,
    jsonb_build_object('status', v_from), jsonb_build_object('status', p_status, 'checklist', v_checklist),
    p_reason, p_ip, p_user_agent, NULL);
  RETURN p_status;
END;
$$;

REVOKE ALL ON FUNCTION pp_platform_get_preset(text), pp_platform_baseline_ref(text),
  pp_platform_list_tenants(),
  pp_platform_create_tenant(jsonb, jsonb, uuid, text, inet, text),
  pp_platform_tenant_live_checklist(uuid),
  pp_platform_set_tenant_status(uuid, text, uuid, text, inet, text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_platform_get_preset(text), pp_platform_baseline_ref(text),
      pp_platform_list_tenants(),
      pp_platform_create_tenant(jsonb, jsonb, uuid, text, inet, text),
      pp_platform_tenant_live_checklist(uuid),
      pp_platform_set_tenant_status(uuid, text, uuid, text, inet, text) TO app_user;
  END IF;
END $$;
