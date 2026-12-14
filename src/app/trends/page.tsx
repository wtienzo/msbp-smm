import type { Metadata } from "next";
import { withTenantRls } from "@/lib/prisma";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import { getHashtagGraph } from "@/lib/smm/hashtag-graph";
import { listWorkspaceSocialAccounts } from "@/lib/smm/social/oauth-providers";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import { TrendRadarWorkspace } from "@/components/trends/TrendRadarWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Trend & Hashtag Radar",
  description:
    "Explore rising short-form trends, category signals, and the interactive 3D hashtag co-occurrence tag cloud sphere.",
};

export default async function TrendsPage() {
  const context = await getWorkspaceContext();

  const [{ categories, trends, hashtags, lastSyncAt }, graph, socialAccounts] =
    await Promise.all([
      withTenantRls(context.tenantId, async (tx) => {
        const [
          trendCategories,
          trendSignals,
          trackedHashtags,
          latestFeedSync,
        ] = await Promise.all([
          tx.trendCategory.findMany({
            where: { tenantId: context.tenantId, isActive: true },
            orderBy: [{ createdAt: "asc" }],
            include: {
              _count: {
                select: {
                  trendSignals: true,
                  trackedHashtags: true,
                },
              },
            },
          }),
          tx.trendSignal.findMany({
            where: { tenantId: context.tenantId },
            orderBy: [
              { velocityScore: "desc" },
              { observedAt: "desc" },
              { id: "desc" },
            ],
            take: 100,
            include: {
              category: {
                select: { id: true, slug: true, name: true },
              },
            },
          }),
          tx.trackedHashtag.findMany({
            where: { tenantId: context.tenantId },
            orderBy: [
              { velocityScore: "desc" },
              { momentumDeltaPct: "desc" },
              { id: "desc" },
            ],
            take: 100,
            include: {
              category: {
                select: { id: true, slug: true, name: true },
              },
              _count: {
                select: {
                  coOccurrencesA: true,
                  coOccurrencesB: true,
                },
              },
            },
          }),
          tx.trendSignal.findFirst({
            where: { tenantId: context.tenantId },
            orderBy: { observedAt: "desc" },
            select: { observedAt: true },
          }),
        ]);

        return {
          categories: trendCategories.map((c) => ({
            id: c.id,
            slug: c.slug,
            name: c.name,
            description: c.description,
            keywords: safeJsonParse<string[]>(c.keywordsJson, []),
            youtubeCategoryId: c.youtubeCategoryId,
            subreddits: safeJsonParse<string[]>(c.subredditsJson, []),
            isActive: c.isActive,
            signalCount: c._count.trendSignals,
            hashtagCount: c._count.trackedHashtags,
          })),
          trends: trendSignals.map((t) => ({
            id: t.id,
            categoryId: t.categoryId,
            category: t.category ?? null,
            scope: t.scope,
            source: t.source,
            externalId: t.externalId,
            title: t.title,
            summary: t.summary,
            sourceUrl: t.sourceUrl,
            regionCode: t.regionCode,
            velocityScore: t.velocityScore,
            relevanceScore: t.relevanceScore,
            tags: safeJsonParse<string[]>(t.tagsJson, []),
            status: t.status,
            observedAt: t.observedAt.toISOString(),
            createdAt: t.createdAt.toISOString(),
          })),
          hashtags: trackedHashtags.map((h) => ({
            id: h.id,
            categoryId: h.categoryId,
            category: h.category ?? null,
            tag: h.tag,
            origin: h.origin,
            platforms: safeJsonParse<string[]>(h.platformsJson, []),
            velocityScore: h.velocityScore,
            momentumDeltaPct: h.momentumDeltaPct,
            mentionCount7d: h.mentionCount7d,
            workspaceAvgEngagementRate: h.workspaceAvgEngagementRate,
            status: h.status,
            lastCheckedAt: h.lastCheckedAt
              ? h.lastCheckedAt.toISOString()
              : null,
            notes: h.notes,
            createdAt: h.createdAt.toISOString(),
            connectionCount:
              h._count.coOccurrencesA + h._count.coOccurrencesB,
          })),
          lastSyncAt: latestFeedSync
            ? latestFeedSync.observedAt.toISOString()
            : null,
        };
      }),
      getHashtagGraph(context.tenantId),
      listWorkspaceSocialAccounts(context.tenantId),
    ]);

  const igAccount = socialAccounts.find((a) => a.platform === "instagram_reels");
  const instagramHashtagStatus =
    igAccount && igAccount.status === "connected"
      ? {
          connected: true,
          handle: igAccount.accountHandle,
          used7d: igAccount.igHashtagBudget?.used7d ?? 0,
          limit7d: igAccount.igHashtagBudget?.limit7d ?? 30,
        }
      : null;

  return (
    <TrendRadarWorkspace
      key={context.workspace.id}
      currentUser={context.user}
      workspace={{
        id: context.workspace.id,
        name: context.workspace.name,
        timezone: context.workspace.timezone,
      }}
      initialCategories={categories}
      initialTrends={trends}
      initialHashtags={hashtags}
      initialGraph={graph}
      initialLastSyncAt={lastSyncAt}
      instagramHashtagStatus={instagramHashtagStatus}
    />
  );
}
