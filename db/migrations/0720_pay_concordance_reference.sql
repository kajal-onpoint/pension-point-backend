-- Central Pay Commission concordance reference (4th–7th CPC rows for case pay step).
-- Platform data; replaced on seed from seed/pay/cpc-concordance-reference.v0.json.

CREATE TABLE pay_concordance_reference (
  sn               int PRIMARY KEY,
  pc4_scale        text,
  pc5_grade        text,
  pc5_scale        text,
  pc6_pay_band     text,
  pc6_band_range   text,
  pc6_grade_pay    numeric(10, 0),
  pc7_level        text,
  pc7_pay_range    text,
  level_by_commission jsonb NOT NULL,
  master_version   text NOT NULL,
  confidence       text NOT NULL CHECK (confidence IN ('READ', 'VERIFY')),
  source_note      text,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON pay_concordance_reference FROM PUBLIC;

CREATE FUNCTION pp_list_pay_concordance_reference()
  RETURNS SETOF pay_concordance_reference
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = public
AS $$
  SELECT * FROM pay_concordance_reference ORDER BY sn;
$$;

REVOKE ALL ON FUNCTION pp_list_pay_concordance_reference() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT ON pay_concordance_reference TO app_user;
    GRANT EXECUTE ON FUNCTION pp_list_pay_concordance_reference() TO app_user;
  END IF;
END $$;