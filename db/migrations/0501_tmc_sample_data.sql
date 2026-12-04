-- Demo sample data for tenant TMC (stories 1.1-1.3). Seed data only: synthetic names, sample
-- values marked "(sample)" until TMC confirms them (CLAUDE.md §2.11, Q-11). Fills gaps only:
-- it never overwrites a value an admin has entered (NULL or "[...]" placeholders only).
-- On a fresh database TMC does not exist yet and this is a no-op; seed/tenants/tmc.json carries
-- the same names for new installs.
DO $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT id INTO v_tenant FROM tenants WHERE code = 'TMC';
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.tenant_id', v_tenant::text, true);

  UPDATE departments d SET name_mr = x.mr, updated_at = now(), version = version + 1
    FROM (VALUES
      ('ACC', 'लेखा व वित्त विभाग'), ('AUDIT', 'महापालिका लेखापरीक्षण'), ('EDU', 'शिक्षण विभाग'),
      ('ENGG', 'अभियांत्रिकी विभाग'), ('FIRE', 'अग्निशमन दल'), ('GAD', 'सामान्य प्रशासन विभाग'),
      ('HEALTH', 'आरोग्य विभाग'), ('SWM', 'घनकचरा व्यवस्थापन विभाग'), ('WATER', 'पाणीपुरवठा विभाग')
    ) AS x(code, mr)
   WHERE d.tenant_id = v_tenant AND d.code = x.code AND d.name_mr IS NULL;

  UPDATE designations d SET name_mr = x.mr, updated_at = now(), version = version + 1
    FROM (VALUES
      ('ADDL_COMMISSIONER', 'अतिरिक्त महापालिका आयुक्त'), ('AO_CASH', 'लेखाधिकारी (रोख)'),
      ('CAFO', 'मुख्य लेखा व वित्त अधिकारी'), ('COMMISSIONER', 'महापालिका आयुक्त'),
      ('DY_COMMISSIONER_GAD', 'उपायुक्त (सामान्य प्रशासन)'), ('EST_CLERK', 'आस्थापना लिपिक'),
      ('HOD', 'विभागप्रमुख'), ('MUNICIPAL_AUDIT_OFFICER', 'महापालिका लेखापरीक्षण अधिकारी'),
      ('PENSION_CELL', 'निवृत्तीवेतन वितरण कक्ष अधिकारी'), ('WARD_OFFICER', 'प्रभाग अधिकारी')
    ) AS x(code, mr)
   WHERE d.tenant_id = v_tenant AND d.code = x.code AND d.name_mr IS NULL;

  UPDATE offices o SET name_mr = x.mr, updated_at = now(), version = version + 1
    FROM (VALUES
      ('DIVA', 'दिवा'), ('KALWA', 'कळवा'), ('LOKMANYA_SAVARKAR_NAGAR', 'लोकमान्य-सावरकर नगर'),
      ('MAJIWADA_MANPADA', 'माजिवडा-मानपाडा'), ('MUMBRA', 'मुंब्रा'), ('NAUPADA_KOPRI', 'नौपाडा-कोपरी'),
      ('UTHALSAR', 'उथळसर'), ('VARTAK_NAGAR', 'वर्तक नगर'), ('WAGLE_ESTATE', 'वागळे इस्टेट')
    ) AS x(code, mr)
   WHERE o.tenant_id = v_tenant AND o.code = x.code AND o.name_mr IS NULL;

  -- Profile: replace only empty or "[...]" placeholder values.
  UPDATE tenant_profile p
     SET details = p.details || (
           SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM (VALUES
             ('address_en', 'Mahapalika Bhavan, Dr. Almeida Road, Panchpakhadi, Thane (West) 400602 (sample – confirm)'),
             ('address_mr', 'महापालिका भवन, डॉ. अल्मेडा रोड, पाचपाखाडी, ठाणे (प.) ४००६०२ (नमुना)'),
             ('ddo_code', 'TMC-PEN-DDO-01 (sample)'),
             ('treasury', 'Not applicable: own fund, paid through the bank (sample)'),
             ('head_of_account', 'Pension and retirement benefits (sample – confirm with CAFO, Q-11)'),
             ('outward_no_format', 'TMC/PEN/OUT/YYYY/NNNN (sample)'),
             ('letterhead_line', 'Thane Municipal Corporation · Pension Section (sample)')
           ) AS s(k, v)
           WHERE p.details -> k IS NULL
              OR jsonb_typeof(p.details -> k) = 'object'
              OR (p.details ->> k) LIKE '[%'),
         updated_at = now(), version = version + 1
   WHERE p.tenant_id = v_tenant;

  -- Synthetic signatories, only when TMC has none yet.
  IF NOT EXISTS (SELECT 1 FROM signatories WHERE tenant_id = v_tenant) THEN
    INSERT INTO signatories (tenant_id, purpose, designation_id, name_en, name_mr, from_date)
    SELECT v_tenant, x.purpose, d.id, x.name_en, x.name_mr, DATE '2026-04-01'
      FROM (VALUES
        ('PPO', 'CAFO', 'M. Kulkarni (synthetic)', 'म. कुलकर्णी (नमुना)'),
        ('GPO', 'CAFO', 'M. Kulkarni (synthetic)', 'म. कुलकर्णी (नमुना)'),
        ('CPO', 'CAFO', 'M. Kulkarni (synthetic)', 'म. कुलकर्णी (नमुना)'),
        ('BILL', 'AO_CASH', 'V. Patil (synthetic)', 'व. पाटील (नमुना)'),
        ('GENERAL', 'DY_COMMISSIONER_GAD', 'S. More (synthetic)', 'स. मोरे (नमुना)')
      ) AS x(purpose, desig, name_en, name_mr)
      JOIN designations d ON d.tenant_id = v_tenant AND d.code = x.desig;
  END IF;

  PERFORM set_config('app.tenant_id', '', true);
END $$;
