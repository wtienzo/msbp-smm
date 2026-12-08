import { NextRequest } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  handleIdempotency,
  problemJson,
  safeJsonParse,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import {
  adaptHashtagsForPlatform,
  serializeRecommendation,
  SMM_PLATFORMS,
  SmmPlatform,
} from "@/lib/smm/post-studio";

const PUBLISH_MODES = ["assisted_manual", "api_direct"] as const;

const scheduleRecommendationSchema = z.object({
  scheduledFor: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: "scheduledFor must be a valid ISO-8601 date-time string",
    })
    .optional(),
  cloneToAllPlatforms: z.boolean().optional().default(false),
  platforms: z.array(z.enum(SMM_PLATFORMS)).min(1).max(3).optional(),
  mediaAssetId: z.string().trim().min(1).nullable().optional(),
  campaignId: z.string().trim().min(1).nullable().optional(),
  publishMode: z.enum(PUBLISH_MODES).optional().default("assisted_manual"),
});

class ScheduleDomainError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;

  constructor(status: number, code: string, title: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
    this.title = title;
  }
}

function serializeScheduledPost(post: {
  id: string;
  tenantId: string;
  campaignId: string | null;
  recommendationId: string | null;
  mediaAssetId: string | null;
  platform: string;
  publishMode: string;
  status: string;
  scheduledFor: Date;
  publishedAt: Date | null;
  title: string;
  caption: string;
  hashtagsJson: string;
  cta: string;
  externalPostId: string | null;
  externalPostUrl: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: post.id,
    tenantId: post.tenantId,
    campaignId: post.campaignId,
    recommendationId: post.recommendationId,
    mediaAssetId: post.mediaAssetId,
    platform: post.platform,
    publishMode: post.publishMode,
    status: post.status,
    scheduledFor: post.scheduledFor,
    publishedAt: post.publishedAt,
    title: post.title,
    caption: post.caption,
    hashtags: safeJsonParse<string[]>(post.hashtagsJson, []),
    cta: post.cta,
    externalPostId: post.externalPostId,
    externalPostUrl: post.externalPostUrl,
    lastError: post.lastError,
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
  };
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/recommendations/${id}/schedule`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const rawText = await request.text().catch(() => "");
  let rawBody: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid JSON Payload",
        detail: "Provide a valid JSON body when scheduling a recommendation.",
        instance,
      });
    }
  }

  const parsed = scheduleRecommendationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Schedule Payload",
      detail: "Check the scheduling fields and try again.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const scheduledForDate = parsed.data.scheduledFor
    ? new Date(parsed.data.scheduledFor)
    : new Date(Date.now() + 24 * 60 * 60 * 1000);

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const result = await withTenantRls(auth.tenantId, async (tx) => {
          if (parsed.data.mediaAssetId) {
            const media = await tx.mediaAsset.findFirst({
              where: {
                id: parsed.data.mediaAssetId,
                tenantId: auth.tenantId,
              },
              select: { id: true },
            });
            if (!media) {
              throw new ScheduleDomainError(
                404,
                "ERR-4040",
                "Media Asset Not Found",
                "The specified media asset does not exist in this workspace."
              );
            }
          }

          if (parsed.data.campaignId) {
            const campaign = await tx.campaign.findFirst({
              where: { id: parsed.data.campaignId, tenantId: auth.tenantId },
              select: { id: true },
            });
            if (!campaign) {
              throw new ScheduleDomainError(
                404,
                "ERR-4040",
                "Campaign Not Found",
                "The specified campaign does not exist in this workspace."
              );
            }
          }

          // Atomically claim the approved -> scheduled transition before creating
          // ScheduledPost rows so concurrent requests cannot double-schedule.
          const claimed = await tx.postRecommendation.updateMany({
            where: {
              id,
              tenantId: auth.tenantId,
              status: "approved",
            },
            data: { status: "scheduled" },
          });

          if (claimed.count === 0) {
            const existing = await tx.postRecommendation.findFirst({
              where: { id, tenantId: auth.tenantId },
              select: { id: true, status: true },
            });

            if (!existing) {
              throw new ScheduleDomainError(
                404,
                "ERR-4040",
                "Recommendation Not Found",
                "The specified post recommendation does not exist in this workspace."
              );
            }

            throw new ScheduleDomainError(
              409,
              "ERR-4091",
              "Recommendation Must Be Approved Before Scheduling",
              `Recommendation status is "${existing.status}". Approve the brief in HITL review before scheduling.`
            );
          }

          const recommendation = await tx.postRecommendation.findFirst({
            where: { id, tenantId: auth.tenantId },
          });

          if (!recommendation) {
            throw new ScheduleDomainError(
              404,
              "ERR-4040",
              "Recommendation Not Found",
              "The specified post recommendation does not exist in this workspace."
            );
          }

          const resolvedCampaignId =
            parsed.data.campaignId !== undefined
              ? parsed.data.campaignId
              : recommendation.campaignId;

          const basePlatform = (
            (SMM_PLATFORMS as readonly string[]).includes(recommendation.platform)
              ? recommendation.platform
              : "youtube_shorts"
          ) as SmmPlatform;

          const targetPlatforms: SmmPlatform[] = parsed.data.cloneToAllPlatforms
            ? [...SMM_PLATFORMS]
            : parsed.data.platforms
              ? Array.from(new Set(parsed.data.platforms))
              : [basePlatform];

          const baseHashtags = safeJsonParse<string[]>(
            recommendation.hashtagsJson,
            []
          );

          const createdPosts = [];
          for (const targetPlatform of targetPlatforms) {
            const platformHashtags = adaptHashtagsForPlatform(
              targetPlatform,
              baseHashtags
            );
            const post = await tx.scheduledPost.create({
              data: {
                tenantId: auth.tenantId,
                campaignId: resolvedCampaignId ?? null,
                recommendationId: recommendation.id,
                mediaAssetId: parsed.data.mediaAssetId ?? null,
                platform: targetPlatform,
                publishMode: parsed.data.publishMode,
                status: "scheduled",
                scheduledFor: scheduledForDate,
                title: recommendation.title,
                caption: recommendation.caption,
                hashtagsJson: JSON.stringify(platformHashtags),
                cta: recommendation.cta,
              },
            });
            createdPosts.push(post);
          }

          const updatedRecommendation = await tx.postRecommendation.findFirstOrThrow({
            where: { id: recommendation.id, tenantId: auth.tenantId },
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
          });

          return {
            recommendation: updatedRecommendation,
            scheduledPosts: createdPosts,
          };
        });

        await publishSmmEvent({
          tenantId: auth.tenantId,
          eventType: "smm.post.scheduled.v1",
          payload: {
            recommendationId: result.recommendation.id,
            scheduledPostIds: result.scheduledPosts.map((p) => p.id),
            platforms: result.scheduledPosts.map((p) => p.platform),
            cloneToAllPlatforms: parsed.data.cloneToAllPlatforms,
            scheduledFor: scheduledForDate.toISOString(),
            count: result.scheduledPosts.length,
          },
        });

        return {
          status: 201,
          body: {
            recommendation: serializeRecommendation(result.recommendation),
            scheduledPosts: result.scheduledPosts.map(serializeScheduledPost),
          },
        };
      },
      parsed.data
    );
  } catch (error) {
    if (error instanceof ScheduleDomainError) {
      return problemJson({
        status: error.status,
        code: error.code,
        title: error.title,
        detail: error.message,
        instance,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Scheduling Failed",
      detail: "Unable to schedule the approved recommendation right now.",
      instance,
    });
  }
}
