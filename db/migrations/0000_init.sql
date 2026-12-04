-- Baseline migration. Real tables (with tenant_id + RLS) arrive in story 0.2.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
