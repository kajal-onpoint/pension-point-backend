-- Story 0.3 (PP-0-4): append-only audit trail. See CLAUDE.md §2.6, docs/06 §8 and §10, docs/08 §5.
--   audit_events           tenant events; tenant_id NOT NULL; RLS forced; app_user may INSERT and SELECT only.
--   platform_audit_events  platform events; no tenant_id; app_user has no table grants and writes
--                          only through pp_platform_audit_write(). A cross-tenant read writes to both.
-- Both tables reject UPDATE, DELETE and TRUNCATE by trigger as well as by grants, so even the
-- owner role cannot rewrite history without first dropping a trigger in a reviewed migration.

CREATE OR REPLACE FUNCTION pp_reject_audit_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TABLE audit_events (
  id                     uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id              uuid NOT NULL REFERENCES tenants(id),
  actor_type             text NOT NULL CHECK (actor_type IN
                           ('USER','PLATFORM_USER','PENSIONER','SYSTEM','ANONYMOUS')),
  actor_id               uuid,
  on_behalf_of_posting_id uuid,  -- delegation: "B for A" (docs/03 §4.3)
  session_id             uuid,
  action                 text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  entity_type            text NOT NULL CHECK (entity_type ~ '^[a-z][a-z0-9_]*$'),
  entity_id              text,
  before                 jsonb,
  after                  jsonb,
  reason                 text,
  ip                     inet,
  user_agent             text,
  request_id             text,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_entity ON audit_events (tenant_id, entity_type, entity_id, created_at DESC);
CREATE INDEX audit_events_actor ON audit_events (tenant_id, actor_id, created_at DESC);
CREATE INDEX audit_events_time ON audit_events (tenant_id, created_at DESC);
SELECT pp_enable_tenant_rls('audit_events');

CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION pp_reject_audit_change();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION pp_reject_audit_change();

REVOKE ALL ON TABLE audit_events FROM app_user;
GRANT SELECT, INSERT ON TABLE audit_events TO app_user;

CREATE TABLE platform_audit_events (
  id              uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  owner_tenant_id uuid REFERENCES tenants(id),
  actor_type      text NOT NULL CHECK (actor_type IN
                    ('USER','PLATFORM_USER','PENSIONER','SYSTEM','ANONYMOUS')),
  actor_id        uuid,
  session_id      uuid,
  action          text NOT NULL CHECK (action ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  entity_type     text NOT NULL CHECK (entity_type ~ '^[a-z][a-z0-9_]*$'),
  entity_id       text,
  before          jsonb,
  after           jsonb,
  reason          text,
  ip              inet,
  user_agent      text,
  request_id      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_audit_events_time ON platform_audit_events (created_at DESC);
CREATE INDEX platform_audit_events_tenant ON platform_audit_events (owner_tenant_id, created_at DESC);

CREATE TRIGGER platform_audit_events_append_only BEFORE UPDATE OR DELETE ON platform_audit_events
  FOR EACH ROW EXECUTE FUNCTION pp_reject_audit_change();
CREATE TRIGGER platform_audit_events_no_truncate BEFORE TRUNCATE ON platform_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION pp_reject_audit_change();

REVOKE ALL ON TABLE platform_audit_events FROM app_user;

-- The only way the runtime role reaches platform_audit_events: insert one row, get its id back.
CREATE OR REPLACE FUNCTION pp_platform_audit_write(
  p_owner_tenant_id uuid, p_actor_type text, p_actor_id uuid, p_session_id uuid,
  p_action text, p_entity_type text, p_entity_id text, p_before jsonb, p_after jsonb,
  p_reason text, p_ip inet, p_user_agent text, p_request_id text)
RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.platform_audit_events
    (owner_tenant_id, actor_type, actor_id, session_id, action, entity_type, entity_id,
     before, after, reason, ip, user_agent, request_id)
  VALUES (p_owner_tenant_id, p_actor_type, p_actor_id, p_session_id, p_action, p_entity_type,
          p_entity_id, p_before, p_after, p_reason, p_ip, p_user_agent, p_request_id)
  RETURNING id
$$;
REVOKE ALL ON FUNCTION pp_platform_audit_write(uuid, text, uuid, uuid, text, text, text, jsonb, jsonb, text, inet, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pp_platform_audit_write(uuid, text, uuid, uuid, text, text, text, jsonb, jsonb, text, inet, text, text) TO app_user;
