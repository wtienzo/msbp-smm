import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { withTenantRls } from "@/lib/prisma";
import {
  encodeCursor,
  parsePaginationParams,
  problemJson,
  safeJsonParse,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  isSupportedSmmPlatform,
  isYouTubeSyncConfigured,
} from "@/lib/smm/analytics";
import { getAiProviderStatus } from "@/lib/smm/gemini";
import { getWorkspaceAiQuotaStatus } from "@/lib/smm/post-studio";

const INSTANCE = "/api/v1/activity";

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  const { limit, cursor } = parsePaginationParams(request);
  const { searchParams } = new URL(request.url);
  const platformParam = searchParams.get("platform")?.trim();
  const campaignIdParam = searchParams.get("campaignId")?.trim();
  const rawDays = Number.parseInt(searchParams.get("days") ?? "30", 10);
  const days = Number.isNaN(rawDays)
    ? 30
    : Math.min(Math.max(rawDays, 1), 365);

  const windowStart = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const postWhere: Prisma.ScheduledPostWhereInput = {
    tenantId: auth.tenantId,
  };
  if (platformParam && isSupportedSmmPlatform(platformParam)) {
    postWhere.platform = platformParam;
  }
  if (campaignIdParam) {
    postWhere.campaignId = campaignIdParam;
  }

  const pageWhere: Prisma.ScheduledPostWhereInput = { ...postWhere };
  if (cursor) {
    const cursorDate = new Date(cursor.ts);
    pageWhere.AND = [
      {
        OR: [
          { scheduledFor: { lt: cursorDate } },
          { scheduledFor: cursorDate, id: { lt: cursor.id } },
        ],
      },
    ];
  }

  const snapshotWindowWhere: Prisma.PostMetricSnapshotWhereInput = {
    tenantId: auth.tenantId,
    capturedAt: { gte: windowStart },
    ...(platformParam && isSupportedSmmPlatform(platformParam)
      ? { platform: platformParam }
      : {}),
    ...(campaignIdParam
      ? { scheduledPost: { campaignId: campaignIdParam } }
      : {}),
  };

  try {
    const data = await withTenantRls(auth.tenantId, async (tx) => {
      const [
        paginatedPosts,
        totalPosts,
        publishedPostCount,
        allFilteredPosts,
        recentSnapshots,
        totalSnapshotCount,
        topHashtags,
      ] = await Promise.all([
        tx.scheduledPost.findMany({
          where: pageWhere,
          orderBy: [{ scheduledFor: "desc" }, { id: "desc" }],
          take: limit + 1,
          include: {
            campaign: {
              select: { id: true, name: true, utmCampaign: true },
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
        tx.scheduledPost.count({ where: postWhere }),
        tx.scheduledPost.count({
          where: { ...postWhere, status: "published" },
        }),
        tx.scheduledPost.findMany({
          where: postWhere,
          select: {
            id: true,
            platform: true,
            metricSnapshots: {
              orderBy: [{ capturedAt: "desc" }, { id: "desc" }],
              take: 1,
              select: {
                views: true,
                reach: true,
                likes: true,
                comments: true,
                shares: true,
                saves: true,
                avgWatchSec: true,
                engagementRate: true,
                capturedAt: true,
              },
            },
          },
        }),
        tx.postMetricSnapshot.findMany({
          where: snapshotWindowWhere,
          orderBy: [{ capturedAt: "desc" }, { id: "desc" }],
          take: 500,
          select: {
            id: true,
            scheduledPostId: true,
            platform: true,
            source: true,
            views: true,
            reach: true,
            likes: true,
            comments: true,
            shares: true,
            saves: true,
            avgWatchSec: true,
            engagementRate: true,
            capturedAt: true,
          },
        }),
        tx.postMetricSnapshot.count({ where: snapshotWindowWhere }),
        tx.trackedHashtag.findMany({
          where: { tenantId: auth.tenantId, status: "active" },
          orderBy: [
            { workspaceAvgEngagementRate: "desc" },
            { velocityScore: "desc" },
          ],
          take: 10,
          select: {
            id: true,
            tag: true,
            velocityScore: true,
            momentumDeltaPct: true,
            workspaceAvgEngagementRate: true,
          },
        }),
      ]);

      return {
        paginatedPosts,
        totalPosts,
        publishedPostCount,
        allFilteredPosts,
        recentSnapshots,
        totalSnapshotCount,
        topHashtags,
      };
    });

    // Aggregate KPIs & platform breakdown from the latest snapshot per post (prevents double-counting)
    let totalViews = 0;
    let totalReach = 0;
    let totalLikes = 0;
    let totalComments = 0;
    let totalShares = 0;
    let totalSaves = 0;
    let engagementRateSum = 0;
    let trackedPostCount = 0;

    const platformMap = new Map<
      string,
      {
        posts: number;
        views: number;
        reach: number;
        likes: number;
        comments: number;
        shares: number;
        saves: number;
        rateSum: number;
      }
    >();

    for (const post of data.allFilteredPosts) {
      const latest = post.metricSnapshots[0];
      if (!latest) continue;

      trackedPostCount += 1;
      totalViews += latest.views;
      totalReach += latest.reach ?? 0;
      totalLikes += latest.likes;
      totalComments += latest.comments;
      totalShares += latest.shares;
      totalSaves += latest.saves;
      engagementRateSum += latest.engagementRate;

      const entry = platformMap.get(post.platform) ?? {
        posts: 0,
        views: 0,
        reach: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        saves: 0,
        rateSum: 0,
      };
      entry.posts += 1;
      entry.views += latest.views;
      entry.reach += latest.reach ?? 0;
      entry.likes += latest.likes;
      entry.comments += latest.comments;
      entry.shares += latest.shares;
      entry.saves += latest.saves;
      entry.rateSum += latest.engagementRate;
      platformMap.set(post.platform, entry);
    }

    const avgEngagementRate =
      trackedPostCount > 0
        ? Math.round((engagementRateSum / trackedPostCount) * 1_000_000) /
          1_000_000
        : 0;

    const platformBreakdown = Array.from(platformMap.entries())
      .map(([platform, agg]) => ({
        platform,
        posts: agg.posts,
        views: agg.views,
        reach: agg.reach,
        likes: agg.likes,
        comments: agg.comments,
        shares: agg.shares,
        saves: agg.saves,
        avgEngagementRate:
          agg.posts > 0
            ? Math.round((agg.rateSum / agg.posts) * 1_000_000) / 1_000_000
            : 0,
      }))
      .sort((a, b) => b.views - a.views);

    // Daily timeline aggregation: keep only the latest snapshot per (dateKey, scheduledPostId)
    // so multiple syncs/imports on the same day never double-count cumulative views.
    // recentSnapshots is ordered capturedAt DESC, id DESC so first-seen is latest.
    const latestPerPostDay = new Map<
      string,
      (typeof data.recentSnapshots)[number]
    >();
    for (const snap of data.recentSnapshots) {
      const dateKey = snap.capturedAt.toISOString().slice(0, 10);
      const dedupKey = `${dateKey}::${snap.scheduledPostId}`;
      if (!latestPerPostDay.has(dedupKey)) {
        latestPerPostDay.set(dedupKey, snap);
      }
    }

    const chronologicalDeduped = Array.from(latestPerPostDay.values()).reverse();

    const timelineMap = new Map<
      string,
      {
        date: string;
        snapshots: number;
        views: number;
        engagements: number;
        rateSum: number;
      }
    >();

    for (const snap of chronologicalDeduped) {
      const dateKey = snap.capturedAt.toISOString().slice(0, 10);
      const bucket = timelineMap.get(dateKey) ?? {
        date: dateKey,
        snapshots: 0,
        views: 0,
        engagements: 0,
        rateSum: 0,
      };
      bucket.snapshots += 1;
      bucket.views += snap.views;
      bucket.engagements +=
        snap.likes + snap.comments + snap.shares + snap.saves;
      bucket.rateSum += snap.engagementRate;
      timelineMap.set(dateKey, bucket);
    }

    const timeline = Array.from(timelineMap.values())
      .map((bucket) => ({
        date: bucket.date,
        snapshots: bucket.snapshots,
        views: bucket.views,
        engagements: bucket.engagements,
        avgEngagementRate:
          bucket.snapshots > 0
            ? Math.round((bucket.rateSum / bucket.snapshots) * 1_000_000) /
              1_000_000
            : 0,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const hasMore = data.paginatedPosts.length > limit;
    const pageRows = hasMore
      ? data.paginatedPosts.slice(0, limit)
      : data.paginatedPosts;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow
        ? encodeCursor({ id: lastRow.id, ts: lastRow.scheduledFor.getTime() })
        : null;

    const posts = pageRows.map((post) => {
      const latest = post.metricSnapshots[0] ?? null;
      return {
        id: post.id,
        title: post.title,
        platform: post.platform,
        status: post.status,
        scheduledFor: post.scheduledFor.toISOString(),
        publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
        externalPostId: post.externalPostId,
        externalPostUrl: post.externalPostUrl,
        hashtags: safeJsonParse<string[]>(post.hashtagsJson, []),
        campaign: post.campaign,
        snapshotCount: post._count.metricSnapshots,
        latestSnapshot: latest
          ? {
              id: latest.id,
              source: latest.source,
              views: latest.views,
              reach: latest.reach,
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
        recentSnapshots: post.metricSnapshots.map((s) => ({
          id: s.id,
          source: s.source,
          views: s.views,
          reach: s.reach,
          likes: s.likes,
          comments: s.comments,
          shares: s.shares,
          saves: s.saves,
          avgWatchSec: s.avgWatchSec,
          engagementRate: s.engagementRate,
          notes: s.notes,
          capturedAt: s.capturedAt.toISOString(),
        })),
      };
    });

    const aiQuota = await getWorkspaceAiQuotaStatus(auth.tenantId);

    return NextResponse.json(
      {
        windowDays: days,
        kpis: {
          totalViews,
          totalReach,
          totalLikes,
          totalComments,
          totalShares,
          totalSaves,
          totalEngagements:
            totalLikes + totalComments + totalShares + totalSaves,
          avgEngagementRate,
          publishedPostCount: data.publishedPostCount,
          trackedPostCount,
          snapshotCount: data.totalSnapshotCount,
        },
        posts,
        timeline,
        platformBreakdown,
        topHashtags: data.topHashtags,
        nextCursor,
        total: data.totalPosts,
        youtubeSyncConfigured: isYouTubeSyncConfigured(),
        aiProvider: getAiProviderStatus(),
        aiQuota,
      },
      {
        status: 200,
        headers: { "X-Tenant-ID": auth.tenantId },
      }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Activity Load Failed",
      detail: "Unable to load post activity analytics right now.",
      instance: INSTANCE,
    });
  }
}
