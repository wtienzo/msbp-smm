-- ============================================================================
-- SMM Studio — Single-Paste Neon PostgreSQL 16 Browser Bootstrap SQL
-- ============================================================================
-- HOW TO RUN IN NEON SQL EDITOR (https://console.neon.tech -> SQL Editor):
--   1. IMPORTANT: Find 'REPLACE_WITH_STRONG_SMM_APP_PASSWORD' near the bottom
--      of this file and replace it with a strong random password (save it for
--      your Vercel DATABASE_URL!).
--   2. Click "Run" once against your fresh Neon PostgreSQL 16 database.
--
-- This creates all 16 SMM tables, seeds the starter "MSBP Marketing" workspace
-- (with 6 trend categories, hashtag co-occurrence graph, and sample campaign),
-- creates the non-superuser `smm_app` role (NOBYPASSRLS), and enables
-- PostgreSQL 16 FORCE ROW LEVEL SECURITY across every workspace table.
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
    "scopesJson" TEXT NOT NULL DEFAULT '[]',
    "encryptedTokens" TEXT NOT NULL DEFAULT '',
    "tokenExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SocialAccountConnection_pkey" PRIMARY KEY ("id")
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
ALTER TABLE "SmmDomainEvent" ADD CONSTRAINT "SmmDomainEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiExecutionLog" ADD CONSTRAINT "AiExecutionLog_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyRecord" ADD CONSTRAINT "IdempotencyRecord_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 2. STARTER SEED DATA ('MSBP Marketing' Workspace)
INSERT INTO public."Workspace" (id, name, slug, "brandVoice", "brandContext", "targetAudience", timezone, "storageUsedBytes", "storageQuotaBytes", status, "createdAt", "updatedAt") VALUES
	('429a0553-c998-45d9-905a-6a90fa8081ac', 'MSBP Marketing', 'msbp-marketing', 'Direct', 'Modular Small Business Platform (MSBP) helps local service businesses replace messy spreadsheets with unified CRM, lead qualification, booking, and AI copilot workflows.', 'Small business owners, local service operators, and digital marketers', 'America/New_York', 0, 10737418240, 'active', '2026-12-09 21:07:33.009', '2026-12-09 21:07:33.009');

INSERT INTO public."TrendCategory" (id, "tenantId", slug, name, description, "keywordsJson", "youtubeCategoryId", "subredditsJson", "isActive", "createdAt") VALUES
	('a250c022-36f8-41a4-ad5d-c36e90baa207', '429a0553-c998-45d9-905a-6a90fa8081ac', 'small-business', 'Small Business', 'Local business growth, CRM automation, lead capture, and booking operations.', '["small business","local business","crm","booking software"]', '22', '["smallbusiness","entrepreneur"]', true, '2026-12-09 21:07:33.173'),
	('35ed77d2-914a-48db-bdfc-58f045135ada', '429a0553-c998-45d9-905a-6a90fa8081ac', 'restaurants', 'Restaurants', 'Cafe, hospitality, menu promos, and table reservation marketing.', '["restaurant marketing","cafe","food truck","hospitality"]', '26', '["restaurateur","KitchenConfidential"]', true, '2026-12-09 21:07:33.178'),
	('84d97b72-3892-4de2-b3e2-9cde492865f1', '429a0553-c998-45d9-905a-6a90fa8081ac', 'games', 'Games', 'Indie releases, cozy games, gaming creators, and short-form highlights.', '["indie games","cozy games","gaming shorts","esports"]', '20', '["gaming","indiegaming"]', true, '2026-12-09 21:07:33.18'),
	('91505218-e314-4e73-967e-2232745a6763', '429a0553-c998-45d9-905a-6a90fa8081ac', 'movies', 'Movies', 'Box office buzz, trailer reactions, and quick film breakdowns.', '["movie trailers","box office","film breakdown","cinema"]', '1', '["movies","boxoffice"]', true, '2026-12-09 21:07:33.183'),
	('abd18f7d-b95b-4988-90a6-69624d79c5db', '429a0553-c998-45d9-905a-6a90fa8081ac', 'politics', 'Politics', 'Small business policy, tax shifts, and local economic headlines.', '["small business policy","economy","local regulation","tax policy"]', '25', '["economics","neutralpolitics"]', true, '2026-12-09 21:07:33.186'),
	('85c7cd02-a892-4881-975a-7acc49f64b2f', '429a0553-c998-45d9-905a-6a90fa8081ac', 'tech-ai', 'Tech & AI', 'Practical AI workflows, SaaS launches, and creator automation tools.', '["ai tools","automation","saas","gemini ai"]', '28', '["artificial","SaaS"]', true, '2026-12-09 21:07:33.189');

INSERT INTO public."Campaign" (id, "tenantId", name, goal, description, "categoryId", "targetPlatformsJson", "utmCampaign", status, "startDate", "endDate", "createdAt", "updatedAt") VALUES
	('8f2ebd6e-404c-4d9f-8901-6d9f27a63154', '429a0553-c998-45d9-905a-6a90fa8081ac', 'MSBP Vertical Launch Campaign', 'lead_gen', 'Dogfooding vertical-video campaign promoting MSBP CRM, Lead Qualification, and Booking to local business owners.', 'a250c022-36f8-41a4-ad5d-c36e90baa207', '["youtube_shorts","tiktok","instagram_reels"]', 'smm_msbp_q4_vertical_launch', 'active', '2026-12-02 15:00:00', '2027-01-08 15:00:00', '2026-12-09 21:07:33.349', '2026-12-09 21:07:33.349');

INSERT INTO public."TrackedHashtag" (id, "tenantId", "categoryId", tag, origin, "platformsJson", "velocityScore", "momentumDeltaPct", "mentionCount7d", "workspaceAvgEngagementRate", status, "lastCheckedAt", notes, "createdAt") VALUES
	('15d05fb2-6d57-406c-bf68-0b6849cad725', '429a0553-c998-45d9-905a-6a90fa8081ac', 'a250c022-36f8-41a4-ad5d-c36e90baa207', 'smallbusiness', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 92, 28.4, 420, 0.084, 'active', '2026-12-09 21:07:33.19', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.192'),
	('49227ec5-78f1-4373-bde2-b8c2b47d66d1', '429a0553-c998-45d9-905a-6a90fa8081ac', 'a250c022-36f8-41a4-ad5d-c36e90baa207', 'localbusiness', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 84, 19.2, 310, 0.071, 'active', '2026-12-09 21:07:33.212', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.213'),
	('65bf6f44-f406-4a09-b132-9d069ae044ce', '429a0553-c998-45d9-905a-6a90fa8081ac', 'a250c022-36f8-41a4-ad5d-c36e90baa207', 'crmtips', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 78, 34.5, 185, 0.093, 'active', '2026-12-09 21:07:33.222', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.223'),
	('cbb79f6e-4baf-4cef-a947-e7e42d095926', '429a0553-c998-45d9-905a-6a90fa8081ac', 'a250c022-36f8-41a4-ad5d-c36e90baa207', 'bookingsystem', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 74, 15.8, 142, 0.068, 'active', '2026-12-09 21:07:33.232', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-09 21:07:33.234'),
	('41ad6236-f262-489b-8143-6fc6188c86a6', '429a0553-c998-45d9-905a-6a90fa8081ac', '35ed77d2-914a-48db-bdfc-58f045135ada', 'restaurantmarketing', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 88, 24.1, 275, 0.079, 'active', '2026-12-09 21:07:33.241', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.242'),
	('fb77755d-1926-45d9-a2a2-aa31bc583dbf', '429a0553-c998-45d9-905a-6a90fa8081ac', '35ed77d2-914a-48db-bdfc-58f045135ada', 'cafebusiness', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 71, 11.3, 160, 0.064, 'active', '2026-12-09 21:07:33.258', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-09 21:07:33.259'),
	('c396f3a7-b6e1-46d2-b2df-8c2cd640fa30', '429a0553-c998-45d9-905a-6a90fa8081ac', '85c7cd02-a892-4881-975a-7acc49f64b2f', 'aiautomation', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 95, 41.7, 540, 0.098, 'active', '2026-12-09 21:07:33.263', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.264'),
	('af314dda-6bd6-4a8b-921e-94fbfd7e7066', '429a0553-c998-45d9-905a-6a90fa8081ac', '85c7cd02-a892-4881-975a-7acc49f64b2f', 'saasgrowth', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 81, 22, 230, 0.082, 'active', '2026-12-09 21:07:33.268', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.269'),
	('8bd2c948-fe80-45f0-b922-c8ce78afa590', '429a0553-c998-45d9-905a-6a90fa8081ac', '85c7cd02-a892-4881-975a-7acc49f64b2f', 'shorts', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 96, 14.5, 890, 0.076, 'active', '2026-12-09 21:07:33.273', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-09 21:07:33.274'),
	('0df86574-e94f-45bf-b532-2562d5bf0ad4', '429a0553-c998-45d9-905a-6a90fa8081ac', '85c7cd02-a892-4881-975a-7acc49f64b2f', 'verticalvideo', 'watchlist', '["youtube_shorts","tiktok","instagram_reels"]', 79, 18.6, 215, 0.073, 'active', '2026-12-09 21:07:33.279', 'Starter watched hashtag for MSBP campaigns', '2026-12-09 21:07:33.28'),
	('cb447b30-2efb-4008-8865-a04c6ca1a99a', '429a0553-c998-45d9-905a-6a90fa8081ac', '84d97b72-3892-4de2-b3e2-9cde492865f1', 'cozygames', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 83, 29, 305, 0.088, 'active', '2026-12-09 21:07:33.283', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-09 21:07:33.284'),
	('6e267e22-4deb-4d50-9b10-09af480b5877', '429a0553-c998-45d9-905a-6a90fa8081ac', '91505218-e314-4e73-967e-2232745a6763', 'filmbreakdown', 'auto_discovered', '["youtube_shorts","tiktok","instagram_reels"]', 69, 9.4, 148, 0.061, 'active', '2026-12-09 21:07:33.288', 'Starter auto-discovered hashtag for MSBP campaigns', '2026-12-09 21:07:33.289');

INSERT INTO public."HashtagCoOccurrence" (id, "tenantId", "hashtagAId", "hashtagBId", "coOccurrenceCount", "avgEngagementRate", "lastObservedAt") VALUES
	('38fb94f7-9c10-48b4-ae1a-d983590392cd', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', '49227ec5-78f1-4373-bde2-b8c2b47d66d1', 24, 0.081, '2026-12-09 21:07:33.293'),
	('10008d12-46f5-4fae-80d5-958f6f282674', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', '65bf6f44-f406-4a09-b132-9d069ae044ce', 19, 0.091, '2026-12-09 21:07:33.298'),
	('4ef102c5-c540-48c0-9fc5-1fbc37de003b', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', 'c396f3a7-b6e1-46d2-b2df-8c2cd640fa30', 27, 0.095, '2026-12-09 21:07:33.3'),
	('d332cadd-d72e-47f9-9efa-645683105376', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', 'cbb79f6e-4baf-4cef-a947-e7e42d095926', 15, 0.074, '2026-12-09 21:07:33.303'),
	('f0b3b24a-ae4d-4eb1-bc62-318fc13c3611', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', '41ad6236-f262-489b-8143-6fc6188c86a6', 18, 0.082, '2026-12-09 21:07:33.305'),
	('6efd1a0f-1432-4c76-8fcc-fef28c164213', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', '8bd2c948-fe80-45f0-b922-c8ce78afa590', 31, 0.079, '2026-12-09 21:07:33.307'),
	('f8057fdf-9ec8-4351-bffe-f0c8cf4761db', '429a0553-c998-45d9-905a-6a90fa8081ac', '65bf6f44-f406-4a09-b132-9d069ae044ce', 'c396f3a7-b6e1-46d2-b2df-8c2cd640fa30', 22, 0.096, '2026-12-09 21:07:33.309'),
	('67598829-9855-4619-9617-a76995becbab', '429a0553-c998-45d9-905a-6a90fa8081ac', '65bf6f44-f406-4a09-b132-9d069ae044ce', 'af314dda-6bd6-4a8b-921e-94fbfd7e7066', 16, 0.087, '2026-12-09 21:07:33.31'),
	('4757f554-ec91-4c72-a439-35cad7489838', '429a0553-c998-45d9-905a-6a90fa8081ac', '41ad6236-f262-489b-8143-6fc6188c86a6', 'fb77755d-1926-45d9-a2a2-aa31bc583dbf', 21, 0.076, '2026-12-09 21:07:33.313'),
	('56f90b26-bd91-47a4-81eb-2c69efd37b51', '429a0553-c998-45d9-905a-6a90fa8081ac', '41ad6236-f262-489b-8143-6fc6188c86a6', 'cbb79f6e-4baf-4cef-a947-e7e42d095926', 14, 0.078, '2026-12-09 21:07:33.315'),
	('73b5c81e-dbfa-497b-bfe5-7ca5d9e99b23', '429a0553-c998-45d9-905a-6a90fa8081ac', 'af314dda-6bd6-4a8b-921e-94fbfd7e7066', 'c396f3a7-b6e1-46d2-b2df-8c2cd640fa30', 25, 0.092, '2026-12-09 21:07:33.317'),
	('684eada4-8b15-4406-a4eb-5caf3a6c45d2', '429a0553-c998-45d9-905a-6a90fa8081ac', '0df86574-e94f-45bf-b532-2562d5bf0ad4', 'c396f3a7-b6e1-46d2-b2df-8c2cd640fa30', 13, 0.084, '2026-12-09 21:07:33.318'),
	('7508261c-4038-4464-b4e9-4a7bf1a02103', '429a0553-c998-45d9-905a-6a90fa8081ac', '0df86574-e94f-45bf-b532-2562d5bf0ad4', '8bd2c948-fe80-45f0-b922-c8ce78afa590', 29, 0.077, '2026-12-09 21:07:33.321'),
	('b5c4e09a-b899-41a4-8b53-6e58cf49ea58', '429a0553-c998-45d9-905a-6a90fa8081ac', '8bd2c948-fe80-45f0-b922-c8ce78afa590', 'cb447b30-2efb-4008-8865-a04c6ca1a99a', 12, 0.086, '2026-12-09 21:07:33.323'),
	('531233a3-54ec-4fe4-a4a1-89ff021d15fa', '429a0553-c998-45d9-905a-6a90fa8081ac', '0df86574-e94f-45bf-b532-2562d5bf0ad4', '6e267e22-4deb-4d50-9b10-09af480b5877', 9, 0.067, '2026-12-09 21:07:33.327');

INSERT INTO public."HashtagSnapshot" (id, "tenantId", "trackedHashtagId", source, "mentionCount", "velocityScore", "samplePostsJson", "capturedAt") VALUES
	('fe0880f8-d69f-4e84-8a06-f6f2b5b3f921', '429a0553-c998-45d9-905a-6a90fa8081ac', '15d05fb2-6d57-406c-bf68-0b6849cad725', 'youtube_shorts', 420, 92, '[]', '2026-12-09 17:07:33.206'),
	('230f4c2a-b8bb-4942-a081-5cdf401f0267', '429a0553-c998-45d9-905a-6a90fa8081ac', '49227ec5-78f1-4373-bde2-b8c2b47d66d1', 'youtube_shorts', 310, 84, '[]', '2026-12-09 17:07:33.217'),
	('e8723888-50cf-4799-bde6-901b380570a5', '429a0553-c998-45d9-905a-6a90fa8081ac', '65bf6f44-f406-4a09-b132-9d069ae044ce', 'youtube_shorts', 185, 78, '[]', '2026-12-09 17:07:33.23'),
	('4dc688a6-c182-4e76-b923-e88196a69801', '429a0553-c998-45d9-905a-6a90fa8081ac', 'cbb79f6e-4baf-4cef-a947-e7e42d095926', 'youtube_shorts', 142, 74, '[]', '2026-12-09 17:07:33.237'),
	('8a6a2287-f8aa-43b5-b5fb-f48865651048', '429a0553-c998-45d9-905a-6a90fa8081ac', '41ad6236-f262-489b-8143-6fc6188c86a6', 'youtube_shorts', 275, 88, '[]', '2026-12-09 17:07:33.256'),
	('e6e8ee04-e901-454a-b53d-ae113f23b90f', '429a0553-c998-45d9-905a-6a90fa8081ac', 'fb77755d-1926-45d9-a2a2-aa31bc583dbf', 'youtube_shorts', 160, 71, '[]', '2026-12-09 17:07:33.261'),
	('772c33f8-b814-4edb-a603-82f8169af6a7', '429a0553-c998-45d9-905a-6a90fa8081ac', 'c396f3a7-b6e1-46d2-b2df-8c2cd640fa30', 'youtube_shorts', 540, 95, '[]', '2026-12-09 17:07:33.267'),
	('985bdb5d-4a11-4c9b-aecb-bc08c4b14dd8', '429a0553-c998-45d9-905a-6a90fa8081ac', 'af314dda-6bd6-4a8b-921e-94fbfd7e7066', 'youtube_shorts', 230, 81, '[]', '2026-12-09 17:07:33.272'),
	('60f2e448-7c2f-4402-86b7-661be69c5b34', '429a0553-c998-45d9-905a-6a90fa8081ac', '8bd2c948-fe80-45f0-b922-c8ce78afa590', 'youtube_shorts', 890, 96, '[]', '2026-12-09 17:07:33.277'),
	('863597d1-0974-41d4-a9a7-6f17e59e0c5d', '429a0553-c998-45d9-905a-6a90fa8081ac', '0df86574-e94f-45bf-b532-2562d5bf0ad4', 'youtube_shorts', 215, 79, '[]', '2026-12-09 17:07:33.282'),
	('77124a31-21d3-42ad-8654-0aafad29ef19', '429a0553-c998-45d9-905a-6a90fa8081ac', 'cb447b30-2efb-4008-8865-a04c6ca1a99a', 'youtube_shorts', 305, 83, '[]', '2026-12-09 17:07:33.287'),
	('288be01f-8a79-4c57-b4ed-d2d4e1f039eb', '429a0553-c998-45d9-905a-6a90fa8081ac', '6e267e22-4deb-4d50-9b10-09af480b5877', 'youtube_shorts', 148, 69, '[]', '2026-12-09 17:07:33.292');

INSERT INTO public."MediaAsset" (id, "tenantId", source, "storageProvider", "storageKey", "publicUrl", "fileName", "mimeType", "fileSizeBytes", "durationSec", width, height, "aspectRatio", "specCheckMode", "specWarningsJson", "externalJobId", "externalJobStatus", "createdAt") VALUES
	('a5b72aee-10e3-40fa-9313-5f38ca886c05', '429a0553-c998-45d9-905a-6a90fa8081ac', 'external_url', 'external_url', '', 'https://drive.google.com/file/d/msbp-demo-vertical-clip/view', 'msbp-stop-losing-leads-9x16.mp4', 'video/mp4', 24500000, 46, 1080, 1920, '9:16', 'manual_confirmed', '[]', NULL, NULL, '2026-12-09 21:07:33.371');

INSERT INTO public."TrendSignal" (id, "tenantId", "categoryId", scope, source, "externalId", title, summary, "sourceUrl", "regionCode", "velocityScore", "relevanceScore", "tagsJson", "rawMetadataJson", status, "observedAt", "expiresAt", "createdAt") VALUES
	('67337e2c-8911-4672-9f59-f4d4956b0a8a', '429a0553-c998-45d9-905a-6a90fa8081ac', 'a250c022-36f8-41a4-ad5d-c36e90baa207', 'category', 'google_news', 'seed-trend-ai-booking-2026', 'Local service owners switch from DM threads to 60-second instant booking links', 'Small contractors, salons, and cafes report 38% fewer missed leads after replacing manual DM scheduling with automated intake forms.', 'https://news.google.com/search?q=small+business+booking+automation', 'US', 91, 96, '["smallbusiness","bookingsystem","crmtips"]', '{"seeded":true}', 'active', '2026-12-09 15:07:33.33', '2026-12-16 15:00:00', '2026-12-09 21:07:33.331'),
	('c4e160cc-67be-4f54-bb12-af26a2716456', '429a0553-c998-45d9-905a-6a90fa8081ac', '35ed77d2-914a-48db-bdfc-58f045135ada', 'category', 'youtube', 'seed-trend-restaurant-no-shows', 'How independent restaurants cut weekend no-shows in half with SMS reminders', 'Short-form behind-the-scenes clips showing empty tables vs. automated confirmation flows are gaining rapid saves on Shorts and Reels.', 'https://www.youtube.com/results?search_query=restaurant+booking+automation+shorts', 'US', 86, 89, '["restaurantmarketing","cafebusiness","smallbusiness"]', '{"seeded":true}', 'active', '2026-12-09 15:07:33.336', '2026-12-16 15:00:00', '2026-12-09 21:07:33.337'),
	('7d67b0db-1afc-4cf6-b2a4-31d76a5a2886', '429a0553-c998-45d9-905a-6a90fa8081ac', '85c7cd02-a892-4881-975a-7acc49f64b2f', 'general', 'google_trends', 'seed-trend-ai-copilot-workflows', 'Free AI workflow stacks for solo operators and lean marketing teams', 'Rising daily search momentum around zero-cost AI copilots that draft scripts, qualify leads, and organize follow-ups.', 'https://trends.google.com/trending?geo=US', 'US', 94, 92, '["aiautomation","saasgrowth","shorts"]', '{"seeded":true}', 'active', '2026-12-09 15:07:33.339', '2026-12-16 15:00:00', '2026-12-09 21:07:33.34'),
	('d83542eb-7fa8-410d-903b-1896625e5a17', '429a0553-c998-45d9-905a-6a90fa8081ac', 'a250c022-36f8-41a4-ad5d-c36e90baa207', 'hashtag', 'manual', 'seed-trend-vertical-hook-formula', '3-second visual proof hooks outperform talking-head intros on vertical video', 'Observed across 50+ high-retention B2B SaaS Shorts: opening on a messy spreadsheet before wiping to a clean calendar lifts 3-second hold rate.', 'https://youtube.com/shorts', 'US', 82, 95, '["verticalvideo","shorts","smallbusiness"]', '{"seeded":true}', 'active', '2026-12-09 15:07:33.342', '2026-12-16 15:00:00', '2026-12-09 21:07:33.343');

INSERT INTO public."PostRecommendation" (id, "tenantId", "campaignId", "trendSignalId", "trackedHashtagId", platform, title, hook, "scriptBeatsJson", caption, "hashtagsJson", cta, "estimatedDurationSec", "suggestedPostTime", "higgsfieldPromptJson", "confidenceScore", "aiModel", status, "reviewedByUserId", "reviewedAt", "createdAt") VALUES
	('9aee1389-f13e-4d13-a338-f2977e47083e', '429a0553-c998-45d9-905a-6a90fa8081ac', '8f2ebd6e-404c-4d9f-8901-6d9f27a63154', '67337e2c-8911-4672-9f59-f4d4956b0a8a', '15d05fb2-6d57-406c-bf68-0b6849cad725', 'youtube_shorts', 'Stop losing local leads in scattered DMs', 'If you still copy leads from Instagram DMs into a spreadsheet, you are losing 40% of your bookings.', '[{"timeRange":"0-3s","spokenLine":"Still pasting customer DMs into a spreadsheet?","visualCue":"Close-up of chaotic sticky notes and unread phone notifications.","onScreenText":"40% of leads vanish in DMs"},{"timeRange":"3-20s","spokenLine":"Every delayed reply sends local buyers straight to the next shop on Google Maps.","visualCue":"Quick split screen showing a prospect messaging a competitor.","onScreenText":"Speed wins local bookings"},{"timeRange":"20-40s","spokenLine":"MSBP routes every intake form straight into your CRM and books the slot automatically.","visualCue":"Screen recording of MSBP booking widget confirming an appointment in 15 seconds.","onScreenText":"Lead -> Qualified -> Booked"},{"timeRange":"40-48s","spokenLine":"Grab the free starter template in the pinned comment and win your evenings back.","visualCue":"Calm business owner closing laptop at 5 PM.","onScreenText":"Link in pinned comment"}]', 'Local owners lose hours chasing DMs. Route leads straight into a qualified CRM + instant booking calendar with MSBP.', '["Shorts","smallbusiness","crmtips","bookingsystem"]', 'Try the free MSBP workflow link in the pinned comment.', 48, 'Thu 11:30 AM EST', '{"visualStyle":"Crisp editorial documentary, natural warm studio lighting","aspectRatio":"9:16","scenes":[{"prompt":"Overhead shot of cluttered desk with sticky notes transitioning cleanly to a minimalist tablet showing a green booking confirmation","durationSec":6,"cameraMotion":"smooth top-down push in"},{"prompt":"Small business cafe owner smiling while checking a unified booking calendar on mobile","durationSec":5,"cameraMotion":"gentle handheld orbit"}]}', 0.91, 'gemini-2.5-flash', 'scheduled', 'be1110cd-3704-4cb8-b647-70887e6c6471', '2026-12-05 15:00:00', '2026-12-09 21:07:33.356'),
	('894f4c42-54f8-4f1d-9ff1-7bf982b111d0', '429a0553-c998-45d9-905a-6a90fa8081ac', '8f2ebd6e-404c-4d9f-8901-6d9f27a63154', 'c4e160cc-67be-4f54-bb12-af26a2716456', '41ad6236-f262-489b-8143-6fc6188c86a6', 'tiktok', 'Cut weekend restaurant no-shows in 30 seconds', 'Two empty Friday four-tops just cost your kitchen $400 — here is the 30-second fix.', '[{"timeRange":"0-3s","spokenLine":"Two Friday no-shows just cost your kitchen $400.","visualCue":"Empty reserved restaurant table during Friday dinner rush.","onScreenText":"$400 lost in 10 minutes"},{"timeRange":"3-22s","spokenLine":"Automated 24-hour confirmation links let guests reconfirm or release the table with one tap.","visualCue":"Phone mockup showing one-tap confirm button updating waitlist.","onScreenText":"One-tap table confirmation"},{"timeRange":"22-35s","spokenLine":"Save this for your next Friday service and follow for more small business systems.","visualCue":"Full dining room bustling with happy diners.","onScreenText":"Save for Friday rush"}]', 'Empty reserved tables hurt margins fast. Automate confirmation reminders and keep Friday night full.', '["restaurantmarketing","smallbusiness","cafebusiness","bookingsystem"]', 'Comment TABLES for the free booking checklist.', 35, 'Fri 2:00 PM EST', '{"visualStyle":"Warm golden-hour restaurant b-roll, shallow depth of field","aspectRatio":"9:16","scenes":[{"prompt":"Reserved table tent on wooden bistro table transitioning into lively filled dining room","durationSec":5,"cameraMotion":"slow dolly forward"}]}', 0.87, 'gemini-2.5-flash', 'pending_review', NULL, NULL, '2026-12-09 21:07:33.364');

INSERT INTO public."ScheduledPost" (id, "tenantId", "campaignId", "recommendationId", "mediaAssetId", platform, "publishMode", status, "scheduledFor", "publishedAt", title, caption, "hashtagsJson", cta, "externalPostId", "externalPostUrl", "lastError", "createdAt", "updatedAt") VALUES
	('f1bf2c32-7dd9-4a73-8729-8fc53ba19a23', '429a0553-c998-45d9-905a-6a90fa8081ac', '8f2ebd6e-404c-4d9f-8901-6d9f27a63154', '9aee1389-f13e-4d13-a338-f2977e47083e', 'a5b72aee-10e3-40fa-9313-5f38ca886c05', 'youtube_shorts', 'assisted_manual', 'published', '2026-12-06 15:00:00', '2026-12-06 15:00:00', 'Stop losing local leads in scattered DMs', 'Local owners lose hours chasing DMs. Route leads straight into a qualified CRM + instant booking calendar with MSBP.', '["Shorts","smallbusiness","crmtips","bookingsystem"]', 'Try the free MSBP workflow link in the pinned comment.', 'msbpShort01', 'https://www.youtube.com/shorts/msbpShort01', NULL, '2026-12-09 21:07:33.38', '2026-12-09 21:07:33.38'),
	('c5660288-a690-4b31-a982-7397d4614ac8', '429a0553-c998-45d9-905a-6a90fa8081ac', '8f2ebd6e-404c-4d9f-8901-6d9f27a63154', NULL, 'a5b72aee-10e3-40fa-9313-5f38ca886c05', 'tiktok', 'assisted_manual', 'ready', '2026-12-11 16:00:00', NULL, '3-second visual proof hook for local service owners', 'Before vs. after switching a local shop from messy spreadsheets to automated booking + AI follow-ups.', '["smallbusiness","aiautomation","crmtips","localbusiness"]', 'Grab the workflow guide in bio.', NULL, NULL, NULL, '2026-12-09 21:07:33.387', '2026-12-09 21:07:33.387'),
	('9d7affba-d4c2-4f50-8c1f-972704ee0e3d', '429a0553-c998-45d9-905a-6a90fa8081ac', '8f2ebd6e-404c-4d9f-8901-6d9f27a63154', NULL, NULL, 'instagram_reels', 'assisted_manual', 'scheduled', '2026-12-13 17:00:00', NULL, 'How 15-second lead qualification saves 6 hours every week', 'Stop quoting tire-kickers manually. Qualify every incoming lead automatically before they ever hit your calendar.', '["smallbusiness","localbusiness","bookingsystem","saasgrowth"]', 'Link in bio to test the intake form.', NULL, NULL, NULL, '2026-12-09 21:07:33.391', '2026-12-09 21:07:33.391');

INSERT INTO public."PostMetricSnapshot" (id, "tenantId", "scheduledPostId", platform, source, views, likes, comments, shares, saves, "avgWatchSec", "engagementRate", notes, "capturedAt") VALUES
	('aa9dd2b4-e604-4a27-8f02-5721ccfec0ec', '429a0553-c998-45d9-905a-6a90fa8081ac', 'f1bf2c32-7dd9-4a73-8729-8fc53ba19a23', 'youtube_shorts', 'youtube_api', 1240, 94, 11, 18, 26, 34.2, 0.1202, '24h YouTube Shorts sync', '2026-12-07 16:00:00'),
	('74c7ea8e-79dc-46f1-bd0a-45ab54c72aea', '429a0553-c998-45d9-905a-6a90fa8081ac', 'f1bf2c32-7dd9-4a73-8729-8fc53ba19a23', 'youtube_shorts', 'youtube_api', 3180, 248, 29, 47, 64, 36.8, 0.122, '48h YouTube Shorts sync', '2026-12-08 16:00:00'),
	('ed30ef9a-5fdc-4f4b-99d2-922967643d15', '429a0553-c998-45d9-905a-6a90fa8081ac', 'f1bf2c32-7dd9-4a73-8729-8fc53ba19a23', 'youtube_shorts', 'youtube_api', 5420, 432, 46, 84, 119, 38.1, 0.1256, '72h YouTube Shorts sync', '2026-12-09 18:07:33.397');

INSERT INTO public."WorkspaceUser" (id, "tenantId", email, "passwordHash", "firstName", "lastName", "roleName", "isActive", "createdAt") VALUES
	('be1110cd-3704-4cb8-b647-70887e6c6471', '429a0553-c998-45d9-905a-6a90fa8081ac', 'admin@msbp-smm.io', 'scrypt$5380bee493bd2eb85151b48ec6f2b0e8$a0873d21ae134c3c615ab54652913f69bdc04a57e7211b026de0b40d7b304c958ae2331c9bc8bc7b61a8313db42e8421a0a3b95b0e10dd2993d33b896ee8314b', 'Alex', 'Rivera', 'workspace_admin', true, '2026-12-09 21:07:33.163'),
	('dbd74086-c10f-48a8-8e56-7b75d33e0f7a', '429a0553-c998-45d9-905a-6a90fa8081ac', 'marketer@msbp-smm.io', 'scrypt$6f8b7fbc91de2abd6ba8bc5081498d30$e113ec50f4f48741c0ead32361d68987a6009f1b847ea59d931bacba6fe6028ab6252eba7f91e0c0d01671f702161f71ad3f20fd15522d4041f86f7a8f017520', 'Maya', 'Chen', 'marketer', true, '2026-12-09 21:07:33.17');


-- 3. POSTGRESQL 16 FORCE ROW LEVEL SECURITY & smm_app ROLE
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
