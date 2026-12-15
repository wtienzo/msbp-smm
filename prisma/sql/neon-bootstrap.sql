-- ============================================================================
-- SMM Studio — Single-Paste Neon PostgreSQL 16 Browser Bootstrap SQL (Phase 2)
-- ============================================================================
-- HOW TO RUN IN NEON SQL EDITOR (https://console.neon.tech -> SQL Editor):
--   1. IMPORTANT: Find 'REPLACE_WITH_STRONG_SMM_APP_PASSWORD' near the bottom
--      of this file and replace it with a strong random password (save it for
--      your Vercel DATABASE_URL!).
--   2. Click "Run" once against your fresh Neon PostgreSQL 16 database.
--
-- This creates all 17 SMM tables (including Phase 2 InstagramHashtagQuota),
-- seeds the starter "MSBP Marketing" workspace (with 6 trend categories,
-- hashtag co-occurrence graph, and sample campaign), creates the non-superuser
-- `smm_app` role (NOBYPASSRLS), and enables PostgreSQL 16 FORCE ROW LEVEL
-- SECURITY across every workspace table.
-- ============================================================================

-- 1. SCHEMA DDL (Prisma 6.19 -> PostgreSQL 16)
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "brandVoice" TEXT NOT NULL DEFAULT 'Direct',
    "brandContext" TEXT NOT NULL DEFAULT '',
    "targetAudience" TEXT NOT NULL DEFAULT '',
    "timezone" TEXT NOT NULL DEFAULT 'America/New_York',
    "storageUsedBytes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "storageQuotaBytes" DOUBLE PRECISION NOT NULL DEFAULT 10737418240,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkspaceUser" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL DEFAULT '',
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "roleName" TEXT NOT NULL DEFAULT 'marketer',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendCategory" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "keywordsJson" TEXT NOT NULL DEFAULT '[]',
    "youtubeCategoryId" TEXT,
    "subredditsJson" TEXT NOT NULL DEFAULT '[]',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrendCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrendSignal" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "categoryId" TEXT,
    "scope" TEXT NOT NULL DEFAULT 'general',
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "sourceUrl" TEXT NOT NULL DEFAULT '',
    "regionCode" TEXT NOT NULL DEFAULT 'US',
    "velocityScore" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "relevanceScore" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "tagsJson" TEXT NOT NULL DEFAULT '[]',
    "rawMetadataJson" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'active',
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrendSignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackedHashtag" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "categoryId" TEXT,
    "tag" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'watchlist',
    "platformsJson" TEXT NOT NULL DEFAULT '["youtube_shorts","tiktok","instagram_reels"]',
    "velocityScore" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "momentumDeltaPct" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "mentionCount7d" INTEGER NOT NULL DEFAULT 0,
    "workspaceAvgEngagementRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lastCheckedAt" TIMESTAMP(3),
    "notes" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackedHashtag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HashtagSnapshot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "trackedHashtagId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "mentionCount" INTEGER NOT NULL DEFAULT 0,
    "velocityScore" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "samplePostsJson" TEXT NOT NULL DEFAULT '[]',
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HashtagSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HashtagCoOccurrence" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "hashtagAId" TEXT NOT NULL,
    "hashtagBId" TEXT NOT NULL,
    "coOccurrenceCount" INTEGER NOT NULL DEFAULT 1,
    "avgEngagementRate" DOUBLE PRECISION,
    "lastObservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HashtagCoOccurrence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "goal" TEXT NOT NULL DEFAULT 'awareness',
    "description" TEXT NOT NULL DEFAULT '',
    "categoryId" TEXT,
    "targetPlatformsJson" TEXT NOT NULL DEFAULT '["youtube_shorts","tiktok","instagram_reels"]',
    "utmCampaign" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostRecommendation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT,
    "trendSignalId" TEXT,
    "trackedHashtagId" TEXT,
    "platform" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "hook" TEXT NOT NULL,
    "scriptBeatsJson" TEXT NOT NULL DEFAULT '[]',
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtagsJson" TEXT NOT NULL DEFAULT '[]',
    "cta" TEXT NOT NULL DEFAULT '',
    "estimatedDurationSec" INTEGER NOT NULL DEFAULT 45,
    "suggestedPostTime" TEXT NOT NULL DEFAULT '',
    "higgsfieldPromptJson" TEXT NOT NULL DEFAULT '{}',
    "confidenceScore" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
    "aiModel" TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
    "status" TEXT NOT NULL DEFAULT 'pending_review',
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostRecommendation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'external_url',
    "storageProvider" TEXT NOT NULL DEFAULT 'external_url',
    "storageKey" TEXT NOT NULL DEFAULT '',
    "publicUrl" TEXT NOT NULL,
    "fileName" TEXT NOT NULL DEFAULT '',
    "mimeType" TEXT NOT NULL DEFAULT 'video/mp4',
    "fileSizeBytes" INTEGER,
    "durationSec" DOUBLE PRECISION,
    "width" INTEGER,
    "height" INTEGER,
    "aspectRatio" TEXT NOT NULL DEFAULT '9:16',
    "specCheckMode" TEXT NOT NULL DEFAULT 'unverified',
    "specWarningsJson" TEXT NOT NULL DEFAULT '[]',
    "externalJobId" TEXT,
    "externalJobStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScheduledPost" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "campaignId" TEXT,
    "recommendationId" TEXT,
    "mediaAssetId" TEXT,
    "platform" TEXT NOT NULL,
    "publishMode" TEXT NOT NULL DEFAULT 'assisted_manual',
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "scheduledFor" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "title" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtagsJson" TEXT NOT NULL DEFAULT '[]',
    "cta" TEXT NOT NULL DEFAULT '',
    "externalPostId" TEXT,
    "externalPostUrl" TEXT,
    "lastError" TEXT,
    "publishAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" TIMESTAMP(3),
    "platformJobId" TEXT,
    "publishedCapability" TEXT,
    "platformOptionsJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledPost_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostMetricSnapshot" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "scheduledPostId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "views" INTEGER NOT NULL DEFAULT 0,
    "reach" INTEGER,
    "likes" INTEGER NOT NULL DEFAULT 0,
    "comments" INTEGER NOT NULL DEFAULT 0,
    "shares" INTEGER NOT NULL DEFAULT 0,
    "saves" INTEGER NOT NULL DEFAULT 0,
    "avgWatchSec" DOUBLE PRECISION,
    "engagementRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostMetricSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SocialAccountConnection" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "accountHandle" TEXT NOT NULL DEFAULT '',
    "externalAccountId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'disconnected',
    "publishCapability" TEXT NOT NULL DEFAULT 'none',
    "scopesJson" TEXT NOT NULL DEFAULT '[]',
    "encryptedTokens" TEXT NOT NULL DEFAULT '',
    "accountMetadataJson" TEXT NOT NULL DEFAULT '{}',
    "tokenExpiresAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SocialAccountConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InstagramHashtagQuota" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "igAccountId" TEXT NOT NULL,
    "normalizedTag" TEXT NOT NULL,
    "igHashtagId" TEXT NOT NULL,
    "firstQueriedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastQueriedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InstagramHashtagQuota_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmmDomainEvent" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "specVersion" TEXT NOT NULL DEFAULT '3.0.0',
    "tenantId" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "sourceModule" TEXT NOT NULL DEFAULT 'smm',
    "consumersJson" TEXT NOT NULL DEFAULT '[]',
    "payloadJson" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'delivered',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmmDomainEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiExecutionLog" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "actionType" TEXT NOT NULL,
    "model" TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "confidenceScore" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
    "status" TEXT NOT NULL DEFAULT 'succeeded',
    "metadataJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiExecutionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL DEFAULT '',
    "statusCode" INTEGER NOT NULL,
    "responseBody" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");

-- CreateIndex
CREATE INDEX "WorkspaceUser_tenantId_idx" ON "WorkspaceUser"("tenantId");

-- CreateIndex
CREATE INDEX "WorkspaceUser_email_idx" ON "WorkspaceUser"("email");

-- CreateIndex
CREATE INDEX "WorkspaceUser_tenantId_createdAt_idx" ON "WorkspaceUser"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WorkspaceUser_tenantId_email_key" ON "WorkspaceUser"("tenantId", "email");

-- CreateIndex
CREATE INDEX "TrendCategory_tenantId_createdAt_idx" ON "TrendCategory"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TrendCategory_tenantId_slug_key" ON "TrendCategory"("tenantId", "slug");

-- CreateIndex
CREATE INDEX "TrendSignal_tenantId_createdAt_idx" ON "TrendSignal"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "TrendSignal_tenantId_scope_status_idx" ON "TrendSignal"("tenantId", "scope", "status");

-- CreateIndex
CREATE INDEX "TrendSignal_tenantId_categoryId_idx" ON "TrendSignal"("tenantId", "categoryId");

-- CreateIndex
CREATE UNIQUE INDEX "TrendSignal_tenantId_source_externalId_key" ON "TrendSignal"("tenantId", "source", "externalId");

-- CreateIndex
CREATE INDEX "TrackedHashtag_tenantId_createdAt_idx" ON "TrackedHashtag"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "TrackedHashtag_tenantId_velocityScore_idx" ON "TrackedHashtag"("tenantId", "velocityScore");

-- CreateIndex
CREATE UNIQUE INDEX "TrackedHashtag_tenantId_tag_key" ON "TrackedHashtag"("tenantId", "tag");

-- CreateIndex
CREATE INDEX "HashtagSnapshot_tenantId_trackedHashtagId_capturedAt_idx" ON "HashtagSnapshot"("tenantId", "trackedHashtagId", "capturedAt");

-- CreateIndex
CREATE INDEX "HashtagSnapshot_tenantId_capturedAt_idx" ON "HashtagSnapshot"("tenantId", "capturedAt");

-- CreateIndex
CREATE INDEX "HashtagCoOccurrence_tenantId_hashtagAId_idx" ON "HashtagCoOccurrence"("tenantId", "hashtagAId");

-- CreateIndex
CREATE INDEX "HashtagCoOccurrence_tenantId_hashtagBId_idx" ON "HashtagCoOccurrence"("tenantId", "hashtagBId");

-- CreateIndex
CREATE UNIQUE INDEX "HashtagCoOccurrence_tenantId_hashtagAId_hashtagBId_key" ON "HashtagCoOccurrence"("tenantId", "hashtagAId", "hashtagBId");

-- CreateIndex
CREATE INDEX "Campaign_tenantId_createdAt_idx" ON "Campaign"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "Campaign_tenantId_status_idx" ON "Campaign"("tenantId", "status");

-- CreateIndex
CREATE INDEX "PostRecommendation_tenantId_createdAt_idx" ON "PostRecommendation"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "PostRecommendation_tenantId_status_idx" ON "PostRecommendation"("tenantId", "status");

-- CreateIndex
CREATE INDEX "MediaAsset_tenantId_createdAt_idx" ON "MediaAsset"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "ScheduledPost_tenantId_scheduledFor_idx" ON "ScheduledPost"("tenantId", "scheduledFor");

-- CreateIndex
CREATE INDEX "ScheduledPost_tenantId_status_idx" ON "ScheduledPost"("tenantId", "status");

-- CreateIndex
CREATE INDEX "ScheduledPost_tenantId_createdAt_idx" ON "ScheduledPost"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "PostMetricSnapshot_tenantId_scheduledPostId_capturedAt_idx" ON "PostMetricSnapshot"("tenantId", "scheduledPostId", "capturedAt");

-- CreateIndex
CREATE INDEX "PostMetricSnapshot_tenantId_capturedAt_idx" ON "PostMetricSnapshot"("tenantId", "capturedAt");

-- CreateIndex
CREATE INDEX "SocialAccountConnection_tenantId_idx" ON "SocialAccountConnection"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SocialAccountConnection_tenantId_platform_key" ON "SocialAccountConnection"("tenantId", "platform");

-- CreateIndex
CREATE INDEX "InstagramHashtagQuota_tenantId_igAccountId_firstQueriedAt_idx" ON "InstagramHashtagQuota"("tenantId", "igAccountId", "firstQueriedAt");

-- CreateIndex
CREATE UNIQUE INDEX "InstagramHashtagQuota_tenantId_igAccountId_normalizedTag_key" ON "InstagramHashtagQuota"("tenantId", "igAccountId", "normalizedTag");

-- CreateIndex
CREATE UNIQUE INDEX "SmmDomainEvent_eventId_key" ON "SmmDomainEvent"("eventId");

-- CreateIndex
CREATE INDEX "SmmDomainEvent_tenantId_createdAt_idx" ON "SmmDomainEvent"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "SmmDomainEvent_eventType_idx" ON "SmmDomainEvent"("eventType");

-- CreateIndex
CREATE INDEX "AiExecutionLog_tenantId_createdAt_idx" ON "AiExecutionLog"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_tenantId_createdAt_idx" ON "IdempotencyRecord"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_tenantId_key_key" ON "IdempotencyRecord"("tenantId", "key");

-- AddForeignKey
ALTER TABLE "WorkspaceUser" ADD CONSTRAINT "WorkspaceUser_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendCategory" ADD CONSTRAINT "TrendCategory_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendSignal" ADD CONSTRAINT "TrendSignal_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrendSignal" ADD CONSTRAINT "TrendSignal_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "TrendCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackedHashtag" ADD CONSTRAINT "TrackedHashtag_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrackedHashtag" ADD CONSTRAINT "TrackedHashtag_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "TrendCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HashtagSnapshot" ADD CONSTRAINT "HashtagSnapshot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HashtagSnapshot" ADD CONSTRAINT "HashtagSnapshot_trackedHashtagId_fkey" FOREIGN KEY ("trackedHashtagId") REFERENCES "TrackedHashtag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HashtagCoOccurrence" ADD CONSTRAINT "HashtagCoOccurrence_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HashtagCoOccurrence" ADD CONSTRAINT "HashtagCoOccurrence_hashtagAId_fkey" FOREIGN KEY ("hashtagAId") REFERENCES "TrackedHashtag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HashtagCoOccurrence" ADD CONSTRAINT "HashtagCoOccurrence_hashtagBId_fkey" FOREIGN KEY ("hashtagBId") REFERENCES "TrackedHashtag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "TrendCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostRecommendation" ADD CONSTRAINT "PostRecommendation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostRecommendation" ADD CONSTRAINT "PostRecommendation_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostRecommendation" ADD CONSTRAINT "PostRecommendation_trendSignalId_fkey" FOREIGN KEY ("trendSignalId") REFERENCES "TrendSignal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostRecommendation" ADD CONSTRAINT "PostRecommendation_trackedHashtagId_fkey" FOREIGN KEY ("trackedHashtagId") REFERENCES "TrackedHashtag"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_recommendationId_fkey" FOREIGN KEY ("recommendationId") REFERENCES "PostRecommendation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledPost" ADD CONSTRAINT "ScheduledPost_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostMetricSnapshot" ADD CONSTRAINT "PostMetricSnapshot_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PostMetricSnapshot" ADD CONSTRAINT "PostMetricSnapshot_scheduledPostId_fkey" FOREIGN KEY ("scheduledPostId") REFERENCES "ScheduledPost"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SocialAccountConnection" ADD CONSTRAINT "SocialAccountConnection_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstagramHashtagQuota" ADD CONSTRAINT "InstagramHashtagQuota_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SmmDomainEvent" ADD CONSTRAINT "SmmDomainEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiExecutionLog" ADD CONSTRAINT "AiExecutionLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 2. STARTER WORKSPACE SEED DATA (MSBP Marketing)

INSERT INTO public."Workspace" (id, name, slug, "brandVoice", "brandContext", "targetAudience", timezone, "storageUsedBytes", "storageQuotaBytes", status, "createdAt", "updatedAt") VALUES ('a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'MSBP Marketing', 'msbp-marketing', 'Direct', 'Modular Small Business Platform (MSBP) helps local service businesses replace messy spreadsheets with unified CRM, lead qualification, booking, and AI copilot workflows.', 'Small business owners, local service operators, and digital marketers', 'America/New_York', 0, 10737418240, 'active', '2026-12-15 14:46:12.142', '2026-12-15 14:46:12.142');

INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES ('fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'small-business', 'Small Business', 'Local business growth, CRM automation, lead capture, and booking operations.', '["small business","local business","crm","booking software"]', '22', '["smallbusiness","entrepreneur"]', true, '2026-12-15 14:46:12.295');
INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES ('039705ab-7e69-42c5-bfd5-67157ca23645', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'restaurants', 'Restaurants', 'Cafe, hospitality, menu promos, and table reservation marketing.', '["restaurant marketing","cafe","food truck","hospitality"]', '26', '["restaurateur","KitchenConfidential"]', true, '2026-12-15 14:46:12.3');
INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES ('6f7d168c-c8cf-4712-8502-ce690a6e6af5', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'games', 'Games', 'Indie releases, cozy games, gaming creators, and short-form highlights.', '["indie games","cozy games","gaming shorts","esports"]', '20', '["gaming","indiegaming"]', true, '2026-12-15 14:46:12.302');
INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES ('e7986f93-067f-4896-9dbf-fe51233ee9f1', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'movies', 'Movies', 'Box office buzz, trailer reactions, and quick film breakdowns.', '["movie trailers","box office","film breakdown","cinema"]', '1', '["movies","boxoffice"]', true, '2026-12-15 14:46:12.305');
INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES ('6df06f57-21e9-447c-9508-d12218474772', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'politics', 'Politics', 'Small business policy, tax shifts, and local economic headlines.', '["small business policy","economy","local regulation","tax policy"]', '25', '["economics","neutralpolitics"]', true, '2026-12-15 14:46:12.307');
INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES ('689ecd06-8078-4e50-bca6-1293f897163c', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'tech-ai', 'Tech & AI', 'Practical AI workflows, SaaS launches, and creator automation tools.', '["ai tools","automation","saas","gemini ai"]', '28', '["artificial","SaaS"]', true, '2026-12-15 14:46:12.31');

INSERT INTO public."Campaign" (id, "tenantId", name, goal, description, "categoryId", "targetPlatformsJson", "utmCampaign", status, "startDate", "endDate", "createdAt", "updatedAt") VALUES ('3c1badd7-bf73-4291-9972-96eb47b0668e', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'MSBP Vertical Launch Campaign', 'lead_gen', 'Dogfooding vertical-video campaign promoting MSBP CRM, Lead Qualification, and Booking to local business owners.', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', '["youtube_shorts","tiktok","instagram_reels"]', 'smm_msbp_q4_vertical_launch', 'active', '2026-12-08 15:00:00', '2027-01-14 15:00:00', '2026-12-15 14:46:12.451', '2026-12-15 14:46:12.451');

INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('5e9995df-0fa5-4841-a818-a3690e955b93', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'smallbusiness', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 92, 28.4, 420, 0.084, 'active', '2026-12-15 14:46:12.312', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.314');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('ae47cfc6-6239-49aa-830c-258acc21109f', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'localbusiness', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 84, 19.2, 310, 0.071, 'active', '2026-12-15 14:46:12.327', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.329');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('e7a34845-b0b4-403e-8125-eeacd22af271', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'crmtips', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 78, 34.5, 185, 0.093, 'active', '2026-12-15 14:46:12.334', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.335');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('468a8c37-b0c5-451b-b80f-35658b5e9af9', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'bookingsystem', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 74, 15.8, 142, 0.068, 'active', '2026-12-15 14:46:12.34', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-15 14:46:12.341');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('13fd8462-24f3-4dce-9f4e-d1a20bd9e00f', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '039705ab-7e69-42c5-bfd5-67157ca23645', 'restaurantmarketing', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 88, 24.1, 275, 0.079, 'active', '2026-12-15 14:46:12.352', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.359');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('c83045aa-301c-4e3b-a7f1-81c47416c832', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '039705ab-7e69-42c5-bfd5-67157ca23645', 'cafebusiness', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 71, 11.3, 160, 0.064, 'active', '2026-12-15 14:46:12.368', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-15 14:46:12.369');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('f9c35fe1-1dc2-474f-a11c-85c5d7e004ca', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '689ecd06-8078-4e50-bca6-1293f897163c', 'aiautomation', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 95, 41.7, 540, 0.098, 'active', '2026-12-15 14:46:12.373', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.374');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('b74875e5-f042-4bf6-a41c-b5ff8d83c1eb', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '689ecd06-8078-4e50-bca6-1293f897163c', 'saasgrowth', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 81, 22, 230, 0.082, 'active', '2026-12-15 14:46:12.378', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.379');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('c2934efd-6fe4-4787-a3b8-963e9480da1c', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '689ecd06-8078-4e50-bca6-1293f897163c', 'shorts', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 96, 14.5, 890, 0.076, 'active', '2026-12-15 14:46:12.383', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-15 14:46:12.383');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('e8bf88eb-bd30-487b-ac79-9938dadba5a4', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '689ecd06-8078-4e50-bca6-1293f897163c', 'verticalvideo', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 79, 18.6, 215, 0.073, 'active', '2026-12-15 14:46:12.388', 'Starter watched hashtag for MSBP campaigns', '2026-12-15 14:46:12.389');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('0a488f06-1352-45d3-bb96-e624f92407d3', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '6f7d168c-c8cf-4712-8502-ce690a6e6af5', 'cozygames', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 83, 29, 305, 0.088, 'active', '2026-12-15 14:46:12.393', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-15 14:46:12.393');
INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES ('eab2bc6d-6ee5-4134-931e-e08dc2543875', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'e7986f93-067f-4896-9dbf-fe51233ee9f1', 'filmbreakdown', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 69, 9.4, 148, 0.061, 'active', '2026-12-15 14:46:12.397', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-15 14:46:12.398');

INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('58559156-a44b-4250-ad91-144b183b6fc8', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '5e9995df-0fa5-4841-a818-a3690e955b93', 'ae47cfc6-6239-49aa-830c-258acc21109f', 24, 0.081, '2026-12-15 14:46:12.402');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('29bfd971-2ec4-415f-a00c-1fd9d533522c', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '5e9995df-0fa5-4841-a818-a3690e955b93', 'e7a34845-b0b4-403e-8125-eeacd22af271', 19, 0.091, '2026-12-15 14:46:12.407');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('287ded61-a62a-40d9-b1c1-3c9c3d0ba393', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '5e9995df-0fa5-4841-a818-a3690e955b93', 'f9c35fe1-1dc2-474f-a11c-85c5d7e004ca', 27, 0.095, '2026-12-15 14:46:12.409');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('84738f7f-ddeb-4431-9ee8-f382a9f8e8c3', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '468a8c37-b0c5-451b-b80f-35658b5e9af9', '5e9995df-0fa5-4841-a818-a3690e955b93', 15, 0.074, '2026-12-15 14:46:12.41');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('a60b674a-4741-4dec-912a-7ba92eb44cff', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '13fd8462-24f3-4dce-9f4e-d1a20bd9e00f', '5e9995df-0fa5-4841-a818-a3690e955b93', 18, 0.082, '2026-12-15 14:46:12.412');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('e276028a-4dd5-405b-bbff-3d1b04b99635', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '5e9995df-0fa5-4841-a818-a3690e955b93', 'c2934efd-6fe4-4787-a3b8-963e9480da1c', 31, 0.079, '2026-12-15 14:46:12.414');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('b0af1e44-07bb-4844-be21-fbdb1a09639f', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'e7a34845-b0b4-403e-8125-eeacd22af271', 'f9c35fe1-1dc2-474f-a11c-85c5d7e004ca', 22, 0.096, '2026-12-15 14:46:12.416');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('cafbf290-eba2-42ea-8a1d-0e10c8cdc20f', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'b74875e5-f042-4bf6-a41c-b5ff8d83c1eb', 'e7a34845-b0b4-403e-8125-eeacd22af271', 16, 0.087, '2026-12-15 14:46:12.418');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('b6cee895-3778-43f2-998c-d6d39e9ad36a', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '13fd8462-24f3-4dce-9f4e-d1a20bd9e00f', 'c83045aa-301c-4e3b-a7f1-81c47416c832', 21, 0.076, '2026-12-15 14:46:12.42');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('310a3240-5da8-4b1c-96d2-eb7cb1001ccd', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '13fd8462-24f3-4dce-9f4e-d1a20bd9e00f', '468a8c37-b0c5-451b-b80f-35658b5e9af9', 14, 0.078, '2026-12-15 14:46:12.422');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('9bd0a310-7e80-4b23-8f6b-4a20b56fc1e5', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'b74875e5-f042-4bf6-a41c-b5ff8d83c1eb', 'f9c35fe1-1dc2-474f-a11c-85c5d7e004ca', 25, 0.092, '2026-12-15 14:46:12.424');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('0fb686e1-a371-4ce8-84a7-e6594cd27ee3', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'e8bf88eb-bd30-487b-ac79-9938dadba5a4', 'f9c35fe1-1dc2-474f-a11c-85c5d7e004ca', 13, 0.084, '2026-12-15 14:46:12.425');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('7e971c7e-2813-4df3-bc09-f5ca8ab6c5fd', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'c2934efd-6fe4-4787-a3b8-963e9480da1c', 'e8bf88eb-bd30-487b-ac79-9938dadba5a4', 29, 0.077, '2026-12-15 14:46:12.427');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('31617f3f-201e-438f-ba92-caa24a188e8a', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '0a488f06-1352-45d3-bb96-e624f92407d3', 'c2934efd-6fe4-4787-a3b8-963e9480da1c', 12, 0.086, '2026-12-15 14:46:12.428');
INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES ('dd7c7957-7841-4f06-90d5-7cd53ab53ce7', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'e8bf88eb-bd30-487b-ac79-9938dadba5a4', 'eab2bc6d-6ee5-4134-931e-e08dc2543875', 9, 0.067, '2026-12-15 14:46:12.433');

INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('cf49dd83-17b8-475d-ada1-6d229757bd84', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '5e9995df-0fa5-4841-a818-a3690e955b93', 'youtube_shorts', 420, 92, '[]', '2026-12-15 10:46:12.323');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('235261f0-c798-495c-bf8a-56b2c064f875', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'ae47cfc6-6239-49aa-830c-258acc21109f', 'youtube_shorts', 310, 84, '[]', '2026-12-15 10:46:12.332');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('f09f0334-6ad6-4c7b-bb38-22a0a45c4e4a', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'e7a34845-b0b4-403e-8125-eeacd22af271', 'youtube_shorts', 185, 78, '[]', '2026-12-15 10:46:12.338');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('4f393668-d60f-403f-bd19-8c7bb34f6d38', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '468a8c37-b0c5-451b-b80f-35658b5e9af9', 'youtube_shorts', 142, 74, '[]', '2026-12-15 10:46:12.347');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('e23bf782-75c2-4b23-90cc-221c4b7e4cf2', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '13fd8462-24f3-4dce-9f4e-d1a20bd9e00f', 'youtube_shorts', 275, 88, '[]', '2026-12-15 10:46:12.366');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('008f8111-8703-4a15-8ae1-de0295d926b1', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'c83045aa-301c-4e3b-a7f1-81c47416c832', 'youtube_shorts', 160, 71, '[]', '2026-12-15 10:46:12.371');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('5c6c1d65-55bd-4e13-a384-984855f76d62', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'f9c35fe1-1dc2-474f-a11c-85c5d7e004ca', 'youtube_shorts', 540, 95, '[]', '2026-12-15 10:46:12.376');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('3a4c88bd-adfa-411b-ab5f-c84b1a604625', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'b74875e5-f042-4bf6-a41c-b5ff8d83c1eb', 'youtube_shorts', 230, 81, '[]', '2026-12-15 10:46:12.381');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('7ccaf9bc-78b6-4dcc-8629-078f7eb2d3ba', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'c2934efd-6fe4-4787-a3b8-963e9480da1c', 'youtube_shorts', 890, 96, '[]', '2026-12-15 10:46:12.386');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('6206cc98-fd86-4049-a05c-ce8fe12ffb16', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'e8bf88eb-bd30-487b-ac79-9938dadba5a4', 'youtube_shorts', 215, 79, '[]', '2026-12-15 10:46:12.391');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('1d4cf97c-602b-4048-b478-5e85d6354a8c', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '0a488f06-1352-45d3-bb96-e624f92407d3', 'youtube_shorts', 305, 83, '[]', '2026-12-15 10:46:12.396');
INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES ('a198d208-5f92-438d-86f1-72f59f89b654', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'eab2bc6d-6ee5-4134-931e-e08dc2543875', 'youtube_shorts', 148, 69, '[]', '2026-12-15 10:46:12.401');

INSERT INTO public."MediaAsset" (id, "tenantId", source, "storageProvider", "storageKey", "publicUrl", "fileName", "mimeType", "fileSizeBytes", "durationSec", width, height, "aspectRatio", "specCheckMode", "specWarningsJson", "externalJobId", "externalJobStatus", "createdAt") VALUES ('da4f5d26-f6b5-42eb-9a9a-d7606be04d18', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'external_url', 'external_url', '', 'https://drive.google.com/file/d/msbp-demo-vertical-clip/view', 'msbp-stop-losing-leads-9x16.mp4', 'video/mp4', 24500000, 46, 1080, 1920, '9:16', 'manual_confirmed', '[]', NULL, NULL, '2026-12-15 14:46:12.472');

INSERT INTO public."TrendSignal" (id, "tenantId", "categoryId", scope, source, "externalId", title, summary, "sourceUrl", "regionCode", "velocityScore", "relevanceScore", "tagsJson", "rawMetadataJson", status, "observedAt", "expiresAt", "createdAt") VALUES ('adb74ebd-58dc-40a7-9a14-4e3ccbdf8229', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'category', 'google_news', 'seed-trend-ai-booking-2026', 'Local service owners switch from DM threads to 60-second instant booking links', 'Small contractors, salons, and cafes report 38% fewer missed leads after replacing manual DM scheduling with automated intake forms.', 'https://news.google.com/search?q=small+business+booking+automation', 'US', 91, 96, '["smallbusiness","bookingsystem","crmtips"]', '{"seeded":true}', 'active', '2026-12-15 08:46:12.435', '2026-12-22 15:00:00', '2026-12-15 14:46:12.436');
INSERT INTO public."TrendSignal" (id, "tenantId", "categoryId", scope, source, "externalId", title, summary, "sourceUrl", "regionCode", "velocityScore", "relevanceScore", "tagsJson", "rawMetadataJson", status, "observedAt", "expiresAt", "createdAt") VALUES ('15b4f082-a230-4199-9f92-ac5e27dc7a83', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '039705ab-7e69-42c5-bfd5-67157ca23645', 'category', 'youtube', 'seed-trend-restaurant-no-shows', 'How independent restaurants cut weekend no-shows in half with SMS reminders', 'Short-form behind-the-scenes clips showing empty tables vs. automated confirmation flows are gaining rapid saves on Shorts and Reels.', 'https://www.youtube.com/results?search_query=restaurant+booking+automation+shorts', 'US', 86, 89, '["restaurantmarketing","cafebusiness","smallbusiness"]', '{"seeded":true}', 'active', '2026-12-15 08:46:12.44', '2026-12-22 15:00:00', '2026-12-15 14:46:12.441');
INSERT INTO public."TrendSignal" (id, "tenantId", "categoryId", scope, source, "externalId", title, summary, "sourceUrl", "regionCode", "velocityScore", "relevanceScore", "tagsJson", "rawMetadataJson", status, "observedAt", "expiresAt", "createdAt") VALUES ('5f6e8baf-8039-4a6d-8fcd-ed64df3309f7', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '689ecd06-8078-4e50-bca6-1293f897163c', 'general', 'google_trends', 'seed-trend-ai-copilot-workflows', 'Free AI workflow stacks for solo operators and lean marketing teams', 'Rising daily search momentum around zero-cost AI copilots that draft scripts, qualify leads, and organize follow-ups.', 'https://trends.google.com/trending?geo=US', 'US', 94, 92, '["aiautomation","saasgrowth","shorts"]', '{"seeded":true}', 'active', '2026-12-15 08:46:12.442', '2026-12-22 15:00:00', '2026-12-15 14:46:12.443');
INSERT INTO public."TrendSignal" (id, "tenantId", "categoryId", scope, source, "externalId", title, summary, "sourceUrl", "regionCode", "velocityScore", "relevanceScore", "tagsJson", "rawMetadataJson", status, "observedAt", "expiresAt", "createdAt") VALUES ('2c266c6a-2858-491a-80bd-88bdc05bd527', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'fb382f81-e51f-4e6f-8ed9-2e4fe1c88675', 'hashtag', 'manual', 'seed-trend-vertical-hook-formula', '3-second visual proof hooks outperform talking-head intros on vertical video', 'Observed across 50+ high-retention B2B SaaS Shorts: opening on a messy spreadsheet before wiping to a clean calendar lifts 3-second hold rate.', 'https://youtube.com/shorts', 'US', 82, 95, '["verticalvideo","shorts","smallbusiness"]', '{"seeded":true}', 'active', '2026-12-15 08:46:12.445', '2026-12-22 15:00:00', '2026-12-15 14:46:12.446');

INSERT INTO public."PostRecommendation" (id, "tenantId", "campaignId", "trendSignalId", "trackedHashtagId", platform, title, hook, "scriptBeatsJson", caption, "hashtagsJson", cta, "estimatedDurationSec", "suggestedPostTime", "higgsfieldPromptJson", "confidenceScore", "aiModel", status, "reviewedByUserId", "reviewedAt", "createdAt") VALUES ('804c3b94-896a-4376-86bd-c8fbf3a759ac', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '3c1badd7-bf73-4291-9972-96eb47b0668e', 'adb74ebd-58dc-40a7-9a14-4e3ccbdf8229', '5e9995df-0fa5-4841-a818-a3690e955b93', 'youtube_shorts', 'Stop losing local leads in scattered DMs', 'If you still copy leads from Instagram DMs into a spreadsheet, you are losing 40% of your bookings.', '[{"timeRange":"0-3s","spokenLine":"Still pasting customer DMs into a spreadsheet?","visualCue":"Close-up of chaotic sticky notes and unread phone notifications.","onScreenText":"40% of leads vanish in DMs"},{"timeRange":"3-20s","spokenLine":"Every delayed reply sends local buyers straight to the next shop on Google Maps.","visualCue":"Quick split screen showing a prospect messaging a competitor.","onScreenText":"Speed wins local bookings"},{"timeRange":"20-40s","spokenLine":"MSBP routes every intake form straight into your CRM and books the slot automatically.","visualCue":"Screen recording of MSBP booking widget confirming an appointment in 15 seconds.","onScreenText":"Lead -> Qualified -> Booked"},{"timeRange":"40-48s","spokenLine":"Grab the free starter template in the pinned comment and win your evenings back.","visualCue":"Calm business owner closing laptop at 5 PM.","onScreenText":"Link in pinned comment"}]', 'Local owners lose hours chasing DMs. Route leads straight into a qualified CRM + instant booking calendar with MSBP.', '["Shorts","smallbusiness","crmtips","bookingsystem"]', 'Try the free MSBP workflow link in the pinned comment.', 48, 'Thu 11:30 AM EST', '{"visualStyle":"Crisp editorial documentary, natural warm studio lighting","aspectRatio":"9:16","scenes":[{"prompt":"Overhead shot of cluttered desk with sticky notes transitioning cleanly to a minimalist tablet showing a green booking confirmation","durationSec":6,"cameraMotion":"smooth top-down push in"},{"prompt":"Small business cafe owner smiling while checking a unified booking calendar on mobile","durationSec":5,"cameraMotion":"gentle handheld orbit"}]}', 0.91, 'gemini-2.5-flash', 'scheduled', '44273600-224e-4687-9799-5bd95efda561', '2026-12-11 15:00:00', '2026-12-15 14:46:12.458');
INSERT INTO public."PostRecommendation" (id, "tenantId", "campaignId", "trendSignalId", "trackedHashtagId", platform, title, hook, "scriptBeatsJson", caption, "hashtagsJson", cta, "estimatedDurationSec", "suggestedPostTime", "higgsfieldPromptJson", "confidenceScore", "aiModel", status, "reviewedByUserId", "reviewedAt", "createdAt") VALUES ('0f7a2d6a-5d1e-459e-84b5-4e7ab89b3a1b', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '3c1badd7-bf73-4291-9972-96eb47b0668e', '15b4f082-a230-4199-9f92-ac5e27dc7a83', '13fd8462-24f3-4dce-9f4e-d1a20bd9e00f', 'tiktok', 'Cut weekend restaurant no-shows in 30 seconds', 'Two empty Friday four-tops just cost your kitchen $400 — here is the 30-second fix.', '[{"timeRange":"0-3s","spokenLine":"Two Friday no-shows just cost your kitchen $400.","visualCue":"Empty reserved restaurant table during Friday dinner rush.","onScreenText":"$400 lost in 10 minutes"},{"timeRange":"3-22s","spokenLine":"Automated 24-hour confirmation links let guests reconfirm or release the table with one tap.","visualCue":"Phone mockup showing one-tap confirm button updating waitlist.","onScreenText":"One-tap table confirmation"},{"timeRange":"22-35s","spokenLine":"Save this for your next Friday service and follow for more small business systems.","visualCue":"Full dining room bustling with happy diners.","onScreenText":"Save for Friday rush"}]', 'Empty reserved tables hurt margins fast. Automate confirmation reminders and keep Friday night full.', '["restaurantmarketing","smallbusiness","cafebusiness","bookingsystem"]', 'Comment TABLES for the free booking checklist.', 35, 'Fri 2:00 PM EST', '{"visualStyle":"Warm golden-hour restaurant b-roll, shallow depth of field","aspectRatio":"9:16","scenes":[{"prompt":"Reserved table tent on wooden bistro table transitioning into lively filled dining room","durationSec":5,"cameraMotion":"slow dolly forward"}]}', 0.87, 'gemini-2.5-flash', 'pending_review', NULL, NULL, '2026-12-15 14:46:12.464');

INSERT INTO public."ScheduledPost" (id, "tenantId", "campaignId", "recommendationId", "mediaAssetId", platform, "publishMode", status, "scheduledFor", "publishedAt", title, caption, "hashtagsJson", cta, "externalPostId", "externalPostUrl", "lastError", "publishAttempts", "nextRetryAt", "platformJobId", "publishedCapability", "platformOptionsJson", "createdAt", "updatedAt") VALUES ('aa81f458-a527-4ecb-95cb-81cb5db57944', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '3c1badd7-bf73-4291-9972-96eb47b0668e', '804c3b94-896a-4376-86bd-c8fbf3a759ac', 'da4f5d26-f6b5-42eb-9a9a-d7606be04d18', 'youtube_shorts', 'assisted_manual', 'published', '2026-12-12 15:00:00', '2026-12-12 15:00:00', 'Stop losing local leads in scattered DMs', 'Local owners lose hours chasing DMs. Route leads straight into a qualified CRM + instant booking calendar with MSBP.', '["Shorts","smallbusiness","crmtips","bookingsystem"]', 'Try the free MSBP workflow link in the pinned comment.', 'msbpShort01', 'https://www.youtube.com/shorts/msbpShort01', NULL, 0, NULL, NULL, NULL, '{}', '2026-12-15 14:46:12.481', '2026-12-15 14:46:12.481');
INSERT INTO public."ScheduledPost" (id, "tenantId", "campaignId", "recommendationId", "mediaAssetId", platform, "publishMode", status, "scheduledFor", "publishedAt", title, caption, "hashtagsJson", cta, "externalPostId", "externalPostUrl", "lastError", "publishAttempts", "nextRetryAt", "platformJobId", "publishedCapability", "platformOptionsJson", "createdAt", "updatedAt") VALUES ('d33ccb50-277d-4531-b6db-4ee796e9a69c', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '3c1badd7-bf73-4291-9972-96eb47b0668e', NULL, 'da4f5d26-f6b5-42eb-9a9a-d7606be04d18', 'tiktok', 'assisted_manual', 'ready', '2026-12-17 16:00:00', NULL, '3-second visual proof hook for local service owners', 'Before vs. after switching a local shop from messy spreadsheets to automated booking + AI follow-ups.', '["smallbusiness","aiautomation","crmtips","localbusiness"]', 'Grab the workflow guide in bio.', NULL, NULL, NULL, 0, NULL, NULL, NULL, '{}', '2026-12-15 14:46:12.486', '2026-12-15 14:46:12.486');
INSERT INTO public."ScheduledPost" (id, "tenantId", "campaignId", "recommendationId", "mediaAssetId", platform, "publishMode", status, "scheduledFor", "publishedAt", title, caption, "hashtagsJson", cta, "externalPostId", "externalPostUrl", "lastError", "publishAttempts", "nextRetryAt", "platformJobId", "publishedCapability", "platformOptionsJson", "createdAt", "updatedAt") VALUES ('4cae9c9d-1fe1-46bc-bc7e-29ce8f1f20f5', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', '3c1badd7-bf73-4291-9972-96eb47b0668e', NULL, NULL, 'instagram_reels', 'assisted_manual', 'scheduled', '2026-12-19 17:00:00', NULL, 'How 15-second lead qualification saves 6 hours every week', 'Stop quoting tire-kickers manually. Qualify every incoming lead automatically before they ever hit your calendar.', '["smallbusiness","localbusiness","bookingsystem","saasgrowth"]', 'Link in bio to test the intake form.', NULL, NULL, NULL, 0, NULL, NULL, NULL, '{}', '2026-12-15 14:46:12.491', '2026-12-15 14:46:12.491');

INSERT INTO public."PostMetricSnapshot" (id, "tenantId", "scheduledPostId", platform, source, views, reach, likes, comments, shares, saves, "avgWatchSec", "engagementRate", notes, "capturedAt") VALUES ('1a1f06ad-f91f-4b30-bdef-d75280bd641b', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'aa81f458-a527-4ecb-95cb-81cb5db57944', 'youtube_shorts', 'youtube_api', 1240, NULL, 94, 11, 18, 26, 34.2, 0.1202, '24h YouTube Shorts sync', '2026-12-13 16:00:00');
INSERT INTO public."PostMetricSnapshot" (id, "tenantId", "scheduledPostId", platform, source, views, reach, likes, comments, shares, saves, "avgWatchSec", "engagementRate", notes, "capturedAt") VALUES ('bea0c0ca-d3a6-4007-8e28-0224e79dad50', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'aa81f458-a527-4ecb-95cb-81cb5db57944', 'youtube_shorts', 'youtube_api', 3180, NULL, 248, 29, 47, 64, 36.8, 0.122, '48h YouTube Shorts sync', '2026-12-14 16:00:00');
INSERT INTO public."PostMetricSnapshot" (id, "tenantId", "scheduledPostId", platform, source, views, reach, likes, comments, shares, saves, "avgWatchSec", "engagementRate", notes, "capturedAt") VALUES ('b9c977fb-9fb4-47d7-8b06-ecae22f9afe3', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'aa81f458-a527-4ecb-95cb-81cb5db57944', 'youtube_shorts', 'youtube_api', 5420, NULL, 432, 46, 84, 119, 38.1, 0.1256, '72h YouTube Shorts sync', '2026-12-15 11:46:12.497');

INSERT INTO public."WorkspaceUser" (id, "tenantId", email, "passwordHash", "firstName", "lastName", "roleName", "isActive", "createdAt") VALUES ('44273600-224e-4687-9799-5bd95efda561', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'admin@msbp-smm.io', 'scrypt$20a3c09ac48858e70d7356ef28072cc9$4d05b0f85c87fcc6358149bd815162c1493c7f16e7ce11b73420a67d18a9ae058e83893c0c63842c493c1f16c38214e5949a3b9651a27cc984e633359c34418d', 'Alex', 'Rivera', 'workspace_admin', true, '2026-12-15 14:46:12.286');
INSERT INTO public."WorkspaceUser" (id, "tenantId", email, "passwordHash", "firstName", "lastName", "roleName", "isActive", "createdAt") VALUES ('bfd14cc9-0cab-491d-b797-1f5b4fad8d6d', 'a159ef2d-cbf3-43f6-a684-3665f3fea3c7', 'marketer@msbp-smm.io', 'scrypt$5c5f9bb3d6b75a714db9fc91cff21be4$8c7949a41d32a8d1990e0364d39a3d8b54c930be993d3dbfc4ebd1d782f9e372887d1669316df2958c1ddb81c19868dac2438ed99043baf69f67a2134cebf26b', 'Maya', 'Chen', 'marketer', true, '2026-12-15 14:46:12.293');


-- 3. ROLE & POSTGRESQL 16 FORCE ROW LEVEL SECURITY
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
-- SECURITY NOTE: The password below ('REPLACE_WITH_STRONG_SMM_APP_PASSWORD') is for local Docker/CI ONLY.
-- Rotate immediately in production (Neon PostgreSQL 16) via:
--   ALTER ROLE smm_app WITH PASSWORD '<strong-random-secret>';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smm_app') THEN
    CREATE ROLE smm_app LOGIN PASSWORD 'REPLACE_WITH_STRONG_SMM_APP_PASSWORD'
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  ELSE
    ALTER ROLE smm_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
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
    'InstagramHashtagQuota',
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
