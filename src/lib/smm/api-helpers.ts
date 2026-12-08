import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { prisma, withTenantRls } from "@/lib/prisma";

export function isPrismaUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === "P2002";
  }
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

export interface ValidationErrorItem {
  field: string;
  reason: string;
}

export interface DefaultTrendCategorySeed {
  slug: string;
  name: string;
  description: string;
  keywords: string[];
  youtubeCategoryId: string;
  subreddits: string[];
}

export const DEFAULT_TREND_CATEGORIES: readonly DefaultTrendCategorySeed[] = [
  {
    slug: "small-business",
    name: "Small Business",
    description:
      "Local business growth, CRM automation, lead capture, and booking operations.",
    keywords: ["small business", "local business", "crm", "booking software"],
    youtubeCategoryId: "22",
    subreddits: ["smallbusiness", "entrepreneur"],
  },
  {
    slug: "restaurants",
    name: "Restaurants",
    description:
      "Cafe, hospitality, menu promos, and table reservation marketing.",
    keywords: ["restaurant marketing", "cafe", "food truck", "hospitality"],
    youtubeCategoryId: "26",
    subreddits: ["restaurateur", "KitchenConfidential"],
  },
  {
    slug: "games",
    name: "Games",
    description:
      "Indie releases, cozy games, gaming creators, and short-form highlights.",
    keywords: ["indie games", "cozy games", "gaming shorts", "esports"],
    youtubeCategoryId: "20",
    subreddits: ["gaming", "indiegaming"],
  },
  {
    slug: "movies",
    name: "Movies",
    description: "Box office buzz, trailer reactions, and quick film breakdowns.",
    keywords: ["movie trailers", "box office", "film breakdown", "cinema"],
    youtubeCategoryId: "1",
    subreddits: ["movies", "boxoffice"],
  },
  {
    slug: "politics",
    name: "Politics",
    description:
      "Small business policy, tax shifts, and local economic headlines.",
    keywords: [
      "small business policy",
      "economy",
      "local regulation",
      "tax policy",
    ],
    youtubeCategoryId: "25",
    subreddits: ["economics", "neutralpolitics"],
  },
  {
    slug: "tech-ai",
    name: "Tech & AI",
    description:
      "Practical AI workflows, SaaS launches, and creator automation tools.",
    keywords: ["ai tools", "automation", "saas", "gemini ai"],
    youtubeCategoryId: "28",
    subreddits: ["artificial", "SaaS"],
  },
] as const;

/**
 * Seeds the 6 canonical starter TrendCategory rows for a newly created workspace
 * inside an active RLS transaction.
 */
export async function seedDefaultTrendCategories(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<number> {
  let count = 0;
  for (const cat of DEFAULT_TREND_CATEGORIES) {
    await tx.trendCategory.upsert({
      where: { tenantId_slug: { tenantId, slug: cat.slug } },
      update: {
        name: cat.name,
        description: cat.description,
        keywordsJson: JSON.stringify(cat.keywords),
        youtubeCategoryId: cat.youtubeCategoryId,
        subredditsJson: JSON.stringify(cat.subreddits),
        isActive: true,
      },
      create: {
        tenantId,
        slug: cat.slug,
        name: cat.name,
        description: cat.description,
        keywordsJson: JSON.stringify(cat.keywords),
        youtubeCategoryId: cat.youtubeCategoryId,
        subredditsJson: JSON.stringify(cat.subreddits),
        isActive: true,
      },
    });
    count += 1;
  }
  return count;
}

/**
 * RFC 7807 Problem Details response envelope (application/problem+json).
 * Never emits internal stack traces or database error internals.
 */
export function problemJson(params: {
  status: number;
  code: string;
  title: string;
  detail: string;
  instance: string;
  validationErrors?: ValidationErrorItem[];
  headers?: Record<string, string>;
}): NextResponse {
  return NextResponse.json(
    {
      type: `https://api.msbp.io/v1/errors/${params.code}`,
      title: params.title,
      status: params.status,
      detail: params.detail,
      instance: params.instance,
      code: params.code,
      timestamp: new Date().toISOString(),
      ...(params.validationErrors && params.validationErrors.length > 0
        ? { validation_errors: params.validationErrors }
        : {}),
    },
    {
      status: params.status,
      headers: {
        "Content-Type": "application/problem+json",
        ...(params.headers ?? {}),
      },
    }
  );
}

/**
 * MSBP Phase 4 module entitlement seam.
 * Verifies the workspace exists and is active; in MSBP Phase 4, this hook
 * extends to query TenantEntitlement for `module.smm` without altering route handlers.
 */
export async function checkSmmModuleAccess(
  tenantId: string
): Promise<{ allowed: boolean; reason?: string }> {
  if (!tenantId || typeof tenantId !== "string") {
    return { allowed: false, reason: "Missing workspace identifier." };
  }

  const workspace = await prisma.workspace.findUnique({
    where: { id: tenantId },
    select: { id: true, status: true },
  });

  if (!workspace) {
    return { allowed: false, reason: "Workspace does not exist." };
  }

  if (workspace.status !== "active") {
    return {
      allowed: false,
      reason: "This workspace is currently suspended.",
    };
  }

  return { allowed: true };
}

/**
 * Cursor-based pagination helpers aligned with MSBP API Contract Registry.
 */
export function encodeCursor(payload: { id: string; ts: number }): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

const MAX_VALID_DATE_EPOCH_MS = 8.64e15;

export function decodeCursor(
  cursor: string | null
): { id: string; ts: number } | null {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(raw) as { id?: unknown; ts?: unknown };
    if (
      typeof parsed.id === "string" &&
      parsed.id.length > 0 &&
      typeof parsed.ts === "number" &&
      Number.isFinite(parsed.ts) &&
      Math.abs(parsed.ts) <= MAX_VALID_DATE_EPOCH_MS
    ) {
      return { id: parsed.id, ts: parsed.ts };
    }
    return null;
  } catch {
    return null;
  }
}

export function parsePaginationParams(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "25", 10);
  const limit = Number.isNaN(rawLimit)
    ? 25
    : Math.min(Math.max(rawLimit, 1), 100);
  const cursor = decodeCursor(searchParams.get("cursor"));
  return { limit, cursor };
}

/**
 * Idempotency-Key execution helper scoped to the active tenant via PostgreSQL RLS.
 */
export async function handleIdempotency(
  request: NextRequest,
  tenantId: string,
  execute: () => Promise<{ status: number; body: unknown }>,
  payloadForHash?: unknown
): Promise<NextResponse> {
  const idempotencyKey = request.headers.get("idempotency-key")?.trim();
  const path = new URL(request.url).pathname;
  const requestHash =
    payloadForHash !== undefined
      ? crypto
          .createHash("sha256")
          .update(JSON.stringify(payloadForHash))
          .digest("hex")
      : "";

  if (idempotencyKey) {
    const existing = await withTenantRls(tenantId, (tx) =>
      tx.idempotencyRecord.findUnique({
        where: { tenantId_key: { tenantId, key: idempotencyKey } },
      })
    );
    if (existing) {
      const methodOrPathMismatch =
        existing.method !== request.method || existing.path !== path;
      const hashMismatch =
        Boolean(existing.requestHash || requestHash) &&
        existing.requestHash !== requestHash;

      if (methodOrPathMismatch || hashMismatch) {
        return problemJson({
          status: 422,
          code: "ERR-4220",
          title: methodOrPathMismatch
            ? "Idempotency Endpoint Mismatch"
            : "Idempotency Payload Mismatch",
          detail: methodOrPathMismatch
            ? "This Idempotency-Key was previously used with a different HTTP method or endpoint."
            : "This Idempotency-Key was previously used with a different request payload.",
          instance: path,
        });
      }
      return NextResponse.json(JSON.parse(existing.responseBody), {
        status: existing.statusCode,
        headers: {
          "X-Cache-Lookup": "HIT-IDEMPOTENT",
          "X-Tenant-ID": tenantId,
        },
      });
    }
  }

  const result = await execute();

  if (idempotencyKey && result.status >= 200 && result.status < 500) {
    await withTenantRls(tenantId, (tx) =>
      tx.idempotencyRecord.create({
        data: {
          tenantId,
          key: idempotencyKey,
          method: request.method,
          path,
          requestHash,
          statusCode: result.status,
          responseBody: JSON.stringify(result.body),
        },
      })
    ).catch(() => {
      // Ignore duplicate race condition
    });
  }

  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "X-Tenant-ID": tenantId },
  });
}

export function safeJsonParse<T>(
  raw: string | null | undefined,
  fallback: T
): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const MAX_RATE_LIMIT_BUCKETS = 5_000;
const rateLimitBuckets = new Map<string, RateLimitBucket>();

function pruneAndBoundRateLimitBuckets(now: number): void {
  if (rateLimitBuckets.size < MAX_RATE_LIMIT_BUCKETS) {
    return;
  }

  for (const [key, bucket] of rateLimitBuckets.entries()) {
    if (bucket.resetAt <= now) {
      rateLimitBuckets.delete(key);
    }
  }

  while (rateLimitBuckets.size >= MAX_RATE_LIMIT_BUCKETS) {
    const oldestKey = rateLimitBuckets.keys().next().value;
    if (oldestKey === undefined) break;
    rateLimitBuckets.delete(oldestKey);
  }
}

/**
 * Bounded in-memory fixed-window rate limiter for auth and sensitive endpoints.
 */
export function checkRateLimit(params: {
  key: string;
  maxRequests: number;
  windowMs: number;
}): { allowed: boolean; remaining: number; retryAfterSeconds: number } {
  const now = Date.now();
  const existing = rateLimitBuckets.get(params.key);

  if (!existing || existing.resetAt <= now) {
    if (existing) {
      rateLimitBuckets.delete(params.key);
    }
    pruneAndBoundRateLimitBuckets(now);
    rateLimitBuckets.set(params.key, {
      count: 1,
      resetAt: now + params.windowMs,
    });
    return {
      allowed: true,
      remaining: Math.max(params.maxRequests - 1, 0),
      retryAfterSeconds: Math.ceil(params.windowMs / 1000),
    };
  }

  if (existing.count >= params.maxRequests) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.max(Math.ceil((existing.resetAt - now) / 1000), 1),
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    remaining: Math.max(params.maxRequests - existing.count, 0),
    retryAfterSeconds: Math.max(Math.ceil((existing.resetAt - now) / 1000), 1),
  };
}
