-- ============================================================================
-- SMM Studio — Phase 2 Idempotent Additive Upgrade SQL (PostgreSQL 16 / Neon)
-- ============================================================================
-- Safe for existing Phase 1 Neon databases! Paste into Neon SQL Editor and run
-- once (re-running is completely safe and never alters existing data or roles).
--
-- Adds:
--   1. Direct auto-publish tracking columns on "ScheduledPost"
--   2. Instagram Reels `reach` column on "PostMetricSnapshot"
--   3. OAuth capability, metadata, sync & error columns on "SocialAccountConnection"
--   4. New RLS-enforced "InstagramHashtagQuota" table (30 unique tags / 7d cap)
--   5. Grants + FORCE ROW LEVEL SECURITY policy for `smm_app`
-- ============================================================================

BEGIN;

-- 1. ScheduledPost additive columns
ALTER TABLE "ScheduledPost"
  ADD COLUMN IF NOT EXISTS "publishAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextRetryAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "platformJobId" TEXT,
  ADD COLUMN IF NOT EXISTS "publishedCapability" TEXT,
  ADD COLUMN IF NOT EXISTS "platformOptionsJson" TEXT NOT NULL DEFAULT '{}';

-- 2. PostMetricSnapshot additive column (Instagram Reels v27 Reach)
ALTER TABLE "PostMetricSnapshot"
  ADD COLUMN IF NOT EXISTS "reach" INTEGER;

-- 3. SocialAccountConnection additive columns
ALTER TABLE "SocialAccountConnection"
  ADD COLUMN IF NOT EXISTS "publishCapability" TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS "accountMetadataJson" TEXT NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS "lastSyncedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastError" TEXT;

-- 4. InstagramHashtagQuota table (Meta 30 unique hashtags / 7-day rolling window)
CREATE TABLE IF NOT EXISTS "InstagramHashtagQuota" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "igAccountId" TEXT NOT NULL,
  "normalizedTag" TEXT NOT NULL,
  "igHashtagId" TEXT NOT NULL,
  "firstQueriedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastQueriedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "InstagramHashtagQuota_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'InstagramHashtagQuota_tenantId_fkey'
  ) THEN
    ALTER TABLE "InstagramHashtagQuota"
      ADD CONSTRAINT "InstagramHashtagQuota_tenantId_fkey"
      FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS "InstagramHashtagQuota_tenantId_igAccountId_normalizedTag_key"
  ON "InstagramHashtagQuota"("tenantId", "igAccountId", "normalizedTag");

CREATE INDEX IF NOT EXISTS "InstagramHashtagQuota_tenantId_igAccountId_firstQueriedAt_idx"
  ON "InstagramHashtagQuota"("tenantId", "igAccountId", "firstQueriedAt");

-- 5. Grants & PostgreSQL 16 FORCE ROW LEVEL SECURITY for smm_app
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smm_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public."InstagramHashtagQuota" TO smm_app;
  END IF;
END
$$;

ALTER TABLE public."InstagramHashtagQuota" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."InstagramHashtagQuota" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "InstagramHashtagQuota_tenant_isolation" ON public."InstagramHashtagQuota";
CREATE POLICY "InstagramHashtagQuota_tenant_isolation" ON public."InstagramHashtagQuota"
  FOR ALL
  USING (
    "tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
    OR current_setting('app.cron_admin', true) = 'true'
  )
  WITH CHECK (
    "tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
    OR current_setting('app.cron_admin', true) = 'true'
  );

COMMIT;
