-- MSBP-SMM Multi-Tenant Row-Level Security (RLS) Policy Migration
-- Aligned with MSBP Architecture & Technical Specification (tenantId isolation)
--
-- Usage:
--   1. Run Prisma schema push/migrations against PostgreSQL 16+ as the schema owner.
--   2. Execute this script to create/configure the non-superuser runtime role (smm_app)
--      and enforce FORCE ROW LEVEL SECURITY across every tenant-owned table.
--   3. In every application request transaction, Prisma executes:
--        SELECT set_config('app.tenant_id', '<validated-workspace-uuid>', true);
--      (equivalent to SET LOCAL app.tenant_id, safe for Neon PgBouncer transaction pooling).
--
-- SECURITY NOTE: The password below ('smm_app_dev_password') is for local Docker/CI ONLY.
-- Rotate immediately in production (Neon PostgreSQL 16) via:
--   ALTER ROLE smm_app WITH PASSWORD '<strong-random-secret>';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smm_app') THEN
    CREATE ROLE smm_app LOGIN PASSWORD 'smm_app_dev_password'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE smm_app WITH LOGIN PASSWORD 'smm_app_dev_password'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO smm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO smm_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO smm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smm_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO smm_app;

-- Narrow SECURITY DEFINER resolver so smm_app can determine the tenant_id(s) for an active
-- user email during login before entering an RLS-scoped transaction without exposing
-- password hashes, PII, or inactive accounts.
CREATE OR REPLACE FUNCTION public.smm_resolve_login_tenant(p_email TEXT)
RETURNS TABLE(tenant_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT "tenantId"
  FROM "WorkspaceUser"
  WHERE lower("email") = lower(trim(p_email))
    AND "isActive" = true;
$$;

REVOKE ALL ON FUNCTION public.smm_resolve_login_tenant(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.smm_resolve_login_tenant(TEXT) TO smm_app;

-- Enforce tenant isolation on every tenant-scoped table using fail-closed policy:
-- when app.tenant_id is unset/empty (and app.cron_admin != 'true'), zero rows match.
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'WorkspaceUser',
    'TrendCategory',
    'TrendSignal',
    'TrackedHashtag',
    'HashtagSnapshot',
    'HashtagCoOccurrence',
    'Campaign',
    'PostRecommendation',
    'MediaAsset',
    'ScheduledPost',
    'PostMetricSnapshot',
    'SocialAccountConnection',
    'SmmDomainEvent',
    'AiExecutionLog',
    'IdempotencyRecord'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables
  LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = tbl
    ) THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
      EXECUTE format('DROP POLICY IF EXISTS smm_tenant_isolation ON %I;', tbl);
      EXECUTE format(
        'CREATE POLICY smm_tenant_isolation ON %I USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''') OR current_setting(''app.cron_admin'', true) = ''true'') WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''') OR current_setting(''app.cron_admin'', true) = ''true'');',
        tbl
      );
    END IF;
  END LOOP;
END
$$;
