import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  checkRateLimit,
  encodeCursor,
  handleIdempotency,
  parsePaginationParams,
  problemJson,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import { getAiProviderStatus } from "@/lib/smm/gemini";
import {
  AiQuotaExceededError,
  generateVerticalVideoBrief,
  getWorkspaceAiQuotaStatus,
  RECOMMENDATION_STATUSES,
  serializeRecommendation,
  SMM_PLATFORMS,
  StudioResourceNotFoundError,
} from "@/lib/smm/post-studio";

const INSTANCE = "/api/v1/recommendations";

const createRecommendationSchema = z
  .object({
    platform: z.enum(SMM_PLATFORMS).optional().default("youtube_shorts"),
    trendSignalId: z.string().trim().min(1).nullable().optional(),
    trackedHashtagId: z.string().trim().min(1).nullable().optional(),
    clusterHashtags: z
      .array(z.string().trim().max(60))
      .max(15)
      .optional()
      .default([]),
    campaignId: z.string().trim().min(1).nullable().optional(),
    topic: z.string().trim().max(400).optional().default(""),
    additionalInstructions: z.string().trim().max(600).optional().default(""),
  })
  .refine(
    (data) =>
      Boolean(
        data.trendSignalId ||
          data.trackedHashtagId ||
          data.clusterHashtags.length > 0 ||
          data.topic.trim().length >= 3
      ),
    {
      message:
        "Provide at least one brief seed: trendSignalId, trackedHashtagId, clusterHashtags, or a topic (3+ characters).",
      path: ["topic"],
    }
  );

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, { instance: INSTANCE });
  if (!auth.ok) return auth.response;

  const { limit, cursor } = parsePaginationParams(request);
  const { searchParams } = new URL(request.url);
  const statusParam = searchParams.get("status")?.trim();
  const platformParam = searchParams.get("platform")?.trim();
  const campaignIdParam = searchParams.get("campaignId")?.trim();
  const trendSignalIdParam = searchParams.get("trendSignalId")?.trim();
  const trackedHashtagIdParam = searchParams.get("trackedHashtagId")?.trim();
  const qParam = searchParams.get("q")?.trim();

  const baseWhere: Prisma.PostRecommendationWhereInput = {
    tenantId: auth.tenantId,
  };

  if (
    statusParam &&
    statusParam !== "all" &&
    (RECOMMENDATION_STATUSES as readonly string[]).includes(statusParam)
  ) {
    baseWhere.status = statusParam;
  }

  if (
    platformParam &&
    (SMM_PLATFORMS as readonly string[]).includes(platformParam)
  ) {
    baseWhere.platform = platformParam;
  }

  if (campaignIdParam) baseWhere.campaignId = campaignIdParam;
  if (trendSignalIdParam) baseWhere.trendSignalId = trendSignalIdParam;
  if (trackedHashtagIdParam) baseWhere.trackedHashtagId = trackedHashtagIdParam;

  const baseAnd: Prisma.PostRecommendationWhereInput[] = [];
  if (qParam) {
    baseAnd.push({
      OR: [
        { title: { contains: qParam, mode: "insensitive" } },
        { hook: { contains: qParam, mode: "insensitive" } },
        { caption: { contains: qParam, mode: "insensitive" } },
      ],
    });
  }

  if (baseAnd.length > 0) {
    baseWhere.AND = baseAnd;
  }

  const pageWhere: Prisma.PostRecommendationWhereInput = { ...baseWhere };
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

  const { rows, total } = await withTenantRls(auth.tenantId, async (tx) => {
    const [items, count] = await Promise.all([
      tx.postRecommendation.findMany({
        where: pageWhere,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        include: {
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
        },
      }),
      tx.postRecommendation.count({ where: baseWhere }),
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

  const aiQuota = await getWorkspaceAiQuotaStatus(auth.tenantId);

  return NextResponse.json(
    {
      recommendations: pageItems.map(serializeRecommendation),
      nextCursor,
      total,
      aiProvider: getAiProviderStatus(),
      aiQuota,
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: INSTANCE,
  });
  if (!auth.ok) return auth.response;

  const rate = checkRateLimit({
    key: `ai-studio:${auth.tenantId}`,
    maxRequests: 30,
    windowMs: 60_000,
  });
  if (!rate.allowed) {
    return problemJson({
      status: 429,
      code: "ERR-4290",
      title: "Too Many AI Generation Requests",
      detail:
        "You have sent too many AI brief generation requests in the last minute. Please wait and try again.",
      instance: INSTANCE,
      headers: { "Retry-After": String(rate.retryAfterSeconds) },
    });
  }

  const body = await request.json().catch(() => null);
  const parsed = createRecommendationSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Brief Generation Payload",
      detail: "Check the AI Studio request fields and try again.",
      instance: INSTANCE,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  try {
    return await handleIdempotency(
      request,
      auth.tenantId,
      async () => {
        const recommendation = await generateVerticalVideoBrief({
          tenantId: auth.tenantId,
          platform: parsed.data.platform,
          trendSignalId: parsed.data.trendSignalId ?? null,
          trackedHashtagId: parsed.data.trackedHashtagId ?? null,
          clusterHashtags: parsed.data.clusterHashtags,
          campaignId: parsed.data.campaignId ?? null,
          topic: parsed.data.topic,
          additionalInstructions: parsed.data.additionalInstructions,
        });

        const aiQuota = await getWorkspaceAiQuotaStatus(auth.tenantId);

        return {
          status: 201,
          body: {
            recommendation,
            aiQuota,
          },
        };
      },
      parsed.data
    );
  } catch (error) {
    if (error instanceof AiQuotaExceededError) {
      return problemJson({
        status: 429,
        code: "ERR-4291",
        title: "Monthly AI Quota Exceeded",
        detail: error.message,
        instance: INSTANCE,
        headers: {
          "X-AI-Quota-Limit": String(error.limit),
          "X-AI-Quota-Used": String(error.used),
          "X-AI-Quota-Reset": error.resetAt,
        },
      });
    }

    if (error instanceof StudioResourceNotFoundError) {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Referenced Resource Not Found",
        detail: error.message,
        instance: INSTANCE,
      });
    }

    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Brief Generation Failed",
      detail: "Unable to generate the vertical video brief right now.",
      instance: INSTANCE,
    });
  }
}
