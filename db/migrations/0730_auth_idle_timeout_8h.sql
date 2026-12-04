-- Allow tenant auth policy idle timeout up to 24 h (matches absolute cap; default idle is now 8 h in packages/shared).
ALTER TABLE auth_policies
  DROP CONSTRAINT IF EXISTS auth_policies_idle_timeout_minutes_check;

ALTER TABLE auth_policies
  ADD CONSTRAINT auth_policies_idle_timeout_minutes_check
  CHECK (idle_timeout_minutes BETWEEN 5 AND 1440);