-- Story 0.8 follow-up: first Tenant Admin invite in the tenant-creation transaction.
-- Create a tenant on the baseline and apply its starter setup, in the caller's transaction.
-- 0203: the caller may choose the id (identity.id), so it can open the new tenant's context
-- first and invite the first Tenant Admin in the same transaction (PP-1-1).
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
  INSERT INTO tenants (id, code, name_en, name_mr, type, preset_version, district, baseline_id,
                       default_lang, branding, created_by, updated_by)
  VALUES (coalesce((p_identity ->> 'id')::uuid, pp_uuid_v7()), p_identity ->> 'code', p_identity ->> 'name_en', p_identity ->> 'name_mr',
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
