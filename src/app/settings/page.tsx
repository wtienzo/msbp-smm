import type { Metadata } from "next";
import { withTenantRls } from "@/lib/prisma";
import { isYouTubeSyncConfigured } from "@/lib/smm/analytics";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import { getAiProviderStatus } from "@/lib/smm/gemini";
import { getMediaStorageStatus } from "@/lib/smm/media-storage";
import { listWorkspaceSocialAccounts } from "@/lib/smm/social/oauth-providers";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import { SettingsWorkspace } from "@/components/settings/SettingsWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Workspace Settings",
  description:
    "Configure brand profile, multi-workspace isolation, team RBAC, trend categories, and platform integrations.",
};

export default async function SettingsPage() {
  const context = await getWorkspaceContext();
  const isAdmin = context.user.role === "workspace_admin";

  const [{ users, categories }, socialAccounts] = await Promise.all([
    withTenantRls(context.tenantId, async (tx) => {
      const [workspaceUsers, trendCategories] = await Promise.all([
        isAdmin
          ? tx.workspaceUser.findMany({
              where: { tenantId: context.tenantId },
              orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
              select: {
                id: true,
                email: true,
                firstName: true,
                lastName: true,
                roleName: true,
                isActive: true,
                createdAt: true,
              },
            })
          : Promise.resolve([]),
        tx.trendCategory.findMany({
          where: { tenantId: context.tenantId },
          orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
          include: {
            _count: {
              select: {
                trendSignals: true,
                trackedHashtags: true,
              },
            },
          },
        }),
      ]);

      return {
        users: workspaceUsers.map((u) => ({
          id: u.id,
          email: u.email,
          firstName: u.firstName,
          lastName: u.lastName,
          roleName: u.roleName,
          isActive: u.isActive,
          createdAt: u.createdAt.toISOString(),
        })),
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
      };
    }),
    listWorkspaceSocialAccounts(context.tenantId),
  ]);

  const integrations = {
    aiProvider: getAiProviderStatus(),
    mediaStorage: getMediaStorageStatus(),
    youtubeApiConfigured: isYouTubeSyncConfigured(),
  };

  return (
    <SettingsWorkspace
      key={context.workspace.id}
      currentUser={context.user}
      workspace={context.workspace}
      initialWorkspaces={context.workspaces}
      initialUsers={users}
      initialCategories={categories}
      initialSocialAccounts={socialAccounts}
      integrations={integrations}
    />
  );
}
