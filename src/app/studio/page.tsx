import type { Metadata } from "next";
import { withTenantRls } from "@/lib/prisma";
import { getAiProviderStatus } from "@/lib/smm/gemini";
import {
  getWorkspaceAiQuotaStatus,
  serializeRecommendation,
} from "@/lib/smm/post-studio";
import { getWorkspaceContext } from "@/lib/smm/workspace-context";
import {
  AiStudioWorkspace,
  type StudioBriefItem,
  type StudioCampaignOption,
  type StudioHashtagOption,
  type StudioTrendOption,
} from "@/components/studio/AiStudioWorkspace";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "AI Post Studio",
  description:
    "Generate vertical 9:16 video briefs with 0-3s hooks, beat-by-beat scripts, 2026 platform hashtag guardrails, and Higgsfield scene prompts.",
};

interface StudioPageProps {
  searchParams: Promise<{
    trendId?: string;
    hashtagId?: string;
    cluster?: string;
    campaignId?: string;
  }>;
}

function getCurrentNowIso(): string {
  return new Date().toISOString();
}

export default async function StudioPage({ searchParams }: StudioPageProps) {
  const [context, params] = await Promise.all([
    getWorkspaceContext(),
    searchParams,
  ]);

  const [{ recommendations, campaigns, trends, hashtags }, aiQuota] =
    await Promise.all([
      withTenantRls(context.tenantId, async (tx) => {
        const [recRows, campaignRows, trendRows, hashtagRows] =
          await Promise.all([
            tx.postRecommendation.findMany({
              where: { tenantId: context.tenantId },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }],
              take: 50,
              include: {
                campaign: {
                  select: { id: true, name: true, utmCampaign: true },
                },
                trendSignal: {
                  select: {
                    id: true,
                    title: true,
                    source: true,
                    velocityScore: true,
                  },
                },
                trackedHashtag: {
                  select: { id: true, tag: true, velocityScore: true },
                },
                _count: {
                  select: { scheduledPosts: true },
                },
              },
            }),
            tx.campaign.findMany({
              where: { tenantId: context.tenantId },
              orderBy: [{ createdAt: "desc" }],
              take: 100,
              select: {
                id: true,
                name: true,
                utmCampaign: true,
                status: true,
              },
            }),
            tx.trendSignal.findMany({
              where: { tenantId: context.tenantId, status: "active" },
              orderBy: [{ velocityScore: "desc" }, { observedAt: "desc" }],
              take: 50,
              select: {
                id: true,
                title: true,
                source: true,
                velocityScore: true,
              },
            }),
            tx.trackedHashtag.findMany({
              where: { tenantId: context.tenantId, status: "active" },
              orderBy: [{ velocityScore: "desc" }, { momentumDeltaPct: "desc" }],
              take: 50,
              select: {
                id: true,
                tag: true,
                velocityScore: true,
              },
            }),
          ]);

        const serializedRecs: StudioBriefItem[] = recRows.map((row) => {
          const s = serializeRecommendation(row);
          return {
            id: s.id,
            campaignId: s.campaignId,
            campaign: s.campaign ?? null,
            trendSignalId: s.trendSignalId,
            trendSignal: s.trendSignal ?? null,
            trackedHashtagId: s.trackedHashtagId,
            trackedHashtag: s.trackedHashtag ?? null,
            platform: s.platform,
            title: s.title,
            hook: s.hook,
            scriptBeats: s.scriptBeats,
            caption: s.caption,
            hashtags: s.hashtags,
            hashtagValidation: s.hashtagValidation,
            cta: s.cta,
            estimatedDurationSec: s.estimatedDurationSec,
            suggestedPostTime: s.suggestedPostTime,
            higgsfieldPrompt: s.higgsfieldPrompt,
            confidenceScore: s.confidenceScore,
            aiModel: s.aiModel,
            status: s.status,
            reviewedAt: s.reviewedAt ? s.reviewedAt.toISOString() : null,
            createdAt: s.createdAt.toISOString(),
            scheduledPostCount: s.scheduledPostCount ?? 0,
          };
        });

        return {
          recommendations: serializedRecs,
          campaigns: campaignRows as StudioCampaignOption[],
          trends: trendRows as StudioTrendOption[],
          hashtags: hashtagRows as StudioHashtagOption[],
        };
      }),
      getWorkspaceAiQuotaStatus(context.tenantId),
    ]);

  const rawTrendId = typeof params.trendId === "string" ? params.trendId.trim() : "";
  const rawHashtagId =
    typeof params.hashtagId === "string" ? params.hashtagId.trim() : "";
  const rawCampaignId =
    typeof params.campaignId === "string" ? params.campaignId.trim() : "";
  const rawCluster = typeof params.cluster === "string" ? params.cluster : "";

  const clusterHashtags = rawCluster
    .split(",")
    .map((tag) => tag.trim().replace(/^#+/, "").toLowerCase())
    .filter((tag) => /^[a-z0-9]{1,50}$/.test(tag))
    .slice(0, 10);

  return (
    <AiStudioWorkspace
      key={context.workspace.id}
      currentUser={{
        id: context.user.id,
        name: context.user.name,
        role: context.user.role,
      }}
      workspace={{
        id: context.workspace.id,
        name: context.workspace.name,
        brandVoice: context.workspace.brandVoice,
        timezone: context.workspace.timezone,
      }}
      initialRecommendations={recommendations}
      initialCampaigns={campaigns}
      initialTrends={trends}
      initialHashtags={hashtags}
      initialAiProvider={getAiProviderStatus()}
      initialAiQuota={aiQuota}
      initialSeed={{
        trendId: trends.some((t) => t.id === rawTrendId) ? rawTrendId : "",
        hashtagId: hashtags.some((h) => h.id === rawHashtagId)
          ? rawHashtagId
          : "",
        campaignId: campaigns.some((c) => c.id === rawCampaignId)
          ? rawCampaignId
          : "",
        clusterHashtags,
      }}
      initialNowIso={getCurrentNowIso()}
    />
  );
}
