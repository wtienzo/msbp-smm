import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  higgsfieldPromptSchema,
  scriptBeatSchema,
  serializeRecommendation,
  SMM_PLATFORMS,
  SmmPlatform,
  validatePlatformHashtags,
} from "@/lib/smm/post-studio";

const HITL_ACTIONS = ["approve", "reject", "reopen"] as const;
const EDITABLE_STATUSES = ["pending_review", "approved", "rejected"] as const;

const updateRecommendationSchema = z
  .object({
    action: z.enum(HITL_ACTIONS).optional(),
    status: z.enum(EDITABLE_STATUSES).optional(),
    platform: z.enum(SMM_PLATFORMS).optional(),
    campaignId: z.string().trim().min(1).nullable().optional(),
    title: z.string().trim().min(3).max(200).optional(),
    hook: z.string().trim().min(3).max(320).optional(),
    scriptBeats: z.array(scriptBeatSchema).min(1).max(12).optional(),
    caption: z.string().trim().max(2200).optional(),
    hashtags: z.array(z.string().trim().max(60)).max(20).optional(),
    cta: z.string().trim().max(300).optional(),
    estimatedDurationSec: z.number().int().min(5).max(180).optional(),
    suggestedPostTime: z.string().trim().max(100).optional(),
    higgsfieldPrompt: higgsfieldPromptSchema.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field or HITL action to update.",
  });

const recommendationInclude = {
  campaign: {
    select: { id: true, name: true, utmCampaign: true },
  },
  trendSignal: {
    select: { id: true, title: true, source: true, velocityScore: true },
  },
  trackedHashtag: {
    select: { id: true, tag: true, velocityScore: true },
  },
  _count: {
    select: { scheduledPosts: true },
  },
} as const;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/recommendations/${id}`;

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  const row = await withTenantRls(auth.tenantId, (tx) =>
    tx.postRecommendation.findFirst({
      where: { id, tenantId: auth.tenantId },
      include: recommendationInclude,
    })
  );

  if (!row) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Recommendation Not Found",
      detail: "The specified post recommendation does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { recommendation: serializeRecommendation(row) },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/recommendations/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateRecommendationSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Recommendation Update",
      detail: "Check the recommendation fields or HITL status action and try again.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const targetStatus =
    parsed.data.action === "approve"
      ? "approved"
      : parsed.data.action === "reject"
        ? "rejected"
        : parsed.data.action === "reopen"
          ? "pending_review"
          : parsed.data.status;

  if (
    parsed.data.action &&
    parsed.data.status &&
    targetStatus !== parsed.data.status
  ) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Conflicting Status Transition",
      detail: "The action and status fields conflict. Provide one consistent transition.",
      instance,
    });
  }

  const outcome = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.postRecommendation.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true, status: true, platform: true },
    });

    if (!existing) {
      return { kind: "not_found" as const };
    }

    if (existing.status === "scheduled" && targetStatus !== undefined) {
      return { kind: "already_scheduled" as const };
    }

    if (parsed.data.campaignId) {
      const campaign = await tx.campaign.findFirst({
        where: { id: parsed.data.campaignId, tenantId: auth.tenantId },
        select: { id: true },
      });
      if (!campaign) {
        return { kind: "invalid_campaign" as const };
      }
    }

    const effectivePlatform = (parsed.data.platform ??
      existing.platform) as SmmPlatform;

    const updateData: Record<string, unknown> = {};
    if (parsed.data.platform !== undefined) {
      updateData.platform = parsed.data.platform;
    }
    if (parsed.data.campaignId !== undefined) {
      updateData.campaignId = parsed.data.campaignId;
    }
    if (parsed.data.title !== undefined) updateData.title = parsed.data.title;
    if (parsed.data.hook !== undefined) updateData.hook = parsed.data.hook;
    if (parsed.data.scriptBeats !== undefined) {
      updateData.scriptBeatsJson = JSON.stringify(parsed.data.scriptBeats);
    }
    if (parsed.data.caption !== undefined) {
      updateData.caption = parsed.data.caption;
    }
    if (parsed.data.hashtags !== undefined) {
      const validation = validatePlatformHashtags(
        effectivePlatform,
        parsed.data.hashtags
      );
      const formattedTags = validation.normalized.map((tag) =>
        effectivePlatform === "youtube_shorts" && tag === "shorts"
          ? "Shorts"
          : tag
      );
      updateData.hashtagsJson = JSON.stringify(formattedTags);
    }
    if (parsed.data.cta !== undefined) updateData.cta = parsed.data.cta;
    if (parsed.data.estimatedDurationSec !== undefined) {
      updateData.estimatedDurationSec = parsed.data.estimatedDurationSec;
    }
    if (parsed.data.suggestedPostTime !== undefined) {
      updateData.suggestedPostTime = parsed.data.suggestedPostTime;
    }
    if (parsed.data.higgsfieldPrompt !== undefined) {
      updateData.higgsfieldPromptJson = JSON.stringify(
        parsed.data.higgsfieldPrompt
      );
    }

    if (targetStatus !== undefined) {
      updateData.status = targetStatus;
      if (targetStatus === "approved" || targetStatus === "rejected") {
        updateData.reviewedByUserId = auth.session.sub;
        updateData.reviewedAt = new Date();
      } else if (targetStatus === "pending_review") {
        updateData.reviewedByUserId = null;
        updateData.reviewedAt = null;
      }
    }

    const updated = await tx.postRecommendation.update({
      where: { id: existing.id },
      data: updateData,
      include: recommendationInclude,
    });

    return { kind: "updated" as const, recommendation: updated };
  });

  if (outcome.kind === "not_found") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Recommendation Not Found",
      detail: "The specified post recommendation does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "already_scheduled") {
    return problemJson({
      status: 409,
      code: "ERR-4091",
      title: "Recommendation Already Scheduled",
      detail:
        "Scheduled recommendations cannot transition back to draft, approved, or rejected.",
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

  const serialized = serializeRecommendation(outcome.recommendation);

  return NextResponse.json(
    {
      recommendation: serialized,
      hashtagValidation: serialized.hashtagValidation,
    },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/recommendations/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const deleted = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.postRecommendation.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return false;

    await tx.postRecommendation.delete({ where: { id: existing.id } });
    return true;
  });

  if (!deleted) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Recommendation Not Found",
      detail: "The specified post recommendation does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { deleted: true, id },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}
