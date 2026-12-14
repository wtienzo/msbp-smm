import { Prisma } from "@prisma/client";
import { withTenantRls } from "@/lib/prisma";
import {
  computeEngagementRate,
  recomputeHashtagEngagementInTx,
} from "@/lib/smm/analytics";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";
import {
  type SocialFetch,
  getFreshSocialAccessToken,
  getMetaGraphVersion,
  isSocialSandboxAllowed,
  markSocialAccountExpired,
} from "./oauth-providers";
import { sanitizeUpstreamError } from "./publishers";

const MAX_PG_INT4 = 2_147_483_647;
const FETCH_TIMEOUT_MS = 8_000;

export interface PlatformSyncSummary {
  platform: SmmPlatform;
  connected: boolean;
  postsSynced: number;
  snapshotsCreated: number;
  warning?: string;
}

export interface UnifiedMetricsSyncResult {
  syncedAt: string;
  totalSnapshotsCreated: number;
  platforms: PlatformSyncSummary[];
  hashtagsUpdated: number;
}

function clampInt(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.min(Math.round(value), MAX_PG_INT4);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return Math.min(parsed, MAX_PG_INT4);
    }
  }
  return 0;
}

function clampSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.round(value * 10) / 10;
  }
  return null;
}

/**
 * Syncs live metrics across all connected social platforms (YouTube Data + Analytics,
 * Instagram Reels Insights v27, TikTok Display API) strictly outside DB transactions,
 * then batch-persists snapshots and recomputes TrackedHashtag engagement rates.
 */
export async function syncConnectedPlatformMetrics(
  tenantId: string,
  options?: { fetchImpl?: SocialFetch }
): Promise<UnifiedMetricsSyncResult> {
  const useSandbox = isSocialSandboxAllowed() && !options?.fetchImpl;
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const syncedAt = new Date();

  // Short read tx to gather published posts with externalPostIds across all 3 platforms
  const publishedPosts = await withTenantRls(tenantId, (tx) =>
    tx.scheduledPost.findMany({
      where: {
        tenantId,
        status: "published",
        externalPostId: { not: null },
      },
      select: {
        id: true,
        platform: true,
        externalPostId: true,
      },
      orderBy: { publishedAt: "desc" },
      take: 300,
    })
  );

  const postsByPlatform: Record<
    SmmPlatform,
    Array<{ id: string; externalPostId: string }>
  > = {
    youtube_shorts: [],
    instagram_reels: [],
    tiktok: [],
  };

  for (const post of publishedPosts) {
    const extId = post.externalPostId?.trim() ?? "";
    if (!extId) continue;
    if ((SMM_PLATFORMS as readonly string[]).includes(post.platform)) {
      postsByPlatform[post.platform as SmmPlatform].push({
        id: post.id,
        externalPostId: extId,
      });
    }
  }

  const rowsToInsert: Prisma.PostMetricSnapshotCreateManyInput[] = [];
  const platformSummaries: PlatformSyncSummary[] = [];
  const syncedPlatforms: SmmPlatform[] = [];

  for (const platform of SMM_PLATFORMS) {
    const tokenRes = await getFreshSocialAccessToken({
      tenantId,
      platform,
      fetchImpl: options?.fetchImpl,
    });

    if (!tokenRes.ok) {
      platformSummaries.push({
        platform,
        connected: false,
        postsSynced: 0,
        snapshotsCreated: 0,
        warning:
          tokenRes.reason === "not_connected"
            ? undefined
            : sanitizeUpstreamError(tokenRes.detail),
      });
      continue;
    }

    const platformPosts = postsByPlatform[platform];
    if (platformPosts.length === 0) {
      syncedPlatforms.push(platform);
      platformSummaries.push({
        platform,
        connected: true,
        postsSynced: 0,
        snapshotsCreated: 0,
      });
      continue;
    }

    if (useSandbox) {
      let created = 0;
      for (const post of platformPosts) {
        const views = platform === "tiktok" ? 4200 : platform === "instagram_reels" ? 2800 : 1950;
        const likes = Math.round(views * 0.085);
        const comments = Math.round(views * 0.011);
        const shares = Math.round(views * 0.016);
        const saves = platform === "instagram_reels" ? Math.round(views * 0.022) : 0;
        const reach = platform === "instagram_reels" ? Math.round(views * 0.78) : null;
        const avgWatchSec = platform === "youtube_shorts" ? 22.4 : platform === "instagram_reels" ? 18.6 : null;
        const source =
          platform === "youtube_shorts"
            ? "youtube_api"
            : platform === "instagram_reels"
              ? "instagram_api"
              : "tiktok_api";
        rowsToInsert.push({
          tenantId,
          scheduledPostId: post.id,
          platform,
          source,
          views,
          reach,
          likes,
          comments,
          shares,
          saves,
          avgWatchSec,
          engagementRate: computeEngagementRate({
            views,
            likes,
            comments,
            shares,
            saves,
          }),
          notes: "Synced from connected account (sandbox)",
          capturedAt: syncedAt,
        });
        created += 1;
      }
      syncedPlatforms.push(platform);
      platformSummaries.push({
        platform,
        connected: true,
        postsSynced: platformPosts.length,
        snapshotsCreated: created,
      });
      continue;
    }

    // Live / mocked upstream sync per platform
    try {
      if (platform === "youtube_shorts") {
        const videoIds = Array.from(
          new Set(platformPosts.map((p) => p.externalPostId))
        );
        const statsMap = new Map<
          string,
          { views: number; likes: number; comments: number }
        >();
        const watchMap = new Map<string, number>();

        for (let i = 0; i < videoIds.length; i += 50) {
          const batch = videoIds.slice(i, i + 50);
          const url = new URL("https://www.googleapis.com/youtube/v3/videos");
          url.searchParams.set("part", "statistics");
          url.searchParams.set("id", batch.join(","));

          const res = await fetchFn(url.toString(), {
            headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (res.status === 401) {
            const safeMsg =
              "YouTube authorization expired during metrics sync. Reconnect YouTube in Settings.";
            await markSocialAccountExpired({
              tenantId,
              platform,
              reason: safeMsg,
            });
            platformSummaries.push({
              platform,
              connected: false,
              postsSynced: 0,
              snapshotsCreated: 0,
              warning: safeMsg,
            });
            throw new Error("__ACCOUNT_EXPIRED__");
          }
          if (res.ok) {
            const data = (await res.json()) as {
              items?: Array<{
                id?: string;
                statistics?: {
                  viewCount?: string;
                  likeCount?: string;
                  commentCount?: string;
                };
              }>;
            };
            for (const item of data.items ?? []) {
              if (!item.id || !item.statistics) continue;
              statsMap.set(item.id, {
                views: clampInt(item.statistics.viewCount),
                likes: clampInt(item.statistics.likeCount),
                comments: clampInt(item.statistics.commentCount),
              });
            }
          }
        }

        // Best-effort YouTube Analytics API v2 averageViewDuration lookup
        try {
          const endDate = syncedAt.toISOString().slice(0, 10);
          const startDate = new Date(syncedAt.getTime() - 90 * 86400_000)
            .toISOString()
            .slice(0, 10);
          const analyticsUrl = new URL(
            "https://youtubeanalytics.googleapis.com/v2/reports"
          );
          analyticsUrl.searchParams.set("ids", "channel==MINE");
          analyticsUrl.searchParams.set("startDate", startDate);
          analyticsUrl.searchParams.set("endDate", endDate);
          analyticsUrl.searchParams.set("metrics", "averageViewDuration");
          analyticsUrl.searchParams.set("dimensions", "video");
          analyticsUrl.searchParams.set(
            "filters",
            `video==${videoIds.slice(0, 50).join(",")}`
          );

          const aRes = await fetchFn(analyticsUrl.toString(), {
            headers: { Authorization: `Bearer ${tokenRes.accessToken}` },
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          if (aRes.ok) {
            const aJson = (await aRes.json()) as {
              rows?: Array<[string, number]>;
            };
            for (const row of aJson.rows ?? []) {
              if (typeof row[0] === "string" && typeof row[1] === "number") {
                watchMap.set(row[0], row[1]);
              }
            }
          }
        } catch {
          // Non-fatal: averageViewDuration is optional enrichment
        }

        let created = 0;
        for (const post of platformPosts) {
          const stats = statsMap.get(post.externalPostId);
          if (!stats) continue;
          rowsToInsert.push({
            tenantId,
            scheduledPostId: post.id,
            platform,
            source: "youtube_api",
            views: stats.views,
            reach: null,
            likes: stats.likes,
            comments: stats.comments,
            shares: 0,
            saves: 0,
            avgWatchSec: clampSeconds(watchMap.get(post.externalPostId)),
            engagementRate: computeEngagementRate({
              views: stats.views,
              likes: stats.likes,
              comments: stats.comments,
            }),
            notes: "Synced via YouTube OAuth Data + Analytics API",
            capturedAt: syncedAt,
          });
          created += 1;
        }
        syncedPlatforms.push(platform);
        platformSummaries.push({
          platform,
          connected: true,
          postsSynced: created,
          snapshotsCreated: created,
        });
      } else if (platform === "instagram_reels") {
        // Meta Graph API v27 — NEVER use retired `plays` or `impressions`
        const version = getMetaGraphVersion();
        const metricList =
          "views,reach,likes,comments,shares,saves,ig_reels_avg_watch_time";
        let created = 0;
        let warning: string | undefined;

        for (const post of platformPosts) {
          const url =
            `https://graph.facebook.com/${version}/${encodeURIComponent(post.externalPostId)}/insights?` +
            new URLSearchParams({
              metric: metricList,
              access_token: tokenRes.accessToken,
            }).toString();

          const res = await fetchFn(url, {
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          const body = (await res.json().catch(() => null)) as {
            data?: Array<{ name?: string; values?: Array<{ value?: number }> }>;
            error?: { code?: number; message?: string };
          } | null;

          if (res.status === 401 || body?.error?.code === 190) {
            const safeMsg = sanitizeUpstreamError(
              body?.error?.message ||
                "Instagram authorization expired during metrics sync. Reconnect Instagram in Settings.",
              [tokenRes.accessToken]
            );
            await markSocialAccountExpired({
              tenantId,
              platform,
              reason: safeMsg,
            });
            platformSummaries.push({
              platform,
              connected: false,
              postsSynced: created,
              snapshotsCreated: created,
              warning: safeMsg,
            });
            throw new Error("__ACCOUNT_EXPIRED__");
          }

          if (!res.ok || !body?.data) {
            warning = sanitizeUpstreamError(
              body?.error?.message ||
                `Instagram insights returned HTTP ${res.status}.`,
              [tokenRes.accessToken]
            );
            continue;
          }

          const byName = new Map<string, number>();
          for (const metric of body.data) {
            if (metric.name && metric.values?.[0]?.value !== undefined) {
              byName.set(metric.name, Number(metric.values[0].value));
            }
          }

          const views = clampInt(byName.get("views") ?? 0);
          const reach = clampInt(byName.get("reach") ?? 0);
          const likes = clampInt(byName.get("likes") ?? 0);
          const comments = clampInt(byName.get("comments") ?? 0);
          const shares = clampInt(byName.get("shares") ?? 0);
          const saves = clampInt(byName.get("saves") ?? 0);
          const rawWatchMs = byName.get("ig_reels_avg_watch_time");
          const avgWatchSec =
            typeof rawWatchMs === "number" && Number.isFinite(rawWatchMs)
              ? clampSeconds(rawWatchMs > 1000 ? rawWatchMs / 1000 : rawWatchMs)
              : null;

          rowsToInsert.push({
            tenantId,
            scheduledPostId: post.id,
            platform,
            source: "instagram_api",
            views,
            reach,
            likes,
            comments,
            shares,
            saves,
            avgWatchSec,
            engagementRate: computeEngagementRate({
              views,
              likes,
              comments,
              shares,
              saves,
            }),
            notes: "Synced via Instagram Graph API v27 Reels Insights",
            capturedAt: syncedAt,
          });
          created += 1;
        }

        syncedPlatforms.push(platform);
        platformSummaries.push({
          platform,
          connected: true,
          postsSynced: created,
          snapshotsCreated: created,
          ...(warning ? { warning } : {}),
        });
      } else {
        // TikTok Display API /v2/video/list/
        const res = await fetchFn(
          "https://open.tiktokapis.com/v2/video/list/?fields=id,view_count,like_count,comment_count,share_count",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tokenRes.accessToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ max_count: 20 }),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          }
        );

        const body = (await res.json().catch(() => null)) as {
          data?: {
            videos?: Array<{
              id?: string;
              view_count?: number;
              like_count?: number;
              comment_count?: number;
              share_count?: number;
            }>;
          };
          error?: { code?: string; message?: string };
        } | null;

        if (
          res.status === 401 ||
          body?.error?.code === "access_token_invalid"
        ) {
          const safeMsg = sanitizeUpstreamError(
            body?.error?.message ||
              "TikTok authorization expired during metrics sync. Reconnect TikTok in Settings.",
            [tokenRes.accessToken]
          );
          await markSocialAccountExpired({
            tenantId,
            platform,
            reason: safeMsg,
          });
          platformSummaries.push({
            platform,
            connected: false,
            postsSynced: 0,
            snapshotsCreated: 0,
            warning: safeMsg,
          });
          throw new Error("__ACCOUNT_EXPIRED__");
        }

        const videoById = new Map<
          string,
          { views: number; likes: number; comments: number; shares: number }
        >();
        for (const video of body?.data?.videos ?? []) {
          if (!video.id) continue;
          videoById.set(video.id, {
            views: clampInt(video.view_count),
            likes: clampInt(video.like_count),
            comments: clampInt(video.comment_count),
            shares: clampInt(video.share_count),
          });
        }

        let created = 0;
        for (const post of platformPosts) {
          const stats = videoById.get(post.externalPostId);
          if (!stats) continue;
          rowsToInsert.push({
            tenantId,
            scheduledPostId: post.id,
            platform,
            source: "tiktok_api",
            views: stats.views,
            reach: null,
            likes: stats.likes,
            comments: stats.comments,
            shares: stats.shares,
            saves: 0,
            avgWatchSec: null,
            engagementRate: computeEngagementRate({
              views: stats.views,
              likes: stats.likes,
              comments: stats.comments,
              shares: stats.shares,
            }),
            notes: "Synced via TikTok Display API v2",
            capturedAt: syncedAt,
          });
          created += 1;
        }

        syncedPlatforms.push(platform);
        platformSummaries.push({
          platform,
          connected: true,
          postsSynced: created,
          snapshotsCreated: created,
        });
      }
    } catch (err) {
      if (err instanceof Error && err.message === "__ACCOUNT_EXPIRED__") {
        // Already marked expired and pushed summary; continue syncing other platforms cleanly
        continue;
      }
      platformSummaries.push({
        platform,
        connected: true,
        postsSynced: 0,
        snapshotsCreated: 0,
        warning: sanitizeUpstreamError(
          err instanceof Error ? err.message : `Failed to sync ${platform}.`,
          [tokenRes.accessToken]
        ),
      });
    }
  }

  let hashtagsUpdated = 0;

  // Short write tx to batch insert snapshots, update lastSyncedAt, and recompute hashtag engagement
  await withTenantRls(tenantId, async (tx) => {
    if (rowsToInsert.length > 0) {
      await tx.postMetricSnapshot.createMany({ data: rowsToInsert });
      const updated = await recomputeHashtagEngagementInTx(tx, tenantId);
      hashtagsUpdated = typeof updated === "number" ? updated : 0;
    }

    if (syncedPlatforms.length > 0) {
      await tx.socialAccountConnection.updateMany({
        where: {
          tenantId,
          platform: { in: syncedPlatforms },
          status: "connected",
        },
        data: { lastSyncedAt: syncedAt },
      });
    }
  });

  if (rowsToInsert.length > 0) {
    await publishSmmEvent({
      tenantId,
      eventType: "smm.metrics.synced.v1",
      payload: {
        source: "connected_platforms",
        totalSnapshotsCreated: rowsToInsert.length,
        platforms: platformSummaries.map((p) => ({
          platform: p.platform,
          snapshotsCreated: p.snapshotsCreated,
        })),
      },
    });
  }

  return {
    syncedAt: syncedAt.toISOString(),
    totalSnapshotsCreated: rowsToInsert.length,
    platforms: platformSummaries,
    hashtagsUpdated,
  };
}
