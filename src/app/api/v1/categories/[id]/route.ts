import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withTenantRls } from "@/lib/prisma";
import {
  isPrismaUniqueConstraintError,
  problemJson,
  safeJsonParse,
} from "@/lib/smm/api-helpers";
import { requireWorkspaceAuth } from "@/lib/smm/auth";

const updateCategorySchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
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
    description: z.string().trim().max(500).optional(),
    keywords: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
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
      .optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "Provide at least one field to update",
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

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/categories/${id}`;

  const auth = await requireWorkspaceAuth(request, { instance });
  if (!auth.ok) return auth.response;

  const category = await withTenantRls(auth.tenantId, (tx) =>
    tx.trendCategory.findFirst({
      where: { id, tenantId: auth.tenantId },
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

  if (!category) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Category Not Found",
      detail: "The specified trend category does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { category: serializeCategory(category) },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/categories/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  const parsed = updateCategorySchema.safeParse(body);
  if (!parsed.success) {
    return problemJson({
      status: 400,
      code: "ERR-4001",
      title: "Invalid Category Update",
      detail: "Provide valid trend category fields to update.",
      instance,
      validationErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        reason: issue.message,
      })),
    });
  }

  const updateData: Record<string, unknown> = {};
  if (parsed.data.name !== undefined) updateData.name = parsed.data.name;
  if (parsed.data.slug !== undefined) updateData.slug = parsed.data.slug;
  if (parsed.data.description !== undefined)
    updateData.description = parsed.data.description;
  if (parsed.data.keywords !== undefined) {
    updateData.keywordsJson = JSON.stringify(
      Array.from(new Set(parsed.data.keywords))
    );
  }
  if (parsed.data.youtubeCategoryId !== undefined) {
    updateData.youtubeCategoryId = parsed.data.youtubeCategoryId;
  }
  if (parsed.data.subreddits !== undefined) {
    updateData.subredditsJson = JSON.stringify(
      Array.from(new Set(parsed.data.subreddits))
    );
  }
  if (parsed.data.isActive !== undefined) {
    updateData.isActive = parsed.data.isActive;
  }

  try {
    const updated = await withTenantRls(auth.tenantId, async (tx) => {
      const existing = await tx.trendCategory.findFirst({
        where: { id, tenantId: auth.tenantId },
        select: { id: true },
      });
      if (!existing) return null;

      return tx.trendCategory.update({
        where: { id: existing.id },
        data: updateData,
        include: {
          _count: {
            select: {
              trendSignals: true,
              trackedHashtags: true,
            },
          },
        },
      });
    });

    if (!updated) {
      return problemJson({
        status: 404,
        code: "ERR-4040",
        title: "Category Not Found",
        detail: "The specified trend category does not exist in this workspace.",
        instance,
      });
    }

    return NextResponse.json(
      { category: serializeCategory(updated) },
      { headers: { "X-Tenant-ID": auth.tenantId } }
    );
  } catch (error) {
    if (isPrismaUniqueConstraintError(error)) {
      return problemJson({
        status: 409,
        code: "ERR-4090",
        title: "Category Slug Already Exists",
        detail: "Another trend category in this workspace already uses that slug.",
        instance,
      });
    }
    return problemJson({
      status: 500,
      code: "ERR-5000",
      title: "Category Update Failed",
      detail: "Unable to update the trend category right now.",
      instance,
    });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const instance = `/api/v1/categories/${id}`;

  const auth = await requireWorkspaceAuth(request, {
    roles: ["workspace_admin"],
    instance,
  });
  if (!auth.ok) return auth.response;

  const deleted = await withTenantRls(auth.tenantId, async (tx) => {
    const existing = await tx.trendCategory.findFirst({
      where: { id, tenantId: auth.tenantId },
      select: { id: true },
    });
    if (!existing) return false;

    await tx.trendCategory.delete({ where: { id: existing.id } });
    return true;
  });

  if (!deleted) {
    return problemJson({
      status: 404,
      code: "ERR-4040",
      title: "Category Not Found",
      detail: "The specified trend category does not exist in this workspace.",
      instance,
    });
  }

  return NextResponse.json(
    { deleted: true, id },
    { headers: { "X-Tenant-ID": auth.tenantId } }
  );
}
