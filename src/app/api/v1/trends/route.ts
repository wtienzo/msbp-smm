import crypto from "node:crypto";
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
import { publishSmmEvent } from "@/lib/smm/event-bus";
import {
  extractHashtagsFromText,
  normalizeHashtag,
  upsertHashtagCoOccurrences,
} from "@/lib/smm/hashtag-graph";

const TREND_SCOPES = ["general", "category", "hashtag"] as const;
const TREND_SOURCES = [
  "youtube",
  "google_trends",
  "google_news",
  "reddit",
  "manual",
] as const;
const TREND_STATUSES = ["active", "dismissed", "used"] as const;

const httpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (value) => {
      if (!value) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "URL must use http or https protocol" }
  );

const createTrendSchema = z.object({
  title: z
    .string()
    .trim()
    .min(3, "Trend title must be at least 3 characters")
    .max(240),
  summary: z.string().trim().max(2000).optional().default(""),
  sourceUrl: httpUrlSchema.optional().default(""),
  categoryId: z.string().trim().min(1).nullable().optional(),
  scope: z.enum(TREND_SCOPES).optional(),
  regionCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2,5}$/, "Region code must be 2-5 uppercase letters")
    .optional()
    .default("US"),
  velocityScore: z.number().min(0).max(100).optional().default(70),
  relevanceScore: z.number().min(0).max(100).optional().default(75),
  tags: z.array(z.string().trim().max(60)).max(20).optional().default([]),
  externalId: z.string().trim().min(1).max(120).optional(),
});

function serializeTrend(signal: {
  id: string;
  tenantId: string;
  categoryId: string | null;
  category?: { id: string; slug: string; name: string } | null;
  scope: string;
  source: string;
  externalId: string;
  title: string;
  summary: string;
  sourceUrl: string;
  regionCode: string;
  velocityScore: number;
  relevanceScore: number;
  tagsJson: string;
  rawMetadataJson: string;
  status: string;
  observedAt: Date;
  expiresAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: signal.id,
    tenantId: signal.tenantId,
    categoryId: signal.categoryId,
    category: signal.category ?? null,
    scope: signal.scope,
    source: signal.source,
    externalId: signal.externalId,
    title: signal.title,
    summary: signal.summary,
    sourceUrl: signal.sourceUrl,
    regionCode: signal.regionCode,
    velocityScore: signal.velocityScore,
    relevanceScore: signal.relevanceScore,
    tags: safeJsonParse<string[]>(signal.tagsJson, []),
    rawMetadata: safeJsonParse<Record<string, unknown>>(
      signal.rawMetadataJson,
      {}
    ),
    status: signal.status,
    observedAt: signal.observedAt,
    expiresAt: signal.expiresAt,
    createdAt: signal.createdAt,
  };
}

type TrendSortMode = "velocity" | "recent";

interface TrendKeysetCursor {
  id: string;
  ts: number;
  sort: TrendSortMode;
  val?: number;
}

function encodeTrendCursor(payload: TrendKeysetCursor): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function decodeTrendCursor(raw: string | null): TrendKeysetCursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8")
    ) as Partial<TrendKeysetCursor>;
    if (
      typeof parsed.id !== "string" ||
      typeof parsed.ts !== "number" ||
      !Number.isFinite(parsed.ts)
    ) {
      return null;
    }
    const sort: TrendSortMode =
      parsed.sort === "velocity" || parsed.sort === "recent"
        ? parsed.sort
        : "recent";
    if (
      sort === "velocity" &&
      (typeof parsed.val !== "number" || !Number.isFinite(parsed.val))
    ) {
      return null;
    }
    return {
      id: parsed.id,
      ts: parsed.ts,
      sort,
      ...(typeof parsed.val === "number" ? { val: parsed.val } : {}),
    };
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/trends",
  });
  if (!auth.ok) return auth.response;

  const { limit } = parsePaginationParams(request);
  const { searchParams } = new URL(request.url);
  const scopeParam = searchParams.get("scope")?.trim();
  const sourceParam = searchParams.get("source")?.trim();
  const statusParam = searchParams.get("status")?.trim() ?? "active";
  const categoryIdParam = searchParams.get("categoryId")?.trim();
  const qParam = searchParams.get("q")?.trim();
  const rawSortParam = searchParams.get("sort")?.trim() || null;
  const keysetCursor = decodeTrendCursor(searchParams.get("cursor"));

  const effectiveSort: TrendSortMode =
    rawSortParam === "recent"
      ? "recent"
      : rawSortParam === "velocity"
        ? "velocity"
        : keysetCursor && keysetCursor.sort === "recent"
          ? "recent"
          : "velocity";

  const where: Prisma.TrendSignalWhereInput = {
    tenantId: auth.tenantId,
  };

  if (
    scopeParam &&
    (TREND_SCOPES as readonly string[]).includes(scopeParam)
  ) {
    where.scope = scopeParam;
  }

  if (
    sourceParam &&
    (TREND_SOURCES as readonly string[]).includes(sourceParam)
  ) {
    where.source = sourceParam;
  }

  if (
    statusParam !== "all" &&
    (TREND_STATUSES as readonly string[]).includes(statusParam)
  ) {
    where.status = statusParam;
  }

  if (categoryIdParam) {
    where.categoryId = categoryIdParam;
  }

  const andClauses: Prisma.TrendSignalWhereInput[] = [];

  if (qParam) {
    andClauses.push({
      OR: [
        { title: { contains: qParam, mode: "insensitive" } },
        { summary: { contains: qParam, mode: "insensitive" } },
      ],
    });
  }

  if (keysetCursor && keysetCursor.sort === effectiveSort) {
    if (effectiveSort === "velocity" && typeof keysetCursor.val === "number") {
      const cursorObserved = new Date(keysetCursor.ts);
      andClauses.push({
        OR: [
          { velocityScore: { lt: keysetCursor.val } },
          {
            velocityScore: keysetCursor.val,
            observedAt: { lt: cursorObserved },
          },
          {
            velocityScore: keysetCursor.val,
            observedAt: cursorObserved,
            id: { lt: keysetCursor.id },
          },
        ],
      });
    } else if (effectiveSort === "recent") {
      const cursorDate = new Date(keysetCursor.ts);
      andClauses.push({
        OR: [
          { createdAt: { lt: cursorDate } },
          { createdAt: cursorDate, id: { lt: keysetCursor.id } },
        ],
      });
    }
  }

  if (andClauses.length > 0) {
    where.AND = andClauses;
  }

  const baseWhere: Prisma.TrendSignalWhereInput = { ...where };
  delete baseWhere.AND;
  if (qParam) {
    baseWhere.AND = [
      {
        OR: [
          { title: { contains: qParam, mode: "insensitive" } },
          { summary: { contains: qParam, mode: "insensitive" } },
        ],
      },
    ];
  }

  const orderBy: Prisma.TrendSignalOrderByWithRelationInput[] =
    effectiveSort === "recent"
      ? [{ createdAt: "desc" }, { id: "desc" }]
      : [{ velocityScore: "desc" }, { observedAt: "desc" }, { id: "desc" }];

  const { items, total } = await withTenantRls(auth.tenantId, async (tx) => {
    const [rows, count] = await Promise.all([
      tx.trendSignal.findMany({
        where,
        orderBy,
        take: limit + 1,
        include: {
          category: {
            select: { id: true, slug: true, name: true },
          },
        },
      }),
      tx.trendSignal.count({
        where: baseWhere,
      }),
    ]);

    return { items: rows, total: count };
  });

  const hasMore = items.length > limit;
  const pageItems = hasMore ? items.slice(0, limit) : items;
  const lastItem = pageItems[pageItems.length - 1];
  const nextCursor =
    hasMore && lastItem
      ? effectiveSort === "recent"
        ? encodeTrendCursor({
            sort: "recent",
            ts: lastItem.createdAt.getTime(),
            id: lastItem.id,
          })
        : encodeTrendCursor({
            sort: "velocity",
            val: lastItem.velocityScore,
            ts: lastItem.observedAt.getTime(),
            id: lastItem.id,
          })
      : null;

  return NextResponse.json(
    {
      trends: pageItems.map(serializeTrend),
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
    instance: "/api/v1/trends",
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createTrendSchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Trend Signal Payload",
      detail: "Check the trend signal fields and try again.",
      instance: "/api/v1/trends",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const normalizedTagSet = new Set<string>();
  for (const tag of extractHashtagsFromText(
    `${parsed.data.title} ${parsed.data.summary}`
  )) {
    normalizedTagSet.add(tag);
  }
  for (const rawTag of parsed.data.tags) {
    const normalized = normalizeHashtag(rawTag);
    if (normalized) normalizedTagSet.add(normalized);
  }
  const normalizedTags = Array.from(normalizedTagSet).slice(0, 12);

  const externalId =
    parsed.data.externalId ?? `manual-${crypto.randomUUID()}`;
  const scope =
    parsed.data.scope ??
    (parsed.data.categoryId ? "category" : "general");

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

      const existing = await tx.trendSignal.findUnique({
        where: {
          tenantId_source_externalId: {
            tenantId: auth.tenantId,
            source: "manual",
            externalId,
          },
        },
        select: { id: true },
      });
      if (existing) {
        return { kind: "conflict" as const };
      }

      const signal = await tx.trendSignal.create({
        data: {
          tenantId: auth.tenantId,
          categoryId: parsed.data.categoryId ?? null,
          scope,
          source: "manual",
          externalId,
          title: parsed.data.title,
          summary: parsed.data.summary,
          sourceUrl: parsed.data.sourceUrl,
          regionCode: parsed.data.regionCode,
          velocityScore: parsed.data.velocityScore,
          relevanceScore: parsed.data.relevanceScore,
          tagsJson: JSON.stringify(normalizedTags),
          rawMetadataJson: JSON.stringify({ capturedBy: auth.session.sub }),
          status: "active",
          observedAt: new Date(),
        },
        include: {
          category: {
            select: { id: true, slug: true, name: true },
          },
        },
      });

      return { kind: "created" as const, signal };
    });

    if (outcome.kind === "conflict") {
      return problemJson({
        status: 409,
        code: "ERR-4090",
        title: "Trend Signal Already Exists",
        detail:
          "A trend signal with the same source and external identifier already exists in this workspace.",
        instance: "/api/v1/trends",
      });
    }

    if (outcome.kind === "invalid_category") {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Category Not Found",
        detail: "The specified trend category does not exist in this workspace.",
        instance: "/api/v1/trends",
      });
    }

    if (normalizedTags.length >= 2) {
      await upsertHashtagCoOccurrences(
        auth.tenantId,
        normalizedTags,
        parsed.data.categoryId ?? null
      );
    }

    await publishSmmEvent({
      tenantId: auth.tenantId,
      eventType: "smm.trend.detected.v1",
      payload: {
        trendSignalId: outcome.signal.id,
        source: outcome.signal.source,
        title: outcome.signal.title,
        velocityScore: outcome.signal.velocityScore,
        categoryId: outcome.signal.categoryId,
      },
    });

    return NextResponse.json(
      { trend: serializeTrend(outcome.signal) },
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
        title: "Trend Signal Already Exists",
        detail:
          "A trend signal with the same source and external identifier already exists in this workspace.",
        instance: "/api/v1/trends",
      });
    }
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Trend Creation Failed",
      detail: "Unable to save the trend signal right now.",
      instance: "/api/v1/trends",
    });
  }
}
