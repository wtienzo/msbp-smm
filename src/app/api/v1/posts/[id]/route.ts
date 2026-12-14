import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson, safeJsonParse } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import { resolveMediaAssetPublicUrl } from "@/lib/smm/media-storage";
import {
  SMM_PLATFORMS,
  type SmmPlatform,
  validatePlatformHashtags,
} from "@/lib/smm/post-studio";
import { evaluateMediaForDirectPublish } from "@/lib/smm/social/media-gate";

const EDITABLE_POST_STATUSES = [
  "draft",
  "ready",
  "scheduled",
  "failed",
  "archived",
] as const;

const PUBLISH_MODES = ["assisted_manual", "api_direct"] as const;

const platformOptionsSchema = z
  .object({
    privacyStatus: z.enum(["private", "unlisted", "public"]).optional(),
    tiktokPrivacyLevel: z
      .enum([
        "SELF_ONLY",
        "MUTUAL_FOLLOW_FRIENDS",
        "FOLLOWER_OF_CREATOR",
        "PUBLIC_TO_EVERYONE",
      ])
      .optional(),
    allowComment: z.boolean().optional(),
    allowDuet: z.boolean().optional(),
    allowStitch: z.boolean().optional(),
  })
  .optional();

const updatePostSchema = z
  .object({
    platform: z.enum(SMM_PLATFORMS).optional(),
    title: z.string().trim().min(2).max(200).optional(),
    caption: z.string().trim().max(2200).optional(),
    hashtags: z.array(z.string().trim().max(60)).max(20).optional(),
    cta: z.string().trim().max(300).optional(),
    scheduledFor: z
      .string()
      .trim()
      .refine((value) => !Number.isNaN(Date.parse(value)), {
        message: "scheduledFor must be a valid ISO-8601 date-time string",
      })
      .optional(),
    status: z.enum(EDITABLE_POST_STATUSES).optional(),
    publishMode: z.enum(PUBLISH_MODES).optional(),
    platformOptions: platformOptionsSchema,
    campaignId: z.string().trim().min(1).nullable().optional(),
    mediaAssetId: z.string().trim().min(1).nullable().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update.",
  });

const postInclude = {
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
} as const;

function normalizePlatform(value: string): SmmPlatform {
  return (SMM_PLATFORMS as readonly string[]).includes(value)
    ? (value as SmmPlatform)
    : "youtube_shorts";
}

function buildPublishKit(params: {
  platform: SmmPlatform;
  caption: string;
  hashtags: string[];
  cta: string;
  utmCampaign: string | null;
}) {
  const formattedTags = params.hashtags
    .map((t) => `#${t.replace(/^#+/, "")}`)
    .join(" ");
  const copyBlocks = [params.caption, params.cta, formattedTags]
    .map((s) => s.trim())
    .filter(Boolean);

  const platformUploadUrl: Record<SmmPlatform, string> = {
    youtube_shorts: "https://studio.youtube.com",
    tiktok: "https://www.tiktok.com/creator-center/upload",
    instagram_reels: "https://www.instagram.com/",
  };

  return {
    copyReadyCaption: copyBlocks.join("\n\n"),
    formattedHashtags: formattedTags,
    platformUploadUrl: platformUploadUrl[params.platform],
    utmCampaign: params.utmCampaign,
  };
}

async function serializePost(row: {
  id: string;
  tenantId: string;
  campaignId: string | null;
  campaign?: {
    id: string;
    name: string;
    utmCampaign: string;
    goal: string;
  } | null;
  recommendationId: string | null;
  recommendation?: {
    id: string;
    title: string;
    hook: string;
    status: string;
  } | null;
  mediaAssetId: string | null;
  mediaAsset?: {
    id: string;
    source: string;
    storageProvider: string;
    storageKey: string;
    publicUrl: string;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number | null;
    durationSec: number | null;
    width: number | null;
    height: number | null;
    aspectRatio: string;
    specCheckMode: string;
    specWarningsJson: string;
    createdAt: Date;
  } | null;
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
  platformJobId: string | null;
  publishAttempts: number;
  nextRetryAt: Date | null;
  publishedCapability: string | null;
  platformOptionsJson: string;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: { metricSnapshots: number };
}) {
  const platform = normalizePlatform(row.platform);
  const hashtags = safeJsonParse<string[]>(row.hashtagsJson, []);
  const platformOptions = safeJsonParse<Record<string, unknown>>(
    row.platformOptionsJson,
    {}
  );
  const hashtagValidation = validatePlatformHashtags(platform, hashtags);
  const publishKit = buildPublishKit({
    platform,
    caption: row.caption,
    hashtags,
    cta: row.cta,
    utmCampaign: row.campaign?.utmCampaign ?? null,
  });
  const resolvedMediaPublicUrl = row.mediaAsset
    ? await resolveMediaAssetPublicUrl(row.mediaAsset)
    : null;

  return {
    post: {
      id: row.id,
      tenantId: row.tenantId,
      campaignId: row.campaignId,
      ...(row.campaign !== undefined ? { campaign: row.campaign } : {}),
      recommendationId: row.recommendationId,
      ...(row.recommendation !== undefined
        ? { recommendation: row.recommendation }
        : {}),
      mediaAssetId: row.mediaAssetId,
      ...(row.mediaAsset !== undefined
        ? {
            mediaAsset: row.mediaAsset
              ? {
                  id: row.mediaAsset.id,
                  source: row.mediaAsset.source,
                  storageProvider: row.mediaAsset.storageProvider,
                  storageKey: row.mediaAsset.storageKey,
                  publicUrl: resolvedMediaPublicUrl ?? row.mediaAsset.publicUrl,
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
                  createdAt: row.mediaAsset.createdAt,
                }
              : null,
          }
        : {}),
      platform,
      publishMode: row.publishMode,
      status: row.status,
      scheduledFor: row.scheduledFor,
      publishedAt: row.publishedAt,
      title: row.title,
      caption: row.caption,
      hashtags,
      hashtagValidation,
      cta: row.cta,
      externalPostId: row.externalPostId,
      externalPostUrl: row.externalPostUrl,
      platformJobId: row.platformJobId,
      publishAttempts: row.publishAttempts,
      nextRetryAt: row.nextRetryAt,
      publishedCapability: row.publishedCapability,
      platformOptions,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      ...(row._count
        ? { metricSnapshotCount: row._count.metricSnapshots }
        : {}),
    },
    hashtagValidation,
    publishKit,
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/posts/${id}`;

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  try {
    const row = await withTenantRls(auth.tenantId, (tx) =>
      tx.scheduledPost.findFirst({
        where: { id, tenantId: auth.tenantId },
        include: postInclude,
      })
    );

    if (!row) {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Scheduled Post Not Found",
        detail: "The specified scheduled post does not exist in this workspace.",
        instance,
      });
    }

    return NextResponse.json(await serializePost(row), {
      headers: { "X-Tenant-ID": auth.tenantId },
    });
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Scheduled Post Fetch Failed",
      detail: "Unable to load the scheduled post right now.",
      instance,
    });
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/posts/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updatePostSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Post Update",
      detail: "Check the scheduled post fields and try again.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const data = parsed.data;

  const outcome = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.scheduledPost.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: {
        id: true,
        platform: true,
        status: true,
        publishMode: true,
        mediaAssetId: true,
        publishedCapability: true,
      },
    });

    if (!existing) {
      return { kind: "not_found" as const };
    }

    if (data.campaignId) {
      const campaign = await tx.campaign.findFirst({
        where: { id: data.campaignId, tenantId: auth.tenantId },
        select: { id: true },
      });
      if (!campaign) {
        return { kind: "invalid_campaign" as const };
      }
    }

    const effectiveMediaId =
      data.mediaAssetId !== undefined ? data.mediaAssetId : existing.mediaAssetId;
    const effectivePublishMode = data.publishMode ?? existing.publishMode;

    if (effectiveMediaId) {
      const media = await tx.mediaAsset.findFirst({
        where: { id: effectiveMediaId, tenantId: auth.tenantId },
      });
      if (!media) {
        return { kind: "invalid_media" as const };
      }
      if (effectivePublishMode === "api_direct") {
        const gate = await evaluateMediaForDirectPublish(media);
        if (!gate.ok) {
          return { kind: "media_gate_failed" as const, reason: gate.reason };
        }
      }
    }

    const effectivePlatform = normalizePlatform(
      data.platform ?? existing.platform
    );

    const updateData: Record<string, unknown> = {};
    if (data.platform !== undefined) updateData.platform = data.platform;
    if (data.title !== undefined) updateData.title = data.title;
    if (data.caption !== undefined) updateData.caption = data.caption;
    if (data.cta !== undefined) updateData.cta = data.cta;
    if (data.publishMode !== undefined) {
      updateData.publishMode = data.publishMode;
    }
    if (data.platformOptions !== undefined) {
      updateData.platformOptionsJson = JSON.stringify(data.platformOptions);
    }
    if (data.campaignId !== undefined) updateData.campaignId = data.campaignId;
    if (data.mediaAssetId !== undefined) {
      updateData.mediaAssetId = data.mediaAssetId;
    }
    if (data.scheduledFor !== undefined) {
      updateData.scheduledFor = new Date(data.scheduledFor);
    }
    if (data.status !== undefined) {
      updateData.status = data.status;
      // Reset retry / inbox_draft tracking when user explicitly reschedules from failed or inbox_draft
      if (
        data.status === "scheduled" &&
        (existing.status === "failed" ||
          existing.publishedCapability === "inbox_draft")
      ) {
        updateData.publishAttempts = 0;
        updateData.nextRetryAt = null;
        updateData.lastError = null;
        updateData.platformJobId = null;
        updateData.publishedCapability = null;
      }
    }
    if (data.hashtags !== undefined) {
      const validation = validatePlatformHashtags(
        effectivePlatform,
        data.hashtags
      );
      const formatted = validation.normalized.map((tag) =>
        effectivePlatform === "youtube_shorts" && tag === "shorts"
          ? "Shorts"
          : tag
      );
      updateData.hashtagsJson = JSON.stringify(formatted);
    }

    const updated = await tx.scheduledPost.update({
      where: { id: existing.id },
      data: updateData,
      include: postInclude,
    });

    if (
      data.status === "scheduled" &&
      existing.status !== "scheduled"
    ) {
      await publishSmmEvent({
        tenantId: auth.tenantId,
        eventType: "smm.post.scheduled.v1",
        payload: {
          scheduledPostId: updated.id,
          campaignId: updated.campaignId,
          platform: updated.platform,
          status: updated.status,
          scheduledFor: updated.scheduledFor.toISOString(),
        },
      });
    }

    return { kind: "updated" as const, post: updated };
  });

  if (outcome.kind === "not_found") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Scheduled Post Not Found",
      detail: "The specified scheduled post does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "invalid_campaign") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Campaign Not Found",
      detail: "The specified campaign does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "invalid_media") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Media Asset Not Found",
      detail: "The specified media asset does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "media_gate_failed") {
    return problemJson({
      status: 422,
      code: "ERR-4221",
      title: "Media Not Eligible for Direct Publishing",
      detail: outcome.reason,
      instance,
    });
  }

  return NextResponse.json(await serializePost(outcome.post), {
    headers: { "X-Tenant-ID": auth.tenantId },
  });
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/posts/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const deleted = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.scheduledPost.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return false;

    await tx.scheduledPost.delete({ where: { id: existing.id } });
    return true;
  });

  if (!deleted) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Scheduled Post Not Found",
      detail: "The specified scheduled post does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { deleted: true, id },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}
