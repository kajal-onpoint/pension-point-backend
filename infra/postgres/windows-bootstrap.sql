-- Run in pgAdmin Query Tool as user "postgres" (maintenance DB postgres).
-- Step 1: run the DO block. Step 2: run CREATE DATABASE (ignore "already exists").
-- Then: pnpm db:migrate && pnpm db:seed

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') THEN
    CREATE ROLE app_owner LOGIN PASSWORD 'app_owner_dev' SUPERUSER CREATEDB;
  ELSE
    ALTER ROLE app_owner WITH LOGIN PASSWORD 'app_owner_dev' SUPERUSER CREATEDB;
  END IF;
END
$$;

-- Run separately if needed (safe to re-run only when DB is missing):
CREATE DATABASE pension_point OWNER app_owner;