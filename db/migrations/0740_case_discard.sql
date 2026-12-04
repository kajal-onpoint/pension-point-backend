-- Tenant admin may permanently remove a pension case that never reached authorization
-- (no issued orders, no pensioner, no approved calculation). Hard-deletes intake data;
-- audit_events retain the discard record (append-only).

CREATE OR REPLACE FUNCTION pp_discard_case(p_case_id uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_tid    uuid := pp_current_tenant();
  v_wid    uuid;
  v_status text;
  v_orders jsonb;
  v_pen    uuid;
BEGIN
  IF v_tid IS NULL THEN
    RAISE EXCEPTION 'tenant context required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'reason required' USING ERRCODE = 'check_violation', CONSTRAINT = 'case_discard_reason';
  END IF;

  SELECT status, workflow_instance_id, orders, pensioner_id
    INTO v_status, v_wid, v_orders, v_pen
    FROM cases
   WHERE id = p_case_id AND tenant_id = v_tid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'case not found' USING ERRCODE = 'no_data_found';
  END IF;

  IF v_status IN ('AUTHORIZED', 'PENSION_ACTIVE') THEN
    RAISE EXCEPTION 'case is authorized' USING ERRCODE = 'check_violation', CONSTRAINT = 'case_discard_status';
  END IF;
  IF v_pen IS NOT NULL THEN
    RAISE EXCEPTION 'case has pensioner' USING ERRCODE = 'check_violation', CONSTRAINT = 'case_discard_pensioner';
  END IF;
  IF coalesce(v_orders ->> 'ppo_no', '') <> ''
     OR coalesce(v_orders ->> 'gpo_no', '') <> ''
     OR coalesce(v_orders ->> 'cpo_no', '') <> '' THEN
    RAISE EXCEPTION 'case has orders' USING ERRCODE = 'check_violation', CONSTRAINT = 'case_discard_orders';
  END IF;
  IF EXISTS (
    SELECT 1 FROM calc_runs
     WHERE tenant_id = v_tid AND case_id = p_case_id AND is_approved
  ) THEN
    RAISE EXCEPTION 'case has approved calc' USING ERRCODE = 'check_violation', CONSTRAINT = 'case_discard_calc';
  END IF;

  PERFORM set_config('session_replication_role', 'replica', true);

  IF v_wid IS NOT NULL THEN
    DELETE FROM workflow_events WHERE tenant_id = v_tid AND instance_id = v_wid;
    DELETE FROM workflow_instances WHERE tenant_id = v_tid AND id = v_wid;
  END IF;

  DELETE FROM calc_runs WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_service_periods WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_service_breaks WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_pay_fixations WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_pay_months WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_family_members WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_recoveries WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_dues_certificates WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_document_checklist WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM case_profile WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM pensioners WHERE tenant_id = v_tid AND case_id = p_case_id;
  DELETE FROM cases WHERE tenant_id = v_tid AND id = p_case_id;

  PERFORM set_config('session_replication_role', 'origin', true);
END;
$$;

REVOKE ALL ON FUNCTION pp_discard_case(uuid, text) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION pp_discard_case(uuid, text) TO app_user;
  END IF;
END $$;

-- Grant case.discard to existing built-in Tenant Admin roles.
INSERT INTO role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'case.discard'
  FROM roles r
 WHERE r.code = 'TENANT_ADMIN' AND r.is_builtin = true
ON CONFLICT (role_id, permission_code) DO NOTHING;