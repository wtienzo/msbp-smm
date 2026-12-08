import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  encodeCursor,
  handleIdempotency,
  parsePaginationParams,
  problemJson,
  safeJsonParse,
  slugify,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { SMM_PLATFORMS, type SmmPlatform } from "@/lib/smm/post-studio";
import { validateExternalMediaUrl } from "@/lib/smm/video-specs";

const INSTANCE = "/api/v1/campaigns";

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

const createCampaignSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Campaign name must be at least 2 characters")
    .max(120),
  goal: z.enum(CAMPAIGN_GOALS).optional().default("awareness"),
  description: z.string().trim().max(1000).optional().default(""),
  categoryId: z.string().trim().min(1).nullable().optional(),
  targetPlatforms: z
    .array(z.enum(SMM_PLATFORMS))
    .min(1)
    .max(3)
    .optional()
    .default([...SMM_PLATFORMS]),
  utmCampaign: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9][a-z0-9_-]{1,63}$/,
      "utmCampaign may only contain lowercase letters, numbers, underscores, and hyphens"
    )
    .optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional().default("active"),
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
  landingUrl: z.string().trim().max(2048).optional(),
});

function generateDeterministicUtmCampaign(name: string): string {
  const slugPart = slugify(name).replace(/-/g, "_");
  const normalized = slugPart || "campaign";
  return `smm_${normalized}`.slice(0, 64);
}

function buildAttributionHelpers(
  utmCampaign: string,
  baseUrl = "https://msbp.io"
): {
  attributionLink: string;
  attributionLinks: Record<SmmPlatform, string>;
} {
  const buildForSource = (source: string) => {
    const url = new URL(baseUrl);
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

function serializeCampaign(
  row: {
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
  },
  landingBaseUrl?: string
) {
  const attribution = buildAttributionHelpers(row.utmCampaign, landingBaseUrl);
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

class CampaignDomainError extends Error {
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

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  const { limit, cursor } = parsePaginationParams(request);
  const { searchParams } = new URL(request.url);
  const statusParam = searchParams.get("status")?.trim();
  const goalParam = searchParams.get("goal")?.trim();
  const categoryIdParam = searchParams.get("categoryId")?.trim();
  const qParam = searchParams.get("q")?.trim();

  const baseWhere: Prisma.CampaignWhereInput = {
    tenantId: auth.tenantId,
  };

  if (
    statusParam &&
    statusParam !== "all" &&
    (CAMPAIGN_STATUSES as readonly string[]).includes(statusParam)
  ) {
    baseWhere.status = statusParam;
  }

  if (
    goalParam &&
    (CAMPAIGN_GOALS as readonly string[]).includes(goalParam)
  ) {
    baseWhere.goal = goalParam;
  }

  if (categoryIdParam) {
    baseWhere.categoryId = categoryIdParam;
  }

  const baseAnd: Prisma.CampaignWhereInput[] = [];
  if (qParam) {
    baseAnd.push({
      OR: [
        { name: { contains: qParam, mode: "insensitive" } },
        { description: { contains: qParam, mode: "insensitive" } },
        { utmCampaign: { contains: qParam, mode: "insensitive" } },
      ],
    });
  }

  if (baseAnd.length > 0) {
    baseWhere.AND = baseAnd;
  }

  const pageWhere: Prisma.CampaignWhereInput = { ...baseWhere };
  if (cursor) {
    const cursorDate = new Date(cursor.ts);
    pageWhere.AND = [
      ...baseAnd,
      {
        OR: [
          { createdAt: { lt: cursorDate } },
          { createdAt: cursorDate, id: { lt: cursor.id } },
        ],
      },
    ];
  }

  try {
    const { rows, total } = await withTenantRls(auth.tenantId, async (tx) => {
      const [items, count] = await Promise.all([
        tx.campaign.findMany({
          where: pageWhere,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: limit + 1,
          include: {
            category: { select: { id: true, slug: true, name: true } },
            _count: {
              select: { recommendations: true, scheduledPosts: true },
            },
          },
        }),
        tx.campaign.count({ where: baseWhere }),
      ]);
      return { rows: items, total: count };
    });

    const hasMore = rows.length > limit;
    const pageItems = hasMore ? rows.slice(0, limit) : rows;
    const lastItem = pageItems[pageItems.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeCursor({ id: lastItem.id, ts: lastItem.createdAt.getTime() })
        : null;

    return NextResponse.json(
      {
        campaigns: pageItems.map((row) => serializeCampaign(row)),
        nextCursor,
        total,
      },
      { headers: { "X-Tenant-ID": auth.tenantId } }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Campaign List Failed",
      detail: "Unable to list workspace campaigns right now.",
      instance: INSTANCE,
    });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createCampaignSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Campaign Payload",
      detail: "Check the campaign fields and try again.",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  let landingBaseUrl: string | undefined;
  if (parsed.data.landingUrl) {
    const urlCheck = validateExternalMediaUrl(parsed.data.landingUrl);
    if (!urlCheck.ok) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid Landing URL",
        detail: urlCheck.reason,
        instance: INSTANCE,
        validationErrors: [{ field: "landingUrl", reason: urlCheck.reason }],
      });
    }
    landingBaseUrl = urlCheck.normalizedUrl;
  }

  const startDate = parsed.data.startDate
    ? new Date(parsed.data.startDate)
    : null;
  const endDate = parsed.data.endDate ? new Date(parsed.data.endDate) : null;
  if (startDate && endDate && endDate < startDate) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Campaign Date Range",
      detail: "endDate must be on or after startDate.",
      instance: INSTANCE,
      validationErrors: [
        { field: "endDate", reason: "endDate must be on or after startDate" },
      ],
    });
  }

  const utmCampaign =
    parsed.data.utmCampaign ??
    generateDeterministicUtmCampaign(parsed.data.name);
  const uniquePlatforms = Array.from(new Set(parsed.data.targetPlatforms));

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const campaign = await withTenantRls(auth.tenantId, async (tx) => {
          if (parsed.data.categoryId) {
            const category = await tx.trendCategory.findFirst({
              where: {
                id: parsed.data.categoryId,
                tenantId: auth.tenantId,
              },
              select: { id: true },
            });
            if (!category) {
              throw new CampaignDomainError(
                404,
                "ERR-4040",
                "Category Not Found",
                "The specified trend category does not exist in this workspace."
              );
            }
          }

          return tx.campaign.create({
            data: {
              tenantId: auth.tenantId,
              name: parsed.data.name,
              goal: parsed.data.goal,
              description: parsed.data.description,
              categoryId: parsed.data.categoryId ?? null,
              targetPlatformsJson: JSON.stringify(uniquePlatforms),
              utmCampaign,
              status: parsed.data.status,
              startDate,
              endDate,
            },
            include: {
              category: { select: { id: true, slug: true, name: true } },
              _count: {
                select: { recommendations: true, scheduledPosts: true },
              },
            },
          });
        });

        const serialized = serializeCampaign(campaign, landingBaseUrl);
        return {
          status: 201,
          body: {
            campaign: serialized,
            attributionLink: serialized.attributionLink,
            attributionLinks: serialized.attributionLinks,
          },
        };
      },
      parsed.data
    );
  } catch (error) {
    if (error instanceof CampaignDomainError) {
      return problemJson({
        status: error.status,
        code: error.code,
        title: error.title,
        detail: error.message,
        instance: INSTANCE,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Campaign Creation Failed",
      detail: "Unable to create the campaign right now.",
      instance: INSTANCE,
    });
  }
}
