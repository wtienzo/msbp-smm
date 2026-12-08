import type { Metadata } from "next";
import { withTenantRls } from "@/lib/prisma";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import {
  CampaignsWorkspace,
  type CampaignItem,
  type CampaignCategoryOption,
} from "@/components/campaigns/CampaignsWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Campaigns",
  description:
    "Organize short-form vertical video initiatives, deterministic UTM attribution links, and Brief-to-Published funnel progress.",
};

export default async function CampaignsPage() {
  const context = await getWorkspaceContext();

  const { campaigns, categories } = await withTenantRls(
    context.tenantId,
    async (tx) => {
      const [campaignRows, publishedGroups, categoryRows] = await Promise.all([
        tx.campaign.findMany({
          where: { tenantId: context.tenantId },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 100,
          include: {
            category: { select: { id: true, slug: true, name: true } },
            _count: {
              select: {
                recommendations: true,
                scheduledPosts: true,
              },
            },
          },
        }),
        tx.scheduledPost.groupBy({
          by: ["campaignId"],
          where: {
            tenantId: context.tenantId,
            status: "published",
            campaignId: { not: null },
          },
          _count: { _all: true },
        }),
        tx.trendCategory.findMany({
          where: { tenantId: context.tenantId, isActive: true },
          orderBy: [{ name: "asc" }],
          select: { id: true, slug: true, name: true },
        }),
      ]);

      const publishedMap = new Map<string, number>();
      for (const group of publishedGroups) {
        if (group.campaignId) {
          publishedMap.set(group.campaignId, group._count._all);
        }
      }

      const serializedCampaigns: CampaignItem[] = campaignRows.map((row) => ({
        id: row.id,
        name: row.name,
        goal: row.goal,
        description: row.description,
        categoryId: row.categoryId,
        category: row.category ?? null,
        targetPlatforms: safeJsonParse<SmmPlatform[]>(row.targetPlatformsJson, [
          ...SMM_PLATFORMS,
        ]),
        utmCampaign: row.utmCampaign,
        status: row.status,
        startDate: row.startDate ? row.startDate.toISOString() : null,
        endDate: row.endDate ? row.endDate.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
        recommendationCount: row._count.recommendations,
        scheduledPostCount: row._count.scheduledPosts,
        publishedPostCount: publishedMap.get(row.id) ?? 0,
      }));

      const serializedCategories: CampaignCategoryOption[] = categoryRows;

      return {
        campaigns: serializedCampaigns,
        categories: serializedCategories,
      };
    }
  );

  return (
    <CampaignsWorkspace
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
      initialCampaigns={campaigns}
      initialCategories={categories}
    />
  );
}
