import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  isPrismaUniqueConstraintError,
  problemJson,
  safeJsonParse,
  slugify,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";

const createCategorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Category name must be at least 2 characters")
    .max(80),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Slug may only contain lowercase letters, numbers, and hyphens"
    )
    .max(64)
    .optional(),
  description: z.string().trim().max(500).optional().default(""),
  keywords: z
    .array(z.string().trim().min(1).max(60))
    .max(20)
    .optional()
    .default([]),
  youtubeCategoryId: z.string().trim().max(20).nullable().optional(),
  subreddits: z
    .array(
      z
        .string()
        .trim()
        .regex(
          /^[a-zA-Z0-9_]{2,32}$/,
          "Subreddit names may only contain letters, numbers, and underscores"
        )
    )
    .max(10)
    .optional()
    .default([]),
  isActive: z.boolean().optional().default(true),
});

function serializeCategory(cat: {
  id: string;
  tenantId: string;
  slug: string;
  name: string;
  description: string;
  keywordsJson: string;
  youtubeCategoryId: string | null;
  subredditsJson: string;
  isActive: boolean;
  createdAt: Date;
  _count?: { trendSignals: number; trackedHashtags: number };
}) {
  return {
    id: cat.id,
    tenantId: cat.tenantId,
    slug: cat.slug,
    name: cat.name,
    description: cat.description,
    keywords: safeJsonParse<string[]>(cat.keywordsJson, []),
    youtubeCategoryId: cat.youtubeCategoryId,
    subreddits: safeJsonParse<string[]>(cat.subredditsJson, []),
    isActive: cat.isActive,
    createdAt: cat.createdAt,
    ...(cat._count
      ? {
          signalCount: cat._count.trendSignals,
          hashtagCount: cat._count.trackedHashtags,
        }
      : {}),
  };
}

export async function GET(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    instance: "/api/v1/categories",
  });
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const isActiveParam = searchParams.get("isActive");
  const isActiveFilter =
    isActiveParam === "true"
      ? true
      : isActiveParam === "false"
        ? false
        : undefined;

  const categories = await withTenantRls(auth.tenantId, (tx) =>
    tx.trendCategory.findMany({
      where: {
        tenantId: auth.tenantId,
        ...(isActiveFilter !== undefined ? { isActive: isActiveFilter } : {}),
      },
      orderBy: [{ isActive: "desc" }, { createdAt: "asc" }],
      include: {
        _count: {
          select: {
            trendSignals: true,
            trackedHashtags: true,
          },
        },
      },
    })
  );

  return NextResponse.json(
    {
      categories: categories.map(serializeCategory),
    },
    {
      headers: { "X-Tenant-ID": auth.tenantId },
    }
  );
}

export async function POST(request: NextRequest) {
  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance: "/api/v1/categories",
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = createCategorySchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Category Payload",
      detail: "Check the trend category details and try again.",
      instance: "/api/v1/categories",
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const resolvedSlug = parsed.data.slug || slugify(parsed.data.name);
  if (!resolvedSlug) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Category Slug",
      detail: "Provide a valid category name or explicit URL slug.",
      instance: "/api/v1/categories",
      validationErrors: [
        { field: "slug", reason: "Could not derive a valid slug from name" },
      ],
    });
  }

  const uniqueKeywords = Array.from(new Set(parsed.data.keywords));
  const uniqueSubreddits = Array.from(new Set(parsed.data.subreddits));

  try {
    const outcome = await withTenantRls(auth.tenantId, async (tx) => {
      const existing = await tx.trendCategory.findUnique({
        where: {
          tenantId_slug: {
            tenantId: auth.tenantId,
            slug: resolvedSlug,
          },
        },
        select: { id: true },
      });
      if (existing) {
        return { conflict: true as const };
      }

      const category = await tx.trendCategory.create({
        data: {
          tenantId: auth.tenantId,
          slug: resolvedSlug,
          name: parsed.data.name,
          description: parsed.data.description,
          keywordsJson: JSON.stringify(uniqueKeywords),
          youtubeCategoryId: parsed.data.youtubeCategoryId ?? null,
          subredditsJson: JSON.stringify(uniqueSubreddits),
          isActive: parsed.data.isActive,
        },
        include: {
          _count: {
            select: {
              trendSignals: true,
              trackedHashtags: true,
            },
          },
        },
      });

      return { conflict: false as const, category };
    });

    if (outcome.conflict) {
      return problemJson({
        status: 409,
        code: "ERR-4090",
        title: "Category Slug Already Exists",
        detail: `A trend category with slug "${resolvedSlug}" already exists in this workspace.`,
        instance: "/api/v1/categories",
      });
    }

    return NextResponse.json(
      { category: serializeCategory(outcome.category) },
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
        title: "Category Slug Already Exists",
        detail: `A trend category with slug "${resolvedSlug}" already exists in this workspace.`,
        instance: "/api/v1/categories",
      });
    }
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Category Creation Failed",
      detail: "Unable to create the trend category right now.",
      instance: "/api/v1/categories",
    });
  }
}
