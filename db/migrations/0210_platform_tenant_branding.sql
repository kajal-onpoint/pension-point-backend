-- Story 0.8 (PP-1-1): platform console reads and edits a tenant's branding.
-- Platform tables stay closed to app_user; both functions are SECURITY DEFINER and the write
-- is audited to platform_audit_events with the before/after colours.

-- Branding and row version for the platform console's tenant page (no PII).
CREATE OR REPLACE FUNCTION pp_platform_tenant_branding(p_tenant_id uuid)
RETURNS TABLE (branding jsonb, version int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT branding, version FROM tenants WHERE id = p_tenant_id
$$;

-- Replace the tenant's colours. Optimistic lock on tenants.version; keys other than the five
-- colours (e.g. a logo path set by seed) are kept.
CREATE OR REPLACE FUNCTION pp_platform_update_tenant_branding(
  p_tenant_id uuid,
  p_colours jsonb,
  p_expected_version int,
  p_actor_id uuid,
  p_ip inet DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_version int;
  v_after jsonb;
  k text;
BEGIN
  SELECT branding, version INTO v_before, v_version FROM tenants WHERE id = p_tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown tenant' USING ERRCODE = 'P0002';
  END IF;
  IF v_version <> p_expected_version THEN
    RAISE EXCEPTION 'tenant was changed by someone else' USING ERRCODE = '40001';
  END IF;
  FOREACH k IN ARRAY ARRAY['primary', 'secondary', 'accent', 'accent2', 'background'] LOOP
    IF coalesce(p_colours ->> k, '') !~ '^#[0-9A-Fa-f]{6}$' THEN
      RAISE EXCEPTION 'branding colour % must be #RRGGBB', k USING ERRCODE = '22023';
    END IF;
  END LOOP;
  v_after := v_before || jsonb_build_object(
    'primary', p_colours ->> 'primary', 'secondary', p_colours ->> 'secondary',
    'accent', p_colours ->> 'accent', 'accent2', p_colours ->> 'accent2',
    'background', p_colours ->> 'background');

  UPDATE tenants SET branding = v_after, updated_at = now(), updated_by = p_actor_id,
         version = version + 1
   WHERE id = p_tenant_id;
  PERFORM pp_platform_audit_write(p_tenant_id, 'PLATFORM_USER', p_actor_id, NULL,
    'tenant.branding_changed', 'tenant', p_tenant_id::text,
    jsonb_build_object('branding', v_before), jsonb_build_object('branding', v_after),
    NULL, p_ip, p_user_agent, NULL);
  RETURN v_version + 1;
END;
$$;

REVOKE ALL ON FUNCTION pp_platform_tenant_branding(uuid),
  pp_platform_update_tenant_branding(uuid, jsonb, int, uuid, inet, text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_platform_tenant_branding(uuid),
      pp_platform_update_tenant_branding(uuid, jsonb, int, uuid, inet, text) TO app_user;
  END IF;
END $$;
