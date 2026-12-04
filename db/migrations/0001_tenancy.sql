-- Story 0.2 (PP-0-1): tenancy foundation.
-- Helpers every later migration uses, the platform tables `tenants` and `tenant_domains`,
-- and the SECURITY DEFINER resolvers that run before a tenant context exists.
-- See ADR-002, docs/06 §1 and §9, docs/13 §3.

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- UUID v7 (RFC 9562): 48-bit Unix ms timestamp, version 7, variant 10, random rest.
-- Postgres 16 has no built-in; the app may also generate v7 ids itself.
CREATE OR REPLACE FUNCTION pp_uuid_v7() RETURNS uuid
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  b bytea := gen_random_bytes(16);
  ms bigint := floor(extract(epoch FROM clock_timestamp()) * 1000);
BEGIN
  b := set_byte(b, 0, ((ms >> 40) & 255)::int);
  b := set_byte(b, 1, ((ms >> 32) & 255)::int);
  b := set_byte(b, 2, ((ms >> 24) & 255)::int);
  b := set_byte(b, 3, ((ms >> 16) & 255)::int);
  b := set_byte(b, 4, ((ms >> 8) & 255)::int);
  b := set_byte(b, 5, (ms & 255)::int);
  b := set_byte(b, 6, (get_byte(b, 6) & 15) | 112);  -- version 7
  b := set_byte(b, 8, (get_byte(b, 8) & 63) | 128);  -- variant 10
  RETURN encode(b, 'hex')::uuid;
END $$;

-- The tenant of the current transaction, or NULL when none is set (fail closed).
CREATE OR REPLACE FUNCTION pp_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Enables and forces RLS on a tenant-owned table and creates the standard policy.
-- Call it in the same migration that creates the table:  SELECT pp_enable_tenant_rls('cases');
-- The RLS coverage test (apps/api/src/tenancy/rls-coverage.db.test.ts) fails any table with a
-- tenant_id column that skipped this.
CREATE OR REPLACE FUNCTION pp_enable_tenant_rls(tbl regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (tenant_id = pp_current_tenant()) '
    'WITH CHECK (tenant_id = pp_current_tenant())', tbl);
END $$;

-- BEFORE UPDATE trigger: bumps updated_at. Optimistic locking (version) is checked by the app.
CREATE OR REPLACE FUNCTION pp_touch_updated() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- The migration runner's own bookkeeping is not for the runtime role.
REVOKE ALL ON TABLE schema_migrations FROM app_user;

-- ---------------------------------------------------------------------------
-- Platform tables (no tenant_id; owner_tenant_id where they point at a tenant)
-- ---------------------------------------------------------------------------

CREATE TABLE tenants (
  id             uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name_en        text NOT NULL,
  name_mr        text NOT NULL,
  type           text NOT NULL CHECK (type IN
                   ('MUNICIPAL_CORPORATION','MUNICIPAL_COUNCIL','NAGAR_PANCHAYAT','ZILLA_PARISHAD','OTHER')),
  preset_version int,
  district       text,
  status         text NOT NULL DEFAULT 'SETUP' CHECK (status IN ('SETUP','UAT','LIVE','SUSPENDED')),
  baseline_id    uuid,  -- FK to baselines is added by the migration that creates baselines (story 0.7)
  go_live_date   date,
  default_lang   text NOT NULL DEFAULT 'en' CHECK (default_lang IN ('en','mr')),
  branding       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid,
  version        int NOT NULL DEFAULT 1
);
CREATE TRIGGER tenants_touch BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- Custom hostnames (e.g. pension.thanecity.gov.in). {code}.<base domain> needs no row here.
CREATE TABLE tenant_domains (
  id              uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  owner_tenant_id uuid NOT NULL REFERENCES tenants(id),
  hostname        text NOT NULL UNIQUE CHECK (hostname = lower(hostname) AND hostname !~ '[:/\s]'),
  is_primary      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid,
  version         int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX tenant_domains_one_primary ON tenant_domains (owner_tenant_id) WHERE is_primary;
CREATE TRIGGER tenant_domains_touch BEFORE UPDATE ON tenant_domains
  FOR EACH ROW EXECUTE FUNCTION pp_touch_updated();

-- The runtime role never touches platform tables directly (06 §1). Default privileges would
-- otherwise grant it SELECT/INSERT/UPDATE/DELETE.
REVOKE ALL ON TABLE tenants, tenant_domains FROM app_user;

-- ---------------------------------------------------------------------------
-- Resolvers: run before tenant context exists, so SECURITY DEFINER with a pinned search_path.
-- They return only what request routing and the public shell need (no PII exists here).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION resolve_tenant(p_hostname text)
RETURNS TABLE (id uuid, code text, status text, name_en text, name_mr text,
               default_lang text, branding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT t.id, t.code, t.status, t.name_en, t.name_mr, t.default_lang, t.branding
    FROM public.tenant_domains d
    JOIN public.tenants t ON t.id = d.owner_tenant_id
   WHERE d.hostname = lower(p_hostname)
$$;

CREATE OR REPLACE FUNCTION resolve_tenant_code(p_code text)
RETURNS TABLE (id uuid, code text, status text, name_en text, name_mr text,
               default_lang text, branding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT t.id, t.code, t.status, t.name_en, t.name_mr, t.default_lang, t.branding
    FROM public.tenants t
   WHERE t.code = upper(p_code)
$$;

REVOKE ALL ON FUNCTION resolve_tenant(text), resolve_tenant_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_tenant(text), resolve_tenant_code(text) TO app_user;
