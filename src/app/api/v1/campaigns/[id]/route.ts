import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import { problemJson, safeJsonParse } from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";

const CAMPAIGN_GOALS = [
  "awareness",
  "traffic",
  "lead_gen",
  "product_launch",
] as const;

const CAMPAIGN_STATUSES = [
  "draft",
  "active",
  "paused",
  "completed",
] as const;

const updateCampaignSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    goal: z.enum(CAMPAIGN_GOALS).optional(),
    description: z.string().trim().max(1000).optional(),
    categoryId: z.string().trim().min(1).nullable().optional(),
    targetPlatforms: z.array(z.enum(SMM_PLATFORMS)).min(1).max(3).optional(),
    utmCampaign: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[a-z0-9][a-z0-9_-]{1,63}$/,
        "utmCampaign may only contain lowercase letters, numbers, underscores, and hyphens"
      )
      .optional(),
    status: z.enum(CAMPAIGN_STATUSES).optional(),
    startDate: z
      .string()
      .trim()
      .refine((v) => !Number.isNaN(Date.parse(v)), {
        message: "startDate must be a valid ISO-8601 date string",
      })
      .nullable()
      .optional(),
    endDate: z
      .string()
      .trim()
      .refine((v) => !Number.isNaN(Date.parse(v)), {
        message: "endDate must be a valid ISO-8601 date string",
      })
      .nullable()
      .optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update.",
  });

const campaignInclude = {
  category: { select: { id: true, slug: true, name: true } },
  _count: {
    select: { recommendations: true, scheduledPosts: true },
  },
} as const;

function buildAttributionHelpers(utmCampaign: string): {
  attributionLink: string;
  attributionLinks: Record<SmmPlatform, string>;
} {
  const buildForSource = (source: string) => {
    const url = new URL("https://msbp.io");
    url.searchParams.set("utm_source", source);
    url.searchParams.set("utm_medium", "short_video");
    url.searchParams.set("utm_campaign", utmCampaign);
    return url.toString();
  };

  return {
    attributionLink: buildForSource("social"),
    attributionLinks: {
      youtube_shorts: buildForSource("youtube_shorts"),
      tiktok: buildForSource("tiktok"),
      instagram_reels: buildForSource("instagram_reels"),
    },
  };
}

function serializeCampaign(row: {
  id: string;
  tenantId: string;
  name: string;
  goal: string;
  description: string;
  categoryId: string | null;
  category?: { id: string; slug: string; name: string } | null;
  targetPlatformsJson: string;
  utmCampaign: string;
  status: string;
  startDate: Date | null;
  endDate: Date | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: { recommendations: number; scheduledPosts: number };
}) {
  const attribution = buildAttributionHelpers(row.utmCampaign);
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    goal: row.goal,
    description: row.description,
    categoryId: row.categoryId,
    ...(row.category !== undefined ? { category: row.category } : {}),
    targetPlatforms: safeJsonParse<SmmPlatform[]>(row.targetPlatformsJson, [
      ...SMM_PLATFORMS,
    ]),
    utmCampaign: row.utmCampaign,
    attributionLink: attribution.attributionLink,
    attributionLinks: attribution.attributionLinks,
    status: row.status,
    startDate: row.startDate,
    endDate: row.endDate,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...(row._count
      ? {
          recommendationCount: row._count.recommendations,
          scheduledPostCount: row._count.scheduledPosts,
        }
      : {}),
  };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/campaigns/${id}`;

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  const row = await withTenantRls(auth.tenantId, (tx) =>
    tx.campaign.findFirst({
      where: { id, tenantId: auth.tenantId },
      include: campaignInclude,
    })
  );

  if (!row) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Campaign Not Found",
      detail: "The specified campaign does not exist in this workspace.",
      instance,
    });
  }

  const serialized = serializeCampaign(row);
  return NextResponse.json(
    {
      campaign: serialized,
      attributionLink: serialized.attributionLink,
      attributionLinks: serialized.attributionLinks,
    },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/campaigns/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateCampaignSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Campaign Update",
      detail: "Check the campaign fields and try again.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const outcome = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.campaign.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true, startDate: true, endDate: true },
    });

    if (!existing) {
      return { kind: "not_found" as const };
    }

    if (parsed.data.categoryId) {
      const category = await tx.trendCategory.findFirst({
        where: { id: parsed.data.categoryId, tenantId: auth.tenantId },
        select: { id: true },
      });
      if (!category) {
        return { kind: "invalid_category" as const };
      }
    }

    const nextStart =
      parsed.data.startDate !== undefined
        ? parsed.data.startDate
          ? new Date(parsed.data.startDate)
          : null
        : existing.startDate;
    const nextEnd =
      parsed.data.endDate !== undefined
        ? parsed.data.endDate
          ? new Date(parsed.data.endDate)
          : null
        : existing.endDate;

    if (nextStart && nextEnd && nextEnd < nextStart) {
      return { kind: "invalid_date_range" as const };
    }

    const updateData: Record<string, unknown> = {};
    if (parsed.data.name !== undefined) updateData.name = parsed.data.name;
    if (parsed.data.goal !== undefined) updateData.goal = parsed.data.goal;
    if (parsed.data.description !== undefined) {
      updateData.description = parsed.data.description;
    }
    if (parsed.data.categoryId !== undefined) {
      updateData.categoryId = parsed.data.categoryId;
    }
    if (parsed.data.targetPlatforms !== undefined) {
      updateData.targetPlatformsJson = JSON.stringify(
        Array.from(new Set(parsed.data.targetPlatforms))
      );
    }
    if (parsed.data.utmCampaign !== undefined) {
      updateData.utmCampaign = parsed.data.utmCampaign;
    }
    if (parsed.data.status !== undefined) {
      updateData.status = parsed.data.status;
    }
    if (parsed.data.startDate !== undefined) {
      updateData.startDate = nextStart;
    }
    if (parsed.data.endDate !== undefined) {
      updateData.endDate = nextEnd;
    }

    const updated = await tx.campaign.update({
      where: { id: existing.id },
      data: updateData,
      include: campaignInclude,
    });

    return { kind: "updated" as const, campaign: updated };
  });

  if (outcome.kind === "not_found") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Campaign Not Found",
      detail: "The specified campaign does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "invalid_category") {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Category Not Found",
      detail: "The specified trend category does not exist in this workspace.",
      instance,
    });
  }

  if (outcome.kind === "invalid_date_range") {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Campaign Date Range",
      detail: "endDate must be on or after startDate.",
      instance,
      validationErrors: [
        { field: "endDate", reason: "endDate must be on or after startDate" },
      ],
    });
  }

  const serialized = serializeCampaign(outcome.campaign);
  return NextResponse.json(
    {
      campaign: serialized,
      attributionLink: serialized.attributionLink,
      attributionLinks: serialized.attributionLinks,
    },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/campaigns/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const deleted = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.campaign.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return false;

    await tx.campaign.delete({ where: { id: existing.id } });
    return true;
  });

  if (!deleted) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Campaign Not Found",
      detail: "The specified campaign does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { deleted: true, id },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}
