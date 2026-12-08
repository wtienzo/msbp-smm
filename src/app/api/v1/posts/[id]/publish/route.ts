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
import { resolveMediaAssetPublicUrl } from "@/lib/smm/media-storage";
import {
  SMM_PLATFORMS,
  type SmmPlatform,
  validatePlatformHashtags,
} from "@/lib/smm/post-studio";
import {
  extractYouTubeVideoId,
  validateExternalMediaUrl,
} from "@/lib/smm/video-specs";

const publishPostSchema = z.object({
  externalPostUrl: z
    .string()
    .trim()
    .min(1, "externalPostUrl is required")
    .max(2048),
  externalPostId: z.string().trim().min(1).max(120).optional(),
  publishedAt: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: "publishedAt must be a valid ISO-8601 date-time string",
    })
    .optional(),
});

class PublishDomainError extends Error {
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

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/posts/${id}/publish`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = publishPostSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Publish Payload",
      detail: "Provide a valid HTTPS externalPostUrl to mark this post published.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const urlCheck = validateExternalMediaUrl(parsed.data.externalPostUrl);
  if (!urlCheck.ok) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Unsafe or Invalid Published Post URL",
      detail: urlCheck.reason,
      instance,
      validationErrors: [{ field: "externalPostUrl", reason: urlCheck.reason }],
    });
  }

  const publishedAtDate = parsed.data.publishedAt
    ? new Date(parsed.data.publishedAt)
    : new Date();

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const updated = await withTenantRls(auth.tenantId, async (tx) => {
          const existing = await tx.scheduledPost.findFirst({
            where: { id, tenantId: auth.tenantId },
            select: {
              id: true,
              platform: true,
              status: true,
              externalPostId: true,
            },
          });

          if (!existing) {
            throw new PublishDomainError(
              404,
              "ERR-4040",
              "Scheduled Post Not Found",
              "The specified scheduled post does not exist in this workspace."
            );
          }

          if (existing.status === "archived") {
            throw new PublishDomainError(
              409,
              "ERR-4091",
              "Post Archived",
              "Archived posts cannot be marked as published."
            );
          }

          const extractedYouTubeId =
            existing.platform === "youtube_shorts"
              ? extractYouTubeVideoId(urlCheck.normalizedUrl)
              : null;

          const resolvedExternalPostId =
            parsed.data.externalPostId ??
            extractedYouTubeId ??
            existing.externalPostId ??
            null;

          const post = await tx.scheduledPost.update({
            where: { id: existing.id },
            data: {
              status: "published",
              publishedAt: publishedAtDate,
              externalPostUrl: urlCheck.normalizedUrl,
              externalPostId: resolvedExternalPostId,
              lastError: null,
            },
            include: {
              campaign: {
                select: { id: true, name: true, utmCampaign: true, goal: true },
              },
              mediaAsset: true,
              _count: {
                select: { metricSnapshots: true },
              },
            },
          });

          // Emit smm.post.published.v1 inside the active write transaction
          await publishSmmEvent({
            tenantId: auth.tenantId,
            eventType: "smm.post.published.v1",
            payload: {
              scheduledPostId: post.id,
              campaignId: post.campaignId,
              platform: post.platform,
              externalPostId: post.externalPostId,
              externalPostUrl: post.externalPostUrl,
              publishedAt: post.publishedAt?.toISOString() ?? null,
            },
          });

          return post;
        });

        const platform = (
          (SMM_PLATFORMS as readonly string[]).includes(updated.platform)
            ? updated.platform
            : "youtube_shorts"
        ) as SmmPlatform;
        const hashtags = safeJsonParse<string[]>(updated.hashtagsJson, []);
        const resolvedMediaPublicUrl = updated.mediaAsset
          ? await resolveMediaAssetPublicUrl(updated.mediaAsset)
          : null;

        return {
          status: 200,
          body: {
            post: {
              id: updated.id,
              tenantId: updated.tenantId,
              campaignId: updated.campaignId,
              campaign: updated.campaign,
              recommendationId: updated.recommendationId,
              mediaAssetId: updated.mediaAssetId,
              mediaAsset: updated.mediaAsset
                ? {
                    id: updated.mediaAsset.id,
                    publicUrl:
                      resolvedMediaPublicUrl ?? updated.mediaAsset.publicUrl,
                    fileName: updated.mediaAsset.fileName,
                    storageProvider: updated.mediaAsset.storageProvider,
                    aspectRatio: updated.mediaAsset.aspectRatio,
                    specCheckMode: updated.mediaAsset.specCheckMode,
                    specWarnings: safeJsonParse<string[]>(
                      updated.mediaAsset.specWarningsJson,
                      []
                    ),
                  }
                : null,
              platform,
              publishMode: updated.publishMode,
              status: updated.status,
              scheduledFor: updated.scheduledFor,
              publishedAt: updated.publishedAt,
              title: updated.title,
              caption: updated.caption,
              hashtags,
              hashtagValidation: validatePlatformHashtags(platform, hashtags),
              cta: updated.cta,
              externalPostId: updated.externalPostId,
              externalPostUrl: updated.externalPostUrl,
              lastError: updated.lastError,
              createdAt: updated.createdAt,
              updatedAt: updated.updatedAt,
              metricSnapshotCount: updated._count.metricSnapshots,
            },
          },
        };
      },
      parsed.data
    );
  } catch (error) {
    if (error instanceof PublishDomainError) {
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
      title: "Publish Transition Failed",
      detail: "Unable to mark this post as published right now.",
      instance,
    });
  }
}
