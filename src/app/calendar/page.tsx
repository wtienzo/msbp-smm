import type { Metadata } from "next";
import { withTenantRls } from "@/lib/prisma";
import { safeJsonParse } from "@/lib/smm/api-helpers";
import {
  getMediaStorageStatus,
  resolveMediaAssetPublicUrl,
} from "@/lib/smm/media-storage";
import {
  SMM_PLATFORMS,
  type SmmPlatform,
  validatePlatformHashtags,
} from "@/lib/smm/post-studio";
import { listWorkspaceSocialAccounts } from "@/lib/smm/social/oauth-providers";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import {
  CalendarWorkspace,
  type CalendarCampaignOption,
  type CalendarPostItem,
} from "@/components/calendar/CalendarWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Calendar & Publish Kit",
  description:
    "Schedule vertical video posts, attach external links or direct uploads, copy platform-safe publish kits, and record live URLs.",
};

interface CalendarPageProps {
  searchParams: Promise<{
    campaignId?: string;
    postId?: string;
  }>;
}

function normalizePlatform(value: string): SmmPlatform {
  return (SMM_PLATFORMS as readonly string[]).includes(value)
    ? (value as SmmPlatform)
    : "youtube_shorts";
}

function getCurrentNowIso(): string {
  return new Date().toISOString();
}

export default async function CalendarPage({
  searchParams,
}: CalendarPageProps) {
  const [context, params] = await Promise.all([
    getWorkspaceContext(),
    searchParams,
  ]);

  const [{ posts, campaigns }, socialAccounts] = await Promise.all([
    withTenantRls(context.tenantId, async (tx) => {
      const [postRows, campaignRows] = await Promise.all([
        tx.scheduledPost.findMany({
          where: { tenantId: context.tenantId },
          orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
          take: 150,
          include: {
            campaign: {
              select: { id: true, name: true, utmCampaign: true, goal: true },
            },
            recommendation: {
              select: { id: true, title: true, hook: true, status: true },
            },
            mediaAsset: true,
            _count: {
              select: { metricSnapshots: true },
            },
          },
        }),
        tx.campaign.findMany({
          where: { tenantId: context.tenantId },
          orderBy: [{ createdAt: "desc" }],
          take: 100,
          select: { id: true, name: true, utmCampaign: true },
        }),
      ]);

      const serializedPosts: CalendarPostItem[] = await Promise.all(
        postRows.map(async (row) => {
          const platform = normalizePlatform(row.platform);
          const hashtags = safeJsonParse<string[]>(row.hashtagsJson, []);
          const platformOptions = safeJsonParse<Record<string, unknown>>(
            row.platformOptionsJson,
            {}
          );
          const hashtagValidation = validatePlatformHashtags(
            platform,
            hashtags
          );
          const resolvedPublicUrl = row.mediaAsset
            ? await resolveMediaAssetPublicUrl(row.mediaAsset)
            : null;

          return {
            id: row.id,
            campaignId: row.campaignId,
            campaign: row.campaign ?? null,
            recommendationId: row.recommendationId,
            mediaAssetId: row.mediaAssetId,
            mediaAsset: row.mediaAsset
              ? {
                  id: row.mediaAsset.id,
                  source: row.mediaAsset.source,
                  storageProvider: row.mediaAsset.storageProvider,
                  publicUrl: resolvedPublicUrl ?? row.mediaAsset.publicUrl,
                  fileName: row.mediaAsset.fileName,
                  mimeType: row.mediaAsset.mimeType,
                  fileSizeBytes: row.mediaAsset.fileSizeBytes,
                  durationSec: row.mediaAsset.durationSec,
                  width: row.mediaAsset.width,
                  height: row.mediaAsset.height,
                  aspectRatio: row.mediaAsset.aspectRatio,
                  specCheckMode: row.mediaAsset.specCheckMode,
                  specWarnings: safeJsonParse<string[]>(
                    row.mediaAsset.specWarningsJson,
                    []
                  ),
                }
              : null,
            platform,
            publishMode: row.publishMode,
            status: row.status,
            scheduledFor: row.scheduledFor.toISOString(),
            publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
            title: row.title,
            caption: row.caption,
            hashtags,
            hashtagValidation,
            cta: row.cta,
            externalPostId: row.externalPostId,
            externalPostUrl: row.externalPostUrl,
            platformJobId: row.platformJobId,
            publishAttempts: row.publishAttempts,
            nextRetryAt: row.nextRetryAt ? row.nextRetryAt.toISOString() : null,
            publishedCapability: row.publishedCapability,
            platformOptions,
            lastError: row.lastError,
            metricSnapshotCount: row._count.metricSnapshots,
          };
        })
      );

      return {
        posts: serializedPosts,
        campaigns: campaignRows as CalendarCampaignOption[],
      };
    }),
    listWorkspaceSocialAccounts(context.tenantId),
  ]);

  const storageStatus = getMediaStorageStatus();
  const initialCampaignId =
    typeof params.campaignId === "string" &&
    campaigns.some((c) => c.id === params.campaignId)
      ? params.campaignId
      : "";
  const initialPostId =
    typeof params.postId === "string" &&
    posts.some((p) => p.id === params.postId)
      ? params.postId
      : null;

  return (
    <CalendarWorkspace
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
      initialPosts={posts}
      initialCampaigns={campaigns}
      socialAccounts={socialAccounts}
      storageStatus={{
        activeProvider: storageStatus.activeUploadProvider,
        directUploadAvailable:
          storageStatus.activeUploadProvider !== "external_only",
      }}
      initialCampaignId={initialCampaignId}
      initialPostId={initialPostId}
      initialNowIso={getCurrentNowIso()}
    />
  );
}
