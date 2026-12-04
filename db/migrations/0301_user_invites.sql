-- Staff invites (story 0.4 / supports 0.8): a new user starts INVITED with no password and
-- sets one through a single-use, expiring link. Only the sha256 of the token is stored.
-- Owned by the `auth` module.
CREATE TABLE user_invites (
  id          uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  tenant_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  token_hash  text NOT NULL,
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  FOREIGN KEY (user_id, tenant_id) REFERENCES users (id, tenant_id)
);
CREATE UNIQUE INDEX user_invites_token_uq ON user_invites (tenant_id, token_hash);
CREATE INDEX user_invites_user_idx ON user_invites (tenant_id, user_id);

SELECT pp_enable_tenant_rls('user_invites');
