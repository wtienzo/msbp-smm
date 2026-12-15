import type { Metadata } from "next";
import { withTenantRls } from "@/lib/prisma";
import { isYouTubeSyncConfigured } from "@/lib/smm/analytics";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import { getAiProviderStatus } from "@/lib/smm/gemini";
import {
  getWorkspaceAiQuotaStatus,
  SMM_PLATFORMS,
  type SmmPlatform,
} from "@/lib/smm/post-studio";
import { listWorkspaceSocialAccounts } from "@/lib/smm/social/oauth-providers";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import {
  ActivityWorkspace,
  type ActivityCampaignOption,
  type ActivityCategoryOption,
  type ActivityDailySeriesPoint,
  type ActivityKpis,
  type ActivityPlatformBreakdown,
  type ActivityPostRow,
} from "@/components/activity/ActivityWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Post Activity & Analytics",
  description:
    "Monitor vertical video views and engagement rates across YouTube Shorts, TikTok, and Instagram Reels, import CSV metrics, and generate AI weekly retrospectives.",
};

function normalizePlatform(value: string): SmmPlatform {
  return (SMM_PLATFORMS as readonly string[]).includes(value)
    ? (value as SmmPlatform)
    : "youtube_shorts";
}

function buildLast14DayKeys(): string[] {
  const keys: string[] = [];
  const now = new Date();
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i)
    );
    keys.push(d.toISOString().slice(0, 10));
  }
  return keys;
}

function compute14DayWindowStart(): Date {
  return new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
}

export default async function ActivityPage() {
  const context = await getWorkspaceContext();
  const windowStart = compute14DayWindowStart();

  const [activityData, aiQuota, socialAccounts] = await Promise.all([
    withTenantRls(context.tenantId, async (tx) => {
      const [postRows, recentSnapshots, campaignRows, categoryRows] =
        await Promise.all([
          tx.scheduledPost.findMany({
            where: { tenantId: context.tenantId },
            orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
            take: 150,
            include: {
              campaign: {
                select: {
                  id: true,
                  name: true,
                  utmCampaign: true,
                  category: { select: { id: true, name: true } },
                },
              },
              metricSnapshots: {
                orderBy: [{ capturedAt: "desc" }, { id: "desc" }],
                take: 5,
              },
              _count: {
                select: { metricSnapshots: true },
              },
            },
          }),
          tx.postMetricSnapshot.findMany({
            where: {
              tenantId: context.tenantId,
              capturedAt: { gte: windowStart },
            },
            orderBy: [{ capturedAt: "desc" }, { id: "desc" }],
            take: 600,
            select: {
              id: true,
              scheduledPostId: true,
              platform: true,
              views: true,
              likes: true,
              comments: true,
              shares: true,
              saves: true,
              engagementRate: true,
              capturedAt: true,
            },
          }),
          tx.campaign.findMany({
            where: { tenantId: context.tenantId },
            orderBy: [{ createdAt: "desc" }],
            take: 100,
            select: { id: true, name: true, utmCampaign: true },
          }),
          tx.trendCategory.findMany({
            where: { tenantId: context.tenantId, isActive: true },
            orderBy: [{ name: "asc" }],
            select: { id: true, name: true },
          }),
        ]);

      // Build serialized posts & aggregate KPIs from latest snapshot per post
      let totalViews = 0;
      let engagementRateSum = 0;
      let trackedPostCount = 0;
      let publishedPostCount = 0;

      const platformAgg = new Map<
        SmmPlatform,
        { posts: number; views: number; rateSum: number }
      >();
      const categoryAgg = new Map<string, { name: string; views: number }>();

      const posts: ActivityPostRow[] = postRows.map((post) => {
        const platform = normalizePlatform(post.platform);
        const latest = post.metricSnapshots[0] ?? null;

        if (post.status === "published") {
          publishedPostCount += 1;
        }

        if (latest) {
          trackedPostCount += 1;
          totalViews += latest.views;
          engagementRateSum += latest.engagementRate;

          const pEntry = platformAgg.get(platform) ?? {
            posts: 0,
            views: 0,
            rateSum: 0,
          };
          pEntry.posts += 1;
          pEntry.views += latest.views;
          pEntry.rateSum += latest.engagementRate;
          platformAgg.set(platform, pEntry);

          if (post.campaign?.category) {
            const cat = post.campaign.category;
            const cEntry = categoryAgg.get(cat.id) ?? {
              name: cat.name,
              views: 0,
            };
            cEntry.views += latest.views;
            categoryAgg.set(cat.id, cEntry);
          }
        }

        return {
          id: post.id,
          title: post.title,
          platform,
          status: post.status,
          scheduledFor: post.scheduledFor.toISOString(),
          publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
          externalPostId: post.externalPostId,
          externalPostUrl: post.externalPostUrl,
          hashtags: safeJsonParse<string[]>(post.hashtagsJson, []),
          campaign: post.campaign
            ? {
                id: post.campaign.id,
                name: post.campaign.name,
                utmCampaign: post.campaign.utmCampaign,
                categoryId: post.campaign.category?.id ?? null,
                categoryName: post.campaign.category?.name ?? null,
              }
            : null,
          snapshotCount: post._count.metricSnapshots,
          latestSnapshot: latest
            ? {
                id: latest.id,
                source: latest.source,
                views: latest.views,
                reach: latest.reach ?? null,
                likes: latest.likes,
                comments: latest.comments,
                shares: latest.shares,
                saves: latest.saves,
                avgWatchSec: latest.avgWatchSec,
                engagementRate: latest.engagementRate,
                notes: latest.notes,
                capturedAt: latest.capturedAt.toISOString(),
              }
            : null,
        };
      });

      const avgEngagementRate =
        trackedPostCount > 0 ? engagementRateSum / trackedPostCount : 0;

      const platformBreakdown: ActivityPlatformBreakdown[] = SMM_PLATFORMS.map(
        (platform) => {
          const entry = platformAgg.get(platform);
          return {
            platform,
            posts: entry?.posts ?? 0,
            views: entry?.views ?? 0,
            avgEngagementRate:
              entry && entry.posts > 0 ? entry.rateSum / entry.posts : 0,
          };
        }
      );

      let topCategoryName: string | null = null;
      let topCategoryViews = 0;
      for (const entry of categoryAgg.values()) {
        if (entry.views > topCategoryViews) {
          topCategoryViews = entry.views;
          topCategoryName = entry.name;
        }
      }

      // Build deduplicated 14-day multi-platform daily views series
      const latestPerPostDay = new Map<
        string,
        (typeof recentSnapshots)[number]
      >();
      for (const snap of recentSnapshots) {
        const dayKey = snap.capturedAt.toISOString().slice(0, 10);
        const dedupKey = `${dayKey}::${snap.scheduledPostId}`;
        if (!latestPerPostDay.has(dedupKey)) {
          latestPerPostDay.set(dedupKey, snap);
        }
      }

      const dayKeys = buildLast14DayKeys();
      const seriesMap = new Map<string, ActivityDailySeriesPoint>();
      for (const date of dayKeys) {
        seriesMap.set(date, {
          date,
          youtube_shorts: 0,
          tiktok: 0,
          instagram_reels: 0,
        });
      }

      for (const snap of latestPerPostDay.values()) {
        const dayKey = snap.capturedAt.toISOString().slice(0, 10);
        const bucket = seriesMap.get(dayKey);
        if (!bucket) continue;
        const plat = normalizePlatform(snap.platform);
        bucket[plat] += snap.views;
      }

      const kpis: ActivityKpis = {
        totalViews,
        avgEngagementRate,
        publishedPostCount,
        trackedPostCount,
        topCategoryName,
        topCategoryViews,
      };

      return {
        kpis,
        posts,
        dailySeries: dayKeys.map((k) => seriesMap.get(k)!),
        platformBreakdown,
        campaigns: campaignRows as ActivityCampaignOption[],
        categories: categoryRows as ActivityCategoryOption[],
      };
    }),
    getWorkspaceAiQuotaStatus(context.tenantId),
    listWorkspaceSocialAccounts(context.tenantId),
  ]);

  const connectedPlatforms = socialAccounts
    .filter((acc) => acc.status === "connected")
    .map((acc) => acc.platform);

  return (
    <ActivityWorkspace
      key={context.workspace.id}
      currentUser={{
        id: context.user.id,
        name: context.user.name,
        role: context.user.role,
      }}
      workspace={{
        id: context.workspace.id,
        name: context.workspace.name,
        timezone: context.workspace.timezone,
      }}
      initialKpis={activityData.kpis}
      initialPosts={activityData.posts}
      initialDailySeries={activityData.dailySeries}
      initialPlatformBreakdown={activityData.platformBreakdown}
      initialCampaigns={activityData.campaigns}
      initialCategories={activityData.categories}
      connectedPlatforms={connectedPlatforms}
      youtubeSyncConfigured={isYouTubeSyncConfigured()}
      initialAiProvider={getAiProviderStatus()}
      initialAiQuota={aiQuota}
    />
  );
}
