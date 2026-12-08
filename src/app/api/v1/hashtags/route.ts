import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  isPrismaUniqueConstraintError,
  parsePaginationParams,
  problemJson,
  safeJsonParse,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";
import {
  normalizeHashtag,
  upsertHashtagCoOccurrences,
} from "@/lib/smm/hashtag-graph";

const PLATFORMS = ["youtube_shorts", "tiktok", "instagram_reels"] as const;
const ORIGINS = ["watchlist", "auto_discovered"] as const;
const STATUSES = ["active", "paused"] as const;

const createHashtagSchema = z.object({
  tag: z.string().trim().min(1, "Hashtag is required").max(80),
  categoryId: z.string().trim().min(1).nullable().optional(),
  platforms: z
    .array(z.enum(PLATFORMS))
    .min(1)
    .max(3)
    .optional()
    .default(["youtube_shorts", "tiktok", "instagram_reels"]),
  origin: z.enum(ORIGINS).optional().default("watchlist"),
  status: z.enum(STATUSES).optional().default("active"),
  notes: z.string().trim().max(500).optional().default(""),
  coOccurringTags: z.array(z.string().trim().max(60)).max(15).optional(),
});

function serializeHashtag(h: {
  id: string;
  tenantId: string;
  categoryId: string | null;
  category?: { id: string; slug: string; name: string } | null;
  tag: string;
  origin: string;
  platformsJson: string;
  velocityScore: number;
  momentumDeltaPct: number;
  mentionCount7d: number;
  workspaceAvgEngagementRate: number;
  status: string;
  lastCheckedAt: Date | null;
  notes: string;
  createdAt: Date;
  _count?: {
    snapshots: number;
    coOccurrencesA: number;
    coOccurrencesB: number;
  };
}) {
  return {
    id: h.id,
    tenantId: h.tenantId,
    categoryId: h.categoryId,
    category: h.category ?? null,
    tag: h.tag,
    origin: h.origin,
    platforms: safeJsonParse<string[]>(h.platformsJson, []),
    velocityScore: h.velocityScore,
    momentumDeltaPct: h.momentumDeltaPct,
    mentionCount7d: h.mentionCount7d,
    workspaceAvgEngagementRate: h.workspaceAvgEngagementRate,
    status: h.status,
    lastCheckedAt: h.lastCheckedAt,
    notes: h.notes,
    createdAt: h.createdAt,
    ...(h._count
      ? {
          snapshotCount: h._count.snapshots,
          connectionCount:
            h._count.coOccurrencesA + h._count.coOccurrencesB,
        }
      : {}),
  };
}

const HASHTAG_SORT_MODES = [
  "velocity",
  "momentum",
  "mentions",
  "recent",
] as const;
type HashtagSortMode = (typeof HASHTAG_SORT_MODES)[number];

interface HashtagKeysetCursor {
  id: string;
  ts: number;
  sort: HashtagSortMode;
  val?: number;
  val2?: number;
}

function encodeHashtagCursor(payload: HashtagKeysetCursor): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeHashtagCursor(raw: string | null): HashtagKeysetCursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8")
    ) as Partial<HashtagKeysetCursor>;
    if (
      typeof parsed.id !== "string" ||
      typeof parsed.ts !== "number" ||
      !Number.isFinite(parsed.ts)
    ) {
      return null;
    }
    const sort: HashtagSortMode =
      typeof parsed.sort === "string" &&
      (HASHTAG_SORT_MODES as readonly string[]).includes(parsed.sort)
        ? (parsed.sort as HashtagSortMode)
        : "recent";
    if (
      sort !== "recent" &&
      (typeof parsed.val !== "number" ||
        !Number.isFinite(parsed.val) ||
        typeof parsed.val2 !== "number" ||
        !Number.isFinite(parsed.val2))
    ) {
      return null;
    }
    return {
      id: parsed.id,
      ts: parsed.ts,
      sort,
      ...(typeof parsed.val === "number" ? { val: parsed.val } : {}),
      ...(typeof parsed.val2 === "number" ? { val2: parsed.val2 } : {}),
    };
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/hashtags",
  });
  if (!auth.ok) return auth.response;

  const { limit } = parsePaginationParams(request);
  const { searchParams } = new URL(request.url);
  const categoryIdParam = searchParams.get("categoryId")?.trim();
  const originParam = searchParams.get("origin")?.trim();
  const statusParam = searchParams.get("status")?.trim();
  const qParam = searchParams.get("q")?.trim();
  const rawSortParam = searchParams.get("sort")?.trim() || null;
  const keysetCursor = decodeHashtagCursor(searchParams.get("cursor"));

  const effectiveSort: HashtagSortMode =
    rawSortParam &&
    (HASHTAG_SORT_MODES as readonly string[]).includes(rawSortParam)
      ? (rawSortParam as HashtagSortMode)
      : keysetCursor && keysetCursor.sort === "recent"
        ? "recent"
        : "velocity";

  const where: Prisma.TrackedHashtagWhereInput = {
    tenantId: auth.tenantId,
  };

  if (categoryIdParam) {
    where.categoryId = categoryIdParam;
  }

  if (originParam && (ORIGINS as readonly string[]).includes(originParam)) {
    where.origin = originParam;
  }

  if (statusParam && (STATUSES as readonly string[]).includes(statusParam)) {
    where.status = statusParam;
  }

  const andClauses: Prisma.TrackedHashtagWhereInput[] = [];

  if (qParam) {
    const normalizedQ = normalizeHashtag(qParam);
    andClauses.push({
      OR: [
        {
          tag: {
            contains: normalizedQ ?? qParam.toLowerCase(),
            mode: "insensitive",
          },
        },
        { notes: { contains: qParam, mode: "insensitive" } },
      ],
    });
  }

  if (keysetCursor && keysetCursor.sort === effectiveSort) {
    if (effectiveSort === "recent") {
      const cursorDate = new Date(keysetCursor.ts);
      andClauses.push({
        OR: [
          { createdAt: { lt: cursorDate } },
          { createdAt: cursorDate, id: { lt: keysetCursor.id } },
        ],
      });
    } else if (
      typeof keysetCursor.val === "number" &&
      typeof keysetCursor.val2 === "number"
    ) {
      if (effectiveSort === "velocity") {
        andClauses.push({
          OR: [
            { velocityScore: { lt: keysetCursor.val } },
            {
              velocityScore: keysetCursor.val,
              momentumDeltaPct: { lt: keysetCursor.val2 },
            },
            {
              velocityScore: keysetCursor.val,
              momentumDeltaPct: keysetCursor.val2,
              id: { lt: keysetCursor.id },
            },
          ],
        });
      } else if (effectiveSort === "momentum") {
        andClauses.push({
          OR: [
            { momentumDeltaPct: { lt: keysetCursor.val } },
            {
              momentumDeltaPct: keysetCursor.val,
              velocityScore: { lt: keysetCursor.val2 },
            },
            {
              momentumDeltaPct: keysetCursor.val,
              velocityScore: keysetCursor.val2,
              id: { lt: keysetCursor.id },
            },
          ],
        });
      } else if (effectiveSort === "mentions") {
        andClauses.push({
          OR: [
            { mentionCount7d: { lt: keysetCursor.val } },
            {
              mentionCount7d: keysetCursor.val,
              velocityScore: { lt: keysetCursor.val2 },
            },
            {
              mentionCount7d: keysetCursor.val,
              velocityScore: keysetCursor.val2,
              id: { lt: keysetCursor.id },
            },
          ],
        });
      }
    }
  }

  if (andClauses.length > 0) {
    where.AND = andClauses;
  }

  let orderBy: Prisma.TrackedHashtagOrderByWithRelationInput[];
  if (effectiveSort === "recent") {
    orderBy = [{ createdAt: "desc" }, { id: "desc" }];
  } else if (effectiveSort === "momentum") {
    orderBy = [
      { momentumDeltaPct: "desc" },
      { velocityScore: "desc" },
      { id: "desc" },
    ];
  } else if (effectiveSort === "mentions") {
    orderBy = [
      { mentionCount7d: "desc" },
      { velocityScore: "desc" },
      { id: "desc" },
    ];
  } else {
    orderBy = [
      { velocityScore: "desc" },
      { momentumDeltaPct: "desc" },
      { id: "desc" },
    ];
  }

  const baseWhere: Prisma.TrackedHashtagWhereInput = { ...where };
  delete baseWhere.AND;
  if (qParam) {
    const normalizedQ = normalizeHashtag(qParam);
    baseWhere.AND = [
      {
        OR: [
          {
            tag: {
              contains: normalizedQ ?? qParam.toLowerCase(),
              mode: "insensitive",
            },
          },
          { notes: { contains: qParam, mode: "insensitive" } },
        ],
      },
    ];
  }

  const { items, total } = await withTenantRls(auth.tenantId, async (tx) => {
    const [rows, count] = await Promise.all([
      tx.trackedHashtag.findMany({
        where,
        orderBy,
        take: limit + 1,
        include: {
          category: { select: { id: true, slug: true, name: true } },
          _count: {
            select: {
              snapshots: true,
              coOccurrencesA: true,
              coOccurrencesB: true,
            },
          },
        },
      }),
      tx.trackedHashtag.count({
        where: baseWhere,
      }),
    ]);

    return { items: rows, total: count };
  });

  const hasMore = items.length > limit;
  const pageItems = hasMore ? items.slice(0, limit) : items;
  const lastItem = pageItems[pageItems.length - 1];
  let nextCursor: string | null = null;
  if (hasMore && lastItem) {
    if (effectiveSort === "recent") {
      nextCursor = encodeHashtagCursor({
        sort: "recent",
        ts: lastItem.createdAt.getTime(),
        id: lastItem.id,
      });
    } else if (effectiveSort === "momentum") {
      nextCursor = encodeHashtagCursor({
        sort: "momentum",
        val: lastItem.momentumDeltaPct,
        val2: lastItem.velocityScore,
        ts: lastItem.createdAt.getTime(),
        id: lastItem.id,
      });
    } else if (effectiveSort === "mentions") {
      nextCursor = encodeHashtagCursor({
        sort: "mentions",
        val: lastItem.mentionCount7d,
        val2: lastItem.velocityScore,
        ts: lastItem.createdAt.getTime(),
        id: lastItem.id,
      });
    } else {
      nextCursor = encodeHashtagCursor({
        sort: "velocity",
        val: lastItem.velocityScore,
        val2: lastItem.momentumDeltaPct,
        ts: lastItem.createdAt.getTime(),
        id: lastItem.id,
      });
    }
  }

  return NextResponse.json(
    {
      hashtags: pageItems.map(serializeHashtag),
      nextCursor,
      total,
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin", "marketer"],
    instance: "/api/v1/hashtags",
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createHashtagSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Hashtag Payload",
      detail: "Check the hashtag fields and try again.",
      instance: "/api/v1/hashtags",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const normalizedTag = normalizeHashtag(parsed.data.tag);
  if (!normalizedTag) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Hashtag Format",
      detail:
        "Hashtags must contain between 2 and 40 alphanumeric characters after stripping # and punctuation.",
      instance: "/api/v1/hashtags",
      validationErrors: [
        {
          field: "tag",
          reason: "Provide 2-40 alphanumeric characters for the hashtag",
        },
      ],
    });
  }

  const uniquePlatforms = Array.from(new Set(parsed.data.platforms));

  try {
    const outcome = await withTenantRls(auth.tenantId, async (tx) => {
      if (parsed.data.categoryId) {
        const cat = await tx.trendCategory.findFirst({
          where: { id: parsed.data.categoryId, tenantId: auth.tenantId },
          select: { id: true },
        });
        if (!cat) {
          return { kind: "invalid_category" as const };
        }
      }

      const existingTag = await tx.trackedHashtag.findUnique({
        where: {
          tenantId_tag: {
            tenantId: auth.tenantId,
            tag: normalizedTag,
          },
        },
        select: { id: true },
      });
      if (existingTag) {
        return { kind: "conflict" as const };
      }

      const created = await tx.trackedHashtag.create({
        data: {
          tenantId: auth.tenantId,
          categoryId: parsed.data.categoryId ?? null,
          tag: normalizedTag,
          origin: parsed.data.origin,
          platformsJson: JSON.stringify(uniquePlatforms),
          velocityScore: 50,
          momentumDeltaPct: 0,
          mentionCount7d: 0,
          workspaceAvgEngagementRate: 0,
          status: parsed.data.status,
          lastCheckedAt: new Date(),
          notes: parsed.data.notes,
        },
        include: {
          category: { select: { id: true, slug: true, name: true } },
          _count: {
            select: {
              snapshots: true,
              coOccurrencesA: true,
              coOccurrencesB: true,
            },
          },
        },
      });

      await tx.hashtagSnapshot.create({
        data: {
          tenantId: auth.tenantId,
          trackedHashtagId: created.id,
          source: "manual",
          mentionCount: 0,
          velocityScore: 50,
          samplePostsJson: "[]",
        },
      });

      return { kind: "created" as const, hashtag: created };
    });

    if (outcome.kind === "conflict") {
      return problemJson({
        status: 409,
        code: "ERR-4090",
        title: "Hashtag Already Tracked",
        detail: `Hashtag "#${normalizedTag}" is already tracked in this workspace.`,
        instance: "/api/v1/hashtags",
      });
    }

    if (outcome.kind === "invalid_category") {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Category Not Found",
        detail: "The specified trend category does not exist in this workspace.",
        instance: "/api/v1/hashtags",
      });
    }

    if (parsed.data.coOccurringTags && parsed.data.coOccurringTags.length > 0) {
      await upsertHashtagCoOccurrences(
        auth.tenantId,
        [normalizedTag, ...parsed.data.coOccurringTags],
        parsed.data.categoryId ?? null
      );
    }

    return NextResponse.json(
      { hashtag: serializeHashtag(outcome.hashtag) },
      {
        status: 201,
        headers: { "X-Tenant-ID": auth.tenantId },
      }
    );
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      return problemJson({
        status: 409,
        code: "ERR-4090",
        title: "Hashtag Already Tracked",
        detail: `Hashtag "#${normalizedTag}" is already tracked in this workspace.`,
        instance: "/api/v1/hashtags",
      });
    }
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Hashtag Creation Failed",
      detail: "Unable to add the hashtag to your watchlist right now.",
      instance: "/api/v1/hashtags",
    });
  }
}
