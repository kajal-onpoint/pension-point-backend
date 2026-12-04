-- Stories 0.7 / 0.8: one writer for a tenant's starter configuration, used by the seed loader
-- (scripts/db-seed.ts) and by platform-admin "create tenant". The caller builds `p_setup` with
-- resolveTenantSetup() from @pp/shared (preset + tenant input), so both paths write the same rows.
--
-- Create-missing only: a row that already exists (by its natural key) is kept as it is, so
-- re-running the seed never overwrites configuration the tenant has since edited, never resets a
-- number series, and never edits a published workflow or a rule revision.
CREATE OR REPLACE FUNCTION pp_apply_tenant_setup(
  p_tenant_id uuid,
  p_setup jsonb,
  p_actor_type text DEFAULT 'SYSTEM',
  p_actor_id uuid DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev text := current_setting('app.tenant_id', true);
  v_baseline uuid;
  v_counts jsonb := '{}';
  n int;
BEGIN
  IF p_tenant_id IS NULL OR p_setup IS NULL THEN
    RAISE EXCEPTION 'pp_apply_tenant_setup: tenant and setup are required';
  END IF;
  SELECT baseline_id INTO v_baseline FROM tenants WHERE id = p_tenant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pp_apply_tenant_setup: unknown tenant';
  END IF;
  -- If the caller already runs in a tenant context it must be this tenant.
  IF coalesce(v_prev, '') <> '' AND v_prev <> p_tenant_id::text THEN
    RAISE EXCEPTION 'pp_apply_tenant_setup: tenant context mismatch';
  END IF;
  PERFORM set_config('app.tenant_id', p_tenant_id::text, true);

  INSERT INTO tenant_profile (tenant_id, product_name_en, product_name_mr, fy_start_month,
                              payment_route, bill_template, payment_file_format, details)
  SELECT p_tenant_id, x.product_name_en, x.product_name_mr, x.fy_start_month,
         x.payment_route, x.bill_template, x.payment_file_format, coalesce(x.details, '{}')
    FROM jsonb_to_record(p_setup -> 'profile') AS x(
      product_name_en text, product_name_mr text, fy_start_month int, payment_route text,
      bill_template text, payment_file_format text, details jsonb)
  ON CONFLICT (tenant_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('profile', n);

  INSERT INTO departments (tenant_id, code, name_en, name_mr)
  SELECT p_tenant_id, x.code, x.name_en, x.name_mr
    FROM jsonb_to_recordset(coalesce(p_setup -> 'departments', '[]')) AS x(code text, name_en text, name_mr text)
  ON CONFLICT (tenant_id, code) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('departments', n);

  INSERT INTO offices (tenant_id, code, name_en, type)
  SELECT p_tenant_id, x.code, x.name_en, x.type
    FROM jsonb_to_recordset(coalesce(p_setup -> 'offices', '[]')) AS x(code text, name_en text, type text)
  ON CONFLICT (tenant_id, code) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('offices', n);

  INSERT INTO designations (tenant_id, code, name_en, name_mr, "group", is_approver)
  SELECT p_tenant_id, x.code, x.name_en, x.name_mr, x."group", coalesce(x.is_approver, false)
    FROM jsonb_to_recordset(coalesce(p_setup -> 'designations', '[]'))
      AS x(code text, name_en text, name_mr text, "group" text, is_approver boolean)
  ON CONFLICT (tenant_id, code) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('designations', n);

  INSERT INTO number_series (tenant_id, doc_type, pattern, reset_policy)
  SELECT p_tenant_id, x.doc_type, x.pattern, x.reset_policy
    FROM jsonb_to_recordset(coalesce(p_setup -> 'number_series', '[]'))
      AS x(doc_type text, pattern text, reset_policy text)
  ON CONFLICT (tenant_id, doc_type) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('number_series', n);

  -- Seed workflows are published directly (seed data is the one place a chain may be written
  -- without the designer, CLAUDE.md §2.5). A process type that already has a published version
  -- gets the new version as DRAFT, for maker-checker publish.
  INSERT INTO workflow_definitions (tenant_id, process_type, def_version, definition, status)
  SELECT p_tenant_id, x.process_type, x.def_version, x.definition,
         CASE WHEN EXISTS (SELECT 1 FROM workflow_definitions w
                            WHERE w.tenant_id = p_tenant_id AND w.process_type = x.process_type
                              AND w.status = 'PUBLISHED')
              THEN 'DRAFT' ELSE 'PUBLISHED' END
    FROM jsonb_to_recordset(coalesce(p_setup -> 'workflows', '[]'))
      AS x(process_type text, def_version int, definition jsonb)
  ON CONFLICT (tenant_id, process_type, def_version) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('workflows', n);

  INSERT INTO cycle_settings (tenant_id, open_day, cutoff_day, lump_sum_routing, treasury_mode,
                              bank_file_format, lc_due_month, lc_grace_months,
                              lc_exempt_first_months, auto_detach)
  SELECT p_tenant_id, x.open_day, x.cutoff_day, x.lump_sum_routing, x.treasury_mode,
         x.bank_file_format, x.lc_due_month, x.lc_grace_months, x.lc_exempt_first_months,
         coalesce(x.auto_detach, false)
    FROM jsonb_to_record(p_setup -> 'cycle_settings') AS x(
      open_day int, cutoff_day int, lump_sum_routing text, treasury_mode text,
      bank_file_format text, lc_due_month int, lc_grace_months int,
      lc_exempt_first_months int, auto_detach boolean)
  ON CONFLICT (tenant_id) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('cycle_settings', n);

  INSERT INTO integration_configs (tenant_id, kind, mode, settings)
  SELECT p_tenant_id, x.kind, x.mode, coalesce(x.settings, '{}')
    FROM jsonb_to_recordset(coalesce(p_setup -> 'integrations', '[]'))
      AS x(kind text, mode text, settings jsonb)
  ON CONFLICT (tenant_id, kind) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('integrations', n);

  -- Library items inherited from the tenant's baseline.
  INSERT INTO categories (tenant_id, code, label_en, label_mr, rule_ref)
  SELECT p_tenant_id, c.code, c.label_en, c.label_mr, c.rule_ref
    FROM baseline_categories c WHERE c.baseline_id = v_baseline
  ON CONFLICT (tenant_id, code) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('categories', n);

  INSERT INTO document_types (tenant_id, code, name_en, name_mr)
  SELECT p_tenant_id, d.code, d.label_en, d.label_mr
    FROM baseline_document_types d WHERE d.baseline_id = v_baseline
  ON CONFLICT (tenant_id, code) DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('document_types', n);

  -- Tenant rule overrides are staged as DRAFT only; activation is maker-checker (CLAUDE.md §2.2).
  INSERT INTO rule_revisions (tenant_id, rule_key, category, value, gr_ref, effective_from,
                              effective_to, status, notes)
  SELECT p_tenant_id, x.rule_key, x.category, x.value, x.gr_ref, x.effective_from,
         x.effective_to, 'DRAFT', x.note
    FROM jsonb_to_recordset(coalesce(p_setup -> 'rule_overrides', '[]')) AS x(
      rule_key text, category text, value jsonb, gr_ref text, effective_from date,
      effective_to date, note text)
   WHERE NOT EXISTS (
     SELECT 1 FROM rule_revisions r
      WHERE r.tenant_id = p_tenant_id AND r.rule_key = x.rule_key
        AND coalesce(r.category, '*') = coalesce(x.category, '*')
        AND r.effective_from = x.effective_from);
  GET DIAGNOSTICS n = ROW_COUNT; v_counts := v_counts || jsonb_build_object('rule_overrides', n);

  -- Audit only when something was created (CLAUDE.md §2.6).
  IF EXISTS (SELECT 1 FROM jsonb_each_text(v_counts) WHERE value::int > 0) THEN
    INSERT INTO audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id,
                              before, after, reason)
    VALUES (p_tenant_id, p_actor_type, p_actor_id, 'config.tenant_setup_applied', 'tenant',
            p_tenant_id::text, NULL,
            jsonb_build_object('created', v_counts, 'preset_version', p_setup -> 'preset_version'),
            p_reason);
  END IF;

  PERFORM set_config('app.tenant_id', coalesce(v_prev, ''), true);
  RETURN v_counts;
END;
$$;

REVOKE ALL ON FUNCTION pp_apply_tenant_setup(uuid, jsonb, text, uuid, text) FROM PUBLIC;
