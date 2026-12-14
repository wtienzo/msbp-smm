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
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { publishSmmEvent } from "@/lib/smm/event-bus";
import { resolveMediaAssetPublicUrl } from "@/lib/smm/media-storage";
import {
  SMM_PLATFORMS,
  type SmmPlatform,
  validatePlatformHashtags,
} from "@/lib/smm/post-studio";
import { evaluateMediaForDirectPublish } from "@/lib/smm/social/media-gate";

const INSTANCE = "/api/v1/posts";

const ALL_POST_STATUSES = [
  "draft",
  "ready",
  "scheduled",
  "publishing",
  "published",
  "failed",
  "archived",
] as const;

const CREATABLE_POST_STATUSES = ["draft", "ready", "scheduled"] as const;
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

const createPostSchema = z.object({
  platform: z.enum(SMM_PLATFORMS),
  title: z
    .string()
    .trim()
    .min(2, "Post title must be at least 2 characters")
    .max(200),
  caption: z.string().trim().max(2200).optional().default(""),
  hashtags: z.array(z.string().trim().max(60)).max(20).optional().default([]),
  cta: z.string().trim().max(300).optional().default(""),
  scheduledFor: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), {
      message: "scheduledFor must be a valid ISO-8601 date-time string",
    }),
  status: z.enum(CREATABLE_POST_STATUSES).optional().default("scheduled"),
  publishMode: z.enum(PUBLISH_MODES).optional().default("assisted_manual"),
  platformOptions: platformOptionsSchema,
  campaignId: z.string().trim().min(1).nullable().optional(),
  recommendationId: z.string().trim().min(1).nullable().optional(),
  mediaAssetId: z.string().trim().min(1).nullable().optional(),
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
  const resolvedMediaPublicUrl = row.mediaAsset
    ? await resolveMediaAssetPublicUrl(row.mediaAsset)
    : null;

  return {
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
  };
}

class PostDomainError extends Error {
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
  const platformParam = searchParams.get("platform")?.trim();
  const campaignIdParam = searchParams.get("campaignId")?.trim();
  const fromParam = searchParams.get("from")?.trim();
  const toParam = searchParams.get("to")?.trim();
  const qParam = searchParams.get("q")?.trim();
  const sortParam = searchParams.get("sort")?.trim();

  const baseWhere: Prisma.ScheduledPostWhereInput = {
    tenantId: auth.tenantId,
  };

  if (
    statusParam &&
    statusParam !== "all" &&
    (ALL_POST_STATUSES as readonly string[]).includes(statusParam)
  ) {
    baseWhere.status = statusParam;
  }

  if (
    platformParam &&
    (SMM_PLATFORMS as readonly string[]).includes(platformParam)
  ) {
    baseWhere.platform = platformParam;
  }

  if (campaignIdParam) {
    baseWhere.campaignId = campaignIdParam;
  }

  const scheduledForFilter: Prisma.DateTimeFilter = {};
  if (fromParam) {
    const fromMs = Date.parse(fromParam);
    if (Number.isNaN(fromMs)) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid Date Range",
        detail: "The from query parameter must be a valid ISO-8601 date string.",
        instance: INSTANCE,
      });
    }
    scheduledForFilter.gte = new Date(fromMs);
  }
  if (toParam) {
    const toMs = Date.parse(toParam);
    if (Number.isNaN(toMs)) {
      return problemJson({
        status: 400,
        code: "ERR-4001",
        title: "Invalid Date Range",
        detail: "The to query parameter must be a valid ISO-8601 date string.",
        instance: INSTANCE,
      });
    }
    scheduledForFilter.lte = new Date(toMs);
  }
  if (scheduledForFilter.gte || scheduledForFilter.lte) {
    baseWhere.scheduledFor = scheduledForFilter;
  }

  const baseAnd: Prisma.ScheduledPostWhereInput[] = [];
  if (qParam) {
    baseAnd.push({
      OR: [
        { title: { contains: qParam, mode: "insensitive" } },
        { caption: { contains: qParam, mode: "insensitive" } },
      ],
    });
  }

  if (baseAnd.length > 0) {
    baseWhere.AND = baseAnd;
  }

  const sortAsc = sortParam === "scheduled_asc";
  const pageWhere: Prisma.ScheduledPostWhereInput = { ...baseWhere };
  if (cursor) {
    const cursorDate = new Date(cursor.ts);
    pageWhere.AND = [
      ...baseAnd,
      sortAsc
        ? {
            OR: [
              { scheduledFor: { gt: cursorDate } },
              { scheduledFor: cursorDate, id: { gt: cursor.id } },
            ],
          }
        : {
            OR: [
              { scheduledFor: { lt: cursorDate } },
              { scheduledFor: cursorDate, id: { lt: cursor.id } },
            ],
          },
    ];
  }

  try {
    const { rows, total } = await withTenantRls(auth.tenantId, async (tx) => {
      const [items, count] = await Promise.all([
        tx.scheduledPost.findMany({
          where: pageWhere,
          orderBy: sortAsc
            ? [{ scheduledFor: "asc" }, { id: "asc" }]
            : [{ scheduledFor: "desc" }, { id: "desc" }],
          take: limit + 1,
          include: postInclude,
        }),
        tx.scheduledPost.count({ where: baseWhere }),
      ]);
      return { rows: items, total: count };
    });

    const hasMore = rows.length > limit;
    const pageItems = hasMore ? rows.slice(0, limit) : rows;
    const lastItem = pageItems[pageItems.length - 1];
    const nextCursor =
      hasMore && lastItem
        ? encodeCursor({ id: lastItem.id, ts: lastItem.scheduledFor.getTime() })
        : null;

    const posts = await Promise.all(pageItems.map(serializePost));

    return NextResponse.json(
      {
        posts,
        nextCursor,
        total,
      },
      { headers: { "X-Tenant-ID": auth.tenantId } }
    );
  } catch {
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Scheduled Posts List Failed",
      detail: "Unable to list scheduled posts right now.",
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
  const parsed = createPostSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Scheduled Post Payload",
      detail: "Check the post fields and try again.",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const data = parsed.data;
  const scheduledForDate = new Date(data.scheduledFor);
  const hashtagValidation = validatePlatformHashtags(
    data.platform,
    data.hashtags
  );
  const formattedHashtags = hashtagValidation.normalized.map((tag) =>
    data.platform === "youtube_shorts" && tag === "shorts" ? "Shorts" : tag
  );

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const created = await withTenantRls(auth.tenantId, async (tx) => {
          if (data.campaignId) {
            const campaign = await tx.campaign.findFirst({
              where: { id: data.campaignId, tenantId: auth.tenantId },
              select: { id: true },
            });
            if (!campaign) {
              throw new PostDomainError(
                404,
                "ERR-4040",
                "Campaign Not Found",
                "The specified campaign does not exist in this workspace."
              );
            }
          }

          if (data.recommendationId) {
            const rec = await tx.postRecommendation.findFirst({
              where: { id: data.recommendationId, tenantId: auth.tenantId },
              select: { id: true },
            });
            if (!rec) {
              throw new PostDomainError(
                404,
                "ERR-4040",
                "Recommendation Not Found",
                "The specified recommendation does not exist in this workspace."
              );
            }
          }

          if (data.mediaAssetId) {
            const media = await tx.mediaAsset.findFirst({
              where: { id: data.mediaAssetId, tenantId: auth.tenantId },
            });
            if (!media) {
              throw new PostDomainError(
                404,
                "ERR-4040",
                "Media Asset Not Found",
                "The specified media asset does not exist in this workspace."
              );
            }
            if (data.publishMode === "api_direct") {
              const gate = await evaluateMediaForDirectPublish(media);
              if (!gate.ok) {
                throw new PostDomainError(
                  422,
                  gate.code,
                  "Media Not Eligible for Direct Publishing",
                  gate.reason
                );
              }
            }
          }

          const post = await tx.scheduledPost.create({
            data: {
              tenantId: auth.tenantId,
              campaignId: data.campaignId ?? null,
              recommendationId: data.recommendationId ?? null,
              mediaAssetId: data.mediaAssetId ?? null,
              platform: data.platform,
              publishMode: data.publishMode,
              platformOptionsJson: JSON.stringify(data.platformOptions ?? {}),
              status: data.status,
              scheduledFor: scheduledForDate,
              title: data.title,
              caption: data.caption,
              hashtagsJson: JSON.stringify(formattedHashtags),
              cta: data.cta,
            },
            include: postInclude,
          });

          if (post.status === "scheduled" || post.status === "ready") {
            await publishSmmEvent({
              tenantId: auth.tenantId,
              eventType: "smm.post.scheduled.v1",
              payload: {
                scheduledPostId: post.id,
                campaignId: post.campaignId,
                platform: post.platform,
                status: post.status,
                scheduledFor: post.scheduledFor.toISOString(),
              },
            });
          }

          return post;
        });

        const serialized = await serializePost(created);
        return {
          status: 201,
          body: {
            post: serialized,
            hashtagValidation: serialized.hashtagValidation,
          },
        };
      },
      data
    );
  } catch (error) {
    if (error instanceof PostDomainError) {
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
      title: "Scheduled Post Creation Failed",
      detail: "Unable to create the scheduled post right now.",
      instance: INSTANCE,
    });
  }
}
