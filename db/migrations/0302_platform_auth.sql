-- Platform (onPoint staff) sign-in: docs/08 §2 "MFA plus IP allowlist". Platform tables have
-- no tenant_id and app_user holds no grants on them (06 §1); the API reaches them only through
-- the SECURITY DEFINER functions below. Owned by the `auth` module (platform-auth).

CREATE TABLE platform_users (
  id               uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  username         text NOT NULL CHECK (username ~ '^[A-Za-z0-9._@-]{3,64}$'),
  name             text NOT NULL,
  email            text,
  password_hash    text NOT NULL,                  -- argon2id
  mfa_secret_enc   text,                           -- AES-256-GCM sealed TOTP secret
  mfa_enrolled_at  timestamptz,
  mfa_last_step    bigint,
  permissions      text[] NOT NULL DEFAULT '{}',   -- PLATFORM_PERMISSIONS (packages/shared)
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  failed_attempts  int NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  last_login_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version    int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX platform_users_username_uq ON platform_users (lower(username));

-- Opaque session token (only its sha256 is stored). Created only after MFA succeeds.
CREATE TABLE platform_sessions (
  id                  uuid PRIMARY KEY DEFAULT pp_uuid_v7(),
  user_id             uuid NOT NULL REFERENCES platform_users (id),
  token_hash          text NOT NULL UNIQUE,
  ip                  inet,
  user_agent          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at          timestamptz
);
CREATE INDEX platform_sessions_user_idx ON platform_sessions (user_id);

REVOKE ALL ON TABLE platform_users, platform_sessions FROM app_user;

CREATE OR REPLACE FUNCTION pp_platform_user_for_login(p_login text)
RETURNS TABLE (id uuid, username text, name text, password_hash text, mfa_secret_enc text,
               mfa_enrolled_at timestamptz, mfa_last_step bigint, permissions text[],
               status text, failed_attempts int, locked_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  SELECT id, username, name, password_hash, mfa_secret_enc, mfa_enrolled_at, mfa_last_step,
         permissions, status, failed_attempts, locked_until
    FROM public.platform_users
   WHERE lower(username) = lower(p_login) OR (p_login ~ '^[0-9a-f-]{36}$' AND id::text = p_login)
$$;

-- Failure: bump the counter and maybe lock. Success: reset, stamp last_login_at.
CREATE OR REPLACE FUNCTION pp_platform_user_attempt(p_id uuid, p_ok boolean, p_lock_until timestamptz)
RETURNS int
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.platform_users
     SET failed_attempts = CASE WHEN p_ok THEN 0 ELSE failed_attempts + 1 END,
         locked_until = CASE WHEN p_ok THEN NULL ELSE coalesce(p_lock_until, locked_until) END,
         last_login_at = CASE WHEN p_ok THEN now() ELSE last_login_at END,
         updated_at = now(), version = version + 1
   WHERE id = p_id
  RETURNING failed_attempts
$$;

CREATE OR REPLACE FUNCTION pp_platform_user_set_mfa(
  p_id uuid, p_secret_enc text, p_enrolled_at timestamptz, p_last_step bigint)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.platform_users
     SET mfa_secret_enc = p_secret_enc, mfa_enrolled_at = p_enrolled_at,
         mfa_last_step = p_last_step, updated_at = now(), version = version + 1
   WHERE id = p_id
$$;

CREATE OR REPLACE FUNCTION pp_platform_session_create(
  p_id uuid, p_user_id uuid, p_token_hash text, p_idle timestamptz, p_absolute timestamptz,
  p_ip inet, p_user_agent text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  INSERT INTO public.platform_sessions
    (id, user_id, token_hash, idle_expires_at, absolute_expires_at, ip, user_agent)
  VALUES (p_id, p_user_id, p_token_hash, p_idle, p_absolute, p_ip, p_user_agent)
$$;

-- A live session for this token, sliding its idle expiry; no row when expired or revoked.
CREATE OR REPLACE FUNCTION pp_platform_session_get(p_token_hash text, p_now timestamptz, p_idle_minutes int)
RETURNS TABLE (session_id uuid, user_id uuid, username text, permissions text[])
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.platform_sessions s
     SET idle_expires_at = least(s.absolute_expires_at, p_now + make_interval(mins => p_idle_minutes))
    FROM public.platform_users u
   WHERE s.token_hash = p_token_hash AND u.id = s.user_id AND u.status = 'ACTIVE'
     AND s.revoked_at IS NULL AND s.idle_expires_at > p_now AND s.absolute_expires_at > p_now
  RETURNING s.id, u.id, u.username, u.permissions
$$;

CREATE OR REPLACE FUNCTION pp_platform_session_revoke(p_token_hash text, p_now timestamptz)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
  UPDATE public.platform_sessions SET revoked_at = p_now
   WHERE token_hash = p_token_hash AND revoked_at IS NULL
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'pp_platform_user_for_login(text)',
    'pp_platform_user_attempt(uuid, boolean, timestamptz)',
    'pp_platform_user_set_mfa(uuid, text, timestamptz, bigint)',
    'pp_platform_session_create(uuid, uuid, text, timestamptz, timestamptz, inet, text)',
    'pp_platform_session_get(text, timestamptz, int)',
    'pp_platform_session_revoke(text, timestamptz)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
